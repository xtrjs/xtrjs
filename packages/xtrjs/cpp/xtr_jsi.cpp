// XTR's fixed JSI installer: walks the registry exported by the app's Rust (xtr_registry, the ABI in
// xtr_abi.h) and publishes each function on global.__xtr. It is the same for every app and does not change when
// their .xtr.ts files change: that way the pod (or the SwiftPM package) is not regenerated and `pod install` is not needed.
//
// Without copies: typed array inputs (Float64Array, Int32Array, Uint8Array…) are read (or, if the function writes them, written) over their ArrayBuffer and outputs are an
// ArrayBuffer over Rust's memory, freed by the MutableBuffer's destructor (free_array).
// With a copy: Array<T>, Map, Set and records (and whatever they contain, typed arrays included) are read into XtrValue
// trees that belong to this call, and results are built from Rust's arena (take_output). Those the
// function changes (XTR_PARAM_WRITEBACK) come back with their final value, which is written into the same JS objects
// (xtr_writeback.h).
#include "xtr_jsi.h"

#include <jsi/jsi.h>

#include <atomic>
#include <cmath>
#include <cstdint>
#include <cstdlib>
#include <cstring>
#include <exception>
#include <functional>
#include <memory>
#include <mutex>
#include <optional>
#include <cstdio>
#include <deque>
#include <string>
#include <thread>
#include <unordered_map>
#include <vector>

#include "xtr_abi.h"
#include "xtr_async.h"
#include "xtr_writeback.h"

namespace jsi = facebook::jsi;

namespace {
std::atomic<XtrPlatformStringOp> platformString{nullptr};
}  // namespace

void xtr_set_platform_string_op(XtrPlatformStringOp op) { platformString.store(op); }
XtrPlatformStringOp xtr_platform_string_op() { return platformString.load(); }

namespace {

jsi::JSError error(jsi::Runtime &rt, const char *fn, const std::string &msg) {
  return jsi::JSError(rt, std::string("__xtr.") + fn + ": " + msg);
}

int32_t readI32(jsi::Runtime &rt, const jsi::Value &v, const char *fn, const char *param) {
  if (v.isNumber()) {
    double d = v.getNumber();
    if (d >= -2147483648.0 && d <= 2147483647.0 && d == std::trunc(d)) return static_cast<int32_t>(d);
  }
  throw error(rt, fn, std::string("\"") + param + "\" must be a 32-bit integer (i32)");
}

double readF64(jsi::Runtime &rt, const jsi::Value &v, const char *fn, const char *param) {
  if (!v.isNumber()) throw error(rt, fn, std::string("\"") + param + "\" must be a number (f64)");
  return v.getNumber();
}

// ---------------------------------------------------------------- instances of exported classes (docs/language.md#exported-classes-state-across-calls)
//
// A native instance (XTR_HANDLE) lives in the native state of the JS object created by the wrapper's constructor.
// Hermes runs the native state's destructor when it collects the object, on a thread JSI does not pin down: freeing the Rust there
// could collide with a call in progress on the JS thread (two instances can share objects). So the
// destructor only queues the instance, and the queue is drained on the JS thread when the next top-level call starts.

struct ReleaseQueue {
  std::mutex m;
  std::vector<std::pair<void (*)(void *), void *>> queue;
};

// Never destroyed: a native state destructor may run while the process shuts down.
ReleaseQueue &releaseQueue() {
  static ReleaseQueue *c = new ReleaseQueue();
  return *c;
}

class Instance : public jsi::NativeState {
 public:
  Instance(void (*freeFn)(void *), void *h, const XtrRecordType *cls) : release_(freeFn), h_(h), cls_(cls) {}
  ~Instance() override {
    if (h_ == nullptr || release_ == nullptr) return;
    ReleaseQueue &c = releaseQueue();
    std::lock_guard<std::mutex> l(c.m);
    c.queue.emplace_back(release_, h_);
  }
  void (*release_)(void *);
  void *h_;
  const XtrRecordType *cls_;
  // The native memory last reported to the GC (setExternalMemoryPressure): see reportPressure().
  mutable size_t reported_ = 0;
};

// Hermes's GC only sees the JS object, which is small; the native instance may hold megabytes (arrays, maps, strings).
// It is told how much native memory each object keeps alive (XtrRegistry.handle_size, a cheap estimate: see
// compiler/memory.ts) when it is created and after each call that receives it, so it collects it in time. Hermes is
// only called again if the estimate changed by more than an eighth since the last time: the GC does not need the exact number.
// Below 1 KB nothing is reported (it counts as 0): the first setExternalMemoryPressure call on an object costs a few
// hundred ns (Hermes adds an internal property to it), and the JS object itself and its native state are already a
// noticeable part of what such an instance keeps alive (the GC sees at least ~1/10 of its memory).
constexpr size_t kMinPressure = 1024;
void reportPressure(jsi::Runtime &rt, const XtrRegistry *reg, const jsi::Object &o, const Instance *i) {
  if (reg->handle_size == nullptr || i == nullptr || i->h_ == nullptr) return;
  size_t n = reg->handle_size(i->h_);
  if (n < kMinPressure) n = 0;
  const size_t v = i->reported_;
  if (n == v || (v != 0 && n <= v + v / 8 && n + n / 8 >= v)) return;
  o.setExternalMemoryPressure(rt, n);
  i->reported_ = n;
}

// Synchronous calls in progress on this thread (a call from console may nest another).
thread_local int loopDepth = 0;

// Frees the instances the GC collected (on the JS thread, with no call in progress).
void releaseCollected() {
  ReleaseQueue &c = releaseQueue();
  std::vector<std::pair<void (*)(void *), void *>> v;
  {
    std::lock_guard<std::mutex> l(c.m);
    if (c.queue.empty()) return;
    v.swap(c.queue);
  }
  for (auto &[freeFn, h] : v) freeFn(h);
}

jsi::JSError typeError(jsi::Runtime &rt, const std::string &msg) {
  return jsi::JSError(rt, rt.global().getPropertyAsFunction(rt, "TypeError").callAsConstructor(rt, jsi::String::createFromUtf8(rt, msg)));
}

// The native instance of an argument: an object created by its class's constructor (the module's wrapper). Anything
// else is a TypeError, as in JS when using a #private on an object of another class.
void *readInstance(jsi::Runtime &rt, const jsi::Value &v, const XtrType *t, const char *fn, const char *param, const Instance **readInst = nullptr) {
  const XtrRecordType *cls = t != nullptr ? t->record : nullptr;
  if (cls == nullptr) throw error(rt, fn, "missing class in the registry");
  if (v.isObject()) {
    jsi::Object o = v.getObject(rt);
    if (o.hasNativeState(rt)) {
      // The object keeps it alive during the call (it is an argument).
      std::shared_ptr<jsi::NativeState> s = o.getNativeState(rt);
      const auto *i = dynamic_cast<const Instance *>(s.get());
      if (i != nullptr && i->cls_ == cls && i->h_ != nullptr) {
        if (readInst != nullptr) *readInst = i;
        return i->h_;
      }
    }
  }
  throw typeError(rt, std::string("__xtr.") + fn + ": \"" + param + "\" must be an instance of " + cls->name + " created natively");
}

bool readBool(jsi::Runtime &rt, const jsi::Value &v, const char *fn, const char *param) {
  if (!v.isBool()) throw error(rt, fn, std::string("\"") + param + "\" must be a boolean");
  return v.getBool();
}

// The UTF-16 code units of a JS string, losslessly (lone surrogates included): getStringData gives the content
// as the engine stores it (Hermes: ASCII or UTF-16), without going through UTF-8. (utf8() would replace lone
// surrogates with U+FFFD.)
void units(jsi::Runtime &rt, const jsi::String &s, std::u16string &out) {
  auto cb = [&out](bool ascii, const void *data, size_t num) {
    if (ascii) {
      const char *p = static_cast<const char *>(data);
      out.append(p, p + num);
    } else {
      out.append(static_cast<const char16_t *>(data), num);
    }
  };
  s.getStringData(rt, cb);
}

// A string parameter by reference (XTR_PARAM_STRING_REF, see xtr_abi.h): the JS string itself, not copied. Native
// code asks for its units (read) only if it needs them; Hermes's getStringData gives a pointer to its content (a
// single call, no copy: ASCII or UTF-16 depending on how the engine stores it), which is copied once into Rust's memory. It lives in
// the call's Frame: only valid while the call lasts, on the JS thread (Rust copies whatever it keeps beyond that before returning).
struct JsString : XtrStringRef {
  jsi::Runtime &rt;
  jsi::String s;
  std::thread::id thread;
  JsString(jsi::Runtime &r, jsi::String &&str) : XtrStringRef{str.length(r), &JsString::readUnits}, rt(r), s(std::move(str)), thread(std::this_thread::get_id()) {}

  static void readUnits(const XtrStringRef *self, uint16_t *dest) {
    const auto *c = static_cast<const JsString *>(self);
    // The runtime cannot be touched off the JS thread: this does not happen (the compiler gives no references to async functions).
    if (std::this_thread::get_id() != c->thread) {
      std::fprintf(stderr, "[xtr] a string parameter was read outside the JavaScript thread\n");
      std::abort();
    }
    size_t k = 0;
    const size_t n = c->len;
    auto cb = [&](bool ascii, const void *data, size_t num) {
      if (num > n - k) num = n - k;
      if (ascii) {
        const auto *p = static_cast<const uint8_t *>(data);
        for (size_t i = 0; i < num; i++) dest[k + i] = p[i];
      } else {
        std::memcpy(dest + k, data, num * sizeof(uint16_t));
      }
      k += num;
    };
    c->s.getStringData(c->rt, cb);
  }
};

// An XTR string (UTF-16) as a JS value; with len XTR_STRING_REF_LEN, the JS string of a reference (the same one).
jsi::Value jsString(jsi::Runtime &rt, const void *ptr, size_t len) {
  if (len == XTR_STRING_REF_LEN) return jsi::Value(rt, static_cast<const JsString *>(static_cast<const XtrStringRef *>(ptr))->s);
  return jsi::String::createFromUtf16(rt, static_cast<const char16_t *>(ptr), len);
}

// What readArray looks up on every typed array, created once per runtime instead of once per argument: the PropNameIDs of
// buffer/byteOffset/length and the typed-array constructors (by name). Without it each typed-array parameter created three
// PropNameIDs, looked the constructor up on the global object and built its error message (a heap string) on every call.
// The cache hangs from a host object on the global object (`__xtrArrayCache`, not enumerable): when the runtime is torn
// down the host object is finalized and marks the cache dead. The jsi values in the cache are then leaked on purpose
// (destroying them once their runtime is gone is not safe): a few hundred bytes per runtime (per reload in development).
struct ArrayCache {
  explicit ArrayCache(jsi::Runtime &rt)
      : buffer(jsi::PropNameID::forAscii(rt, "buffer")), byteOffset(jsi::PropNameID::forAscii(rt, "byteOffset")), length(jsi::PropNameID::forAscii(rt, "length")) {}
  jsi::PropNameID buffer, byteOffset, length;
  std::deque<std::pair<const char *, jsi::Function>> ctors;  // a deque: references stay valid as it grows
  const jsi::Function &ctor(jsi::Runtime &rt, const char *name) {
    for (auto &c : ctors) {
      if (c.first == name || std::strcmp(c.first, name) == 0) return c.second;
    }
    ctors.emplace_back(name, rt.global().getPropertyAsFunction(rt, name));
    return ctors.back().second;
  }
};

class ArrayCacheLifetime : public jsi::HostObject {
 public:
  explicit ArrayCacheLifetime(std::shared_ptr<std::atomic<bool>> alive) : alive_(std::move(alive)) {}
  ~ArrayCacheLifetime() override { alive_->store(false); }

