// toUpperCase/toLowerCase/normalize through JNI, like Hermes on Android (see XtrUnicode.cpp).
#pragma once

#include <jni.h>

#include <cstddef>
#include <cstdint>

#include "xtr_abi.h"

namespace xtr_android {

/** In JNI_OnLoad: looks up AndroidUnicodeUtils with the app's class loader. false if it is missing. */
bool initUnicode(JavaVM *vm);

/** XtrPlatformStringOp (xtr_jsi.h): 0 with the result through sinkFn, or -1 if it could not be done. Any thread. */
int32_t operateUnicode(uint8_t op, const uint16_t *text, size_t len, int32_t arg, void *sink, XtrSink sinkFn);

}  // namespace xtr_android
