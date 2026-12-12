#include "cam05_core_v1.h"
#include <jni.h>
#include <cstdint>
#include <limits>

namespace {
cam05_engine *engine(jlong handle) {
    return reinterpret_cast<cam05_engine *>(static_cast<intptr_t>(handle));
}

struct Reply {
    cam05_reply value{};
    ~Reply() { if (value.utf8) cam05_release_reply(&value); }
};
jlong JNICALL nativeCreate(JNIEnv *, jclass, jint abi) {
    return static_cast<jlong>(reinterpret_cast<intptr_t>(cam05_create(static_cast<uint32_t>(abi))));
}

jbyteArray JNICALL nativeAnalyze(JNIEnv *env, jclass, jlong handle,
        jlong request, jobject buffer, jint width, jint height, jint stride) {
    if (!handle || request <= 0 || !buffer || width < 32 || height < 32 || width > 8192 || height > 8192 ||
        int64_t(width) * height > 16000000 || stride < 3 * width) return nullptr;
    const jlong capacity = env->GetDirectBufferCapacity(buffer);
    const auto *pixels = static_cast<const uint8_t *>(env->GetDirectBufferAddress(buffer));
    if (!pixels || capacity < int64_t(height - 1) * stride + 3 * width ||
        uint64_t(capacity) > std::numeric_limits<size_t>::max()) return nullptr;
    const cam05_bgr_frame frame{pixels, static_cast<size_t>(capacity), static_cast<uint32_t>(width),
        static_cast<uint32_t>(height), static_cast<uint32_t>(stride)};
    Reply reply;
    if (cam05_analyze(engine(handle), request, &frame, &reply.value) != 0 ||
        !reply.value.utf8 || !reply.value.byte_count ||
        reply.value.byte_count > static_cast<size_t>(std::numeric_limits<jsize>::max())) return nullptr;
    const auto length = static_cast<jsize>(reply.value.byte_count);
    jbyteArray result = env->NewByteArray(length);
    if (result) env->SetByteArrayRegion(result, 0, length, reinterpret_cast<const jbyte *>(reply.value.utf8));
    return result;
}

void JNICALL nativeCancel(JNIEnv *, jclass, jlong handle, jlong request) {
    if (handle && request > 0) cam05_cancel(engine(handle), request);
}

void JNICALL nativeDestroy(JNIEnv *, jclass, jlong handle) {
    if (handle) cam05_destroy(engine(handle));
}
}

extern "C" JNIEXPORT jint JNICALL JNI_OnLoad(JavaVM *vm, void *) {
    JNIEnv *env = nullptr;
    if (vm->GetEnv(reinterpret_cast<void **>(&env), JNI_VERSION_1_6) != JNI_OK) return JNI_ERR;

    // The Capacitor generator rewrites the Java package for the standard app.
    const char *classes[] = {"app/fableshot/android/react/Cam05Native",
                             "app/fableshot/android/webpilot/Cam05Native"};
    for (const char *name : classes) {
        jclass type = env->FindClass(name);
        if (!type) {
            env->ExceptionClear();
            continue;
        }
        const JNINativeMethod methods[] = {
            {const_cast<char *>("nativeCreate"), const_cast<char *>("(I)J"), reinterpret_cast<void *>(nativeCreate)},
            {const_cast<char *>("nativeAnalyze"), const_cast<char *>("(JJLjava/nio/ByteBuffer;III)[B"),
             reinterpret_cast<void *>(nativeAnalyze)},
            {const_cast<char *>("nativeCancel"), const_cast<char *>("(JJ)V"), reinterpret_cast<void *>(nativeCancel)},
            {const_cast<char *>("nativeDestroy"), const_cast<char *>("(J)V"), reinterpret_cast<void *>(nativeDestroy)},
        };
        const jint registered = env->RegisterNatives(type, methods, sizeof(methods) / sizeof(methods[0]));
        env->DeleteLocalRef(type);
        return registered == JNI_OK ? JNI_VERSION_1_6 : JNI_ERR;
    }
    return JNI_ERR;
}