 private:
  std::shared_ptr<std::atomic<bool>> alive_;
};

struct ArrayCacheRef {
  jsi::Runtime *rt = nullptr;
  ArrayCache *cache = nullptr;
  std::shared_ptr<std::atomic<bool>> alive;
};
thread_local ArrayCacheRef arrayCacheRef;

ArrayCache &arrayCache(jsi::Runtime &rt) {
  ArrayCacheRef &r = arrayCacheRef;
  if (r.rt == &rt && r.cache != nullptr && r.alive->load(std::memory_order_relaxed)) return *r.cache;
  // First typed array of this runtime on this thread (or the runtime at this address is a new one).
  auto alive = std::make_shared<std::atomic<bool>>(true);
  auto *cache = new ArrayCache(rt);  // leaked on purpose, see above
  // Not enumerable (Object.keys(globalThis) does not show it), and configurable: another thread may hang its own later.
  jsi::Object desc(rt);
  desc.setProperty(rt, "value", jsi::Object::createFromHostObject(rt, std::make_shared<ArrayCacheLifetime>(alive)));
  desc.setProperty(rt, "configurable", true);
  rt.global().getPropertyAsObject(rt, "Object").getPropertyAsFunction(rt, "defineProperty").call(rt, rt.global(), "__xtrArrayCache", desc);
  r = {&rt, cache, std::move(alive)};
  return *cache;
}

// Reads a typed array without copying: pointer = ArrayBuffer data + byteOffset.
XtrArray readArray(jsi::Runtime &rt, const jsi::Value &v, const char *ctorName, size_t elem, const char *fn, const char *param) {
  auto mustBe = [&] { return std::string("\"") + param + "\" must be a " + ctorName; };
  if (!v.isObject()) throw error(rt, fn, mustBe());
  ArrayCache &cache = arrayCache(rt);
  jsi::Object o = v.getObject(rt);
  if (!o.instanceOf(rt, cache.ctor(rt, ctorName))) throw error(rt, fn, mustBe());
  jsi::Value bufV = o.getProperty(rt, cache.buffer);
  jsi::Value offV = o.getProperty(rt, cache.byteOffset);
  jsi::Value lenV = o.getProperty(rt, cache.length);
  if (!bufV.isObject() || !bufV.getObject(rt).isArrayBuffer(rt) || !offV.isNumber() || !lenV.isNumber()) {
    throw error(rt, fn, mustBe() + " (invalid buffer, byteOffset or length)");
  }
  jsi::ArrayBuffer buf = bufV.getObject(rt).getArrayBuffer(rt);
  const double off = offV.getNumber();
  const double len = lenV.getNumber();
  const double size = static_cast<double>(buf.size(rt));
  if (off < 0 || len < 0 || off != std::trunc(off) || len != std::trunc(len) || off + len * static_cast<double>(elem) > size) {
    throw error(rt, fn, std::string("\"") + param + "\" is out of the bounds of its ArrayBuffer (detached buffer?)");
  }
  if (len == 0) return {nullptr, 0};
  uint8_t *p = buf.data(rt) + static_cast<size_t>(off);
  if (reinterpret_cast<uintptr_t>(p) % elem != 0) {
    throw error(rt, fn, std::string("\"") + param + "\" is not aligned to " + std::to_string(elem) + " bytes");
  }
  return {p, static_cast<size_t>(len)};
}

// Each ABI array type: its JS constructor, the bytes per element and whether the function writes it in place.
struct ArrayType {
  const char *ctor;
  size_t bytes;
  bool mut;
};

bool arrayType(uint8_t type, ArrayType &t) {
  const bool mut = (type >= XTR_F32_ARRAY + XTR_ARRAY_MUT && type <= XTR_U32_ARRAY + XTR_ARRAY_MUT) || type == XTR_F64_ARRAY_MUT ||
                   type == XTR_I32_ARRAY_MUT;
  switch (mut ? (type == XTR_F64_ARRAY_MUT ? XTR_F64_ARRAY : type == XTR_I32_ARRAY_MUT ? XTR_I32_ARRAY : type - XTR_ARRAY_MUT) : type) {
    case XTR_F64_ARRAY: t = {"Float64Array", sizeof(double), mut}; return true;
    case XTR_I32_ARRAY: t = {"Int32Array", sizeof(int32_t), mut}; return true;
    case XTR_F32_ARRAY: t = {"Float32Array", sizeof(float), mut}; return true;
    case XTR_I8_ARRAY: t = {"Int8Array", sizeof(int8_t), mut}; return true;
    case XTR_I16_ARRAY: t = {"Int16Array", sizeof(int16_t), mut}; return true;
    case XTR_U8_ARRAY: t = {"Uint8Array", sizeof(uint8_t), mut}; return true;
    case XTR_U8_CLAMPED_ARRAY: t = {"Uint8ClampedArray", sizeof(uint8_t), mut}; return true;
    case XTR_U16_ARRAY: t = {"Uint16Array", sizeof(uint16_t), mut}; return true;
    case XTR_U32_ARRAY: t = {"Uint32Array", sizeof(uint32_t), mut}; return true;
    default: return false;
  }
}

size_t elementBytes(uint8_t type) {
  ArrayType t;
  return arrayType(type, t) ? t.bytes : 0;
}

// An array the function writes in place cannot share memory with another array argument (the same
// Float64Array twice, or two overlapping views of the same ArrayBuffer): in JS it would be valid, but in Rust it is
// undefined behaviour. It is the only difference from JS and it is reported with an exception.
void checkAlias(jsi::Runtime &rt, const XtrFunction *f, const XtrValue *in) {
  for (uint32_t i = 0; i < f->arity; i++) {
    ArrayType ti;
    if (!arrayType(f->params[i], ti) || !ti.mut) continue;
    const uintptr_t a = reinterpret_cast<uintptr_t>(in[i].array.ptr);
    const size_t na = in[i].array.len * elementBytes(f->params[i]);
    for (uint32_t j = 0; j < f->arity; j++) {
      const size_t e = elementBytes(f->params[j]);
      if (j == i || e == 0) continue;
      const uintptr_t b = reinterpret_cast<uintptr_t>(in[j].array.ptr);
      const size_t nb = in[j].array.len * e;
      if (na > 0 && nb > 0 && a < b + nb && b < a + na) {
        throw error(rt, f->name, std::string("\"") + f->param_names[i] + "\" is written in place and shares memory with \"" + f->param_names[j] + "\": pass different arrays");
      }
    }
  }
}

// A new object with the record's fields in declaration order (the same order XTR requires in the literal).
jsi::Value createRecord(jsi::Runtime &rt, const XtrRecordType *r, const XtrValue *fields) {
  jsi::Object o(rt);
  for (uint32_t i = 0; i < r->count; i++) {
    switch (r->field_types[i]) {
      case XTR_I32: o.setProperty(rt, r->field_names[i], jsi::Value(static_cast<int>(fields[i].i32))); break;
      case XTR_F64: o.setProperty(rt, r->field_names[i], jsi::Value(fields[i].f64)); break;
      case XTR_STRING16: o.setProperty(rt, r->field_names[i], jsString(rt, fields[i].array.ptr, fields[i].array.len)); break;
      default: o.setProperty(rt, r->field_names[i], jsi::Value(fields[i].b)); break;
    }
  }
  return jsi::Value(rt, o);
}

// ---- Nested values (ABI 7): Array<T>, Map, Set and records with non-scalar fields ----

/** Parameter k is written back (XTR_PARAM_WRITEBACK). */
bool writeBack(const XtrFunction *f, uint32_t k) {
  return f->param_flags != nullptr && (f->param_flags[k] & XTR_PARAM_WRITEBACK) != 0;
}

struct WriteBack;

jsi::Function intrinsic(jsi::Runtime &rt, const char *ctor, const char *method);

/**
 * A call's dates (XTR_DATE, see xtr_abi.h and src/compiler/dates-ffi.ts). Each distinct Date object that is
 * read has an id (its index in `receivedOnes`) and a block [time, id] shared by all its occurrences; on return, the
 * time in that block is the final one and, if it changed, it is set with setTime. In a result, the id of a received date is the same
 * JS object; a larger one, a new Date (one per id).
 */
struct DatesJs {
  struct Received {
    jsi::Object o;
    double t0;
    XtrValue *block;
  };
  std::vector<Received> receivedOnes;
  std::unordered_map<int32_t, jsi::Object> freshOnes;
  // Object → id, in a JS Map (JSI objects have no hash); created with the first date.
  std::optional<jsi::Object> ids;
  std::optional<jsi::Function> get, set;

  XtrValue *read(jsi::Runtime &rt, const jsi::Value &v, const char *fn, const std::string &path, const std::function<XtrValue *(size_t)> &block) {
    jsi::Function date = rt.global().getPropertyAsFunction(rt, "Date");
    if (!v.isObject() || !v.getObject(rt).instanceOf(rt, date)) throw error(rt, fn, "\"" + path + "\" must be a Date");
    jsi::Object o = v.getObject(rt);
    if (!ids) {
      ids.emplace(rt.global().getPropertyAsFunction(rt, "Map").callAsConstructor(rt).getObject(rt));
      get.emplace(intrinsic(rt, "Map", "get"));
      set.emplace(intrinsic(rt, "Map", "set"));
    }
    jsi::Value known = get->callWithThis(rt, *ids, o);
    if (known.isNumber()) return receivedOnes[static_cast<size_t>(known.getNumber())].block;
    // Date.prototype.getTime: an object that only inherits from Date (without [[DateValue]]) throws TypeError, as in JS.
    const double t = intrinsic(rt, "Date", "getTime").callWithThis(rt, o).asNumber();
    XtrValue *b = block(2);
    b[0].f64 = t;
    b[1].i32 = static_cast<int32_t>(receivedOnes.size());
    set->callWithThis(rt, *ids, o, jsi::Value(static_cast<double>(receivedOnes.size())));
    receivedOnes.push_back({std::move(o), t, b});
    return b;
  }

  jsi::Value create(jsi::Runtime &rt, const XtrValue &v) {
    const int32_t id = v.record[1].i32;
    if (id >= 0 && static_cast<size_t>(id) < receivedOnes.size()) return jsi::Value(rt, receivedOnes[id].o);
    auto it = freshOnes.find(id);
    if (it == freshOnes.end()) {
      jsi::Object d = rt.global().getPropertyAsFunction(rt, "Date").callAsConstructor(rt, v.record[0].f64).getObject(rt);
      it = freshOnes.emplace(id, std::move(d)).first;
    }
    return jsi::Value(rt, it->second);
  }

  /** Sets the final time on the received dates that changed (before creating the result or throwing the error). */
  void writeBackAll(jsi::Runtime &rt) {
    if (receivedOnes.empty()) return;
    jsi::Function setTime = intrinsic(rt, "Date", "setTime");
    for (Received &r : receivedOnes) {
      const double t = r.block[0].f64;
      if (t == r.t0 || (std::isnan(t) && std::isnan(r.t0))) continue;
      setTime.callWithThis(rt, r.o, t);
    }
  }
};

// ---------------------------------------------------------------- rows of a table (XTR_ROW, XTR_ROWS; ABI 9)
//
// A row reaches JS as a frozen object, and a list of rows as a frozen array with the Rows prototype of `xtrjs/store`
// (its __storeRows, which the core leaves on the global object as __xtrStoreRows when it is evaluated: looked up for
// each new list, it needs no reader and no order between the core and this bridge). So that a React list repaints only
// the rows that changed, the bridge reuses those objects while a row's version does not change, per reader: a
// subscription's selector or a useStore component (store/index.cjs). Outside a reader nothing is kept, and each call
// gives new objects.
//
// - Who reads. The core writes the reader into memory both sides see, __xtr.__rows.scope (an ArrayBuffer over
//   RowBridge::Signal): [0] the reader's id (0: none) and [1] the number of the selector run, before calling a selector,
//   and puts back the previous pair afterwards (also when it throws). A call that returns rows reads the two numbers:
//   no JSI call per selector run, and only typed-array writes in JS.
// - Why a cached object is never stale, nor of another row type. Rust gives each set or patch of any table the next
//   value of one clock per thread (TsnRow, compiler/table-runtime.ts), and every synchronous call of a runtime runs on
//   its JS thread: a version names one state of one row of one table, so of one record type. The cache is keyed by the
//   version alone. Async results (another thread, another clock) are never cached.
// - What is kept, per reader: the row objects of the current run and of the previous one that built anything (two
//   generations: a run that builds nothing does not turn them), and for each call of a function in a run (the first,
//   the second…) the last list it returned with its versions. A list whose versions are those of the same call's last
//   one, or of an earlier call in the same run, is that same array; a new list takes each row from the generations or
//   from that last list, and builds only the rows whose version is new. So the memory is the rows of the last two
//   results of each live reader: walking a list in pages does not make it grow.
// - When it is dropped: the core calls __xtr.__rows.close(id) once, when a subscription ends or a component unmounts.
//   That is final: a reader's rows live in `scopes` from open(holder) to close(id), and an id that is not there (closed,
//   or never opened) reads as outside any reader, without creating anything.
//   A reader object the collector frees (a render React discarded) is dropped on the instances' path: its native state's
//   destructor queues the id, and the next call of the bridge drops it on the JS thread.
// - Release: the cache belongs to RowBridge, which the bridge's host functions own; when the runtime is destroyed Hermes
//   finalizes them, with the instances' native states, before it frees its value lists, and RowBridge releases every
//   JS value it held then.

#ifdef XTR_TEST_HOOKS
std::atomic<long> heldValues{0};
#endif

// A JS value the row cache holds (counted in tests: xtr_rows_held).
struct Kept {
  jsi::Value v;
  Kept(jsi::Runtime &rt, const jsi::Value &x) : v(rt, x) { tally(1); }
  Kept(Kept &&o) noexcept : v(std::move(o.v)) { tally(1); }
  Kept &operator=(Kept &&o) noexcept {
    v = std::move(o.v);
    return *this;
  }
  Kept(const Kept &) = delete;
  Kept &operator=(const Kept &) = delete;
  ~Kept() { tally(-1); }
  static void tally(long d) {
#ifdef XTR_TEST_HOOKS
    heldValues += d;
#else
    (void)d;
#endif
  }
};

uint64_t rowVersion(const XtrValue &v);

// The rows a reader keeps (see above).
struct RowScope {
  int32_t run = 0;
  bool started = false;
  std::unordered_map<uint64_t, Kept> now, before;
  // The last list of a function, with its versions and its rows in order.
  struct Last {
    std::vector<uint64_t> versions;
    std::vector<Kept> rows;
    std::optional<Kept> array;
    bool same(const XtrValue *e, size_t n) const {
      if (!array || versions.size() != n) return false;
      for (size_t i = 0; i < n; i++) {
        if (versions[i] != rowVersion(e[i])) return false;
      }
      return true;
    }
  };
  // Per function, the last list of each of its calls in a run, in call order: a selector that calls the same function
  // twice (two pages, two filters) keeps both lists. The first call's is kept while the reader lives; the others,
  // only while the last run that read rows from the bridge made as many calls. A run that reads nothing from the
  // bridge cannot drop them: it never reaches native code, and telling it would cost a call per selector run.
  std::unordered_map<const XtrFunction *, std::vector<Last>> last;
  int32_t callsRun = 0;
  bool callsStarted = false;
  std::unordered_map<const XtrFunction *, size_t> calls;

  // The first call of run `r` that reads rows: the lists beyond the previous run's calls go.
  void turnCalls(int32_t r) {
    if (callsStarted && callsRun == r) return;
    for (auto &[g, lists] : last) {
      auto it = calls.find(g);
      const size_t keep = std::max<size_t>(1, it == calls.end() ? 0 : it->second);
      if (lists.size() > keep) lists.resize(keep);
    }
    calls.clear();
    callsRun = r;
    callsStarted = true;
  }

  // The last list of the next call of `f` in run `r`.
  Last &lastOf(const XtrFunction *f, int32_t r, size_t &k) {
    turnCalls(r);
    k = calls[f]++;
    std::vector<Last> &lists = last[f];
    if (lists.size() <= k) lists.resize(k + 1);
    return lists[k];
  }

  // A run that builds rows: the first time, the generations turn.
  void begin(int32_t r) {
    turnCalls(r);
    if (started && run == r) return;
    before = std::move(now);
    now.clear();
    run = r;
    started = true;
  }
};

// Readers whose object the collector freed: queued by ReaderState's destructor (on any thread), dropped on the JS thread.
struct DroppedReaders {
  std::mutex m;
  std::vector<int32_t> ids;
  std::atomic<bool> any{false};
};

class ReaderState : public jsi::NativeState {
 public:
  ReaderState(std::shared_ptr<DroppedReaders> d, int32_t id) : dropped_(std::move(d)), id_(id) {}
  ~ReaderState() override {
    std::lock_guard<std::mutex> l(dropped_->m);
    dropped_->ids.push_back(id_);
    dropped_->any.store(true);
  }

 private:
  std::shared_ptr<DroppedReaders> dropped_;
  int32_t id_;
};

// The row cache of a runtime, and what JS sees of it (__xtr.__rows).
struct RowBridge {
  class Signal : public jsi::MutableBuffer {
   public:
    size_t size() const override { return sizeof(cells); }
    uint8_t *data() override { return reinterpret_cast<uint8_t *>(cells); }
    int32_t cells[2] = {0, 0};
  };
  std::shared_ptr<Signal> signal = std::make_shared<Signal>();
  std::shared_ptr<DroppedReaders> dropped = std::make_shared<DroppedReaders>();
  std::unordered_map<int32_t, RowScope> scopes;
  int32_t nextReader = 0;
  // Object.freeze.
  std::optional<Kept> freeze;

  // Drops the readers the collector freed (on the JS thread, with no call in progress).
  void drain() {
    if (!dropped->any.load()) return;
    std::vector<int32_t> ids;
    {
      std::lock_guard<std::mutex> l(dropped->m);
      ids.swap(dropped->ids);
      dropped->any.store(false);
    }
    for (int32_t id : ids) scopes.erase(id);
  }

  jsi::Function freezeFn(jsi::Runtime &rt) {
    if (!freeze) freeze.emplace(rt, rt.global().getPropertyAsObject(rt, "Object").getProperty(rt, "freeze"));
    return freeze->v.getObject(rt).getFunction(rt);
  }

