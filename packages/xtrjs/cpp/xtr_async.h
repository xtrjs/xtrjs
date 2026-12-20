// XTR async functions off the JS thread: the thread scheduling, without JSI. Used by the installer
// (xtr_jsi.cpp, with Rt = jsi::Runtime) and tested on the host by tests/c/async_test.cpp (with a fake JS thread), so
// it includes nothing from React Native or JSI.
//
// Model (docs/language.md, "Async functions"):
//   - A call to an async function of the registry (XTR_FN_ASYNC) reads and COPIES its arguments on the JS thread
//     (XtrTask), and runs entirely on a pool thread (XtrPool): f->call is the usual Rust function;
//     `await` of another XTR async function is a plain call inside it, without returning to the JS thread.
//   - The result (or the error) returns to the JS thread through `schedule` (in the app, CallInvoker::invokeAsync),
//     where the installer turns it into JS values and resolves the Promise.
//   - console in async code: the worker thread copies the arguments, schedules the console call on the JS
//     thread and WAITS for its result (the console may throw, and that is an error XTR code can catch, as in
//     JS). A task's calls go out in order; those of different tasks interleave as their executions do.
//   - Runtime teardown (reload): `schedule` drops the functions without calling them (RN does this when destroying its
//     RuntimeScheduler). A task that finishes afterwards does not touch JS: its result is freed with it. A task
//     waiting on the console wakes up (the dropped function signals when destroyed, and State::alive also becomes false)
//     and carries on as if the console had done nothing. A running task is not interrupted: it finishes on its thread.
#pragma once

#include <algorithm>
#include <atomic>
#include <chrono>
#include <condition_variable>
#include <cstdint>
#include <cstring>
#include <deque>
#include <functional>
#include <memory>
#include <mutex>
#include <string>
#include <thread>
#include <utility>
#include <vector>

#include "xtr_abi.h"

namespace xtr {

// ---------------------------------------------------------------- thread pool

/**
 * Worker threads for async functions: a fixed number (XtrPool::defaultSize: between 2 and 4, one fewer than
 * the cores), one FIFO queue. One per call (std::thread) does not work: creating a thread costs tens of µs and a burst of
 * calls would create hundreds. Tasks start in the order they were called; with more than one thread they may finish in
 * a different order (like any work off the JS thread, e.g. fetch).
 */
class XtrPool {
 public:
  explicit XtrPool(unsigned n) {
    n = std::max(1u, n);
    threads_.reserve(n);
    for (unsigned i = 0; i < n; i++) threads_.emplace_back([this] { forLoop(); });
  }
  ~XtrPool() {
    {
      std::lock_guard<std::mutex> l(m_);
      stop_ = true;
    }
    cv_.notify_all();
    for (auto &h : threads_) h.join();
  }
  XtrPool(const XtrPool &) = delete;
  XtrPool &operator=(const XtrPool &) = delete;

  static unsigned defaultSize() {
    const unsigned hw = std::thread::hardware_concurrency();
    return std::clamp(hw > 1 ? hw - 1 : 2u, 2u, 4u);
  }

  /** The process-wide pool: created on the first async call and never destroyed (its threads wait on the queue). */
  static XtrPool &global() {
    static XtrPool *p = new XtrPool(defaultSize());
    return *p;
  }

  unsigned size() const { return static_cast<unsigned>(threads_.size()); }

  void post(std::function<void()> f) {
    {
      std::lock_guard<std::mutex> l(m_);
      queue_.push_back(std::move(f));
    }
    cv_.notify_one();
  }

  /**
   * XtrExecutor.run_all: job(data, i) for i in [0, n), in parallel. The calling thread also runs calls (it takes
   * indices like the others), so it never waits for a call nobody has started: a Promise.all nested in another, or
   * with every thread busy, does not deadlock; in the worst case it runs entirely on the calling thread.
   */
  void runAll(uint32_t n, void (*job)(void *, uint32_t), void *data) {
    if (n == 0) return;
    struct All {
      std::atomic<uint32_t> next{0};
      std::atomic<uint32_t> facts{0};
      uint32_t n;
      void (*job)(void *, uint32_t);
      void *data;
      std::mutex m;
      std::condition_variable cv;
    };
    auto t = std::make_shared<All>();
    t->n = n;
    t->job = job;
    t->data = data;
    // A helper that starts late (all indices already taken) exits without touching data.
    auto work = [t] {
      for (;;) {
        const uint32_t i = t->next.fetch_add(1);
        if (i >= t->n) return;
        t->job(t->data, i);
        if (t->facts.fetch_add(1) + 1 == t->n) {
          std::lock_guard<std::mutex> l(t->m);
          t->cv.notify_all();
        }
      }
    };
    const uint32_t helpers = std::min<uint32_t>(n - 1, size());
    for (uint32_t k = 0; k < helpers; k++) post(work);
    work();
    std::unique_lock<std::mutex> l(t->m);
    t->cv.wait(l, [&] { return t->facts.load() == t->n; });
  }

