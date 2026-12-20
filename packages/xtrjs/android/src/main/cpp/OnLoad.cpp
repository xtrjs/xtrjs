// Android libxtr.so: when loaded (XtrPackage loads it when React Native creates the packages, before
// running the bundle) it registers the «Xtr» C++ TurboModule in React Native's global module map
// (registerCxxModuleToGlobalModuleMap, CxxTurboModuleUtils.h). Android's TurboModuleManager looks it up
// when JS asks for a module, so there is no need to touch MainApplication or the app's OnLoad.cpp.
//
// Kill switch: the system property debug.xtr.disabled = 1 (or true)
//   adb shell setprop debug.xtr.disabled 1
// makes install() install nothing, so the app uses JavaScript (like -XTRDisabled YES on iOS). It is read on
// every install(), so restarting the app is enough; it lasts until the device reboots or until
// `adb shell setprop debug.xtr.disabled 0`.
//
// To test the runtime path on a device: debug.xtr.unicode = runtime (set before opening the app) makes
// toUpperCase/toLowerCase/normalize on non-ASCII text ask JavaScript, as when AndroidUnicodeUtils is missing.
#include <android/log.h>
#include <jni.h>
#include <sys/system_properties.h>

#include <ReactCommon/CxxTurboModuleUtils.h>

#include <cstring>
#include <memory>
#include <string>

#include "XtrModule.h"
#include "XtrUnicode.h"
#include "xtr_files.h"
#include "xtr_jsi.h"

namespace {

bool disabled() {
  char value[PROP_VALUE_MAX] = {0};
  if (__system_property_get("debug.xtr.disabled", value) <= 0) return false;
  return std::strcmp(value, "1") == 0 || std::strcmp(value, "true") == 0;
}

bool unicodeByRuntime() {
  char value[PROP_VALUE_MAX] = {0};
  if (__system_property_get("debug.xtr.unicode", value) <= 0) return false;
  return std::strcmp(value, "runtime") == 0;
}

void writeLog(const std::string &m) {
  __android_log_print(ANDROID_LOG_INFO, "xtr", "%s", m.c_str());
}

} // namespace

// XtrPackage.setFilesDir: the folder of persisted stores, files/xtr-store (XtrFiles.java). Before JS asks for the module.
extern "C" JNIEXPORT void JNICALL Java_dev_xtrjs_XtrPackage_setFilesDir(JNIEnv *env, jclass /*cls*/, jstring dir) {
  if (dir == nullptr) return;
  const char *chars = env->GetStringUTFChars(dir, nullptr);
  if (chars == nullptr) return;
  xtr::files::configure({chars, nullptr});
  env->ReleaseStringUTFChars(dir, chars);
}

extern "C" JNIEXPORT jint JNICALL JNI_OnLoad(JavaVM *vm, void * /*reserved*/) {
  // toUpperCase/toLowerCase/normalize through Hermes's own call (JNI to AndroidUnicodeUtils), without going through JS; if the
  // class is missing, the bridge asks the runtime as before.
  if (unicodeByRuntime()) {
    writeLog("[xtr] debug.xtr.unicode=runtime: case mapping and normalize go through JavaScript");
  } else if (xtr_android::initUnicode(vm)) {
    xtr_set_platform_string_op(xtr_android::operateUnicode);
  } else {
    writeLog("[xtr] com.facebook.hermes.unicode.AndroidUnicodeUtils not found: case mapping and normalize go through JavaScript");
  }
  facebook::react::registerCxxModuleToGlobalModuleMap(
      "Xtr", [](std::shared_ptr<facebook::react::CallInvoker> jsInvoker) -> std::shared_ptr<facebook::react::TurboModule> {
        return std::make_shared<xtr::XtrModule>(std::move(jsInvoker), xtr::XtrModuleOptions{disabled, writeLog});
      });
  return JNI_VERSION_1_6;
}
