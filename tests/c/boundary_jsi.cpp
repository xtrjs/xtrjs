// Boundary copies (tests/boundary.test.ts, benchmarks/boundary-copies/bench.ts) through the real bridge: like
// tests/c/state_jsi.cpp (the registry of a generated Rust crate, installed with cpp/xtr_jsi.cpp in Hermes, and a test
// JS thread), plus peakRss() (the peak resident memory of the process, getrusage), mallocBytes() (the bytes malloc has
// in use now), with -DXTR_READS, stringsRead() (the JS strings whose contents native code read,
// xtr_strings_read) and, with -DXTR_TEST_HOOKS, rowsHeld() (the JS values the bridge's row caches hold, xtr_rows_held).
// With -DXTR_FILES (and cpp/xtr_files.cpp, cpp/xtr_files_jsi.cpp, -DXTR_FILES_TEST_HOOKS): the files of persisted stores
// in the folder $XTR_FILES_DIR, given to the crate (set_files) as XtrModule.cpp does; globalThis.files, their JS object;
// and hold()/release(), which stop the files worker before it opens the next file until release() (the test of an
// action between a save and the end of its write). For tests/store-persist-diff.test.ts: say() prints and flushes at
// once (the lines survive a SIGKILL); killAt(step, nth, power) kills the process at the nth next time the worker passes
// a step of xtr_files.cpp (XTR_STEP), slowAt(step, ms) makes the worker sleep at that step, die(power) kills it now and
// dieIn(us, power) after `us` microseconds from another thread. With `power`, the file watch(name) is first left as a power
// cut would leave it: the newest write renamed into place without its bytes synced before ("synced-file") is empty, and
// one whose folder was not synced after the rename ("synced-folder") is the file it replaced. This is how the test sees
// a missing sync, which a SIGKILL alone never shows (the system still has the page cache).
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

#include <malloc/malloc.h>
#include <sys/resource.h>

#include "xtr_jsi.h"

#ifdef XTR_READS
extern "C" size_t xtr_strings_read(void);
#endif
#ifdef XTR_TEST_HOOKS
extern "C" long xtr_rows_held(void);
#endif
#ifdef XTR_FILES
#include <csignal>
#include <cstdlib>
#include <cstring>
#include <optional>
#include <thread>

#include <fcntl.h>
#include <unistd.h>

#include "xtr_files.h"
#include "xtr_files_jsi.h"
#endif

using namespace facebook;