  /** This pool's XtrExecutor, for XtrRegistry.set_executor (lives as long as the pool). */
  const XtrExecutor *executor() {
    runner_.ctx = this;
    runner_.run_all = [](void *ctx, uint32_t n, void (*job)(void *, uint32_t), void *data) { static_cast<XtrPool *>(ctx)->runAll(n, job, data); };
    return &runner_;
  }

 private:
  void forLoop() {
    for (;;) {
      std::function<void()> f;
      {
        std::unique_lock<std::mutex> l(m_);
        cv_.wait(l, [this] { return stop_ || !queue_.empty(); });
        if (queue_.empty()) return;  // stop_ and nothing pending
        f = std::move(queue_.front());
        queue_.pop_front();
      }
      f();
    }
  }

  std::vector<std::thread> threads_;
  std::deque<std::function<void()>> queue_;
  std::mutex m_;
  std::condition_variable cv_;
  bool stop_ = false;
  XtrExecutor runner_{};
};

// ---------------------------------------------------------------- one call

/** Bytes per element of an ABI typed array (0 if the type is not an array). */
inline size_t xtrElementBytes(uint8_t type) {
  uint8_t t = type;
  if (t == XTR_F64_ARRAY_MUT) t = XTR_F64_ARRAY;
  if (t == XTR_I32_ARRAY_MUT) t = XTR_I32_ARRAY;
  if (t >= XTR_F32_ARRAY + XTR_ARRAY_MUT && t <= XTR_U32_ARRAY + XTR_ARRAY_MUT) t = static_cast<uint8_t>(t - XTR_ARRAY_MUT);
  switch (t) {
    case XTR_F64_ARRAY: return 8;
    case XTR_I32_ARRAY: case XTR_F32_ARRAY: case XTR_U32_ARRAY: return 4;
    case XTR_I16_ARRAY: case XTR_U16_ARRAY: return 2;
    case XTR_I8_ARRAY: case XTR_U8_ARRAY: case XTR_U8_CLAMPED_ARRAY: return 1;
    default: return 0;
  }
}

/**
 * The memory for what is copied from a call's arguments: the XtrValue trees of nested values
 * (records, Array, Map, Set), the copies of the typed arrays inside them and the code units of strings. It does
 * not move while the call lasts (a deque does not move its elements when it grows).
 */
struct XtrMemory {
  std::vector<std::unique_ptr<XtrValue[]>> blocks;
  std::vector<std::unique_ptr<uint64_t[]>> bytes;
  std::deque<std::u16string> texts;

  XtrValue *block(size_t n) {
    blocks.emplace_back(new XtrValue[n == 0 ? 1 : n]());
    return blocks.back().get();
  }
};

/**
 * A call to an async function: the arguments already read and copied on the JS thread (arrays in `copies`: JS
 * keeps running and could write to or detach them; strings and nested values in `mem`), the result and the
 * error. What Rust returned (an array or a string, an error's messages, the output arena of nested
 * values, which the worker thread takes with take_output when the call returns) is freed in the destructor, except the
 * array or string the installer already handed to JS.
 */
struct XtrTask {
  XtrTask(const XtrRegistry *r, const XtrFunction *fn) : reg(r), f(fn) {}
  ~XtrTask() {
    if (output != nullptr) reg->free_output(output);
    if (err.code == XTR_OK) {
      const bool ownField = xtrElementBytes(f->ret) != 0 || f->ret == XTR_STRING16;
      if (!delivered && ownField && out.array.ptr != nullptr) reg->free_array(f->ret, out.array);
    } else {
      if (err.message != nullptr) reg->free_error(err.message);
      if (err.stack != nullptr) reg->free_error(err.stack);
      if (err.message16 != nullptr) reg->free_array(XTR_STRING16, {err.message16, err.message16_len});
    }
  }
  XtrTask(const XtrTask &) = delete;
  XtrTask &operator=(const XtrTask &) = delete;