  // The rows the readers keep, each reader's counted once.
  size_t count() const {
    size_t n = 0;
    for (const auto &[_, s] : scopes) {
      std::unordered_map<uint64_t, bool> seen;
      for (const auto &e : s.now) seen[e.first] = true;
      for (const auto &e : s.before) seen[e.first] = true;
      for (const auto &l : s.last) for (const auto &one : l.second) for (uint64_t v : one.versions) seen[v] = true;
      n += seen.size();
    }
    return n;
  }
};

// The rows of one call: its reader (nullptr outside one) and, while a list is built, the last list of the same function.
struct RowCall {
  RowBridge *bridge = nullptr;
  RowScope *scope = nullptr;
  const XtrFunction *f = nullptr;
  int32_t run = 0;
  const RowScope::Last *previous = nullptr;
  std::unordered_map<uint64_t, size_t> previousAt;  // version → position in `previous`, built on its first use
};

// What a call needs to read and create nested values: the memory of the input trees (which does not
// move until the call returns) and the PropNameIDs of each record's fields, created once per call.
struct Frame {
  jsi::Runtime &rt;
  const char *fn;
  // The memory of the input trees: the call's (synchronous) or the task's (async, see xtr_async.h).
  xtr::XtrMemory &mem;
  std::unordered_map<const XtrRecordType *, std::vector<jsi::PropNameID>> props;
  // A call with written-back parameters: keeps their JS objects and checks for aliasing (see WriteBack).
  WriteBack *writeback = nullptr;
  // The call's dates (XTR_DATE).
  DatesJs dates{};
  // A constructor (XTR_FN_CONSTRUCTOR): the new JS object, which receives the native instance.
  const jsi::Object *target = nullptr;
  // The instances the call receives (parameter k and its native state): afterwards their size is reported to the GC (reportPressure).
  // Few: no dynamic allocation up to 4.
  struct Received {
    uint32_t k;
    const Instance *i;
  };
  Received receivedOnes[4];
  uint32_t nReceived = 0;
  // String parameters by reference (XTR_PARAM_STRING_REF): a deque, they do not move.
  std::deque<JsString> strings;
  // The call's output (XtrRegistry.take_output) and its registry: a typed array in a nested result reaches JS without
  // being copied (take_output_array).
  const XtrRegistry *reg = nullptr;
  void *output = nullptr;
  // A synchronous call that returns rows: its reader (XTR_ROW, XTR_ROWS). nullptr in an async one.
  RowCall *rows = nullptr;
  std::vector<Received> extraReceived;
  void receive(uint32_t k, const Instance *i) {
    if (nReceived < 4) receivedOnes[nReceived++] = {k, i};
    else extraReceived.push_back({k, i});
  }

  XtrValue *block(size_t n) { return mem.block(n); }

  const std::vector<jsi::PropNameID> &fields(const XtrRecordType *r) {
    auto it = props.find(r);
    if (it != props.end()) return it->second;
    std::vector<jsi::PropNameID> v;
    v.reserve(r->count);
    for (uint32_t i = 0; i < r->count; i++) v.push_back(jsi::PropNameID::forUtf8(rt, std::string(r->field_names[i])));
    return props.emplace(r, std::move(v)).first->second;
  }
};

// The type of a field: the full one (ABI 7) or, if absent, the code (a flat record).
XtrType fieldType(const XtrRecordType *r, uint32_t i) {
  if (r->fields != nullptr) return r->fields[i];
  return XtrType{r->field_types[i], nullptr, nullptr, nullptr};
}

jsi::Function intrinsic(jsi::Runtime &rt, const char *ctor, const char *method) {
  return rt.global().getPropertyAsObject(rt, ctor).getPropertyAsObject(rt, "prototype").getPropertyAsFunction(rt, method);
}

/**
 * The parameters the function changes (XTR_PARAM_WRITEBACK). When reading them, each JS object (the parameter and
 * the ones inside) is stored with the tree slot it was read into, which is its identity for xtr_writeback.h; when the call returns
 * the final value is written into them.
 *
 * Aliasing: in JS a change through one parameter is visible through any other name of the same object (the same
 * Array passed twice, or an object inside two parameters, or twice inside one); in native code
 * each argument is a copy. As with writable typed arrays, that is rejected at call time with an exception, without
 * changing anything. With no objects inside the changing parameters, comparing each object read against them is
 * enough (strictEquals); with objects inside, each object read is looked up in a JS Map (object → parameter).
 */
struct WriteBack {
  const XtrFunction *f;
  // The parameter being read, if it is written back, and the slot of its root.
  uint32_t param = 0;
  bool writes = false;
  const XtrValue *root = nullptr;
  struct Obj {
    jsi::Object o;
    const XtrRecordType *rec;
  };
  std::unordered_map<const XtrValue *, Obj> objects;
  // Alias check: 0 none (only one possible object), 1 against the roots of the changing parameters, 2 with a Map.
  int mode = 0;
  std::vector<std::pair<uint32_t, jsi::Object>> roots;
  std::optional<jsi::Object> seen;
  std::optional<jsi::Function> get, set;

  [[noreturn]] void alias(jsi::Runtime &rt, uint32_t change, uint32_t other, const std::string &path) {
    if (change == other) {
      throw error(rt, f->name, std::string("\"") + f->param_names[change] + "\" is changed by the function and holds the same object twice (again at \"" + path + "\"): pass different objects");
    }
    throw error(rt, f->name, std::string("\"") + f->param_names[change] + "\" is changed by the function and shares an object with \"" + f->param_names[other] + "\" (at \"" + path + "\"): pass different objects");
  }