namespace {
std::mutex m;
std::condition_variable cv;
std::deque<std::function<void(jsi::Runtime &)>> queue;
bool finished = false;
#ifdef XTR_FILES
std::mutex gate;
std::condition_variable opened;
bool held = false;

// ---- kills, slow steps and power cuts (all under `cut`) ----
std::mutex cut;
std::string folder;          // $XTR_FILES_DIR
std::string watched;         // the file a power cut acts on
std::string killStep;        // killAt: the step, how many more times, and whether as a power cut
int killLeft = 0;
bool killPower = false;
std::string slowStep;        // slowAt
int slowMs = 0;
// A write of the watched file: the file it replaces (nullopt: none), and what the worker did so far.
struct Write {
  std::optional<std::string> before;
  bool synced = false, renamed = false, folderSynced = false;
};
std::optional<Write> writing;  // from "open" to "done" (or to the next "open", after a failed write)
std::optional<Write> placed;   // the newest write renamed into place

std::optional<std::string> slurp(const std::string &path) {
  std::ifstream in(path, std::ios::binary);
  if (!in) return std::nullopt;
  std::stringstream s;
  s << in.rdbuf();
  return s.str();
}

// What a power cut leaves of the watched file, then SIGKILL (`cut` held).
[[noreturn]] void killNow(bool power, const std::string &why) {
  std::cout << "kill " << why << (power ? " power" : "") << "\n" << std::flush;
  if (power && !watched.empty() && placed) {
    const std::string path = folder + "/" + watched;
    if (!placed->synced) {
      int fd = ::open(path.c_str(), O_WRONLY | O_TRUNC);  // renamed, but its bytes never reached the disk
      if (fd >= 0) ::close(fd);
    } else if (!placed->folderSynced) {
      if (placed->before) {  // the rename never reached the disk
        std::ofstream out(path, std::ios::binary | std::ios::trunc);
        out << *placed->before;
      } else {
        ::unlink(path.c_str());
      }
    }
  }
  ::raise(SIGKILL);
  std::abort();
}

void onStep(const char *step) {
  int sleep = 0;
  {
    std::lock_guard<std::mutex> l(cut);
    const std::string s(step);
    if (!watched.empty()) {
      if (s == "open") {
        writing = Write{slurp(folder + "/" + watched)};
      } else if (writing && s == "synced-file" && !writing->renamed) {
        writing->synced = true;
      } else if (writing && s == "renamed") {
        writing->renamed = true;
        placed = writing;
      } else if (writing && s == "synced-folder" && writing->renamed) {
        writing->folderSynced = true;
        placed = writing;
      } else if (s == "done") {
        writing.reset();
      } else if (s == "removed") {
        // erase(): the file is gone, and its removal syncs the folder before it returns; a power cut is not modelled
        // for it, and the writes before it are past.
        writing.reset();
        placed.reset();
      }
    }
    if (!killStep.empty() && s == killStep && --killLeft == 0) killNow(killPower, s);
    if (s == slowStep) sleep = slowMs;
  }
  if (sleep > 0) std::this_thread::sleep_for(std::chrono::milliseconds(sleep));
  if (std::strcmp(step, "open") != 0) return;
  std::unique_lock<std::mutex> l(gate);
  opened.wait(l, [] { return !held; });
}

jsi::Function hostFn(jsi::Runtime &rt, const char *name, unsigned n, jsi::HostFunctionType f) {
  return jsi::Function::createFromHostFunction(rt, jsi::PropNameID::forAscii(rt, name), n, std::move(f));
}
#endif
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
      *rt, "peakRss",
      jsi::Function::createFromHostFunction(*rt, jsi::PropNameID::forAscii(*rt, "peakRss"), 0,
                                            [](jsi::Runtime &, const jsi::Value &, const jsi::Value *, size_t) -> jsi::Value {
                                              struct rusage u {};
                                              getrusage(RUSAGE_SELF, &u);
                                              return jsi::Value(static_cast<double>(u.ru_maxrss));  // bytes on macOS
                                            }));
  rt->global().setProperty(
      *rt, "mallocBytes",
      jsi::Function::createFromHostFunction(*rt, jsi::PropNameID::forAscii(*rt, "mallocBytes"), 0,
                                            [](jsi::Runtime &, const jsi::Value &, const jsi::Value *, size_t) -> jsi::Value {
                                              malloc_statistics_t s{};
                                              malloc_zone_statistics(nullptr, &s);
                                              return jsi::Value(static_cast<double>(s.size_in_use));
                                            }));
  rt->global().setProperty(
      *rt, "stringsRead",
      jsi::Function::createFromHostFunction(*rt, jsi::PropNameID::forAscii(*rt, "stringsRead"), 0,
                                            [](jsi::Runtime &, const jsi::Value &, const jsi::Value *, size_t) -> jsi::Value {
#ifdef XTR_READS
                                              return jsi::Value(static_cast<double>(xtr_strings_read()));
#else
                                              return jsi::Value(-1);
#endif
                                            }));
  rt->global().setProperty(
      *rt, "rowsHeld",
      jsi::Function::createFromHostFunction(*rt, jsi::PropNameID::forAscii(*rt, "rowsHeld"), 0,
                                            [](jsi::Runtime &, const jsi::Value &, const jsi::Value *, size_t) -> jsi::Value {
#ifdef XTR_TEST_HOOKS
                                              return jsi::Value(static_cast<double>(xtr_rows_held()));
#else
                                              return jsi::Value(-1);
#endif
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
#ifdef XTR_FILES
  if (xtr_registry()->set_files != nullptr) xtr_registry()->set_files(&xtr_files_write);
  rt->global().setProperty(*rt, "files", xtr::files::object(*rt));
  rt->global().setProperty(
      *rt, "hold",
      jsi::Function::createFromHostFunction(*rt, jsi::PropNameID::forAscii(*rt, "hold"), 0,
                                            [](jsi::Runtime &, const jsi::Value &, const jsi::Value *, size_t) -> jsi::Value {
                                              std::lock_guard<std::mutex> l(gate);
                                              held = true;
                                              return jsi::Value::undefined();
                                            }));
  rt->global().setProperty(
      *rt, "release",
      jsi::Function::createFromHostFunction(*rt, jsi::PropNameID::forAscii(*rt, "release"), 0,
                                            [](jsi::Runtime &, const jsi::Value &, const jsi::Value *, size_t) -> jsi::Value {
                                              {
                                                std::lock_guard<std::mutex> l(gate);
                                                held = false;
                                              }
                                              opened.notify_all();
                                              return jsi::Value::undefined();
                                            }));
  rt->global().setProperty(*rt, "say", hostFn(*rt, "say", 1, [](jsi::Runtime &r, const jsi::Value &, const jsi::Value *a, size_t n) -> jsi::Value {
    std::string line;
    for (size_t i = 0; i < n; i++) line += (i ? " " : "") + a[i].toString(r).utf8(r);
    std::lock_guard<std::mutex> l(cut);  // a whole line, before any kill
    std::cout << line << "\n" << std::flush;
    return jsi::Value::undefined();
  }));
  rt->global().setProperty(*rt, "watch", hostFn(*rt, "watch", 1, [](jsi::Runtime &r, const jsi::Value &, const jsi::Value *a, size_t) -> jsi::Value {
    std::lock_guard<std::mutex> l(cut);
    watched = a[0].toString(r).utf8(r);
    return jsi::Value::undefined();
  }));
  rt->global().setProperty(*rt, "killAt", hostFn(*rt, "killAt", 3, [](jsi::Runtime &r, const jsi::Value &, const jsi::Value *a, size_t) -> jsi::Value {
    std::lock_guard<std::mutex> l(cut);
    killStep = a[0].toString(r).utf8(r);
    killLeft = static_cast<int>(a[1].asNumber());
    killPower = a[2].getBool();
    return jsi::Value::undefined();
  }));
  rt->global().setProperty(*rt, "slowAt", hostFn(*rt, "slowAt", 2, [](jsi::Runtime &r, const jsi::Value &, const jsi::Value *a, size_t) -> jsi::Value {
    std::lock_guard<std::mutex> l(cut);
    slowStep = a[0].toString(r).utf8(r);
    slowMs = static_cast<int>(a[1].asNumber());
    return jsi::Value::undefined();
  }));
  rt->global().setProperty(*rt, "die", hostFn(*rt, "die", 1, [](jsi::Runtime &, const jsi::Value &, const jsi::Value *a, size_t) -> jsi::Value {
    std::lock_guard<std::mutex> l(cut);
    killNow(a[0].getBool(), "now");
  }));
  rt->global().setProperty(*rt, "dieIn", hostFn(*rt, "dieIn", 2, [](jsi::Runtime &, const jsi::Value &, const jsi::Value *a, size_t) -> jsi::Value {
    const auto us = static_cast<long>(a[0].asNumber());
    const bool power = a[1].getBool();
    std::thread([us, power] {
      std::this_thread::sleep_for(std::chrono::microseconds(us));
      std::lock_guard<std::mutex> l(cut);
      killNow(power, "timer");
    }).detach();
    return jsi::Value::undefined();
  }));
#endif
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
#ifdef XTR_FILES
  if (const char *dir = std::getenv("XTR_FILES_DIR")) {
    xtr::files::configure({dir, nullptr});
    folder = dir;
  }
  xtr_files_test_step = onStep;
#endif
  for (int i = 1; i < argc; i++) {
    if (i > 1) std::cout << "=== runtime " << i << "\n";
    // Each script's runtime is destroyed on return (with its objects: Hermes runs their destructors).
    if (const int r = run(argv[i]); r != 0) return r;
  }
#ifdef XTR_FILES
  cut.lock();  // a kill already under way (dieIn) ends the process before it exits; later ones never start. Held to the end.
#endif
  return 0;
}