  /** Copies a caller array (JS memory) and sets it as argument k. */
  void copyArray(uint32_t k, const void *ptr, size_t len, size_t bytesElem) {
    std::unique_ptr<uint8_t[]> b;
    if (len > 0) {
      // new[] aligns to alignof(std::max_align_t) (≥ 8): fine for any element type.
      b.reset(new uint8_t[len * bytesElem]);
      std::memcpy(b.get(), ptr, len * bytesElem);
    }
    in[k].array = {b.get(), len};
    copies.push_back(std::move(b));
  }

  const XtrRegistry *reg;
  const XtrFunction *f;
  uint64_t id = 0;
  std::vector<XtrValue> in;
  std::vector<std::unique_ptr<uint8_t[]>> copies;
  /** Strings and nested values of the arguments; also the room for the fields of a returned record. */
  XtrMemory mem;
  XtrValue out{};
  XtrAbiError err{XTR_OK, nullptr, nullptr, 0, nullptr};
  /** Rust's output arena (XtrRegistry.take_output, taken on the worker thread), or NULL. */
  void *output = nullptr;
  /** The returned array or string now belongs to JS (the array is freed by its ArrayBuffer; the string was copied and freed). */
  bool delivered = false;
};

/** A console argument copied on the worker thread (Rust's memory is only valid during the call). */
struct XtrConsoleArg {
  XtrLogArg arg{};
  std::vector<uint8_t> bytes;
  std::vector<XtrValue> fields;
  /** The code units of a record's text fields (XTR_STRING16), in field order. */
  std::vector<std::u16string> texts;

  explicit XtrConsoleArg(const XtrLogArg &a) : arg(a) {
    const size_t e = a.type == XTR_STRING ? 1 : a.type == XTR_STRING16 ? 2 : xtrElementBytes(a.type);
    if (e != 0 && a.value.array.len > 0) {
      const auto *p = static_cast<const uint8_t *>(a.value.array.ptr);
      bytes.assign(p, p + a.value.array.len * e);
    }
    if ((a.type == XTR_RECORD || a.type == XTR_ROW) && a.record != nullptr) {
      fields.assign(a.value.record, a.value.record + a.record->count);
      for (uint32_t i = 0; i < a.record->count; i++) {
        if (a.record->field_types[i] != XTR_STRING16) continue;
        const auto *u = static_cast<const char16_t *>(fields[i].array.ptr);
        texts.emplace_back(u, u + fields[i].array.len);
      }
    }
    repoint();
  }
  XtrConsoleArg(const XtrConsoleArg &o) : arg(o.arg), bytes(o.bytes), fields(o.fields), texts(o.texts) { repoint(); }
  XtrConsoleArg(XtrConsoleArg &&o) noexcept : arg(o.arg), bytes(std::move(o.bytes)), fields(std::move(o.fields)), texts(std::move(o.texts)) { repoint(); }
  XtrConsoleArg &operator=(const XtrConsoleArg &) = delete;

 private:
  void repoint() {
    if (!bytes.empty()) arg.value.array.ptr = bytes.data();
    if ((arg.type == XTR_RECORD || arg.type == XTR_ROW) && !fields.empty()) {
      arg.value.record = fields.data();
      size_t k = 0;
      for (uint32_t i = 0; i < arg.record->count; i++) {
        if (arg.record->field_types[i] != XTR_STRING16) continue;
        fields[i].array.ptr = texts[k].empty() ? nullptr : const_cast<char16_t *>(texts[k].data());
        k++;
      }
    }
  }
};

/**
 * A runtime's async functions. `Rt` is the JS runtime (jsi::Runtime in the app; a test type on the host).
 */
template <class Rt>
struct XtrAsync {
  using InJs = std::function<void(Rt &)>;

