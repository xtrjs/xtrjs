// See xtr_files_jsi.h.
#include "xtr_files_jsi.h"

#include <algorithm>
#include <cmath>
#include <cstdint>
#include <cstring>
#include <memory>
#include <string>
#include <utility>
#include <vector>

#include "xtr_files.h"

namespace jsi = facebook::jsi;

namespace xtr::files {

namespace {

[[noreturn]] void fail(jsi::Runtime &rt, const std::string &message) { throw jsi::JSError(rt, message); }

// Runs an operation of xtr_files.h: its Failure becomes a JS Error with the same message.
template <class F>
auto guarded(jsi::Runtime &rt, F fn) -> decltype(fn()) {
  try {
    return fn();
  } catch (const Failure &e) {
    fail(rt, e.what());
  }
}

// The name as xtr_files.h checks it: each UTF-16 unit outside ASCII becomes one invalid byte, so the message shows one "?"
// per unit, like store/files.cjs.
std::string nameOf(jsi::Runtime &rt, const jsi::Value &v) {
  if (!v.isString()) fail(rt, "[xtr] the file name must be a string");
  std::string out;
  auto cb = [&out](bool ascii, const void *data, size_t n) {
    for (size_t i = 0; i < n; i++) {
      uint32_t u = ascii ? static_cast<const uint8_t *>(data)[i] : static_cast<const char16_t *>(data)[i];
      out.push_back(u < 0x80 ? static_cast<char>(u) : '\x01');
    }
  };
  v.getString(rt).getStringData(rt, cb);
  return out;
}

class Bytes : public jsi::MutableBuffer {
 public:
  explicit Bytes(std::vector<uint8_t> b) : b_(std::move(b)) {}
  size_t size() const override { return b_.size(); }
  uint8_t *data() override { return b_.data(); }

