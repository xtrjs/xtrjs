// Intl through the real bridge: installs the registry of a generated Rust crate (xtr_registry) with
// cpp/xtr_jsi.cpp in Hermes (the macOS hermesvm.framework, see tests/hermes.ts), with a test JS thread (a queue
// that this thread drains) for the async functions, and runs a script that calls global.__xtr. The script ends
// by calling done(); until then, the functions the bridge schedules on the JS thread and the microtasks are run.
#include <hermes/hermes.h>
#include <jsi/jsi.h>

#include <chrono>
#include <condition_variable>
#include <deque>
#include <fstream>
#include <functional>
#include <iostream>
#include <mutex>
#include <sstream>

#include "xtr_jsi.h"

using namespace facebook;

namespace {
std::mutex m;
std::condition_variable cv;
std::deque<std::function<void(jsi::Runtime &)>> queue;
bool finished = false;
}  // namespace

int main(int argc, char **argv) {
  if (argc < 2) return 2;
  std::ifstream f(argv[1]);
  std::stringstream ss;
  ss << f.rdbuf();
  auto rt = facebook::hermes::makeHermesRuntime(::hermes::vm::RuntimeConfig::Builder().withMicrotaskQueue(true).build());
  rt->global().setProperty(
      *rt, "print",
      jsi::Function::createFromHostFunction(
          *rt, jsi::PropNameID::forAscii(*rt, "print"), 1,
          [](jsi::Runtime &r, const jsi::Value &, const jsi::Value *a, size_t n) -> jsi::Value {
            for (size_t i = 0; i < n; i++) std::cout << (i ? " " : "") << a[i].toString(r).utf8(r);
            std::cout << "\n";
            return jsi::Value::undefined();
          }));
  rt->global().setProperty(
      *rt, "done",
      jsi::Function::createFromHostFunction(*rt, jsi::PropNameID::forAscii(*rt, "done"), 0,
                                            [](jsi::Runtime &, const jsi::Value &, const jsi::Value *, size_t) -> jsi::Value {
                                              finished = true;
                                              return jsi::Value::undefined();
                                            }));
  rt->global().setProperty(
      *rt, "now",
      jsi::Function::createFromHostFunction(*rt, jsi::PropNameID::forAscii(*rt, "now"), 0,
                                            [](jsi::Runtime &, const jsi::Value &, const jsi::Value *, size_t) -> jsi::Value {
                                              using namespace std::chrono;
                                              return jsi::Value(duration<double, std::micro>(steady_clock::now().time_since_epoch()).count());
                                            }));
  XtrJsThread thread = [](std::function<void(jsi::Runtime &)> &&fn) {
    {
      std::lock_guard<std::mutex> l(m);
      queue.push_back(std::move(fn));
    }
    cv.notify_all();
  };
  if (!xtr_install(*rt, xtr_registry(), thread)) {
    std::cout << "install failed\n";
    return 1;
  }
  try {
    rt->evaluateJavaScript(std::make_shared<jsi::StringBuffer>(ss.str()), argv[1]);
    rt->drainMicrotasks();
    const auto limit = std::chrono::steady_clock::now() + std::chrono::seconds(60);
    while (!finished) {
      std::function<void(jsi::Runtime &)> fn;
      {
        std::unique_lock<std::mutex> l(m);
        if (!cv.wait_until(l, limit, [] { return !queue.empty(); })) {
          std::cout << "timeout\n";
          return 1;
        }
        fn = std::move(queue.front());
        queue.pop_front();
      }
      fn(*rt);
      rt->drainMicrotasks();
    }
  } catch (jsi::JSIException &e) {
    std::cout << "JSError: " << e.what() << "\n";
    return 1;
  }
  return 0;
}