  struct State {
    /** Runs the function on the JS thread later, or drops it without calling it if the runtime no longer exists. */
    std::function<void(InJs &&)> schedule;
    /** console.<method>(…) on the JS thread for the task; 0 or XTR_HOST_THROW(n, cls) (see XtrHost). */
    std::function<int32_t(Rt &, const XtrTask &, uint8_t, const std::vector<XtrConsoleArg> &)> consoleLog;
    /** An Intl operation (XtrHost.intl) on the JS thread: the code, and the result's text or number. */
    std::function<int32_t(Rt &, uint8_t, const std::vector<XtrConsoleArg> &, double *, std::u16string *)> intl;
    /** toUpperCase/toLowerCase/normalize (XtrHost.string_op) on the JS thread: 0 and the text, 1 if it is not a string. */
    std::function<int32_t(Rt &, uint8_t, const std::u16string &, int32_t, std::u16string *)> jsString;
    /** The same operation through the platform function Hermes calls (Android: JNI), from any thread: 0 if
     *  it did it. NULL if there is none (then it goes to the JS thread). */
    int32_t (*platformString)(uint8_t, const uint16_t *, size_t, int32_t, void *, XtrSink) = nullptr;
    /** false once the runtime is destroyed: nothing more goes to the JS thread. */
    std::atomic<bool> alive{true};
    std::atomic<uint64_t> next{1};
  };

  /** A task's console host while it runs on a worker thread. */
  struct HostTask {
    XtrHost host;
    std::shared_ptr<State> state;
    std::shared_ptr<XtrTask> task;
  };

  /** The wait for a console call. Released (with code 0) if the scheduled function is dropped without being called. */
  struct Waiter {
    std::mutex m;
    std::condition_variable cv;
    bool finished = false;
    int32_t code = 0;
    void settle(int32_t c) {
      {
        std::lock_guard<std::mutex> l(m);
        if (finished) return;
        finished = true;
        code = c;
      }
      cv.notify_all();
    }
  };
  struct Warning {
    std::shared_ptr<Waiter> e;
    ~Warning() {
      if (e) e->settle(0);
    }
  };

  static int32_t consoleInTask(void *ctx, uint8_t method, const XtrLogArg *args, uint32_t count) {
    auto *h = static_cast<HostTask *>(ctx);
    if (!h->state->alive.load()) return 0;
    std::vector<XtrConsoleArg> copy;
    copy.reserve(count);
    for (uint32_t i = 0; i < count; i++) copy.emplace_back(args[i]);
    auto wait = std::make_shared<Waiter>();
    auto warning = std::make_shared<Warning>();
    warning->e = wait;
    std::shared_ptr<State> state = h->state;
    std::shared_ptr<XtrTask> task = h->task;
    state->schedule([state, task, method, copy = std::move(copy), wait, warning](Rt &rt) {
      int32_t code = 0;
      try {
        code = state->consoleLog(rt, *task, method, copy);
      } catch (...) {
      }
      wait->settle(code);
    });
    warning.reset();  // from here on, only the scheduled function holds it
    std::unique_lock<std::mutex> l(wait->m);
    while (!wait->finished) {
      if (!state->alive.load()) return 0;
      wait->cv.wait_for(l, std::chrono::milliseconds(50));
    }
    return wait->code;
  }

  /** The result of an Intl operation done on the JS thread for a worker thread. */
  struct IntlWaiter {
    std::mutex m;
    std::condition_variable cv;
    bool finished = false;
    int32_t code = XTR_OTHER_VALUE;
    double num = 0;
    std::u16string text;
    void settle() {
      {
        std::lock_guard<std::mutex> l(m);
        finished = true;
      }
      cv.notify_all();
    }
  };
  struct IntlWarning {
    std::shared_ptr<IntlWaiter> e;
    ~IntlWarning() {
      if (e) e->settle();
    }
  };

  /**
   * A task's XtrHost.intl: like console, the operation runs on the JS thread and the worker thread waits for
   * its result (the JS thread never waits on a worker: no deadlock). If the runtime no longer exists, or the
   * scheduled function is dropped without being called, XTR_OTHER_VALUE (native code panics; the task's result
   * no longer goes anywhere).
   */
  static int32_t intlInTask(void *ctx, uint8_t op, const XtrLogArg *args, uint32_t count, double *num, void *sink, XtrSink sinkFn) {
    auto *h = static_cast<HostTask *>(ctx);
    if (!h->state->alive.load() || !h->state->intl) return XTR_OTHER_VALUE;
    std::vector<XtrConsoleArg> copy;
    copy.reserve(count);
    for (uint32_t i = 0; i < count; i++) copy.emplace_back(args[i]);
    auto wait = std::make_shared<IntlWaiter>();
    auto warning = std::make_shared<IntlWarning>();
    warning->e = wait;
    std::shared_ptr<State> state = h->state;
    state->schedule([state, op, copy = std::move(copy), wait, warning](Rt &rt) {
      int32_t code = XTR_OTHER_VALUE;
      double n = 0;
      std::u16string t;
      try {
        code = state->intl(rt, op, copy, &n, &t);
      } catch (...) {
      }
      {
        std::lock_guard<std::mutex> l(wait->m);
        wait->code = code;
        wait->num = n;
        wait->text = std::move(t);
      }
      wait->settle();
    });
    warning.reset();
    std::unique_lock<std::mutex> l(wait->m);
    while (!wait->finished) {
      if (!state->alive.load()) return XTR_OTHER_VALUE;
      wait->cv.wait_for(l, std::chrono::milliseconds(50));
    }
    if (wait->code == 0 || (wait->code >= XTR_ERROR && wait->code <= XTR_URI_ERROR)) {
      *num = wait->num;
      if (!wait->text.empty()) sinkFn(sink, false, wait->text.data(), wait->text.size());
    }
    return wait->code;
  }

