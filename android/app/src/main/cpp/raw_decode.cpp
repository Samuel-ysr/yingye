#include <jni.h>
#include <android/log.h>
#include <cstring>
#include <vector>
#include <cstdint>

#include "libraw/libraw.h"

#define LOG_TAG "YingyeRaw"
#define LOGE(...) __android_log_print(ANDROID_LOG_ERROR, LOG_TAG, __VA_ARGS__)

extern "C" JNIEXPORT jbyteArray JNICALL
Java_com_samuel_yingye_RawDecoder_decodeRaw(JNIEnv *env, jclass, jbyteArray data) {
    if (data == nullptr) return nullptr;

    jsize len = env->GetArrayLength(data);
    jbyte *buf = env->GetByteArrayElements(data, nullptr);
    if (buf == nullptr) return nullptr;

    LibRaw raw;
    raw.imgdata.params.use_camera_wb = 1;
    raw.imgdata.params.output_bps = 8;
    raw.imgdata.params.no_auto_bright = 1;
    raw.imgdata.params.user_qual = 3;

    int ret = raw.open_buffer((void *) buf, (size_t) len);
    env->ReleaseByteArrayElements(data, buf, JNI_ABORT);
    if (ret != LIBRAW_SUCCESS) {
        LOGE("open_buffer failed: %d", ret);
        return nullptr;
    }

    ret = raw.unpack();
    if (ret != LIBRAW_SUCCESS) {
        LOGE("unpack failed: %d", ret);
        return nullptr;
    }

    ret = raw.dcraw_process();
    if (ret != LIBRAW_SUCCESS) {
        LOGE("process failed: %d", ret);
        return nullptr;
    }

    int err = 0;
    libraw_processed_image_t *img = raw.dcraw_make_mem_image(&err);
    if (img == nullptr) {
        LOGE("make_mem_image failed: %d", err);
        return nullptr;
    }

    // 头部 8 字节：宽、高（小端 uint32），后面是 RGB 数据
    size_t pixels = (size_t) img->width * img->height;
    size_t total = 8 + pixels * 3;
    std::vector<unsigned char> out(total);

    uint32_t w = (uint32_t) img->width;
    uint32_t h = (uint32_t) img->height;
    memcpy(out.data(), &w, 4);
    memcpy(out.data() + 4, &h, 4);

    if (img->colors == 3 && img->bits == 8) {
        memcpy(out.data() + 8, img->data, pixels * 3);
    } else {
        // 兜底：按 16 位或灰度转换
        size_t n = (size_t) img->data_size;
        const unsigned char *src = img->data;
        if (img->bits == 16) {
            const uint16_t *s16 = (const uint16_t *) src;
            for (size_t i = 0; i < pixels; i++) {
                out[8 + i * 3 + 0] = (unsigned char) (s16[i * img->colors + 0] >> 8);
                out[8 + i * 3 + 1] = (unsigned char) (s16[i * img->colors + (img->colors > 1 ? 1 : 0)] >> 8);
                out[8 + i * 3 + 2] = (unsigned char) (s16[i * img->colors + (img->colors > 2 ? 2 : 0)] >> 8);
            }
        } else {
            for (size_t i = 0; i < pixels; i++) {
                out[8 + i * 3 + 0] = src[i * img->colors];
                out[8 + i * 3 + 1] = src[i * img->colors + (img->colors > 1 ? 1 : 0)];
                out[8 + i * 3 + 2] = src[i * img->colors + (img->colors > 2 ? 2 : 0)];
            }
        }
        (void) n;
    }

    LibRaw::dcraw_clear_mem(img);

    jbyteArray result = env->NewByteArray((jsize) total);
    if (result != nullptr) {
        env->SetByteArrayRegion(result, 0, (jsize) total, (const jbyte *) out.data());
    }
    return result;
}
