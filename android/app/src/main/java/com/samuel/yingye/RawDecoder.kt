package com.samuel.yingye

import android.graphics.Bitmap
import java.io.ByteArrayOutputStream

/** LibRaw 的 JNI 入口 */
object RawDecoder {
    init {
        System.loadLibrary("yinge")
    }

    /** 返回 8 字节头（宽高）+ RGB 数据；失败返回 null */
    private external fun decodeRaw(data: ByteArray): ByteArray?

    /** 解码 RAW 为 JPEG 字节；失败返回 null */
    fun decodeToJpeg(data: ByteArray, maxSide: Int = 2400): ByteArray? {
        val raw = try {
            decodeRaw(data)
        } catch (e: Throwable) {
            null
        } ?: return null

        if (raw.size < 8) return null
        val w = (raw[0].toInt() and 0xFF) or ((raw[1].toInt() and 0xFF) shl 8) or
                ((raw[2].toInt() and 0xFF) shl 16) or ((raw[3].toInt() and 0xFF) shl 24)
        val h = (raw[4].toInt() and 0xFF) or ((raw[5].toInt() and 0xFF) shl 8) or
                ((raw[6].toInt() and 0xFF) shl 16) or ((raw[7].toInt() and 0xFF) shl 24)
        if (w <= 0 || h <= 0) return null

        val pixels = IntArray(w * h)
        var o = 8
        for (i in 0 until w * h) {
            val r = raw[o].toInt() and 0xFF
            val g = raw[o + 1].toInt() and 0xFF
            val b = raw[o + 2].toInt() and 0xFF
            pixels[i] = (0xFF shl 24) or (r shl 16) or (g shl 8) or b
            o += 3
        }

        var bmp = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888)
        bmp.setPixels(pixels, 0, w, 0, 0, w, h)

        val side = maxOf(w, h)
        if (side > maxSide) {
            val scale = maxSide.toFloat() / side
            val nw = (w * scale).toInt().coerceAtLeast(1)
            val nh = (h * scale).toInt().coerceAtLeast(1)
            val scaled = Bitmap.createScaledBitmap(bmp, nw, nh, true)
            if (scaled != bmp) bmp.recycle()
            bmp = scaled
        }

        val out = ByteArrayOutputStream()
        bmp.compress(Bitmap.CompressFormat.JPEG, 92, out)
        bmp.recycle()
        return out.toByteArray()
    }
}
