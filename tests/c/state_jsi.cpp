// State across calls (docs/language.md#exported-classes-state-across-calls) through the real bridge: like tests/c/intl_jsi.cpp (the registry of a generated
// Rust crate, installed with cpp/xtr_jsi.cpp in Hermes, and a test JS thread), plus gc() (a full collection)
// and liveHandles() (the native instances of exported classes still alive in Rust, xtr_handles_live). With several
// scripts, each one runs in a new runtime and the previous one is destroyed first (like a reload in development).
#include <hermes/hermes.h>
#include <jsi/instrumentation.h>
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

extern "C" size_t xtr_handles_live(void);
extern "C" size_t xtr_nodes_live(void);

using namespace facebook;

namespace {
std::mutex m;
std::condition_variable cv;
std::deque<std::function<void(jsi::Runtime &)>> queue;
bool finished = false;
}  // namespace

int run(const char *filePath) {
  finished = false;
  std::ifstream f(filePath);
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
  rt->global().setProperty(
      *rt, "gc",
      jsi::Function::createFromHostFunction(*rt, jsi::PropNameID::forAscii(*rt, "gc"), 0,
                                            [](jsi::Runtime &r, const jsi::Value &, const jsi::Value *, size_t) -> jsi::Value {
                                              r.instrumentation().collectGarbage("xtr-test");
                                              return jsi::Value::undefined();
                                            }));
  rt->global().setProperty(
      *rt, "liveHandles",
      jsi::Function::createFromHostFunction(*rt, jsi::PropNameID::forAscii(*rt, "liveHandles"), 0,
                                            [](jsi::Runtime &, const jsi::Value &, const jsi::Value *, size_t) -> jsi::Value {
                                              return jsi::Value(static_cast<double>(xtr_handles_live()));
                                            }));
  rt->global().setProperty(
      *rt, "liveNodes",
      jsi::Function::createFromHostFunction(*rt, jsi::PropNameID::forAscii(*rt, "liveNodes"), 0,
                                            [](jsi::Runtime &, const jsi::Value &, const jsi::Value *, size_t) -> jsi::Value {
                                              return jsi::Value(static_cast<double>(xtr_nodes_live()));
                                            }));
  // heapInfo(key): a number from jsi::Instrumentation::getHeapInfo (hermes_externalBytes…); without a key, all of them.
  rt->global().setProperty(
      *rt, "heapInfo",
      jsi::Function::createFromHostFunction(*rt, jsi::PropNameID::forAscii(*rt, "heapInfo"), 1,
                                            [](jsi::Runtime &r, const jsi::Value &, const jsi::Value *a, size_t n) -> jsi::Value {
                                              auto info = r.instrumentation().getHeapInfo(false);
                                              if (n == 0) {
                                                std::string s;
                                                for (auto &[k, v] : info) s += k + "=" + std::to_string(v) + " ";
                                                return jsi::String::createFromUtf8(r, s);
                                              }
                                              auto it = info.find(a[0].toString(r).utf8(r));
                                              return it == info.end() ? jsi::Value::undefined() : jsi::Value(static_cast<double>(it->second));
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
    rt->evaluateJavaScript(std::make_shared<jsi::StringBuffer>(ss.str()), filePath);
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

int main(int argc, char **argv) {
  if (argc < 2) return 2;
  for (int i = 1; i < argc; i++) {
    if (i > 1) std::cout << "=== runtime " << i << "\n";
    // Each script's runtime is destroyed on return (with its objects: Hermes runs their destructors).
    if (const int r = run(argv[i]); r != 0) return r;
  }
  return 0;
}
