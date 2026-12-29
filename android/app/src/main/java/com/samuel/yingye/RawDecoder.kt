package com.samuel.yingye

import android.graphics.Bitmap
import java.io.ByteArrayOutputStream

/** LibRaw 的 JNI 入口 */
object RawDecoder {
    init {
        System.loadLibrary("yinge")
    }

    private external fun decodeRaw(data: ByteArray): ByteArray?

    class Frame(val data: ByteArray, val width: Int, val height: Int)

    fun decode(data: ByteArray): Frame? {
        val raw = decodeRaw(data) ?: return null
        if (raw.size < 8) return null
        val header = java.nio.ByteBuffer.wrap(raw).order(java.nio.ByteOrder.LITTLE_ENDIAN)
        val w = header.int
        val h = header.int
        if (w <= 0 || h <= 0 || 8L + w.toLong()*h*6 != raw.size.toLong()) return null
        return Frame(raw, w, h)
    }

    // Only the interactive preview goes through JPEG.
    fun decodeToJpeg(data: ByteArray, maxSide: Int = 2400): ByteArray? {
        val frame = decode(data) ?: return null
        val scale = minOf(1.0, maxSide.toDouble() / maxOf(frame.width, frame.height))
        val w = maxOf(1, (frame.width * scale).toInt())
        val h = maxOf(1, (frame.height * scale).toInt())
        val bmp = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888)
        try {
            val row = IntArray(w)
            val raw = frame.data
            for (y in 0 until h) {
                val start = (y / scale).toInt() * frame.width
                for (x in 0 until w) {
                    val o = 8 + (start + (x / scale).toInt()) * 6
                    row[x] = android.graphics.Color.rgb(raw[o+1].toInt() and 255,
                        raw[o+3].toInt() and 255, raw[o+5].toInt() and 255)
                }
                bmp.setPixels(row, 0, w, 0, y, w, 1)
            }
            val stream = ByteArrayOutputStream()
            if (!bmp.compress(Bitmap.CompressFormat.JPEG, 94, stream)) return null
            return stream.toByteArray()
        } finally {
            bmp.recycle()
        }
    }
}
