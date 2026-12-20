// See XtrModule.h.
#include "XtrModule.h"

#include <jsi/jsi.h>

#include <functional>
#include <memory>
#include <utility>

#include <ReactCommon/CallInvoker.h>

#include "xtr_abi.h"
#include "xtr_files_jsi.h"
#include "xtr_jsi.h"

namespace jsi = facebook::jsi;

namespace xtr {

namespace {

jsi::Value installHost(jsi::Runtime &rt, facebook::react::TurboModule &module, const jsi::Value * /*args*/, size_t /*count*/) {
  return jsi::Value(static_cast<XtrModule &>(module).install(rt));
}

jsi::Value filesHost(jsi::Runtime &rt, facebook::react::TurboModule &module, const jsi::Value * /*args*/, size_t /*count*/) {
  return static_cast<XtrModule &>(module).files(rt);
}

} // namespace

XtrModule::XtrModule(std::shared_ptr<facebook::react::CallInvoker> jsInvoker, XtrModuleOptions options)
    : TurboModule(kModuleName, std::move(jsInvoker)), options_(std::move(options)) {
  methodMap_["install"] = MethodMetadata{0, installHost};
  methodMap_["files"] = MethodMetadata{0, filesHost};
}

jsi::Value XtrModule::files(jsi::Runtime &rt) { return xtr::files::object(rt); }

bool XtrModule::install(jsi::Runtime &rt) {
  auto log = [this](const std::string &m) {
    if (options_.log) options_.log("[xtr] " + m);
  };
  // Once per runtime: the first .xtr.ts to be evaluated installs it; the rest find it already done.
  jsi::Value previous = rt.global().getProperty(rt, "__xtr");
  if (previous.isObject()) return true;
  if (options_.disabled && options_.disabled()) {
    log("kill switch on: global.__xtr is not installed; using JavaScript");
    return false;
  }
  const XtrRegistry *registry = xtr_registry();
  if (registry == nullptr) {
    log("this build has no native code (XTR_BUILD=never, or a Debug build without XTR_BUILD=always): using JavaScript");
    return false;
  }
  // Async functions return to the JS thread through the TurboModule's CallInvoker (jsInvoker_, this runtime's): if
  // the runtime is destroyed, React Native drops whatever was still scheduled without calling it (see xtr_async.h).
  std::shared_ptr<facebook::react::CallInvoker> invoker = jsInvoker_;
  XtrJsThread jsThread;
  if (invoker) {
    jsThread = [invoker](std::function<void(jsi::Runtime &)> &&fn) { invoker->invokeAsync(std::move(fn)); };
  }
  if (!xtr_install(rt, registry, std::move(jsThread))) {
    log("native code built for another XTR ABI (" + std::to_string(registry->abi_version) + ", expected " + std::to_string(XTR_ABI_VERSION) +
        "): using JavaScript; rebuild the app");
    return false;
  }
  // The native save of stores writes through the same files queue as JavaScript (cpp/xtr_files.h).
  if (registry->set_files != nullptr) registry->set_files(&xtr_files_write);
  log("global.__xtr installed (" + std::to_string(registry->count) + (registry->count == 1 ? " function)" : " functions)"));
  return true;
}

} // namespace xtr
