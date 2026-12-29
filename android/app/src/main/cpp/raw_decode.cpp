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
    raw.imgdata.params.output_bps = 16;
    raw.imgdata.params.no_auto_bright = 0;
    raw.imgdata.params.highlight = 2;
    raw.imgdata.params.output_color = 1;
    raw.imgdata.params.user_qual = 3;

    int ret = raw.open_buffer((void *) buf, (size_t) len);
    if (ret != LIBRAW_SUCCESS) {
        env->ReleaseByteArrayElements(data, buf, JNI_ABORT);
        LOGE("open_buffer failed: %d", ret);
        return nullptr;
    }

    ret = raw.unpack();
    env->ReleaseByteArrayElements(data, buf, JNI_ABORT);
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

    // Android ABIs use little endian. Copy LibRaw RGB16 directly into Java.
    const uint32_t dims[2] = {img->width, img->height};
    const uint64_t size = uint64_t(img->width) * img->height * 6;
    jbyteArray result = nullptr;
    if (img->type == LIBRAW_IMAGE_BITMAP && img->bits == 16 && img->colors == 3 &&
        size > 0 && size <= img->data_size && size <= INT32_MAX-8) {
        result = env->NewByteArray(static_cast<jsize>(size+8));
        if (result) {
            env->SetByteArrayRegion(result, 0, 8, reinterpret_cast<const jbyte *>(dims));
            env->SetByteArrayRegion(result, 8, static_cast<jsize>(size),
                                    reinterpret_cast<const jbyte *>(img->data));
        }
    }
    LibRaw::dcraw_clear_mem(img);
    return result;
}