  /** A JS object read into slot `slot` (with record shape `rec`, or nullptr). */
  void visit(jsi::Runtime &rt, const jsi::Object &o, const XtrValue *slot, const XtrRecordType *rec, const std::string &path) {
    if (mode == 1) {
      for (auto &r : roots) {
        if (r.first == param && slot == root) continue;
        if (jsi::Object::strictEquals(rt, o, r.second)) alias(rt, r.first, param, path);
      }
    } else if (mode == 2) {
      // The Map value: param + 1 if it was read in a changing parameter, -(param + 1) if in a read-only one.
      jsi::Value previous = get->callWithThis(rt, *seen, jsi::Value(rt, o));
      if (previous.isNumber()) {
        const double p = previous.getNumber();
        const uint32_t other = static_cast<uint32_t>((p > 0 ? p : -p) - 1);
        if (writes) alias(rt, param, other, path);
        if (p > 0) alias(rt, other, param, path);
      } else {
        set->callWithThis(rt, *seen, jsi::Value(rt, o), jsi::Value(writes ? static_cast<double>(param + 1) : -static_cast<double>(param + 1)));
      }
    }
    if (writes) objects.emplace(slot, Obj{jsi::Value(rt, o).getObject(rt), rec});
  }
};

void readValue(Frame &m, const jsi::Value &v, const XtrType *t, XtrValue &out, const std::string &path);

// XTR_LITERALS: `v` is one of the literals of `t` (with `===` equality: the exact text, the same number).
bool isLiteral(jsi::Runtime &rt, const jsi::Value &v, const XtrType *t) {
  const XtrRecordType *r = t->record;
  if (r == nullptr || t->elem == nullptr) return false;
  for (uint32_t i = 0; i < r->count; i++) {
    const char *s = r->field_names[i];
    switch (t->elem->kind) {
      case XTR_STRING16:
        if (v.isString() && jsi::String::strictEquals(rt, v.getString(rt), jsi::String::createFromUtf8(rt, s))) return true;
        break;
      case XTR_F64:
        // A single literal 0 (a constant field, `v: 0`): not -0, which natively would be read as +0.
        if (v.isNumber() && v.getNumber() == std::strtod(s, nullptr) && !(r->count == 1 && v.getNumber() == 0 && std::signbit(v.getNumber()))) return true;
        break;
      case XTR_BOOL:
        if (v.isBool() && v.getBool() == (std::strcmp(s, "true") == 0)) return true;
        break;
      default: break;
    }
  }
  return false;
}

// The literals of `t` as TypeScript writes them: 'bus' | 'train', 1 | -1.
std::string literalsText(const XtrType *t) {
  std::string out;
  const XtrRecordType *r = t->record;
  for (uint32_t i = 0; r != nullptr && i < r->count; i++) {
    if (i > 0) out += " | ";
    out += t->elem != nullptr && t->elem->kind == XTR_STRING16 ? std::string("'") + r->field_names[i] + "'" : std::string(r->field_names[i]);
  }
  return out;
}

// Walks a Map or a Set with its forEach and a native function (no JS iterator: measured, 58–112 ns per entry and
// nothing for the GC); each call reads an element (Set) or a key and its value (Map).
void readCollection(Frame &m, const jsi::Value &v, const XtrType *t, XtrValue &out, const std::string &path) {
  jsi::Runtime &rt = m.rt;
  const bool isMap = t->kind == XTR_MAP;
  const char *ctor = isMap ? "Map" : "Set";
  const std::string mustBe = std::string("\"") + path + "\" must be a " + ctor;
  if (!v.isObject()) throw error(rt, m.fn, mustBe);
  jsi::Object o = v.getObject(rt);
  if (!o.instanceOf(rt, rt.global().getPropertyAsFunction(rt, ctor))) throw error(rt, m.fn, mustBe);
  if (m.writeback != nullptr) m.writeback->visit(rt, o, &out, nullptr, path);
  jsi::Value sizeV = o.getProperty(rt, "size");
  if (!sizeV.isNumber()) throw error(rt, m.fn, mustBe);
  const size_t n = static_cast<size_t>(sizeV.getNumber());
  XtrValue *b = m.block(isMap ? 2 * n : n);
  size_t k = 0;
  auto cb = jsi::Function::createFromHostFunction(
      rt, jsi::PropNameID::forAscii(rt, "xtrEntry"), 2,
      [&m, t, b, n, isMap, &k, &path](jsi::Runtime &rt, const jsi::Value &, const jsi::Value *args, size_t count) -> jsi::Value {
        if (k >= n) throw error(rt, m.fn, std::string("\"") + path + "\" changed while it was read");
        const jsi::Value nothing;
        const jsi::Value &value = count > 0 ? args[0] : nothing;
        const jsi::Value &key = count > 1 ? args[1] : nothing;
        const std::string r = path + "[" + std::to_string(k) + "]";
        if (isMap) {
          readValue(m, key, t->elem, b[2 * k], r + ".key");
          readValue(m, value, t->value, b[2 * k + 1], r + ".value");
        } else {
          readValue(m, value, t->elem, b[k], r);
        }
        k++;
        return jsi::Value::undefined();
      });
  intrinsic(rt, ctor, "forEach").callWithThis(rt, o, cb);
  if (k != n) throw error(rt, m.fn, std::string("\"") + path + "\" changed while it was read");
  out.array = {b, n};
}

// Reads a JS value into an XtrValue of shape t. Everything is copied: a typed array inside another value too (the
// function does not write it, and that way there are no pointers into the ArrayBuffer while the rest is read). A value of another type is an
// error with the value's path inside the argument ("ps[3].x").
void readValue(Frame &m, const jsi::Value &v, const XtrType *t, XtrValue &out, const std::string &path) {
  jsi::Runtime &rt = m.rt;
  if (t == nullptr) throw error(rt, m.fn, "missing type in the registry");
  ArrayType ta;
  if (arrayType(t->kind, ta)) {
    XtrArray a = readArray(rt, v, ta.ctor, ta.bytes, m.fn, path.c_str());
    if (a.len == 0) {
      out.array = {nullptr, 0};
      return;
    }
    const size_t nb = a.len * ta.bytes;
    m.mem.bytes.emplace_back(new uint64_t[(nb + 7) / 8]);
    std::memcpy(m.mem.bytes.back().get(), a.ptr, nb);
    out.array = {m.mem.bytes.back().get(), a.len};
    return;
  }
  switch (t->kind) {
    case XTR_I32: out.i32 = readI32(rt, v, m.fn, path.c_str()); return;
    case XTR_F64: out.f64 = readF64(rt, v, m.fn, path.c_str()); return;
    case XTR_BOOL: out.b = readBool(rt, v, m.fn, path.c_str()); return;
    case XTR_STRING16: {
      // A string inside another value: its units are copied into the call's memory (a deque: they do not move).
      if (!v.isString()) throw error(rt, m.fn, std::string("\"") + path + "\" must be a string");
      std::u16string &s = m.mem.texts.emplace_back();
      units(rt, v.getString(rt), s);
      out.array = {s.empty() ? nullptr : const_cast<char16_t *>(s.data()), s.size()};
      return;
    }
    case XTR_RECORD: {
      const XtrRecordType *r = t->record;
      if (r == nullptr) throw error(rt, m.fn, "missing record type in the registry");
      if (!v.isObject()) throw error(rt, m.fn, std::string("\"") + path + "\" must be an object (" + r->name + ")");
      jsi::Object o = v.getObject(rt);
      if (m.writeback != nullptr) m.writeback->visit(rt, o, &out, r, path);
      XtrValue *b = m.block(r->count);
      const auto &props = m.fields(r);
      for (uint32_t i = 0; i < r->count; i++) {
        const XtrType ft = fieldType(r, i);
        readValue(m, o.getProperty(rt, props[i]), &ft, b[i], path + "." + r->field_names[i]);
      }
      out.record = b;
      return;
    }
    case XTR_LIST: {
      // A real Array (Array.isArray): an object with a length is not enough, just as it is not enough for the TS type.
      if (!v.isObject() || !v.getObject(rt).isArray(rt)) throw error(rt, m.fn, std::string("\"") + path + "\" must be an array");
      jsi::Array a = v.getObject(rt).getArray(rt);
      if (m.writeback != nullptr) m.writeback->visit(rt, a, &out, nullptr, path);
      const size_t n = a.size(rt);
      XtrValue *b = m.block(n);
      // A hole ([1, , 3]) is read as undefined: it is an error of the element type.
      for (size_t i = 0; i < n; i++) readValue(m, a.getValueAtIndex(rt, i), t->elem, b[i], path + "[" + std::to_string(i) + "]");
      out.array = {b, n};
      return;
    }
    case XTR_MAP:
    case XTR_SET: readCollection(m, v, t, out, path); return;
    case XTR_DATE: out.record = m.dates.read(rt, v, m.fn, path, [&m](size_t n) { return m.block(n); }); return;
    case XTR_LITERALS:
      if (!isLiteral(rt, v, t)) throw error(rt, m.fn, std::string("\"") + path + "\" must be " + literalsText(t));
      readValue(m, v, t->elem, out, path);
      return;
    case XTR_TUPLE: {
      // A JS Array of the tuple's length: not one more (natively there would be nowhere to store it), not one less.
      const XtrRecordType *r = t->record;
      if (r == nullptr) throw error(rt, m.fn, "missing tuple type in the registry");
      if (!v.isObject() || !v.getObject(rt).isArray(rt)) throw error(rt, m.fn, std::string("\"") + path + "\" must be an array (" + r->name + ")");
      jsi::Array a = v.getObject(rt).getArray(rt);
      if (a.size(rt) != r->count) throw error(rt, m.fn, std::string("\"") + path + "\" must have " + std::to_string(r->count) + " elements (" + r->name + "), not " + std::to_string(a.size(rt)));
      XtrValue *b = m.block(r->count);
      for (uint32_t i = 0; i < r->count; i++) {
        const XtrType et = fieldType(r, i);
        readValue(m, a.getValueAtIndex(rt, i), &et, b[i], path + "[" + std::to_string(i) + "]");
      }
      out.record = b;
      return;
    }
    case XTR_UNION: {
      // The variant is the one of the object's tag (record->name); then it is read as that record.
      const XtrRecordType *u = t->record;
      if (u == nullptr || u->fields == nullptr) throw error(rt, m.fn, "missing union type in the registry");
      if (!v.isObject()) throw error(rt, m.fn, std::string("\"") + path + "\" must be an object (" + u->field_names[0] + (u->count > 1 ? " | …" : "") + ")");
      jsi::Value label = v.getObject(rt).getProperty(rt, u->name);
      std::string valid;
      for (uint32_t k = 0; k < u->count; k++) {
        const XtrRecordType *vr = u->fields[k].record;
        for (uint32_t i = 0; vr != nullptr && i < vr->count; i++) {
          if (std::strcmp(vr->field_names[i], u->name) != 0) continue;
          const XtrType ft = fieldType(vr, i);
          if (ft.kind == XTR_LITERALS && isLiteral(rt, label, &ft)) {
            XtrValue *b = m.block(2);
            b[0].i32 = static_cast<int32_t>(k);
            readValue(m, v, &u->fields[k], b[1], path);
            out.record = b;
            return;
          }
          if (ft.kind == XTR_LITERALS) valid += (valid.empty() ? "" : " | ") + literalsText(&ft);
        }
      }
      throw error(rt, m.fn, std::string("\"") + path + "." + u->name + "\" must be " + valid);
    }
    case XTR_OPTIONAL:
    case XTR_NULLABLE:
    case XTR_NULLISH: {
      // [state, value]: undefined (also a field or an argument that is missing) or null, if the type allows them; otherwise,
      // the value (a null where only undefined fits is the inner type's error, with its path).
      XtrValue *b = m.block(2);
      b[1].i32 = 0;
      if (v.isUndefined() && t->kind != XTR_NULLABLE) {
        b[0].i32 = 0;
      } else if (v.isNull() && t->kind != XTR_OPTIONAL) {
        b[0].i32 = 1;
      } else {
        b[0].i32 = 2;
        readValue(m, v, t->elem, b[1], path);
      }
      out.record = b;
      return;
    }
    default: throw error(rt, m.fn, "unknown type in the registry");
  }
}

// Copy of a Rust typed array into a new ArrayBuffer (Rust's memory is released when the call ends).
jsi::Value copyTyped(jsi::Runtime &rt, const ArrayType &t, XtrArray a);
// A JS ArrayBuffer over a Rust typed array that becomes its own (free_array frees it when collected).
jsi::Value wrap(jsi::Runtime &rt, const XtrRegistry *reg, uint8_t type, XtrArray a);

jsi::Value createValue(Frame &m, const XtrValue &v, const XtrType *t);

// A new object with the fields of record r (count values from `fields`), in declaration order.
jsi::Object recordObject(Frame &m, const XtrRecordType *r, const XtrValue *fields) {
  jsi::Runtime &rt = m.rt;
  jsi::Object o(rt);
  const auto &props = m.fields(r);
  for (uint32_t i = 0; i < r->count; i++) {
    const XtrType ft = fieldType(r, i);
    o.setProperty(rt, props[i], createValue(m, fields[i], &ft));
  }
  return o;
}

uint64_t rowVersion(const XtrValue &v) { return static_cast<uint64_t>(v.record[0].f64); }

// The function of the core that finishes a new list of rows (the Rows prototype, then frozen), __xtrStoreRows: looked
// up for each new list (a property read, next to building the list), so it is the one of this runtime's core.
jsi::Function finishRows(Frame &m) {
  jsi::Runtime &rt = m.rt;
  jsi::Value f = rt.global().getProperty(rt, "__xtrStoreRows");
  if (!f.isObject() || !f.getObject(rt).isFunction(rt)) throw error(rt, m.fn, "rows need xtrjs/store, which is not loaded");
  return f.getObject(rt).getFunction(rt);
}

// A row (XTR_ROW): within a reader, the object it keeps for this version, if any; otherwise a new frozen object.
jsi::Value rowObject(Frame &m, const XtrValue &v, const XtrType *t) {
  jsi::Runtime &rt = m.rt;
  const XtrRecordType *r = t->elem != nullptr ? t->elem->record : nullptr;
  if (r == nullptr) throw error(rt, m.fn, "missing row type in the registry");
  const uint64_t ver = rowVersion(v);
  RowCall *c = m.rows;
  RowScope *s = c != nullptr ? c->scope : nullptr;
  if (s != nullptr) {
    s->begin(c->run);
    auto it = s->now.find(ver);
    if (it != s->now.end()) return jsi::Value(rt, it->second.v);
    auto old = s->before.find(ver);
    if (old != s->before.end()) {
      jsi::Value o(rt, old->second.v);
      s->now.emplace(ver, std::move(old->second));
      s->before.erase(old);
      return o;
    }
    // A row of the last list of the same function, kept while the function's results did not change.
    if (c->previous != nullptr) {
      if (c->previousAt.empty()) {
        for (size_t i = 0; i < c->previous->versions.size(); i++) c->previousAt.emplace(c->previous->versions[i], i);
      }
      auto at = c->previousAt.find(ver);
      if (at != c->previousAt.end()) {
        jsi::Value o(rt, c->previous->rows[at->second].v);
        s->now.emplace(ver, Kept(rt, o));
        return o;
      }
    }
  }
  jsi::Object o = recordObject(m, r, v.record + 1);
  if (c != nullptr) c->bridge->freezeFn(rt).call(rt, o);
  else rt.global().getPropertyAsObject(rt, "Object").getPropertyAsFunction(rt, "freeze").call(rt, o);
  jsi::Value out(rt, o);
  if (s != nullptr) s->now.emplace(ver, Kept(rt, out));
  return out;
}

// A list of rows (XTR_ROWS): within a reader, the function's last array if the versions are the same; otherwise a new
// frozen array with the Rows prototype, whose rows come from rowObject.
jsi::Value rowList(Frame &m, const XtrValue &v, const XtrType *t) {
  jsi::Runtime &rt = m.rt;
  const XtrValue *e = static_cast<const XtrValue *>(v.array.ptr);
  const size_t n = v.array.len;
  RowCall *c = m.rows;
  RowScope::Last *last = nullptr;
  if (c != nullptr && c->scope != nullptr && t == c->f->ret_type) {
    size_t k = 0;
    last = &c->scope->lastOf(c->f, c->run, k);
    if (last->same(e, n)) return jsi::Value(rt, last->array->v);
    // The same list as an earlier call of this run (the same arguments twice): that array, kept for this call too.
    const std::vector<RowScope::Last> &lists = c->scope->last[c->f];
    for (size_t j = 0; j < k; j++) {
      if (!lists[j].same(e, n)) continue;
      last->versions = lists[j].versions;
      last->rows.clear();
      for (const Kept &r : lists[j].rows) last->rows.emplace_back(rt, r.v);
      last->array.emplace(rt, lists[j].array->v);
      return jsi::Value(rt, last->array->v);
    }
  }
  jsi::Array a(rt, n);
  std::vector<uint64_t> versions;
  std::vector<Kept> rows;
  if (last != nullptr) {
    versions.reserve(n);
    rows.reserve(n);
    c->previous = last->array ? last : nullptr;
    c->previousAt.clear();
  }
  for (size_t i = 0; i < n; i++) {
    jsi::Value row = rowObject(m, e[i], t->elem);
    if (last != nullptr) {
      versions.push_back(rowVersion(e[i]));
      rows.emplace_back(rt, row);
    }
    a.setValueAtIndex(rt, i, std::move(row));
  }
  if (c != nullptr) c->previous = nullptr;
  jsi::Value out = finishRows(m).call(rt, a);
  if (last != nullptr) {
    last->versions = std::move(versions);
    last->rows = std::move(rows);
    last->array.emplace(rt, out);
  }
  return out;
}

// Creates the JS value of an XtrValue of shape t (a result: its memory belongs to Rust, in the output arena).
// Objects are created as in JS: an Array with its elements, an object with the fields in declaration
// order, a Map with its entries in order (Map.prototype.set) and a Set with new Set(array) (keeps -0 like Hermes).
jsi::Value createValue(Frame &m, const XtrValue &v, const XtrType *t) {
  jsi::Runtime &rt = m.rt;
  if (t == nullptr) throw error(rt, m.fn, "missing type in the registry");
  ArrayType ta;
  if (arrayType(t->kind, ta)) {
    // A typed array from the output: the JS ArrayBuffer wraps its memory (and frees it when collected), without copying it.
    if (!ta.mut && m.output != nullptr && v.array.ptr != nullptr && m.reg->take_output_array != nullptr && m.reg->take_output_array(m.output, v.array.ptr)) {
      return wrap(rt, m.reg, t->kind, v.array);
    }
    return copyTyped(rt, ta, v.array);
  }
  switch (t->kind) {
    case XTR_I32: return jsi::Value(static_cast<int>(v.i32));
    case XTR_F64: return jsi::Value(v.f64);
    case XTR_BOOL: return jsi::Value(v.b);
    case XTR_STRING16: return jsString(rt, v.array.ptr, v.array.len);
    case XTR_DATE: return m.dates.create(rt, v);
    case XTR_RECORD: {
      const XtrRecordType *r = t->record;
      if (r == nullptr) throw error(rt, m.fn, "missing record type in the registry");
      return jsi::Value(rt, recordObject(m, r, v.record));
    }
    case XTR_ROW: return rowObject(m, v, t);
    case XTR_ROWS: return rowList(m, v, t);
    case XTR_LIST: {
      const XtrValue *e = static_cast<const XtrValue *>(v.array.ptr);
      jsi::Array a(rt, v.array.len);
      for (size_t i = 0; i < v.array.len; i++) a.setValueAtIndex(rt, i, createValue(m, e[i], t->elem));
      return jsi::Value(rt, a);
    }
    case XTR_SET: {
      // new Set(array), not add: Hermes (React Native 0.88/0.89) stores an Array's elements as they are (-0
      // included), and native code stores them like Hermes (TsnSet::add_raw); add would store -0 as 0.
      const XtrValue *e = static_cast<const XtrValue *>(v.array.ptr);
      jsi::Array a(rt, v.array.len);
      for (size_t i = 0; i < v.array.len; i++) a.setValueAtIndex(rt, i, createValue(m, e[i], t->elem));
      return rt.global().getPropertyAsFunction(rt, "Set").callAsConstructor(rt, a);
    }
    case XTR_MAP: {
      // Map.prototype.set: Hermes stores -0 as 0 in Map keys (also in new Map(pairs)), as native code does.
      jsi::Object o = rt.global().getPropertyAsFunction(rt, "Map").callAsConstructor(rt).getObject(rt);
      jsi::Function putEntry = intrinsic(rt, "Map", "set");
      const XtrValue *e = static_cast<const XtrValue *>(v.array.ptr);
      for (size_t i = 0; i < v.array.len; i++) putEntry.callWithThis(rt, o, createValue(m, e[2 * i], t->elem), createValue(m, e[2 * i + 1], t->value));
      return jsi::Value(rt, o);
    }
    case XTR_LITERALS: return createValue(m, v, t->elem);
    case XTR_TUPLE: {
      const XtrRecordType *r = t->record;
      if (r == nullptr) throw error(rt, m.fn, "missing tuple type in the registry");
      jsi::Array a(rt, r->count);
      for (uint32_t i = 0; i < r->count; i++) {
        const XtrType et = fieldType(r, i);
        a.setValueAtIndex(rt, i, createValue(m, v.record[i], &et));
      }
      return jsi::Value(rt, a);
    }
    case XTR_UNION: {
      const XtrRecordType *u = t->record;
      const int32_t k = v.record[0].i32;
      if (u == nullptr || u->fields == nullptr || k < 0 || static_cast<uint32_t>(k) >= u->count) throw error(rt, m.fn, "unknown union variant in the registry");
      return createValue(m, v.record[1], &u->fields[k]);
    }
    case XTR_OPTIONAL:
    case XTR_NULLABLE:
    case XTR_NULLISH: {
      const XtrValue *b = v.record;
      if (b[0].i32 == 0) return jsi::Value::undefined();
      if (b[0].i32 == 1) return jsi::Value::null();
      return createValue(m, b[1], t->elem);
    }
    default: throw error(rt, m.fn, "unknown return type in the registry");
  }
}

// A call's output arena (XtrRegistry.take_output): released on exit, also on an exception.
struct Arena {
  const XtrRegistry *reg;
  void *p;
  ~Arena() {
    if (p != nullptr) reg->free_output(p);
  }
};

// JS constructor of an error thrown by XTR code (XtrAbiError.code); nullptr if the code is not an error.
const char *errorCls(int32_t code) {
  switch (code) {
    case XTR_ERROR: return "Error";
    case XTR_EVAL_ERROR: return "EvalError";
    case XTR_RANGE_ERROR: return "RangeError";
    case XTR_REFERENCE_ERROR: return "ReferenceError";
    case XTR_SYNTAX_ERROR: return "SyntaxError";
    case XTR_TYPE_ERROR: return "TypeError";
    case XTR_URI_ERROR: return "URIError";
    default: return nullptr;
  }
}

// Owner of an array returned by Rust; the JS ArrayBuffer frees it when collected.
class Output : public jsi::MutableBuffer {
 public:
  Output(const XtrRegistry *reg, uint8_t type, XtrArray a, size_t elem) : reg_(reg), type_(type), a_(a), elem_(elem) {}
  ~Output() override { reg_->free_array(type_, a_); }
  size_t size() const override { return a_.len * elem_; }
  uint8_t *data() override { return static_cast<uint8_t *>(a_.ptr); }

 private:
  const XtrRegistry *reg_;
  uint8_t type_;
  XtrArray a_;
  size_t elem_;
};

jsi::Value wrap(jsi::Runtime &rt, const XtrRegistry *reg, uint8_t type, XtrArray a) {
  ArrayType t;
  arrayType(type, t);
  auto owner = std::make_shared<Output>(reg, type, a, t.bytes);  // from here on, the memory belongs to the MutableBuffer
  jsi::ArrayBuffer ab(rt, owner);
  // Hermes does not count a MutableBuffer's memory as its own: without telling it, the GC does not see the pressure
  // and Rust outputs pile up (measured: 1.6 GB after 200 outputs of 8 MB).
  ab.setExternalMemoryPressure(rt, owner->size());
  return rt.global().getPropertyAsFunction(rt, t.ctor).callAsConstructor(rt, jsi::Value(rt, ab));
}

// Copy of a Rust typed array passed to the console: a new ArrayBuffer with its bytes (Rust's memory
// is only valid during the call; in JS the console receives the live array, but formats it at that moment).
class CopiedBuffer : public jsi::MutableBuffer {
 public:
  CopiedBuffer(const uint8_t *p, size_t n) : bytes_(p, p + n) {}
  size_t size() const override { return bytes_.size(); }
  uint8_t *data() override { return bytes_.data(); }