  /**
   * A task's XtrHost.string_op: toUpperCase/toLowerCase/normalize of non-ASCII text when native code does not have
   * the platform function (on Apple it does: CoreFoundation, so it never gets here). First the one Hermes calls,
   * from this same thread (Android: JNI); if there is none, on the JS thread like intl. message/name of a host exception
   * (3, 4): a worker thread does not store exceptions, so 1 (as if they were not strings).
   */
  static int32_t stringInTask(void *ctx, uint8_t op, const uint16_t *text, size_t len, int32_t arg, void *sink, XtrSink sinkFn) {
    auto *h = static_cast<HostTask *>(ctx);
    if (op > XTR_STRING_NORMALIZE) return 1;
    if (h->state->platformString != nullptr && h->state->platformString(op, text, len, arg, sink, sinkFn) == 0) return 0;
    if (!h->state->alive.load() || !h->state->jsString) return XTR_OTHER_VALUE;
    auto wait = std::make_shared<IntlWaiter>();
    auto warning = std::make_shared<IntlWarning>();
    warning->e = wait;
    std::shared_ptr<State> state = h->state;
    std::u16string copy(reinterpret_cast<const char16_t *>(text), len);
    state->schedule([state, op, arg, copy = std::move(copy), wait, warning](Rt &rt) {
      int32_t code = XTR_OTHER_VALUE;
      std::u16string t;
      try {
        code = state->jsString(rt, op, copy, arg, &t);
      } catch (...) {
      }
      {
        std::lock_guard<std::mutex> l(wait->m);
        wait->code = code;
        wait->text = std::move(t);
      }
      wait->settle();
    });
    warning.reset();
    std::unique_lock<std::mutex> l(wait->m);
    while (!wait->finished) {
      if (!state->alive.load()) return XTR_OTHER_VALUE;
      wait->cv.wait_for(l, std::chrono::milliseconds(50));
    }
    if (wait->code == 0 && !wait->text.empty()) sinkFn(sink, false, wait->text.data(), wait->text.size());
    return wait->code;
  }

  /**
   * Runs the task on the pool and, when it finishes, `complete(rt, task)` on the JS thread (if the runtime is still alive).
   * `complete` converts the result and resolves or rejects the Promise.
   */
  static void launch(XtrPool &pool, std::shared_ptr<State> state, std::shared_ptr<XtrTask> task, std::function<void(Rt &, XtrTask &)> complete) {
    pool.post([state = std::move(state), task = std::move(task), complete = std::move(complete)]() mutable {
      const XtrRegistry *reg = task->reg;
      if (state->alive.load()) {
        // string_op and intl: the platform function if there is one (stringInTask), otherwise the JS thread.
        HostTask h{{nullptr, consoleInTask, stringInTask, intlInTask}, state, task};
        h.host.ctx = &h;
        const XtrHost *previous = reg->set_host != nullptr ? reg->set_host(&h.host) : nullptr;
        task->f->call(task->in.data(), &task->out, &task->err);
        // The output arena belongs to this thread (thread_local in Rust): take it here, before any other call.
        task->output = reg->take_output();
        if (reg->set_host != nullptr) reg->set_host(previous);
      }
      if (!state->alive.load()) return;  // the task (and what Rust returned) is freed here
      state->schedule([task, complete = std::move(complete)](Rt &rt) { complete(rt, *task); });
    });
  }
};

}  // namespace xtr
