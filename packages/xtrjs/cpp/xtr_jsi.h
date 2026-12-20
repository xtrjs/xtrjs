// XTR's fixed JSI installer (see xtr_abi.h). It does not depend on the app's functions.
#pragma once

#include <jsi/jsi.h>

#include <functional>

#include "xtr_abi.h"

// Schedules a function on the runtime's JS thread (in the app, the TurboModule's CallInvoker::invokeAsync). It may
// drop the function without calling it if the runtime no longer exists. Needed for async functions (see xtr_async.h).
using XtrJsThread = std::function<void(std::function<void(facebook::jsi::Runtime &)> &&)>;

// Registers global.__xtr with one function per registry entry, and global.__xtr.__hashes with the
// hash of each one. With no registry (NULL, the stub of a build without Rust) or another ABI version it
// installs nothing and returns false. Call it on the JS thread, once the runtime exists and before the bundle. Without
// `jsThread`, async functions are not installed (the bundle's wrapper uses its JS version).
bool xtr_install(facebook::jsi::Runtime &rt, const XtrRegistry *registry, XtrJsThread jsThread = nullptr);

// toUpperCase/toLowerCase/normalize (XTR_STRING_UPPER … XTR_STRING_NORMALIZE) through the same platform function
// Hermes calls, without going through JS (docs/measurements/hermes-platform-2026-12-12.md). On Android, it is the JNI call to
// com.facebook.hermes.unicode.AndroidUnicodeUtils that Hermes makes (android/src/main/cpp/XtrUnicode.cpp); on iOS it is
// not needed: the native code calls CoreFoundation itself. Returns 0 and writes the result through sinkFn; any other
// value if it could not (the bridge then asks the runtime). Can be called from any thread.
using XtrPlatformStringOp = int32_t (*)(uint8_t op, const uint16_t *text, size_t len, int32_t arg, void *sink, XtrSink sinkFn);
// Set by whoever registers the module (Android: JNI_OnLoad), before installing; NULL clears it.
void xtr_set_platform_string_op(XtrPlatformStringOp op);
// The current one (or NULL).
XtrPlatformStringOp xtr_platform_string_op();
