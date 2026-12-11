package com.samuel.yingye

import android.content.ContentValues
import android.graphics.Bitmap
import android.graphics.BitmapFactory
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

        webView.webViewClient = WebViewClient()
        webView.addJavascriptInterface(Bridge(), "yingyeNative")
        webView.loadUrl("file:///android_asset/www/index.html")
    }

    override fun onBackPressed() {
        if (webView.canGoBack()) webView.goBack() else super.onBackPressed()
    }

    inner class Bridge {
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
                    contentResolver.openOutputStream(uri)?.use { it.write(bytes) }
                } else {
                    val dir = Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_PICTURES)
                    val file = java.io.File(dir, name)
                    file.writeBytes(bytes)
                    MediaStore.Images.Media.insertImage(contentResolver, file.absolutePath, name, null)
                }
                true
            } catch (e: Exception) {
                false
            }
        }

        /** 让网页拿到图片；RAW 走 LibRaw */
        @JavascriptInterface
        fun decodeImage(b64: String): String {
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
                val jpeg = RawDecoder.decodeToJpeg(bytes) ?: return ""
                "data:image/jpeg;base64," +
                        Base64.encodeToString(jpeg, Base64.NO_WRAP)
            } catch (e: Throwable) {
                ""
            }
        }
    }
}
