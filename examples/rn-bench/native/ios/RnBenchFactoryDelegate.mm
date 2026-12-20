#import "RnBenchFactoryDelegate.h"

#import <ReactCommon/RCTHost.h>
#include <jsi/jsi.h>

#include <mach/mach.h>

#include <cmath>
#include <cstdio>
#include <string>

using namespace facebook;

@implementation RnBenchFactoryDelegate

// RCTHostDelegate: on the JS thread, with the runtime created and before the bundle (also after a reload).
// The Xtr pod installs global.__xtr right before this call.
- (void)host:(RCTHost *)host didInitializeRuntime:(facebook::jsi::Runtime &)runtime
{
  // global.__xtrOut(line): writes a line to stdout without going through os_log (which on a real iPhone
  // truncates long messages and in Release leaves them at info level). With
  // `devicectl device process launch --console` the standard output reaches the Mac in full.
  auto out = jsi::Function::createFromHostFunction(
      runtime, jsi::PropNameID::forAscii(runtime, "__xtrOut"), 1,
      [](jsi::Runtime &rt, const jsi::Value &, const jsi::Value *args, size_t count) -> jsi::Value {
        if (count < 1 || !args[0].isString()) throw jsi::JSError(rt, "__xtrOut: expected a string");
        std::string s = args[0].getString(rt).utf8(rt);
        std::fwrite(s.data(), 1, s.size(), stdout);
        std::fputc('\n', stdout);
        std::fflush(stdout);
        return jsi::Value::undefined();
      });
  runtime.global().setProperty(runtime, "__xtrOut", std::move(out));

  // global.__benchMemory(): the memory of the app process in bytes, phys_footprint (what Xcode's memory gauge and the
  // system's memory limit count), for the persistence benchmark (store/persist.ts). NaN if task_info fails.
  auto memory = jsi::Function::createFromHostFunction(
      runtime, jsi::PropNameID::forAscii(runtime, "__benchMemory"), 0,
      [](jsi::Runtime &, const jsi::Value &, const jsi::Value *, size_t) -> jsi::Value {
        task_vm_info_data_t info;
        mach_msg_type_number_t count = TASK_VM_INFO_COUNT;
        if (task_info(mach_task_self(), TASK_VM_INFO, reinterpret_cast<task_info_t>(&info), &count) != KERN_SUCCESS) {
          return jsi::Value(std::nan(""));
        }
        return jsi::Value(static_cast<double>(info.phys_footprint));
      });
  runtime.global().setProperty(runtime, "__benchMemory", std::move(memory));

  // global.__benchMemoryPeak(): the highest phys_footprint of the process so far, in bytes (the kernel's ledger, since
  // the process started), for the peak while a store loads (store/persist.ts). NaN if task_info fails.
  auto peak = jsi::Function::createFromHostFunction(
      runtime, jsi::PropNameID::forAscii(runtime, "__benchMemoryPeak"), 0,
      [](jsi::Runtime &, const jsi::Value &, const jsi::Value *, size_t) -> jsi::Value {
        task_vm_info_data_t info;
        mach_msg_type_number_t count = TASK_VM_INFO_COUNT;
        if (task_info(mach_task_self(), TASK_VM_INFO, reinterpret_cast<task_info_t>(&info), &count) != KERN_SUCCESS) {
          return jsi::Value(std::nan(""));
        }
        return jsi::Value(static_cast<double>(info.ledger_phys_footprint_peak));
      });
  runtime.global().setProperty(runtime, "__benchMemoryPeak", std::move(peak));
}

@end