 private:
  std::vector<uint8_t> bytes_;
};

jsi::Value copyTyped(jsi::Runtime &rt, const ArrayType &t, XtrArray a) {
  jsi::Function ctor = rt.global().getPropertyAsFunction(rt, t.ctor);
  if (a.len == 0) return ctor.callAsConstructor(rt, 0);
  auto copy = std::make_shared<CopiedBuffer>(static_cast<const uint8_t *>(a.ptr), a.len * t.bytes);
  jsi::ArrayBuffer ab(rt, copy);
  return ctor.callAsConstructor(rt, jsi::Value(rt, ab));
}

// console.log/info/warn/error/debug from native code. While a call lasts, the bridge sets this
// host on the thread (XtrRegistry.set_host): the Rust code calls it with the arguments, here they are converted to JS values and
// globalThis.console[method] is called with this = console, as the same .xtr.ts would in JS. That way the destination
// (Metro in development; os_log/logcat through React Native's nativeLoggingHook in Release) and the format (the
// engine's) are those of JS. A console exception does not cross the Rust code: it is stored, native code ends with a
// panic and invoke() rethrows the original exception.
struct Console {
  XtrHost host;
  jsi::Runtime *rt;
  // The exceptions the console threw during this call, in order: native code may catch them with an XTR
  // catch and carry on, so all of them are stored; the one that leaves the function (XTR_HOST_THROW(n, …)) is rethrown.
  std::vector<std::exception_ptr> errors;
  // This call's Intl objects, by class, locales and options: native code creates one with new and uses it
  // for every format/compare; with the same arguments, the JS object gives the same results.
  std::unordered_map<std::string, jsi::Object> intl;
};

// The JS class of a thrown value, the most specific one (XTR_ERROR … XTR_URI_ERROR), or XTR_OTHER_VALUE.
int32_t thrownClass(jsi::Runtime &rt, const jsi::Value &v) {
  static const char *const CLASSES[] = {"EvalError", "RangeError", "ReferenceError", "SyntaxError", "TypeError", "URIError"};
  if (!v.isObject()) return XTR_OTHER_VALUE;
  jsi::Object o = v.getObject(rt);
  for (int32_t k = 0; k < 6; k++) {
    if (o.instanceOf(rt, rt.global().getPropertyAsFunction(rt, CLASSES[k]))) return XTR_EVAL_ERROR + k;
  }
  return o.instanceOf(rt, rt.global().getPropertyAsFunction(rt, "Error")) ? XTR_ERROR : XTR_OTHER_VALUE;
}

const char *const CONSOLE_METHODS[] = {"log", "info", "warn", "error", "debug"};

jsi::Value consoleValue(jsi::Runtime &rt, const XtrLogArg &a) {
  ArrayType t;
  if (arrayType(a.type, t) && !t.mut) return copyTyped(rt, t, a.value.array);
  switch (a.type) {
    case XTR_I32: return jsi::Value(static_cast<int>(a.value.i32));
    case XTR_F64: return jsi::Value(a.value.f64);
    case XTR_BOOL: return jsi::Value(a.value.b);
    case XTR_STRING:
      return jsi::String::createFromUtf8(rt, static_cast<const uint8_t *>(a.value.array.ptr), a.value.array.len);
    case XTR_STRING16: return jsString(rt, a.value.array.ptr, a.value.array.len);
    case XTR_RECORD:
      if (a.record != nullptr) return createRecord(rt, a.record, a.value.record);
      break;
    case XTR_ROW:
      // A row of a table: its record, frozen, as JavaScript passes the table's frozen row (xtr_abi.h, XtrLogArg).
      if (a.record != nullptr) {
        jsi::Value o = createRecord(rt, a.record, a.value.record);
        rt.global().getPropertyAsObject(rt, "Object").getPropertyAsFunction(rt, "freeze").call(rt, o);
        return o;
      }
      break;
    default: break;
  }
  throw jsi::JSError(rt, "__xtr: unknown console argument type in the registry");
}

int32_t invokeConsole(void *ctx, uint8_t method, const XtrLogArg *args, uint32_t count) {
  auto *c = static_cast<Console *>(ctx);
  try {
    jsi::Runtime &rt = *c->rt;
    if (method > XTR_CONSOLE_DEBUG) throw jsi::JSError(rt, "__xtr: unknown console method in the registry");
    // Read on every call, as in JS: the app may have changed console or its methods.
    jsi::Object consoleLog = rt.global().getPropertyAsObject(rt, "console");
    jsi::Function f = consoleLog.getPropertyAsFunction(rt, CONSOLE_METHODS[method]);
    std::vector<jsi::Value> vs;
    vs.reserve(count);
    for (uint32_t i = 0; i < count; i++) vs.push_back(consoleValue(rt, args[i]));
    f.callWithThis(rt, consoleLog, static_cast<const jsi::Value *>(vs.data()), vs.size());
    return 0;
  } catch (jsi::JSError &e) {
    c->errors.push_back(std::current_exception());
    int32_t cls = XTR_OTHER_VALUE;
    try {
      cls = thrownClass(*c->rt, e.value());
    } catch (...) {
    }
    return XTR_HOST_THROW(c->errors.size(), cls);
  } catch (...) {
    // A C++ exception (from JSI, not JS): XTR code sees it as a value that is not an error.
    c->errors.push_back(std::current_exception());
    return XTR_HOST_THROW(c->errors.size(), XTR_OTHER_VALUE);
  }
}

// String operations that depend on the engine's Unicode tables (XTR_STRING_* in xtr_abi.h). If the platform
// provides the same function Hermes calls (xtr_set_platform_string_op: JNI on Android), that one, without going through JS; otherwise,
// the same String.prototype.<method> the .xtr.ts would use in JS is called (read on every call, as in JS), and the
// result comes back through the sink without going through UTF-8.
int32_t operateString(void *ctx, uint8_t op, const uint16_t *text, size_t len, int32_t arg, void *sink, XtrSink sinkFn) {
  auto *c = static_cast<Console *>(ctx);
  if (op <= XTR_STRING_NORMALIZE) {
    XtrPlatformStringOp p = xtr_platform_string_op();
    if (p != nullptr && p(op, text, len, arg, sink, sinkFn) == 0) return 0;
  }
  try {
    jsi::Runtime &rt = *c->rt;
    jsi::Value r;
    if (op == XTR_STRING_ERROR_MESSAGE || op == XTR_STRING_ERROR_NAME) {
      // message/name of exception number arg that the host stored (what the console threw).
      if (arg < 1 || static_cast<size_t>(arg) > c->errors.size()) return 1;
      try {
        std::rethrow_exception(c->errors[arg - 1]);
      } catch (jsi::JSError &e) {
        if (!e.value().isObject()) return 1;
        r = e.value().getObject(rt).getProperty(rt, op == XTR_STRING_ERROR_MESSAGE ? "message" : "name");
      } catch (...) {
        return 1;
      }
    } else {
      static const char *const METHODS[] = {"toUpperCase", "toLowerCase", "normalize"};
      static const char *const SHAPES[] = {"NFC", "NFD", "NFKC", "NFKD"};
      if (op > XTR_STRING_NORMALIZE || (op == XTR_STRING_NORMALIZE && (arg < 0 || arg > 3))) throw jsi::JSError(rt, "__xtr: unknown string operation in the registry");
      jsi::Object proto = rt.global().getPropertyAsObject(rt, "String").getPropertyAsObject(rt, "prototype");
      jsi::Function m = proto.getPropertyAsFunction(rt, METHODS[op]);
      // this is the string (a primitive value): m.call(text, …), as JS does with "text".toUpperCase().
      jsi::Function call = m.getPropertyAsFunction(rt, "call");
      jsi::Value s = jsString(rt, text, len);
      if (op == XTR_STRING_NORMALIZE) {
        r = call.callWithThis(rt, m, s, jsi::String::createFromAscii(rt, SHAPES[arg]));
      } else {
        r = call.callWithThis(rt, m, s);
      }
    }
    if (!r.isString()) return 1;
    auto cb = [sink, sinkFn](bool ascii, const void *data, size_t num) { sinkFn(sink, ascii, data, num); };
    r.getString(rt).getStringData(rt, cb);
    return 0;
  } catch (jsi::JSError &e) {
    c->errors.push_back(std::current_exception());
    int32_t cls = XTR_OTHER_VALUE;
    try {
      cls = thrownClass(*c->rt, e.value());
    } catch (...) {
    }
    return XTR_HOST_THROW(c->errors.size(), cls);
  } catch (...) {
    c->errors.push_back(std::current_exception());
    return XTR_HOST_THROW(c->errors.size(), XTR_OTHER_VALUE);
  }
}

// ---- Intl and locale-dependent methods (XtrHost.intl) ----
// Native code has no locale data: each operation calls the same JS method the .xtr.ts would use in JS
// (read on every call, as in JS), on the JS thread, and the result comes back as text or a number. So it is Hermes's
// on that device (Foundation on iOS, ICU/java.text on Android), with its locale and time zone.

const char *const CLASSES_INTL[] = {"NumberFormat", "DateTimeFormat", "Collator"};

jsi::Value intlValue(jsi::Runtime &rt, const XtrLogArg &a) {
  if (a.type == XTR_VOID) return jsi::Value::undefined();
  if (a.type == XTR_DATE_VALUE) return rt.global().getPropertyAsFunction(rt, "Date").callAsConstructor(rt, a.value.f64);
  return consoleValue(rt, a);
}

// The key of an Intl object in the call's cache: its class, its locales and its options, byte for byte.
void intlKey(std::string &k, const XtrLogArg &a) {
  auto bytes = [&](const void *p, size_t n) {
    k.append(reinterpret_cast<const char *>(&n), sizeof n);
    if (n > 0) k.append(static_cast<const char *>(p), n);
  };
  k.push_back(static_cast<char>(a.type));
  switch (a.type) {
    case XTR_I32: bytes(&a.value.i32, sizeof a.value.i32); break;
    case XTR_F64: bytes(&a.value.f64, sizeof a.value.f64); break;
    case XTR_BOOL: k.push_back(a.value.b ? 1 : 0); break;
    case XTR_STRING16: bytes(a.value.array.ptr, a.value.array.len * 2); break;
    case XTR_RECORD:
      if (a.record == nullptr) break;
      for (uint32_t i = 0; i < a.record->count; i++) {
        const char *n = a.record->field_names[i];
        bytes(n, std::strlen(n));
        const uint8_t t = a.record->field_types[i];
        const XtrValue &v = a.value.record[i];
        k.push_back(static_cast<char>(t));
        if (t == XTR_STRING16) bytes(v.array.ptr, v.array.len * 2);
        else if (t == XTR_F64) bytes(&v.f64, sizeof v.f64);
        else if (t == XTR_I32) bytes(&v.i32, sizeof v.i32);
        else if (t == XTR_BOOL) k.push_back(v.b ? 1 : 0);
      }
      break;
    default: break;
  }
}

// The sign of a NaN. Hermes canonicalizes every number entering through JSI (jsi::Value(double)) to +NaN (0x7ff8…), but
// its own NaN (the global NaN, that of 0/0, the one operations propagate) may carry the sign (0xfff8…), and Android's
// Intl writes it ("-NaN"). A signed NaN argument cannot cross JSI: it is produced in JS, with Hermes's NaN.
bool signedNan(const XtrLogArg &a) {
  return a.type == XTR_F64 && std::isnan(a.value.f64) && std::signbit(a.value.f64);
}

// f.call(vs[0], vs[1], …) with Hermes's NaN at each position i whose bit i is set in `sign` (at most 5 values).
jsi::Value invokeWithNaN(jsi::Runtime &rt, const jsi::Function &f, std::vector<jsi::Value> &vs, uint32_t sign) {
  static const char *const SOURCE =
      "(function (f, s, t, a, b, c, d) { if (s & 1) t = NaN; if (s & 2) a = NaN; if (s & 4) b = NaN; if (s & 8) c = NaN;"
      " if (s & 16) d = NaN; return Function.prototype.call.call(f, t, a, b, c, d); })";
  jsi::Function bridge = rt.evaluateJavaScript(std::make_shared<jsi::StringBuffer>(SOURCE), "xtr-intl-nan").getObject(rt).getFunction(rt);
  std::vector<jsi::Value> as;
  as.reserve(7);
  as.emplace_back(rt, f);
  as.emplace_back(static_cast<double>(sign));
  for (size_t i = 0; i < 5; i++) as.push_back(i < vs.size() ? std::move(vs[i]) : jsi::Value::undefined());
  return bridge.call(rt, static_cast<const jsi::Value *>(as.data()), as.size());
}

// m.call(thisArg, ...args): this may be a primitive value (a number, a string), as in JS. `sign`: the positions
// of vs (this included) that are a signed NaN.
jsi::Value invokeMethod(jsi::Runtime &rt, const char *ctor, const char *name, std::vector<jsi::Value> &vs, uint32_t sign = 0) {
  jsi::Function m = rt.global().getPropertyAsObject(rt, ctor).getPropertyAsObject(rt, "prototype").getPropertyAsFunction(rt, name);
  if (sign != 0) return invokeWithNaN(rt, m, vs, sign);
  return m.getPropertyAsFunction(rt, "call").callWithThis(rt, m, static_cast<const jsi::Value *>(vs.data()), vs.size());
}

/**
 * The XtrHost.intl operation op on the JS thread. `cache`: the call's Intl objects (NULL: one is created for each
 * operation). Returns 0 with the result (the text through sinkFn, or the number in *num), or the class of what it threw with its
 * message through sinkFn (see xtr_abi.h).
 */
int32_t intlInJs(jsi::Runtime &rt, std::unordered_map<std::string, jsi::Object> *cache, uint8_t op, const XtrLogArg *args, uint32_t count, double *num, void *sink, XtrSink sinkFn) {
  auto text = [&](const jsi::Value &v) {
    auto cb = [sink, sinkFn](bool ascii, const void *data, size_t n) { sinkFn(sink, ascii, data, n); };
    v.getString(rt).getStringData(rt, cb);
  };
  try {
    auto arg = [&](uint32_t i) { return i < count ? intlValue(rt, args[i]) : jsi::Value::undefined(); };
    auto list = [&](uint32_t from, uint32_t n) {
      std::vector<jsi::Value> vs;
      vs.reserve(n);
      for (uint32_t i = from; i < from + n; i++) vs.push_back(arg(i));
      return vs;
    };
    // The positions of list(from, n) that are a signed NaN (see signedNan).
    auto sign = [&](uint32_t from, uint32_t n) {
      uint32_t s = 0;
      for (uint32_t i = from; i < from + n && i < count; i++) {
        if (signedNan(args[i])) s |= 1u << (i - from);
      }
      return s;
    };
    jsi::Value r;
    switch (op) {
      case XTR_INTL_NUMBER_TO_LOCALE_STRING: {
        auto vs = list(0, 3);
        r = invokeMethod(rt, "Number", "toLocaleString", vs, sign(0, 3));
        break;
      }
      case XTR_INTL_DATE_TO_LOCALE_STRING:
      case XTR_INTL_DATE_TO_LOCALE_DATE_STRING:
      case XTR_INTL_DATE_TO_LOCALE_TIME_STRING: {
        static const char *const M[] = {"toLocaleString", "toLocaleDateString", "toLocaleTimeString"};
        auto vs = list(0, 3);
        r = invokeMethod(rt, "Date", M[op - XTR_INTL_DATE_TO_LOCALE_STRING], vs);
        break;
      }
      case XTR_INTL_LOCALE_COMPARE: {
        auto vs = list(0, 4);
        r = invokeMethod(rt, "String", "localeCompare", vs);
        break;
      }
      case XTR_INTL_TO_LOCALE_UPPER_CASE:
      case XTR_INTL_TO_LOCALE_LOWER_CASE: {
        auto vs = list(0, 2);
        r = invokeMethod(rt, "String", op == XTR_INTL_TO_LOCALE_UPPER_CASE ? "toLocaleUpperCase" : "toLocaleLowerCase", vs);
        break;
      }
      case XTR_INTL_NEW:
      case XTR_INTL_FORMAT:
      case XTR_INTL_COMPARE: {
        if (count < 3 || args[0].type != XTR_I32 || args[0].value.i32 < 0 || args[0].value.i32 > XTR_INTL_COLLATOR) {
          throw jsi::JSError(rt, "__xtr: unknown Intl operation in the registry");
        }
        const char *cls = CLASSES_INTL[args[0].value.i32];
        std::string k;
        for (uint32_t i = 0; i < 3; i++) intlKey(k, args[i]);
        std::optional<jsi::Object> ownField;
        jsi::Object *obj = nullptr;
        if (cache != nullptr) {
          auto it = cache->find(k);
          if (it != cache->end()) obj = &it->second;
        }
        if (obj == nullptr) {
          jsi::Function ctor = rt.global().getPropertyAsObject(rt, "Intl").getPropertyAsFunction(rt, cls);
          jsi::Value l = arg(1);
          jsi::Value o = arg(2);
          jsi::Object updated = ctor.callAsConstructor(rt, l, o).getObject(rt);
          if (cache != nullptr) {
            obj = &cache->emplace(std::move(k), std::move(updated)).first->second;
          } else {
            ownField.emplace(std::move(updated));
            obj = &*ownField;
          }
        }
        if (op == XTR_INTL_NEW) return 0;
        // format and compare are getters that return a function bound to the object (like `nf.format` in JS).
        jsi::Function f = obj->getProperty(rt, op == XTR_INTL_FORMAT ? "format" : "compare").getObject(rt).getFunction(rt);
        auto vs = list(3, op == XTR_INTL_FORMAT ? 1 : 2);
        const uint32_t s = sign(3, op == XTR_INTL_FORMAT ? 1 : 2);
        if (s != 0) {
          vs.insert(vs.begin(), jsi::Value::undefined());
          r = invokeWithNaN(rt, f, vs, s << 1);
        } else {
          r = f.call(rt, static_cast<const jsi::Value *>(vs.data()), vs.size());
        }
        break;
      }
      default: throw jsi::JSError(rt, "__xtr: unknown Intl operation in the registry");
    }
    if (r.isString()) {
      text(r);
      return 0;
    }
    if (r.isNumber()) {
      *num = r.getNumber();
      return 0;
    }
    return XTR_OTHER_VALUE;
  } catch (jsi::JSError &e) {
    try {
      const int32_t cls = thrownClass(rt, e.value());
      if (cls == XTR_OTHER_VALUE) return XTR_OTHER_VALUE;
      jsi::Value m = e.value().getObject(rt).getProperty(rt, "message");
      if (!m.isString()) return XTR_OTHER_VALUE;
      text(m);
      return cls;
    } catch (...) {
      return XTR_OTHER_VALUE;
    }
  } catch (...) {
    return XTR_OTHER_VALUE;
  }
}

int32_t operateIntl(void *ctx, uint8_t op, const XtrLogArg *args, uint32_t count, double *num, void *sink, XtrSink sinkFn) {
  auto *c = static_cast<Console *>(ctx);
  return intlInJs(*c->rt, &c->intl, op, args, count, num, sink, sinkFn);
}

// A parameter that allows undefined (`x?: T`, `x = d`, `T | undefined`): if it is among the last ones, JS may omit it.
bool allowsMissing(uint8_t kind) { return kind == XTR_OPTIONAL || kind == XTR_NULLISH; }

// The arguments of a call from JS. A method of an exported class (XTR_FN_METHOD) receives the instance as
// JS `this`, which is its parameter 0 (`receiver`); the rest come after.
struct Args {
  const jsi::Value *receiver;
  const jsi::Value *v;
  size_t n;
  size_t count() const { return n + (receiver != nullptr ? 1 : 0); }
  const jsi::Value &operator[](size_t k) const { return receiver == nullptr ? v[k] : k == 0 ? *receiver : v[k - 1]; }
};

void checkArity(jsi::Runtime &rt, const XtrFunction *f, size_t count) {
  uint32_t minimum = f->arity;
  while (minimum > 0 && allowsMissing(f->params[minimum - 1])) minimum--;
  if (count > f->arity || count < minimum) {
    // A method does not count its instance (the call's `this`).
    const uint32_t that = (f->flags & XTR_FN_METHOD) != 0 ? 1 : 0;
    const uint32_t ar = f->arity - that, mi = minimum - that;
    const std::string expectedValues = mi == ar ? std::to_string(ar) : std::to_string(mi) + " to " + std::to_string(ar);
    throw error(rt, f->name, "expects " + expectedValues + (ar == 1 ? " argument" : " arguments") + ", got " + std::to_string(count - that));
  }
}

/**
 * Reads the JS arguments into `in`. Typed arrays are read without copying; with `copyTo` (an async function, see
 * xtr_async.h) they are copied into the task. Strings and nested values are always copied, into the frame's memory
 * (the call's or the task's), which does not move afterwards.
 */
void readArguments(Frame &frame, const XtrFunction *f, const Args &args, XtrValue *in, xtr::XtrTask *copyTo) {
  jsi::Runtime &rt = frame.rt;
  const size_t count = args.count();
  const jsi::Value missing;  // an argument JS did not pass (checkArity: only parameters that allow undefined)
  for (uint32_t k = 0; k < f->arity; k++) {
    const char *p = f->param_names[k];
    if (k >= count) {
      // A changing parameter never allows undefined (the compiler rejects it): this one is not written back.
      if (frame.writeback != nullptr) {
        frame.writeback->param = k;
        frame.writeback->writes = false;
        frame.writeback->root = &in[k];
      }
      readValue(frame, missing, f->param_types[k], in[k], p);
      continue;
    }
    ArrayType ta;
    if (arrayType(f->params[k], ta)) {
      XtrArray a = readArray(rt, args[k], ta.ctor, ta.bytes, f->name, p);
      if (copyTo == nullptr) {
        in[k].array = a;
      } else {
        if (ta.mut) throw error(rt, f->name, "an async function cannot write an array in place (registry mismatch)");
        copyTo->copyArray(k, a.ptr, a.len, ta.bytes);
      }
      continue;
    }
    switch (f->params[k]) {
      case XTR_I32: in[k].i32 = readI32(rt, args[k], f->name, p); break;
      case XTR_F64: in[k].f64 = readF64(rt, args[k], f->name, p); break;
      case XTR_BOOL: in[k].b = readBool(rt, args[k], f->name, p); break;
      case XTR_STRING16: {
        if (!args[k].isString()) throw error(rt, f->name, std::string("\"") + p + "\" must be a string");
        if (f->param_flags != nullptr && (f->param_flags[k] & XTR_PARAM_STRING_REF) != 0) {
          // By reference: not a single copy here; Rust reads the units if it needs them (JsString::readUnits).
          if (copyTo != nullptr) throw error(rt, f->name, "an async function cannot take a string by reference (registry mismatch)");
          JsString &c = frame.strings.emplace_back(rt, args[k].getString(rt));
          in[k].array = {static_cast<XtrStringRef *>(&c), c.len};
          break;
        }
        std::u16string &t = frame.mem.texts.emplace_back();  // a deque: the earlier ones do not move
        units(rt, args[k].getString(rt), t);
        in[k].array = {t.empty() ? nullptr : const_cast<char16_t *>(t.data()), t.size()};
        break;
      }
      case XTR_HANDLE:
        // A native instance is only used on the JS thread: an async function does not receive one (the compiler rejects it).
        if (copyTo != nullptr) throw error(rt, f->name, "an async function cannot take an instance (registry mismatch)");
      {
        const Instance *readInst = nullptr;
        in[k].array = {readInstance(rt, args[k], f->param_types[k], f->name, p, &readInst), 0};
        frame.receive(k, readInst);
        break;
      }
      case XTR_RECORD:
      case XTR_LIST:
      case XTR_MAP:
      case XTR_SET:
      case XTR_OPTIONAL:
      case XTR_NULLABLE:
      case XTR_NULLISH:
      case XTR_DATE:
      case XTR_TUPLE:
      case XTR_UNION:
      case XTR_LITERALS:
        if (copyTo != nullptr && writeBack(f, k)) throw error(rt, f->name, "an async function cannot change its arguments (registry mismatch)");
        if (frame.writeback != nullptr) {
          frame.writeback->param = k;
          frame.writeback->writes = writeBack(f, k);
          frame.writeback->root = &in[k];
        }
        readValue(frame, args[k], f->param_types[k], in[k], p);
        break;
      default: throw error(rt, f->name, "unknown parameter type in the registry");
    }
  }
}

/**
 * Puts an error's XTR frames (XtrAbiError.stack: where it was created in the .xtr.ts and the calls it propagated through)
 * into the `stack` of the JS error `e` before throwing it (docs/crash-reporting.md). This is done by globalThis.__xtrStack, defined by
 * each .xtr.ts's JS wrapper (transform.ts, STACK_ERRORS): the header of `e` (`RangeError: …`), the XTR frames
 * and Hermes's frames from the native call (those of a `new Error()` created here: `at areaOf (native)` and its
 * caller). Only on the error path. Without the wrapper, or if anything fails, `e` stays as it was: the error never changes.
 */
void withStack(jsi::Runtime &rt, jsi::Value &e, const char *stack) {
  if (stack == nullptr || !e.isObject()) return;
  try {
    jsi::Value f = rt.global().getProperty(rt, "__xtrStack");
    if (!f.isObject() || !f.getObject(rt).isFunction(rt)) return;
    jsi::Value ref = rt.global().getPropertyAsFunction(rt, "Error").callAsConstructor(rt);
    f.getObject(rt).getFunction(rt).call(rt, e, jsi::String::createFromUtf8(rt, stack), ref);
  } catch (jsi::JSError &) {
  }
}

/**
 * The result of a call (synchronous or async) as a JS value, or throws its error. `rethrowHost(n)` throws the
 * exception number n the console stored. Frees the error's messages (and sets them to NULL); a returned array or string
 * becomes JS-owned (`*delivered = true`). Nested values are read from the output arena, which is freed by
 * whoever took it.
 */
jsi::Value result(Frame &frame, const XtrRegistry *reg, const XtrFunction *f, XtrAbiError &err, XtrValue &out, const std::function<void(uint32_t)> &rethrowHost,
                     bool *delivered) {
  jsi::Runtime &rt = frame.rt;
  // The exact message (UTF-16) of a JS error; freed on leaving here no matter what.
  struct Message16 {
    const XtrRegistry *reg;
    XtrAbiError &err;
    ~Message16() {
      if (err.message16 != nullptr) reg->free_array(XTR_STRING16, {err.message16, err.message16_len});
      err.message16 = nullptr;
    }
  } message16{reg, err};
  // The error's XTR frames (ABI 8), also freed no matter what.
  struct Stack {
    const XtrRegistry *reg;
    XtrAbiError &err;
    ~Stack() {
      reg->free_error(err.stack);
      err.stack = nullptr;
    }
  } stack{reg, err};
  // A console exception that XTR code did not catch: the same one, as in JS.
  if (const uint32_t n = XTR_HOST_THROWN(err.code); n != 0 && err.code != XTR_OK) {
    reg->free_error(err.message);
    err.message = nullptr;
    rethrowHost(n);
    throw error(rt, f->name, "unknown console exception in the registry");
  }
  if (err.code != XTR_OK) {
    const bool withMessage = err.message != nullptr;
    std::string msg = withMessage ? err.message : "";
    reg->free_error(err.message);
    err.message = nullptr;
    // An error of a custom error class: the JS wrapper's factory (transform.ts, ERROR_FACTORY) creates
    // `new E(...arguments)` with the module's own class, like the JavaScript version.
    if (err.code == XTR_CUSTOM_ERROR) {
      jsi::Value factory = rt.global().getProperty(rt, "__xtrMakeError");
      if (err.message16 != nullptr && factory.isObject() && factory.getObject(rt).isFunction(rt)) {
        jsi::Value e = factory.getObject(rt).getFunction(rt).call(rt, jsString(rt, err.message16, err.message16_len));
        withStack(rt, e, err.stack);
        throw jsi::JSError(rt, std::move(e));
      }
      throw error(rt, f->name, "a custom error class without its JavaScript module: " + msg);
    }
    // An error thrown by XTR code: the same as in the JavaScript version, `new RangeError(msg)` (or whichever class
    // it is) created here, so its `stack` is that of the call from JS (without the native frames).
    if (const char *cls = errorCls(err.code)) {
      jsi::Function ctor = rt.global().getPropertyAsFunction(rt, cls);
      jsi::Value e = err.message16 != nullptr ? ctor.callAsConstructor(rt, jsString(rt, err.message16, err.message16_len))
                     : withMessage                ? ctor.callAsConstructor(rt, jsi::String::createFromUtf8(rt, msg))
                                                 : ctor.callAsConstructor(rt);
      withStack(rt, e, err.stack);
      throw jsi::JSError(rt, std::move(e));
    }
    // A Rust panic (a native code failure, not a JS error) arrives as an Error with the panic's text.
    throw error(rt, f->name, "Rust panic: " + (withMessage ? msg : std::string("error without a message")));
  }
  ArrayType tr;
  if (arrayType(f->ret, tr) && !tr.mut) {
    *delivered = true;  // from here on, the memory belongs to the MutableBuffer (even if wrapping throws)
    return wrap(rt, reg, f->ret, out.array);
  }
  if (f->ret == XTR_STRING16) {
    *delivered = true;
    // A reference to a parameter (XTR_STRING_REF_LEN): the same JS string; it is not Rust memory.
    if (out.array.len == XTR_STRING_REF_LEN) return jsString(rt, out.array.ptr, out.array.len);
    // The Rust string is copied into a JS one and freed (also if creating it throws).
    struct Release {
      const XtrRegistry *reg;
      XtrArray a;
      ~Release() { reg->free_array(XTR_STRING16, a); }
    } freeFn{reg, out.array};
    return jsString(rt, out.array.ptr, out.array.len);
  }
  switch (f->ret) {
    case XTR_VOID: return jsi::Value::undefined();
    case XTR_I32: return jsi::Value(static_cast<int>(out.i32));
    case XTR_F64: return jsi::Value(out.f64);
    case XTR_BOOL: return jsi::Value(out.b);
    case XTR_RECORD:
    case XTR_LIST:
    case XTR_MAP:
    case XTR_SET:
    case XTR_OPTIONAL:
    case XTR_NULLABLE:
    case XTR_NULLISH:
    case XTR_DATE:
    case XTR_TUPLE:
    case XTR_UNION:
    case XTR_LITERALS:
    case XTR_ROW:
    case XTR_ROWS: return createValue(frame, out, f->ret_type);
    case XTR_HANDLE: {
      // The instance a constructor created: from here on it belongs to the object's native state (which queues it when collected).
      *delivered = true;
      auto inst = std::make_shared<Instance>(reg->free_handle, out.array.ptr, f->ret_type != nullptr ? f->ret_type->record : nullptr);
      if (frame.target == nullptr || reg->free_handle == nullptr) throw error(rt, f->name, "an instance without its object (registry mismatch)");
      frame.target->setNativeState(rt, inst);
      reportPressure(rt, reg, *frame.target, inst.get());
      return jsi::Value::undefined();
    }
    default: throw error(rt, f->name, "unknown return type in the registry");
  }
}

/**
 * A JS object (or, inside one, a Map, Set or record) with the shape of a record, Array, Map or Set; also an optional of
 * one (`q?: Q`, `T[] | null`): when present, it is the same JS object and counts for aliasing.
 */
bool isObject(const XtrType *t) {
  if (t != nullptr && (t->kind == XTR_OPTIONAL || t->kind == XTR_NULLABLE || t->kind == XTR_NULLISH)) return isObject(t->elem);
  return xtr::writebackObject(t);
}

/** t contains objects (elements, fields or values that are objects). */
bool withObjects(const XtrType *t) {
  if (t == nullptr) return false;
  if (t->kind == XTR_LIST || t->kind == XTR_SET) return isObject(t->elem);
  if (t->kind == XTR_MAP) return isObject(t->value);
  if (t->kind == XTR_RECORD) {
    for (uint32_t i = 0; i < t->record->count; i++) {
      const XtrType ft = xtr::writebackField(t->record, i);
      if (isObject(&ft)) return true;
    }
  }
  return false;
}

/**
 * Prepares a call's write-back (before reading the arguments): which alias check is needed.
 * Returns false if the function has no written-back parameters.
 */
bool prepareWriteBack(jsi::Runtime &rt, const XtrFunction *f, const Args &args, WriteBack &v) {
  const size_t count = args.count();
  bool found = false, inside = false;
  uint32_t objects = 0;
  for (uint32_t k = 0; k < f->arity; k++) {
    if (isObject(f->param_types[k])) objects++;
    if (!writeBack(f, k)) continue;
    // Only an Array, Map, Set or record is written back; an optional (37–39) is not (the compiler does not mark it).
    if (!xtr::writebackObject(f->param_types[k])) throw error(rt, f->name, "only an Array, Map, Set or record parameter can be written back (registry mismatch)");
    found = true;
    inside = inside || withObjects(f->param_types[k]);
  }
  if (!found) return false;
  v.f = f;
  if (inside) {
    v.mode = 2;
    v.seen.emplace(rt.global().getPropertyAsFunction(rt, "Map").callAsConstructor(rt).getObject(rt));
    v.get.emplace(intrinsic(rt, "Map", "get"));
    v.set.emplace(intrinsic(rt, "Map", "set"));
  } else if (objects > 1) {
    v.mode = 1;
    for (uint32_t k = 0; k < f->arity; k++) {
      if (writeBack(f, k) && k < count && args[k].isObject()) v.roots.emplace_back(k, args[k].getObject(rt));
    }
  }
  return true;
}

/** The xtr_writeback.h operations on the JS objects stored while reading the arguments. */
struct JsWriter {
  Frame &m;
  WriteBack &v;
  jsi::Object &obj(const XtrValue *slot) {
    auto it = v.objects.find(slot);
    if (it == v.objects.end()) throw error(m.rt, m.fn, "write-back: object not found (registry mismatch)");
    return it->second.o;
  }
  void length(const XtrValue *o, size_t n) { obj(o).setProperty(m.rt, "length", jsi::Value(static_cast<double>(n))); }
  void index(const XtrValue *o, size_t i, const XtrValue &x, const XtrType *t) {
    obj(o).getArray(m.rt).setValueAtIndex(m.rt, i, createValue(m, x, t));
  }
  void field(const XtrValue *o, uint32_t k, const XtrValue &x, const XtrType *t) {
    auto it = v.objects.find(o);
    if (it == v.objects.end() || it->second.rec == nullptr) throw error(m.rt, m.fn, "write-back: record not found (registry mismatch)");
    it->second.o.setProperty(m.rt, m.fields(it->second.rec)[k], createValue(m, x, t));
  }
  void erase(const XtrValue *o, const XtrValue &key, const XtrType *tk) {
    jsi::Object &c = obj(o);
    const bool map = c.instanceOf(m.rt, m.rt.global().getPropertyAsFunction(m.rt, "Map"));
    intrinsic(m.rt, map ? "Map" : "Set", "delete").callWithThis(m.rt, c, createValue(m, key, tk));
  }
  void putEntry(const XtrValue *o, const XtrValue &key, const XtrType *tk, const XtrValue *x, const XtrType *tx) {
    jsi::Object &c = obj(o);
    if (x != nullptr) {
      intrinsic(m.rt, "Map", "set").callWithThis(m.rt, c, createValue(m, key, tk), createValue(m, *x, tx));
    } else {
      intrinsic(m.rt, "Set", "add").callWithThis(m.rt, c, createValue(m, key, tk));
    }
  }
};

/** Releases what a call returned when it never reaches result() (the write-back threw). */
void release(const XtrRegistry *reg, const XtrFunction *f, XtrAbiError &err, XtrValue &out) {
  reg->free_error(err.message);
  err.message = nullptr;
  reg->free_error(err.stack);
  err.stack = nullptr;
  if (err.message16 != nullptr) reg->free_array(XTR_STRING16, {err.message16, err.message16_len});
  err.message16 = nullptr;
  ArrayType tr;
  if (err.code == XTR_OK && ((arrayType(f->ret, tr) && !tr.mut) || (f->ret == XTR_STRING16 && out.array.len != XTR_STRING_REF_LEN))) reg->free_array(f->ret, out.array);
  if (err.code == XTR_OK && f->ret == XTR_HANDLE && reg->free_handle != nullptr) reg->free_handle(out.array.ptr);
}

jsi::Value invoke(jsi::Runtime &rt, const XtrRegistry *reg, const XtrFunction *f, const Args &args, const jsi::Object *target = nullptr,
                  RowBridge *rows = nullptr) {
  // The instances the GC collected are freed here, on the JS thread, outside any other call; so are the readers of rows.
  if (loopDepth == 0) {
    releaseCollected();
    if (rows != nullptr) rows->drain();
  }
  struct Level {
    Level() { loopDepth++; }
    ~Level() { loopDepth--; }
  } level;
  checkArity(rt, f, args.count());
  XtrValue fixedOnes[8];
  std::vector<XtrValue> many;
  XtrValue *in = fixedOnes;
  if (f->arity > 8) {
    many.resize(f->arity);
    in = many.data();
  }
  // Strings and arguments that are not typed arrays are copied into this call's memory.
  xtr::XtrMemory mem;
  Frame frame{rt, f->name, mem, {}};
  frame.target = target;
  // A function that returns rows: the reader the core wrote into the shared memory (RowBridge::Signal), read now.
  RowCall rowCall;
  if (rows != nullptr) {
    const int32_t reader = rows->signal->cells[0];
    rowCall.bridge = rows;
    auto open = reader > 0 ? rows->scopes.find(reader) : rows->scopes.end();
    rowCall.scope = open != rows->scopes.end() ? &open->second : nullptr;
    rowCall.f = f;
    rowCall.run = rows->signal->cells[1];
    frame.rows = &rowCall;
  }
  // Written-back parameters: their JS objects and the values read (in[k] comes back with the final value).
  WriteBack writeback;
  const bool hasWriteBack = prepareWriteBack(rt, f, args, writeback);
  if (hasWriteBack) frame.writeback = &writeback;
  readArguments(frame, f, args, in, nullptr);
  frame.writeback = nullptr;
  checkAlias(rt, f, in);
  std::vector<XtrValue> before;
  if (hasWriteBack) before.assign(in, in + f->arity);
  XtrValue out{};
  if (f->ret == XTR_RECORD) {
    if (f->ret_record == nullptr) throw error(rt, f->name, "missing record type in the registry");
    out.record = frame.block(f->ret_record->count);
  }
  XtrAbiError err{XTR_OK, nullptr, nullptr, 0, nullptr};
  // This call's console host (only if the code uses console); the previous one is restored on return, because
  // the console may call another __xtr function (nested calls on the same thread).
  Console consoleLog{{nullptr, invokeConsole, operateString, operateIntl}, &rt, {}, {}};
  consoleLog.host.ctx = &consoleLog;
  const XtrHost *previous = reg->set_host != nullptr ? reg->set_host(&consoleLog.host) : nullptr;
  f->call(in, &out, &err);
  // The memory of the result's nested values: taken before running JS (which could call another function).
  Arena arena{reg, reg->take_output()};
  frame.reg = reg;
  frame.output = arena.p;
  if (reg->set_host != nullptr) reg->set_host(previous);
  // The received instances may have grown or shrunk: report their size to the GC (also if the call threw).
  for (uint32_t r = 0; r < frame.nReceived; r++) reportPressure(rt, reg, args[frame.receivedOnes[r].k].getObject(rt), frame.receivedOnes[r].i);
  for (const auto &r : frame.extraReceived) reportPressure(rt, reg, args[r.k].getObject(rt), r.i);
  // As in JS, changes to the parameters persist even if the function threw an error (not with a Rust panic, which
  // is not a JS error: then in[k] did not change and nothing is written). Before throwing the error or creating the
  // result, which could run JS.
  if (err.code != XTR_PANIC) {
    try {
      frame.dates.writeBackAll(rt);
    } catch (...) {
      release(reg, f, err, out);
      throw;
    }
  }
  if (hasWriteBack && err.code != XTR_PANIC) {
    try {
      JsWriter sink{frame, writeback};
      for (uint32_t k = 0; k < f->arity; k++) {
        if (writeBack(f, k)) xtr::xtrWriteBack(sink, f->param_types[k], &in[k], before[k], in[k]);
      }
    } catch (...) {
      release(reg, f, err, out);
      throw;
    }
  }
  bool delivered = false;
  return result(
      frame, reg, f, err, out,
      [&](uint32_t n) {
        if (n <= consoleLog.errors.size()) std::rethrow_exception(consoleLog.errors[n - 1]);
      },
      &delivered);
}

// ---------------------------------------------------------------- async functions
//
// See xtr_async.h. What lives in JS (each Promise's resolve/reject functions and the exceptions a task's
// console threw) is stored in a JS Map, global.__xtr.__pending (id → { resolve, reject, errors }), and not in
// C++: that way no jsi::Value ends up held by a worker thread or by a function the CallInvoker drops after
// destroying the runtime. The native part (copied arguments, result) goes in the XtrTask, which is freed on any thread.

using Async = xtr::XtrAsync<jsi::Runtime>;

jsi::Object pendingItems(jsi::Runtime &rt) {
  return rt.global().getPropertyAsObject(rt, "__xtr").getPropertyAsObject(rt, "__pending");
}

jsi::Value mapMethod(jsi::Runtime &rt, jsi::Object &map, const char *m, double id) {
  return map.getPropertyAsFunction(rt, m).callWithThis(rt, map, jsi::Value(id));
}

/** Stores in the task's entry a value the console threw; returns its number (1, 2…), or 0 if there is no entry. */
uint32_t saveThrown(jsi::Runtime &rt, uint64_t id, const jsi::Value &v) {
  jsi::Object map = pendingItems(rt);
  jsi::Value e = mapMethod(rt, map, "get", static_cast<double>(id));
  if (!e.isObject()) return 0;
  jsi::Object errors = e.getObject(rt).getPropertyAsObject(rt, "errors");
  errors.getPropertyAsFunction(rt, "push").callWithThis(rt, errors, v);
  return static_cast<uint32_t>(errors.getProperty(rt, "length").getNumber());
}

/** console.<method>(…) of a task, on the JS thread (State::consoleLog). */
int32_t consoleAsync(jsi::Runtime &rt, const xtr::XtrTask &t, uint8_t method, const std::vector<xtr::XtrConsoleArg> &args) {
  try {
    if (method > XTR_CONSOLE_DEBUG) throw jsi::JSError(rt, "__xtr: unknown console method in the registry");
    jsi::Object consoleLog = rt.global().getPropertyAsObject(rt, "console");
    jsi::Function fn = consoleLog.getPropertyAsFunction(rt, CONSOLE_METHODS[method]);
    std::vector<jsi::Value> vs;
    vs.reserve(args.size());
    for (const auto &a : args) vs.push_back(consoleValue(rt, a.arg));
    fn.callWithThis(rt, consoleLog, static_cast<const jsi::Value *>(vs.data()), vs.size());
    return 0;
  } catch (jsi::JSError &e) {
    int32_t cls = XTR_OTHER_VALUE;
    uint32_t n = 0;
    try {
      cls = thrownClass(rt, e.value());
      n = saveThrown(rt, t.id, e.value());
    } catch (...) {
    }
    return n == 0 ? 0 : XTR_HOST_THROW(n, cls);
  } catch (std::exception &e) {
    // A C++ exception (from JSI, not JS): reaches XTR code as a value that is not an error.
    uint32_t n = 0;
    try {
      n = saveThrown(rt, t.id, jsi::String::createFromUtf8(rt, e.what()));
    } catch (...) {
    }
    return n == 0 ? 0 : XTR_HOST_THROW(n, XTR_OTHER_VALUE);
  }
}

/** An Intl operation of a task, on the JS thread (State::intl): the text is copied for the worker thread. */
int32_t intlAsync(jsi::Runtime &rt, uint8_t op, const std::vector<xtr::XtrConsoleArg> &args, double *num, std::u16string *text) {
  std::vector<XtrLogArg> as;
  as.reserve(args.size());
  for (const auto &a : args) as.push_back(a.arg);
  XtrSink sink = [](void *s, bool ascii, const void *data, size_t n) {
    auto *t = static_cast<std::u16string *>(s);
    if (ascii) {
      const auto *b = static_cast<const uint8_t *>(data);
      t->append(b, b + n);
    } else {
      const auto *u = static_cast<const char16_t *>(data);
      t->append(u, u + n);
    }
  };
  // No cache: JS objects cannot be held by the task (it is freed on another thread); each operation creates its
  // own, with the same arguments, and gives the same result.
  return intlInJs(rt, nullptr, op, as.data(), static_cast<uint32_t>(as.size()), num, text, sink);
}

/**
 * toUpperCase/toLowerCase/normalize for a worker thread that lacks the platform function
 * (xtr_set_platform_string_op): on the JS thread, through String.prototype, like operateString. If it threw, XTR_OTHER_VALUE
 * (native code panics: String.prototype.toUpperCase of a string does not throw).
 */
int32_t stringAsync(jsi::Runtime &rt, uint8_t op, const std::u16string &text, int32_t arg, std::u16string *out) {
  Console c{{nullptr, nullptr, nullptr, nullptr}, &rt, {}, {}};
  XtrSink sink = [](void *s, bool ascii, const void *data, size_t n) {
    auto *t = static_cast<std::u16string *>(s);
    if (ascii) {
      const auto *b = static_cast<const uint8_t *>(data);
      t->append(b, b + n);
    } else {
      const auto *u = static_cast<const char16_t *>(data);
      t->append(u, u + n);
    }
  };
  int32_t code = operateString(&c, op, reinterpret_cast<const uint16_t *>(text.data()), text.size(), arg, out, sink);
  return code == 0 || code == 1 ? code : XTR_OTHER_VALUE;
}

/** On the JS thread, when the task finishes: resolves or rejects its Promise. Never throws (runs inside the CallInvoker). */
void complete(jsi::Runtime &rt, xtr::XtrTask &t) {
  try {
    jsi::Object map = pendingItems(rt);
    const double id = static_cast<double>(t.id);
    jsi::Value ev = mapMethod(rt, map, "get", id);
    mapMethod(rt, map, "delete", id);
    if (!ev.isObject()) return;
    jsi::Object entry = ev.getObject(rt);
    jsi::Value value;
    bool ok = true;
    try {
      // The result's nested values are in the arena the worker thread took (t.output; the task frees it).
      Frame frame{rt, t.f->name, t.mem, {}};
      frame.reg = t.reg;
      frame.output = t.output;
      value = result(
          frame, t.reg, t.f, t.err, t.out,
          [&](uint32_t n) {
            jsi::Array errors = entry.getPropertyAsObject(rt, "errors").getArray(rt);
            if (n <= errors.size(rt)) throw jsi::JSError(rt, errors.getValueAtIndex(rt, n - 1));
          },
          &t.delivered);
    } catch (jsi::JSError &e) {
      ok = false;
      value = jsi::Value(rt, e.value());
    } catch (std::exception &e) {
      ok = false;
      value = rt.global().getPropertyAsFunction(rt, "Error").callAsConstructor(rt, jsi::String::createFromUtf8(rt, e.what()));
    }
    entry.getPropertyAsFunction(rt, ok ? "resolve" : "reject").call(rt, value);
  } catch (...) {
    // The runtime no longer has __xtr, or resolve threw: there is no one to notify.
  }
}

/** Lives as long as the runtime (it is a property of global.__xtr): once destroyed, no task returns to it. */
class RuntimeLifetime : public jsi::HostObject {
 public:
  explicit RuntimeLifetime(std::shared_ptr<Async::State> e) : state_(std::move(e)) {}
  ~RuntimeLifetime() override { state_->alive.store(false); }

