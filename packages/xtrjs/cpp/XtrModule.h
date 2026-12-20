// XTR's C++ TurboModule "Xtr", with two synchronous methods:
// - install() publishes global.__xtr (xtr_install over xtr_registry(), see xtr_jsi.h) on the runtime that calls it. It is
//   called by the production wrapper of each .xtr.ts when it is evaluated, before choosing between native and JS
//   (src/transform.ts).
// - files() gives the files of persisted stores (xtr_files_jsi.h), or null if the process has no folder for them;
//   xtrjs/store (store/files.cjs) calls it, in Debug too. A module without files() is from an older xtrjs.
//
// Platform-independent: the kill switch and the log are supplied by whoever registers it (Android:
// android/src/main/cpp/OnLoad.cpp; iOS: ios/XtrInstaller.mm, from +load).
#pragma once

#include <ReactCommon/TurboModule.h>

#include <functional>
#include <memory>
#include <string>

namespace xtr {

struct XtrModuleOptions {
  /** true: install nothing (kill switch); the app uses JavaScript. */
  std::function<bool()> disabled;
  /** Messages for the system log ("[xtr] " prefix included). */
  std::function<void(const std::string &)> log;
};

class XtrModule : public facebook::react::TurboModule {
 public:
  static constexpr const char *kModuleName = "Xtr";

  XtrModule(std::shared_ptr<facebook::react::CallInvoker> jsInvoker, XtrModuleOptions options);

  /** install(): true if global.__xtr ends up installed (or already was); false if the app uses JavaScript. */
  bool install(facebook::jsi::Runtime &rt);

  /** files(): the files object of xtr_files_jsi.h, or null. Not affected by the kill switch (it is not Rust code). */
  facebook::jsi::Value files(facebook::jsi::Runtime &rt);

 private:
  XtrModuleOptions options_;
};

} // namespace xtr
