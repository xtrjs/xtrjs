// The host runner of benchmarks/boundary/bench.ts: tests/c/dates_jsi.cpp (the generated registry installed with the real
// bridge, cpp/xtr_jsi.cpp, in the macOS Hermes of React Native's cache) plus `performance.now()` (a steady clock, in ms),
// which the standalone Hermes lacks. With a JS-thread queue for async exports: if the script sets globalThis.__wait,
// the queue and the microtasks are drained until it sets globalThis.__done (or 120 s pass without work).
#include <hermes/hermes.h>
#include <jsi/jsi.h>

#include <chrono>
#include <condition_variable>
#include <cstdlib>
#include <deque>
#include <fstream>
#include <iostream>
#include <mutex>
#include <sstream>

#include "xtr_jsi.h"

using namespace facebook;

int main(int argc, char **argv) {
  if (argc < 2) return 2;
  std::ifstream f(argv[1]);
  std::stringstream ss;
  ss << f.rdbuf();
  // With the microtask queue, as in React Native (without it, Hermes's Promises use setImmediate).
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
  auto performance = jsi::Object(*rt);
  performance.setProperty(
      *rt, "now",
      jsi::Function::createFromHostFunction(
          *rt, jsi::PropNameID::forAscii(*rt, "now"), 0,
          [](jsi::Runtime &, const jsi::Value &, const jsi::Value *, size_t) -> jsi::Value {
            static const auto t0 = std::chrono::steady_clock::now();
            return jsi::Value(std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - t0).count());
          }));
  rt->global().setProperty(*rt, "performance", performance);
  static std::mutex mu;
  static std::condition_variable cv;
  static std::deque<std::function<void(jsi::Runtime &)>> queue;
  XtrJsThread thread = [](std::function<void(jsi::Runtime &)> &&f) {
    {
      std::lock_guard<std::mutex> l(mu);
      queue.push_back(std::move(f));
    }
    cv.notify_one();
  };
  if (!xtr_install(*rt, xtr_registry(), thread)) {
    std::cout << "install failed\n";
    return 1;
  }
  try {
    rt->evaluateJavaScript(std::make_shared<jsi::StringBuffer>(ss.str()), argv[1]);
    rt->drainMicrotasks();
    if (!rt->global().getProperty(*rt, "__wait").isUndefined()) {
      while (rt->global().getProperty(*rt, "__done").isUndefined()) {
        std::unique_lock<std::mutex> l(mu);
        if (!cv.wait_for(l, std::chrono::seconds(120), [] { return !queue.empty(); })) {
          std::cout << "timeout\n";
          std::cout.flush();
          std::_Exit(1);
        }
        auto f = std::move(queue.front());
        queue.pop_front();
        l.unlock();
        f(*rt);
        rt->drainMicrotasks();
      }
    }
  } catch (jsi::JSIException &e) {
    std::cout << "JSError: " << e.what() << "\n";
    std::cout.flush();
    std::_Exit(1);
  }
  // Without destroying the runtime or the async functions' thread pool (tests/async.test.ts covers that).
  std::cout.flush();
  std::_Exit(0);
}