 private:
  std::shared_ptr<Async::State> state_;
};

/**
 * Call to an async function from JS: reads and copies the arguments, creates the Promise and launches the task. An invalid
 * argument rejects the Promise (a JS async function never throws when called).
 */
jsi::Value invokeAsync(jsi::Runtime &rt, const XtrRegistry *reg, const XtrFunction *f, const std::shared_ptr<Async::State> &state, const jsi::Value *args, size_t count) {
  auto task = std::make_shared<xtr::XtrTask>(reg, f);
  task->id = state->next.fetch_add(1);
  const double id = static_cast<double>(task->id);
  jsi::Function runner = jsi::Function::createFromHostFunction(
      rt, jsi::PropNameID::forAscii(rt, f->name), 2, [id](jsi::Runtime &rt, const jsi::Value &, const jsi::Value *a, size_t n) -> jsi::Value {
        jsi::Object e(rt);
        e.setProperty(rt, "resolve", n > 0 ? jsi::Value(rt, a[0]) : jsi::Value::undefined());
        e.setProperty(rt, "reject", n > 1 ? jsi::Value(rt, a[1]) : jsi::Value::undefined());
        e.setProperty(rt, "errors", jsi::Array(rt, 0));
        jsi::Object map = pendingItems(rt);
        map.getPropertyAsFunction(rt, "set").callWithThis(rt, map, jsi::Value(id), e);
        return jsi::Value::undefined();
      });
  jsi::Value promise = rt.global().getPropertyAsFunction(rt, "Promise").callAsConstructor(rt, runner);
  auto reject = [&](jsi::Value v) {
    jsi::Object map = pendingItems(rt);
    jsi::Value ev = mapMethod(rt, map, "get", id);
    mapMethod(rt, map, "delete", id);
    if (ev.isObject()) ev.getObject(rt).getPropertyAsFunction(rt, "reject").call(rt, v);
  };
  try {
    checkArity(rt, f, count);
    task->in.resize(f->arity);
    Frame frame{rt, f->name, task->mem, {}};
    readArguments(frame, f, Args{nullptr, args, count}, task->in.data(), task.get());
    if (f->ret == XTR_RECORD) {
      if (f->ret_record == nullptr) throw error(rt, f->name, "missing record type in the registry");
      task->out.record = frame.block(f->ret_record->count);
    }
  } catch (jsi::JSError &e) {
    reject(jsi::Value(rt, e.value()));
    return promise;
  } catch (std::exception &e) {
    reject(rt.global().getPropertyAsFunction(rt, "Error").callAsConstructor(rt, jsi::String::createFromUtf8(rt, e.what())));
    return promise;
  }
  Async::launch(xtr::XtrPool::global(), state, std::move(task), complete);
  return promise;
}

/** "hermes <OSS Release Version>" if the runtime is Hermes and provides it; otherwise, "". */
std::string motorJs(jsi::Runtime &rt) {
  try {
    jsi::Value h = rt.global().getProperty(rt, "HermesInternal");
    if (!h.isObject()) return "";
    jsi::Value f = h.getObject(rt).getProperty(rt, "getRuntimeProperties");
    if (!f.isObject() || !f.getObject(rt).isFunction(rt)) return "";
    jsi::Value p = f.getObject(rt).getFunction(rt).callWithThis(rt, h.getObject(rt));
    if (!p.isObject()) return "";
    jsi::Value v = p.getObject(rt).getProperty(rt, "OSS Release Version");
    return v.isString() ? "hermes " + v.getString(rt).utf8(rt) : "";
  } catch (const jsi::JSIException &) {
    return "";
  }
}

/** A result type with rows (XTR_ROW, XTR_ROWS, or an optional of one). */
bool holdsRows(const XtrType *t) {
  if (t == nullptr) return false;
  if (t->kind == XTR_ROW || t->kind == XTR_ROWS) return true;
  return (t->kind == XTR_OPTIONAL || t->kind == XTR_NULLABLE || t->kind == XTR_NULLISH) && holdsRows(t->elem);
}

jsi::Function hostFunction(jsi::Runtime &rt, const char *name, unsigned arity, jsi::HostFunctionType fn) {
  return jsi::Function::createFromHostFunction(rt, jsi::PropNameID::forAscii(rt, name), arity, std::move(fn));
}

/**
 * global.__xtr.__rows, what the core of `xtrjs/store` (store/index.cjs) uses of the row cache: `scope`, the shared
 * memory where it writes the reader and its run; open(holder), a new reader id, which the collector drops with
 * `holder`; close(id), drops a reader's rows for good; count(), the rows the readers keep (tests).
 */
jsi::Object rowsObject(jsi::Runtime &rt, const std::shared_ptr<RowBridge> &b) {
  jsi::Object o(rt);
  o.setProperty(rt, "scope", jsi::ArrayBuffer(rt, b->signal));
  o.setProperty(rt, "open", hostFunction(rt, "open", 1, [b](jsi::Runtime &rt, const jsi::Value &, const jsi::Value *a, size_t n) -> jsi::Value {
    if (n < 1 || !a[0].isObject()) throw jsi::JSError(rt, "__xtr.__rows.open: expects an object");
    b->drain();
    // Ids from 1 up; after 2^31 readers they start again (a reader that old would share its rows with a new one).
    b->nextReader = b->nextReader == INT32_MAX ? 1 : b->nextReader + 1;
    a[0].getObject(rt).setNativeState(rt, std::make_shared<ReaderState>(b->dropped, b->nextReader));
    b->scopes[b->nextReader] = RowScope{};
    return jsi::Value(b->nextReader);
  }));
  o.setProperty(rt, "close", hostFunction(rt, "close", 1, [b](jsi::Runtime &rt, const jsi::Value &, const jsi::Value *a, size_t n) -> jsi::Value {
    if (n >= 1 && a[0].isNumber()) b->scopes.erase(static_cast<int32_t>(a[0].getNumber()));
    return jsi::Value::undefined();
  }));
  o.setProperty(rt, "count", hostFunction(rt, "count", 0, [b](jsi::Runtime &, const jsi::Value &, const jsi::Value *, size_t) -> jsi::Value {
    return jsi::Value(static_cast<double>(b->count()));
  }));
  return o;
}

}  // namespace

