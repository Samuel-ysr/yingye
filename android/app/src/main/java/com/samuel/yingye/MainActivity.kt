package com.samuel.yingye

import android.content.ContentValues
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import org.json.JSONObject
import android.os.Build
import android.os.Bundle
import android.os.Environment
import android.provider.MediaStore
import android.util.Base64
import android.webkit.JavascriptInterface
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.appcompat.app.AppCompatActivity
import java.io.ByteArrayOutputStream

class MainActivity : AppCompatActivity() {

    private lateinit var webView: WebView
    private var pendingFile: android.webkit.ValueCallback<Array<android.net.Uri>>? = null
    private val picker = registerForActivityResult(
        androidx.activity.result.contract.ActivityResultContracts.OpenDocument()
    ) { uri ->
        pendingFile?.onReceiveValue(uri?.let { arrayOf(it) })
        pendingFile = null
    }

    private val batchPicker = registerForActivityResult(
        androidx.activity.result.contract.ActivityResultContracts.OpenMultipleDocuments()
    ) { uris ->
        pendingFile?.onReceiveValue(uris.takeIf { it.isNotEmpty() }?.toTypedArray())
        pendingFile = null
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        webView = WebView(this)
        setContentView(webView)

        val settings = webView.settings
        settings.javaScriptEnabled = true
        settings.domStorageEnabled = true
        settings.allowFileAccess = true
        settings.allowFileAccessFromFileURLs = true
        settings.allowUniversalAccessFromFileURLs = true
        settings.useWideViewPort = true
        settings.loadWithOverviewMode = true
        settings.mediaPlaybackRequiresUserGesture = false

        webView.webChromeClient = object : android.webkit.WebChromeClient() {
            override fun onShowFileChooser(view: WebView,
                callback: android.webkit.ValueCallback<Array<android.net.Uri>>,
                params: android.webkit.WebChromeClient.FileChooserParams): Boolean {
                pendingFile?.onReceiveValue(null)
                pendingFile = callback
                // Some providers identify RAW and .cube files as generic binary.
                if (params.mode == android.webkit.WebChromeClient.FileChooserParams.MODE_OPEN_MULTIPLE) {
                    batchPicker.launch(arrayOf("*/*"))
                } else {
                    picker.launch(arrayOf("*/*"))
                }
                return true
            }
        }
        webView.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView, request: android.webkit.WebResourceRequest) =
                request.url.toString().substringBefore("#") != "file:///android_asset/www/index.html"
        }
        webView.addJavascriptInterface(Bridge(), "yingyeNative")
        webView.loadUrl("file:///android_asset/www/index.html")
    }

    override fun onBackPressed() {
        if (webView.canGoBack()) webView.goBack() else super.onBackPressed()
    }

    inner class Bridge {
        private var rawFrame: RawDecoder.Frame? = null

        @JavascriptInterface
        fun rawOpen(b64: String): String {
            rawFrame = null
            return try {
                val f = RawDecoder.decode(Base64.decode(b64, Base64.DEFAULT)) ?: return ""
                rawFrame = f
                JSONObject().put("width", f.width).put("height", f.height).toString()
            } catch (_: Throwable) { "" }
        }

        @JavascriptInterface
        fun rawRows(top: Int, count: Int): String {
            val f = rawFrame ?: return ""
            if (top < 0 || count <= 0 || top > f.height-count) return ""
            return Base64.encodeToString(f.data, 8 + top*f.width*6, count*f.width*6, Base64.NO_WRAP)
        }

        @JavascriptInterface
        fun rawClose() { rawFrame = null }

        @JavascriptInterface
        fun credential(action: String, value: String): String {
            val result = JSONObject()
            try {
                val prefs = getSharedPreferences("yingye_credentials", MODE_PRIVATE)
                val alias = "yingye.api"
                val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
                when (action) {
                    "delete" -> {
                        check(prefs.edit().clear().commit())
                        if (store.containsAlias(alias)) store.deleteEntry(alias)
                    }
                    "read" -> {
                        val data = prefs.getString("value", null)
                        if (data != null) {
                            val iv = Base64.decode(requireNotNull(prefs.getString("iv", null)), Base64.NO_WRAP)
                            val cipher = Cipher.getInstance("AES/GCM/NoPadding")
                            cipher.init(Cipher.DECRYPT_MODE, store.getKey(alias, null), GCMParameterSpec(128, iv))
                            result.put("value", String(cipher.doFinal(Base64.decode(data, Base64.NO_WRAP)), Charsets.UTF_8))
                        }
                    }
                    "write" -> {
                        val key = store.getKey(alias, null) as? SecretKey ?: run {
                            val gen = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
                            gen.init(KeyGenParameterSpec.Builder(alias,
                                KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).build())
                            gen.generateKey()
                        }
                        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
                        cipher.init(Cipher.ENCRYPT_MODE, key)
                        val data = cipher.doFinal(value.toByteArray(Charsets.UTF_8))
                        check(prefs.edit().putString("iv", Base64.encodeToString(cipher.iv, Base64.NO_WRAP))
                            .putString("value", Base64.encodeToString(data, Base64.NO_WRAP)).commit())
                    }
                    else -> error("Unknown operation")
                }
                result.put("ok", true)
            } catch (_: Exception) {
                result.put("ok", false)
            }
            return result.toString()
        }

        /** 把导出的图片存到系统相册 */
        @JavascriptInterface
        fun saveImage(b64: String, mime: String): Boolean {
            return try {
                val raw = if (b64.contains(",")) b64.substringAfter(",") else b64
                val bytes = Base64.decode(raw, Base64.DEFAULT)
                val name = "yingye_" + System.currentTimeMillis() +
                        if (mime.contains("png")) ".png" else ".jpg"

                if (Build.VERSION.SDK_INT >= 29) {
                    val values = ContentValues().apply {
                        put(MediaStore.Images.Media.DISPLAY_NAME, name)
                        put(MediaStore.Images.Media.MIME_TYPE, mime)
                        put(MediaStore.Images.Media.RELATIVE_PATH, Environment.DIRECTORY_PICTURES)
                    }
                    val uri = contentResolver.insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, values)
                        ?: return false
                    try {
                        val stream = contentResolver.openOutputStream(uri)
                            ?: throw java.io.IOException("无法写入相册")
                        stream.use { it.write(bytes) }
                    } catch (error: Exception) {
                        contentResolver.delete(uri, null, null)
                        throw error
                    }
                } else {
                    val dir = Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_PICTURES)
                    val file = java.io.File(dir, name)
                    file.writeBytes(bytes)
                    android.media.MediaScannerConnection.scanFile(
                        this@MainActivity, arrayOf(file.absolutePath), arrayOf(mime), null
                    )
                }
                true
            } catch (e: Exception) {
                false
            }
        }

        /** 让网页拿到图片；RAW 走 LibRaw */
        @JavascriptInterface
        fun decodeImage(b64: String, fullSize: Boolean): String {
            return try {
                val raw = if (b64.contains(",")) b64.substringAfter(",") else b64
                val bytes = Base64.decode(raw, Base64.DEFAULT)

                // 先试系统解码（JPEG/PNG/WebP/HEIC）
                val bmp = BitmapFactory.decodeByteArray(bytes, 0, bytes.size)
                if (bmp != null) {
                    val out = ByteArrayOutputStream()
                    bmp.compress(Bitmap.CompressFormat.JPEG, 92, out)
                    bmp.recycle()
                    return "data:image/jpeg;base64," +
                            Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP)
                }

                // 系统解不了，按 RAW 试
                val jpeg = RawDecoder.decodeToJpeg(bytes, if (fullSize) Int.MAX_VALUE else 2400) ?: return ""
                "data:image/jpeg;base64," +
                        Base64.encodeToString(jpeg, Base64.NO_WRAP)
            } catch (e: Throwable) {
                ""
            }
        }
    }
}
