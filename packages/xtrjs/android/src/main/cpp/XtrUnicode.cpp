// toUpperCase/toLowerCase/normalize on non-ASCII text on Android: the same call Hermes makes
// (lib/Platform/Unicode/PlatformUnicodeJava.cpp, hermes-v260318099): through JNI to the static methods of
// com.facebook.hermes.unicode.AndroidUnicodeUtils, which live in the app's Hermes AAR (@DoNotStrip):
//   convertToCase(String, int targetCase, boolean useCurrentLocale) → input.toUpperCase/toLowerCase(Locale.ENGLISH)
//   normalize(String, int form) → java.text.Normalizer.normalize(input, NFC/NFD/NFKC/NFKD)
// with the same numbers as Hermes (CaseConversion: 0 ToUpper, 1 ToLower; NormalizationForm: 0 C, 1 D, 2 KC, 3 KD).
// This way native code does not send the text through JS (XtrHost.string_op used it before asking the runtime) and it also
// works from the worker threads of async functions (they attach to the JVM the first time).
//
// The class is looked up in JNI_OnLoad, which runs with the app's class loader (System.loadLibrary from
// XtrPackage); a native thread could not find it with FindClass. If it is missing (another Hermes version) or something fails, the
// operation returns -1 and the bridge asks the runtime, as before.
#include "XtrUnicode.h"

#include <jni.h>

namespace xtr_android {
namespace {

JavaVM *gVm = nullptr;
jclass gClass = nullptr;
jmethodID gCase = nullptr;
jmethodID gNormalize = nullptr;

// Detaches the thread from the JVM when it ends (only the ones we attached: the async functions' worker threads).
struct Hook {
  bool ownField = false;
  ~Hook() {
    if (ownField && gVm != nullptr) gVm->DetachCurrentThread();
  }
};

JNIEnv *environment() {
  if (gVm == nullptr) return nullptr;
  JNIEnv *env = nullptr;
  jint r = gVm->GetEnv(reinterpret_cast<void **>(&env), JNI_VERSION_1_6);
  if (r == JNI_OK) return env;
  if (r != JNI_EDETACHED) return nullptr;
  thread_local Hook hook;
  JavaVMAttachArgs args{JNI_VERSION_1_6, "xtr-worker", nullptr};
  if (gVm->AttachCurrentThreadAsDaemon(&env, &args) != JNI_OK) return nullptr;
  hook.ownField = true;
  return env;
}

}  // namespace

bool initUnicode(JavaVM *vm) {
  JNIEnv *env = nullptr;
  if (vm == nullptr || vm->GetEnv(reinterpret_cast<void **>(&env), JNI_VERSION_1_6) != JNI_OK) return false;
  jclass c = env->FindClass("com/facebook/hermes/unicode/AndroidUnicodeUtils");
  if (c == nullptr) {
    env->ExceptionClear();
    return false;
  }
  jmethodID testCase = env->GetStaticMethodID(c, "convertToCase", "(Ljava/lang/String;IZ)Ljava/lang/String;");
  jmethodID normalize = testCase != nullptr ? env->GetStaticMethodID(c, "normalize", "(Ljava/lang/String;I)Ljava/lang/String;") : nullptr;
  if (testCase == nullptr || normalize == nullptr) {
    env->ExceptionClear();
    env->DeleteLocalRef(c);
    return false;
  }
  gClass = static_cast<jclass>(env->NewGlobalRef(c));
  env->DeleteLocalRef(c);
  if (gClass == nullptr) return false;
  gCase = testCase;
  gNormalize = normalize;
  gVm = vm;
  return true;
}

int32_t operateUnicode(uint8_t op, const uint16_t *text, size_t len, int32_t arg, void *sink, XtrSink sinkFn) {
  if (gClass == nullptr || op > XTR_STRING_NORMALIZE || len > 0x7fffffff) return -1;
  if (op == XTR_STRING_NORMALIZE && (arg < 0 || arg > 3)) return -1;
  JNIEnv *env = environment();
  if (env == nullptr) return -1;
  if (env->PushLocalFrame(4) != 0) {
    env->ExceptionClear();
    return -1;
  }
  int32_t code = -1;
  jstring entry = env->NewString(reinterpret_cast<const jchar *>(text), static_cast<jsize>(len));
  if (entry != nullptr) {
    jobject r = op == XTR_STRING_NORMALIZE
        ? env->CallStaticObjectMethod(gClass, gNormalize, entry, static_cast<jint>(arg))
        : env->CallStaticObjectMethod(gClass, gCase, entry, static_cast<jint>(op == XTR_STRING_UPPER ? 0 : 1), JNI_FALSE);
    if (!env->ExceptionCheck() && r != nullptr) {
      jstring output = static_cast<jstring>(r);
      jsize n = env->GetStringLength(output);
      const jchar *u = env->GetStringChars(output, nullptr);
      if (u != nullptr) {
        sinkFn(sink, false, u, static_cast<size_t>(n));
        env->ReleaseStringChars(output, u);
        code = 0;
      }
    }
  }
  if (env->ExceptionCheck()) env->ExceptionClear();
  env->PopLocalFrame(nullptr);
  return code;
}

}  // namespace xtr_android