#ifdef XTR_TEST_HOOKS
// The JS values the row caches of every runtime hold (tests/table-bridge.test.ts).
extern "C" long xtr_rows_held(void) { return heldValues.load(); }
#endif

bool xtr_install(jsi::Runtime &rt, const XtrRegistry *reg, XtrJsThread jsThread) {
  if (reg == nullptr || reg->abi_version != XTR_ABI_VERSION) return false;
  // The Hermes version picks the local-time rule for dates (it changed in hermes-v260318099.0.9).
  if (reg->set_engine != nullptr) reg->set_engine(motorJs(rt).c_str());
  jsi::Object xtr(rt);
  jsi::Object hashes(rt);
  // Async functions: the runtime's state (with no JS thread to return to, they are not installed and the app uses its JS version).
  bool hasAsync = false;
  for (uint32_t i = 0; i < reg->count; i++) hasAsync = hasAsync || (reg->functions[i].flags & XTR_FN_ASYNC) != 0;
  std::shared_ptr<Async::State> state;
  if (hasAsync && jsThread) {
    state = std::make_shared<Async::State>();
    state->schedule = std::move(jsThread);
    state->consoleLog = consoleAsync;
    state->intl = intlAsync;
    state->jsString = stringAsync;
    state->platformString = xtr_platform_string_op();
    xtr.setProperty(rt, "__async", jsi::Object::createFromHostObject(rt, std::make_shared<RuntimeLifetime>(state)));
    xtr.setProperty(rt, "__pending", rt.global().getPropertyAsFunction(rt, "Map").callAsConstructor(rt));
    if (reg->set_executor != nullptr) reg->set_executor(xtr::XtrPool::global().executor());
  }
  // Functions that return rows: the row cache of this runtime (see RowBridge).
  std::shared_ptr<RowBridge> rows;
  for (uint32_t i = 0; i < reg->count && !rows; i++) {
    if ((reg->functions[i].flags & XTR_FN_ASYNC) == 0 && holdsRows(reg->functions[i].ret_type)) rows = std::make_shared<RowBridge>();
  }
  if (rows) xtr.setProperty(rt, "__rows", rowsObject(rt, rows));
  for (uint32_t i = 0; i < reg->count; i++) {
    const XtrFunction *f = &reg->functions[i];
    if ((f->flags & XTR_FN_ASYNC) != 0) {
      if (!state) continue;
      xtr.setProperty(
          rt, f->name,
          jsi::Function::createFromHostFunction(
              rt, jsi::PropNameID::forAscii(rt, f->name), f->arity,
              [reg, f, state](jsi::Runtime &rt, const jsi::Value &, const jsi::Value *args, size_t count) -> jsi::Value {
                return invokeAsync(rt, reg, f, state, args, count);
              }));
      hashes.setProperty(rt, f->name, jsi::String::createFromAscii(rt, f->hash));
      continue;
    }
    // Its row cache, if it returns rows; the host function keeps it alive until the runtime finalizes it.
    std::shared_ptr<RowBridge> cache = holdsRows(f->ret_type) ? rows : nullptr;
    if ((f->flags & XTR_FN_CONSTRUCTOR) != 0) {
      // An exported class's constructor: the wrapper calls it with the new object before the arguments.
      xtr.setProperty(
          rt, f->name,
          jsi::Function::createFromHostFunction(
              rt, jsi::PropNameID::forAscii(rt, f->name), f->arity + 1,
              [reg, f](jsi::Runtime &rt, const jsi::Value &, const jsi::Value *args, size_t count) -> jsi::Value {
                if (count < 1 || !args[0].isObject()) throw error(rt, f->name, "a constructor takes the new object first (registry mismatch)");
                jsi::Object target = args[0].getObject(rt);
                if (target.hasNativeState(rt)) throw typeError(rt, std::string("__xtr.") + f->name + ": the object already has a native instance");
                return invoke(rt, reg, f, Args{nullptr, args + 1, count - 1}, &target);
              }));
      hashes.setProperty(rt, f->name, jsi::String::createFromAscii(rt, f->hash));
      continue;
    }
    if ((f->flags & XTR_FN_METHOD) != 0) {
      // A method or accessor of an exported class: the instance is the call's `this` (the wrapper puts this
      // function on its class's prototype, with the method's name and length).
      if (f->arity < 1) throw jsi::JSError(rt, std::string("__xtr.") + f->name + ": a method without its instance (registry mismatch)");
      xtr.setProperty(
          rt, f->name,
          jsi::Function::createFromHostFunction(
              rt, jsi::PropNameID::forAscii(rt, f->name), f->arity - 1,
              [reg, f, cache](jsi::Runtime &rt, const jsi::Value &self, const jsi::Value *args, size_t count) -> jsi::Value {
                return invoke(rt, reg, f, Args{&self, args, count}, nullptr, cache.get());
              }));
      hashes.setProperty(rt, f->name, jsi::String::createFromAscii(rt, f->hash));
      continue;
    }
    xtr.setProperty(
        rt, f->name,
        jsi::Function::createFromHostFunction(
            rt, jsi::PropNameID::forAscii(rt, f->name), f->arity,
            [reg, f, cache](jsi::Runtime &rt, const jsi::Value &, const jsi::Value *args, size_t count) -> jsi::Value {
              return invoke(rt, reg, f, Args{nullptr, args, count}, nullptr, cache.get());
            }));
    // global.__xtr.__hashes: hash of the .ts of each export, so the bundle's wrapper does not use a
    // native build compiled from another version of the file.
    hashes.setProperty(rt, f->name, jsi::String::createFromAscii(rt, f->hash));
  }
  xtr.setProperty(rt, "__hashes", hashes);
  rt.global().setProperty(rt, "__xtr", xtr);
  return true;
}