 private:
  std::vector<uint8_t> b_;
};

// A new ArrayBuffer that owns `b` (no copy), or a typed array `ctor` over it.
jsi::Value buffer(jsi::Runtime &rt, std::vector<uint8_t> b, const char *ctor = nullptr) {
  if (b.empty()) {
    return rt.global().getPropertyAsFunction(rt, ctor != nullptr ? ctor : "ArrayBuffer").callAsConstructor(rt, 0);
  }
  auto owner = std::make_shared<Bytes>(std::move(b));
  size_t n = owner->size();
  jsi::ArrayBuffer ab(rt, owner);
  ab.setExternalMemoryPressure(rt, n);
  if (ctor == nullptr) return jsi::Value(rt, ab);
  return rt.global().getPropertyAsFunction(rt, ctor).callAsConstructor(rt, jsi::Value(rt, ab));
}

bool isArrayBuffer(jsi::Runtime &rt, const jsi::Value &v) { return v.isObject() && v.getObject(rt).isArrayBuffer(rt); }

// An integer in [0, max] (max <= 2^53); false otherwise. 64 bits on every ABI: tickets pass 2^32, and size_t is 32 bits on
// armeabi-v7a and x86.
bool integer(const jsi::Value &v, double max, uint64_t &out) {
  if (!v.isNumber()) return false;
  double d = v.getNumber();
  if (!(d >= 0 && d <= max) || std::floor(d) != d) return false;
  out = static_cast<uint64_t>(d);
  return true;
}

// Object.prototype.toString of `v`, "[object Uint32Array]" for a real one (what store/files.cjs checks too).
std::string tag(jsi::Runtime &rt, const jsi::Value &v) {
  jsi::Function toString = rt.global().getPropertyAsObject(rt, "Object").getPropertyAsObject(rt, "prototype").getPropertyAsFunction(rt, "toString");
  return toString.callWithThis(rt, v.getObject(rt)).getString(rt).utf8(rt);
}

// The elements of a typed array of class `ctor`: pointer and length; false if `v` is not one, or if the byteOffset and
// length it shows (JavaScript can define its own) do not fit in its buffer.
template <class T>
bool typed(jsi::Runtime &rt, const jsi::Value &v, const char *ctor, const T *&p, size_t &n) {
  if (!v.isObject() || tag(rt, v) != std::string("[object ") + ctor + "]") return false;
  jsi::Object o = v.getObject(rt);
  jsi::Value b = o.getProperty(rt, "buffer");
  if (!b.isObject() || !b.getObject(rt).isArrayBuffer(rt)) return false;
  jsi::ArrayBuffer ab = b.getObject(rt).getArrayBuffer(rt);
  const size_t size = ab.size(rt);
  uint64_t offset = 0, length = 0;
  if (!integer(o.getProperty(rt, "byteOffset"), static_cast<double>(size), offset) || offset % sizeof(T) != 0) return false;
  if (!integer(o.getProperty(rt, "length"), static_cast<double>((size - offset) / sizeof(T)), length)) return false;
  n = static_cast<size_t>(length);
  p = reinterpret_cast<const T *>(ab.data(rt) + offset);
  return true;
}

using Host = jsi::Value (*)(jsi::Runtime &, const jsi::Value *, size_t);

void method(jsi::Runtime &rt, jsi::Object &o, const char *name, unsigned arity, Host fn) {
  o.setProperty(rt, name,
                jsi::Function::createFromHostFunction(rt, jsi::PropNameID::forAscii(rt, name), arity,
                                                      [fn](jsi::Runtime &r, const jsi::Value &, const jsi::Value *a, size_t n) { return fn(r, a, n); }));
}

const jsi::Value &arg(const jsi::Value *a, size_t n, size_t i) {
  static const jsi::Value undefined;
  return i < n ? a[i] : undefined;
}

jsi::Value readHost(jsi::Runtime &rt, const jsi::Value *a, size_t n) {
  std::string name = nameOf(rt, arg(a, n, 0));
  auto b = guarded(rt, [&] { return read(name); });
  if (!b) return jsi::Value::null();
  return buffer(rt, std::move(*b));
}

// The name, checked before anything else (the same order as store/files.cjs).
std::string checkedName(jsi::Runtime &rt, const jsi::Value &v) {
  std::string name = nameOf(rt, v);
  std::string why = check(name);
  if (!why.empty()) fail(rt, why);
  return name;
}

jsi::Value writeHost(jsi::Runtime &rt, const jsi::Value *a, size_t n) {
  std::string name = checkedName(rt, arg(a, n, 0));
  const jsi::Value &body = arg(a, n, 1);
  if (!isArrayBuffer(rt, body)) fail(rt, "[xtr] files.write: the body must be an ArrayBuffer");
  jsi::ArrayBuffer ab = body.getObject(rt).getArrayBuffer(rt);
  const uint8_t *p = ab.data(rt);
  std::vector<uint8_t> copy(p, p + ab.size(rt));  // JavaScript may change the buffer before the worker gets to it
  return jsi::Value(static_cast<double>(guarded(rt, [&] { return write(name, std::move(copy)); })));
}

jsi::Value waitHost(jsi::Runtime &rt, const jsi::Value *a, size_t n) {
  const jsi::Value &t = arg(a, n, 0);
  uint64_t ticket = 0;
  if (!integer(t, 9007199254740991.0, ticket) || ticket == 0) {
    std::string shown = rt.global().getPropertyAsFunction(rt, "String").call(rt, t).getString(rt).utf8(rt);
    fail(rt, "[xtr] unknown write ticket " + shown);
  }
  guarded(rt, [&] { wait(ticket); });
  return jsi::Value::undefined();
}

jsi::Value failedHost(jsi::Runtime &rt, const jsi::Value *a, size_t n) {
  std::string name = checkedName(rt, arg(a, n, 0));
  auto e = failed(name);
  if (!e) return jsi::Value::null();
  return jsi::String::createFromUtf8(rt, *e);
}

jsi::Value keepHost(jsi::Runtime &rt, const jsi::Value *a, size_t n) {
  std::string name = nameOf(rt, arg(a, n, 0));
  return jsi::String::createFromAscii(rt, guarded(rt, [&] { return keep(name); }));
}

jsi::Value removeHost(jsi::Runtime &rt, const jsi::Value *a, size_t n) {
  std::string name = checkedName(rt, arg(a, n, 0));
  return jsi::Value(static_cast<double>(guarded(rt, [&] { return remove(name); })));
}

jsi::Value crcHost(jsi::Runtime &rt, const jsi::Value *a, size_t n) {
  const jsi::Value &b = arg(a, n, 0);
  if (!isArrayBuffer(rt, b)) fail(rt, "[xtr] files.crc32c: the buffer must be an ArrayBuffer");
  jsi::ArrayBuffer ab = b.getObject(rt).getArrayBuffer(rt);
  size_t size = ab.size(rt);
  uint64_t from = 0, to = 0;
  if (!integer(arg(a, n, 1), static_cast<double>(size), from) || !integer(arg(a, n, 2), static_cast<double>(size), to) || from > to) {
    fail(rt, "[xtr] files.crc32c: from and to must be integers with 0 <= from <= to <= byteLength");
  }
  return jsi::Value(static_cast<double>(crc32c(ab.data(rt) + from, static_cast<size_t>(to - from))));
}

jsi::Value unitsHost(jsi::Runtime &rt, const jsi::Value *a, size_t n) {
  static const char *kNotStrings = "[xtr] files.units: the argument must be an array of strings";
  const jsi::Value &v = arg(a, n, 0);
  if (!v.isObject() || !v.getObject(rt).isArray(rt)) fail(rt, kNotStrings);
  jsi::Array list = v.getObject(rt).getArray(rt);
  size_t count = list.size(rt);
  // 64-bit counts: on 32-bit ABIs size_t would wrap before any check.
  const uint64_t limit = std::min<uint64_t>(0xFFFFFFFFu, SIZE_MAX / 2);
  static const char *kTooMany = "[xtr] files.units: more than 4294967295 units in all";
  if (static_cast<uint64_t>(count) * 4 > SIZE_MAX) fail(rt, kTooMany);
  std::vector<uint8_t> ends(count * 4);
  std::vector<uint8_t> units;
  uint64_t total = 0;
  bool tooMany = false;
  for (size_t i = 0; i < count; i++) {
    jsi::Value s = list.getValueAtIndex(rt, i);
    if (!s.isString()) fail(rt, kNotStrings);
    auto cb = [&](bool ascii, const void *data, size_t k) {
      if (tooMany || total + k > limit) {
        tooMany = true;
        return;
      }
      size_t at = units.size();
      units.resize(at + k * 2);
      if (ascii) {
        const auto *p = static_cast<const uint8_t *>(data);
        for (size_t j = 0; j < k; j++) {
          char16_t u = p[j];
          std::memcpy(units.data() + at + j * 2, &u, 2);
        }
      } else {
        std::memcpy(units.data() + at, data, k * 2);
      }
      total += k;
    };
    s.getString(rt).getStringData(rt, cb);
    if (tooMany) fail(rt, kTooMany);
    auto end = static_cast<uint32_t>(total);
    std::memcpy(ends.data() + i * 4, &end, 4);
  }
  jsi::Object out(rt);
  out.setProperty(rt, "ends", buffer(rt, std::move(ends), "Uint32Array"));
  out.setProperty(rt, "units", buffer(rt, std::move(units), "Uint16Array"));
  return out;
}

jsi::Value stringsHost(jsi::Runtime &rt, const jsi::Value *a, size_t n) {
  const uint32_t *ends = nullptr;
  const uint16_t *wide = nullptr;
  const uint8_t *narrow = nullptr;
  size_t count = 0, length = 0;
  if (!typed(rt, arg(a, n, 0), "Uint32Array", ends, count) ||
      !(typed(rt, arg(a, n, 1), "Uint16Array", wide, length) || typed(rt, arg(a, n, 1), "Uint8Array", narrow, length))) {
    fail(rt, "[xtr] files.strings: ends must be a Uint32Array and units a Uint16Array or a Uint8Array");
  }
  uint32_t previous = 0;
  for (size_t i = 0; i < count; i++) {
    if (ends[i] < previous || ends[i] > length) fail(rt, "[xtr] files.strings: the ends must not decrease nor pass the units");
    previous = ends[i];
  }
  jsi::Array out(rt, count);
  std::u16string scratch;
  size_t start = 0;
  for (size_t i = 0; i < count; i++) {
    size_t end = ends[i];
    if (wide != nullptr) {
      out.setValueAtIndex(rt, i, jsi::String::createFromUtf16(rt, reinterpret_cast<const char16_t *>(wide + start), end - start));
    } else {
      bool ascii = true;
      for (size_t j = start; j < end; j++) ascii = ascii && narrow[j] < 0x80;
      if (ascii) {
        out.setValueAtIndex(rt, i, jsi::String::createFromAscii(rt, reinterpret_cast<const char *>(narrow + start), end - start));
      } else {
        scratch.assign(narrow + start, narrow + end);  // Latin-1: each byte is one UTF-16 unit
        out.setValueAtIndex(rt, i, jsi::String::createFromUtf16(rt, scratch.data(), scratch.size()));
      }
    }
    start = end;
  }
  return out;
}

} // namespace

jsi::Value object(jsi::Runtime &rt) {
  if (!available()) return jsi::Value::null();
  jsi::Object o(rt);
  o.setProperty(rt, "kind", jsi::String::createFromAscii(rt, "native"));
  method(rt, o, "read", 1, readHost);
  method(rt, o, "write", 2, writeHost);
  method(rt, o, "wait", 1, waitHost);
  method(rt, o, "failed", 1, failedHost);
  method(rt, o, "keep", 1, keepHost);
  method(rt, o, "remove", 1, removeHost);
  method(rt, o, "crc32c", 3, crcHost);
  method(rt, o, "units", 1, unitsHost);
  method(rt, o, "strings", 2, stringsHost);
  return o;
}

} // namespace xtr::files
