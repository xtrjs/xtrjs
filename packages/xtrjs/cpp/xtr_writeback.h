// Write-back (ABI 7, XTR_PARAM_WRITEBACK): what must change in the JS objects of an Array, Map, Set or record
// parameter so they end up matching the final value the native function returned.
//
// No JSI: compares the XtrValue tree read from JS when the call started (`before`, before) with the final value
// (`now`, now) and asks the `sink` only for the differences, on the same JS objects. That way the installer
// (xtr_jsi.cpp) only translates each operation into JSI, and the tests (tests/c/writeback_test.cpp) apply the same
// operations to JS objects in Node.
//
// JS objects are identified by the address of the `before` slot they were read from (`const XtrValue *`): the
// argument's slot for the parameter itself, the element's, field's or value's slot inside its block. The compiler
// guarantees (TSN046) that the function does not replace, remove or reorder the objects inside a parameter: the object
// at position i (or field k, or the value of key k) at the end is the same one as at the start, changed, or a new one
// appended at the end; that is why comparing position by position is enough.
//
// Sink operations (S):
//   length(obj, n)                  a.length = n (before writing the new indices)
//   index(obj, i, v, t)           a[i] = a new JS value created from v (scalar, string or new object)
//   field(obj, k, v, t)            o[field k] = a value created from v (scalar or string)
//   erase(obj, key, tk)         Map.prototype.delete / Set.prototype.delete
//   putEntry(obj, key, tk, v, tv)   Map.prototype.set (v != nullptr) / Set.prototype.add (v == nullptr)
// An inner object that changed is not replaced: the walk descends into it (with its `before` slot as its identity). An
// optional (codes 37–39, block [state, value]) is compared by state and value; if the inner object exists before and
// after, the walk descends into it (its slot is [1] of the block); otherwise the whole value is replaced (field, index
// or Map value).
#ifndef XTR_WRITEBACK_H
#define XTR_WRITEBACK_H

#include <cmath>
#include <cstdint>
#include <cstring>
#include <string_view>
#include <unordered_map>
#include <vector>

#include "xtr_abi.h"

namespace xtr {

/** The type of a record field: the full one (ABI 7) or, if absent, the code (a flat record). */
inline XtrType writebackField(const XtrRecordType *r, uint32_t i) {
  if (r->fields != nullptr) return r->fields[i];
  return XtrType{r->field_types[i], nullptr, nullptr, nullptr};
}

/** A JS object (with identity): a record, an Array, a Map or a Set. */
inline bool writebackObject(const XtrType *t) {
  return t != nullptr && (t->kind == XTR_RECORD || t->kind == XTR_LIST || t->kind == XTR_MAP || t->kind == XTR_SET);
}

/** A value that may be missing (XTR_OPTIONAL, XTR_NULLABLE, XTR_NULLISH): a block [state, value]. */
inline bool writebackOptional(const XtrType *t) {
  return t != nullptr && (t->kind == XTR_OPTIONAL || t->kind == XTR_NULLABLE || t->kind == XTR_NULLISH);
}

/**
 * Descend into the inner value instead of replacing it: an object, or an optional of an object present before and after
 * (the same JS object, read in slot [1] of its block). An optional that appears, disappears or goes from undefined
 * to null is replaced whole (the compiler does not allow changing an object through an optional: TSN099).
 */
inline bool writebackDescends(const XtrType *t, const XtrValue &a, const XtrValue &b) {
  if (writebackObject(t)) return true;
  return writebackOptional(t) && writebackObject(t->elem) && a.record[0].i32 == 2 && b.record[0].i32 == 2;
}

/** Bytes per element of a typed array (0 if t is not one). A copy of xtrElementBytes without depending on xtr_async.h. */
inline size_t writebackBytes(uint8_t kind) {
  uint8_t k = kind;
  if (k == XTR_F64_ARRAY_MUT) k = XTR_F64_ARRAY;
  else if (k == XTR_I32_ARRAY_MUT) k = XTR_I32_ARRAY;
  else if (k >= XTR_F32_ARRAY + XTR_ARRAY_MUT && k <= XTR_U32_ARRAY + XTR_ARRAY_MUT) k = static_cast<uint8_t>(k - XTR_ARRAY_MUT);
  switch (k) {
    case XTR_F64_ARRAY: return 8;
    case XTR_I32_ARRAY: case XTR_F32_ARRAY: case XTR_U32_ARRAY: return 4;
    case XTR_I16_ARRAY: case XTR_U16_ARRAY: return 2;
    case XTR_I8_ARRAY: case XTR_U8_ARRAY: case XTR_U8_CLAMPED_ARRAY: return 1;
    default: return 0;
  }
}

/**
 * Two values equal as far as JS is concerned: numbers by SameValue (NaN is NaN; 0 is not -0, which JS distinguishes),
 * strings unit by unit, objects field by field and element by element (in order, Map and Set entries too).
 */
inline bool writebackEqual(const XtrType *t, const XtrValue &a, const XtrValue &b) {
  switch (t->kind) {
    case XTR_I32: return a.i32 == b.i32;
    case XTR_BOOL: return a.b == b.b;
    case XTR_F64: {
      if (std::isnan(a.f64) && std::isnan(b.f64)) return true;
      uint64_t x, y;
      std::memcpy(&x, &a.f64, 8);
      std::memcpy(&y, &b.f64, 8);
      return x == y;
    }
    case XTR_STRING16:
      return a.array.len == b.array.len && (a.array.len == 0 || std::memcmp(a.array.ptr, b.array.ptr, a.array.len * 2) == 0);
    case XTR_DATE:
      // A Date is a shared object (src/compiler/dates-ffi.ts): the same date if it has the same id in the call.
      // Its time does not count here: if it changed, DatesJs::writeBackAll sets it with setTime on the same JS object. A different
      // id is written with createValue, which yields the received JS object with that id or a new Date (one per id).
      return a.record[1].i32 == b.record[1].i32;
    case XTR_RECORD: {
      const XtrRecordType *r = t->record;
      if (a.record == b.record) return true;
      for (uint32_t i = 0; i < r->count; i++) {
        const XtrType ft = writebackField(r, i);
        if (!writebackEqual(&ft, a.record[i], b.record[i])) return false;
      }
      return true;
    }
    case XTR_OPTIONAL:
    case XTR_NULLABLE:
    case XTR_NULLISH:
      if (a.record == b.record) return true;
      if (a.record[0].i32 != b.record[0].i32) return false;
      return a.record[0].i32 != 2 || writebackEqual(t->elem, a.record[1], b.record[1]);
    case XTR_LIST:
    case XTR_SET:
    case XTR_MAP: {
      if (a.array.len != b.array.len) return false;
      const size_t n = t->kind == XTR_MAP ? 2 * a.array.len : a.array.len;
      const auto *x = static_cast<const XtrValue *>(a.array.ptr);
      const auto *y = static_cast<const XtrValue *>(b.array.ptr);
      if (x == y) return true;
      for (size_t i = 0; i < n; i++) {
        const XtrType *et = t->kind == XTR_MAP && i % 2 == 1 ? t->value : t->elem;
        if (!writebackEqual(et, x[i], y[i])) return false;
      }
      return true;
    }
    default: {
      // A typed array (they never appear inside other values today; just in case): compare the bytes.
      const size_t e = writebackBytes(t->kind);
      return a.array.len == b.array.len && (a.array.len == 0 || std::memcmp(a.array.ptr, b.array.ptr, a.array.len * e) == 0);
    }
  }
}

/**
 * A Map key or Set element (i32, f64 or boolean) as an integer, with SameValueZero (NaN = NaN, -0 = +0). Text
 * keys (XTR_STRING16) are compared by their code units: see writebackText.
 */
inline uint64_t writebackKey(const XtrType *t, const XtrValue &v) {
  switch (t->kind) {
    case XTR_I32: return static_cast<uint32_t>(v.i32);
    case XTR_BOOL: return v.b ? 1 : 0;
    default: {
      if (std::isnan(v.f64)) return 0x7ff8000000000000ull;
      const double d = v.f64 == 0 ? 0.0 : v.f64;
      uint64_t u;
      std::memcpy(&u, &d, 8);
      return u;
    }
  }
}

/** A text key (XTR_STRING16): its UTF-16 code units (JS === and SameValueZero). */
inline std::u16string_view writebackText(const XtrValue &v) {
  return v.array.len == 0 ? std::u16string_view() : std::u16string_view(static_cast<const char16_t *>(v.array.ptr), v.array.len);
}

/**
 * The first change of order in a Map or Set: `pos` gives the earlier position of each key; `kept[i]` says whether
 * earlier key i remains (in its order) and `origin[j]` where current key j comes from, up to `cut`.
 */
template <class K, class F>
size_t writebackOrder(F key, const XtrValue *x, size_t n0, const XtrValue *y, size_t n1, size_t step, std::vector<bool> &kept, std::vector<size_t> &origin) {
  std::unordered_map<K, size_t> pos;
  pos.reserve(n0);
  for (size_t i = 0; i < n0; i++) pos.emplace(key(x[step * i]), i);
  size_t cut = n1, p = 0;
  for (size_t j = 0; j < n1; j++) {
    auto it = pos.find(key(y[step * j]));
    if (it == pos.end() || it->second < p) {
      cut = j;
      break;
    }
    p = it->second + 1;
    kept[it->second] = true;
    origin[j] = it->second;
  }
  return cut;
}

/**
 * Writes back the parameter (or the inner object) whose read slot is `obj`: `before` is what was read from
 * JS, `now` the final value. Does nothing if they are equal.
 */
template <class S>
void xtrWriteBack(S &s, const XtrType *t, const XtrValue *obj, const XtrValue &before, const XtrValue &now) {
  if (writebackEqual(t, before, now)) return;
  switch (t->kind) {
    case XTR_RECORD: {
      const XtrRecordType *r = t->record;
      for (uint32_t k = 0; k < r->count; k++) {
        const XtrType ft = writebackField(r, k);
        if (writebackEqual(&ft, before.record[k], now.record[k])) continue;
        if (writebackDescends(&ft, before.record[k], now.record[k])) xtrWriteBack(s, &ft, &before.record[k], before.record[k], now.record[k]);
        else s.field(obj, k, now.record[k], &ft);
      }
      return;
    }
    case XTR_LIST: {
      const auto *x = static_cast<const XtrValue *>(before.array.ptr);
      const auto *y = static_cast<const XtrValue *>(now.array.ptr);
      const size_t n0 = before.array.len, n1 = now.array.len;
      if (n1 != n0) s.length(obj, n1);
      const size_t common = n0 < n1 ? n0 : n1;
      for (size_t i = 0; i < common; i++) {
        if (writebackEqual(t->elem, x[i], y[i])) continue;
        if (writebackDescends(t->elem, x[i], y[i])) xtrWriteBack(s, t->elem, &x[i], x[i], y[i]);
        else s.index(obj, i, y[i], t->elem);
      }
      for (size_t i = n0; i < n1; i++) s.index(obj, i, y[i], t->elem);
      return;
    }
    case XTR_MAP:
    case XTR_SET: {
      // At the end, the JS order is: the keys that were not deleted, in their order, followed by the added ones (or the
      // deleted and re-added ones), in the order they were added. Take the longest prefix of the final keys that follows
      // the earlier order: those keys stay where they are (their value is changed if needed); the other earlier keys are
      // deleted, and the rest of the final keys are added in order. The result has the same keys, values and order.
      const bool map = t->kind == XTR_MAP;
      const size_t step = map ? 2 : 1;
      const auto *x = static_cast<const XtrValue *>(before.array.ptr);
      const auto *y = static_cast<const XtrValue *>(now.array.ptr);
      const size_t n0 = before.array.len, n1 = now.array.len;
      std::vector<bool> kept(n0, false);
      std::vector<size_t> origin(n1, 0);
      const XtrType *tk = t->elem;
      const size_t cut = tk->kind == XTR_STRING16
                               ? writebackOrder<std::u16string_view>(writebackText, x, n0, y, n1, step, kept, origin)
                               : writebackOrder<uint64_t>([tk](const XtrValue &v) { return writebackKey(tk, v); }, x, n0, y, n1, step, kept, origin);
      for (size_t i = 0; i < n0; i++) {
        if (!kept[i]) s.erase(obj, x[step * i], t->elem);
      }
      if (map) {
        for (size_t j = 0; j < cut; j++) {
          const size_t i = origin[j];
          if (writebackEqual(t->value, x[2 * i + 1], y[2 * j + 1])) continue;
          if (writebackDescends(t->value, x[2 * i + 1], y[2 * j + 1])) xtrWriteBack(s, t->value, &x[2 * i + 1], x[2 * i + 1], y[2 * j + 1]);
          else s.putEntry(obj, y[2 * j], t->elem, &y[2 * j + 1], t->value);
        }
      }
      for (size_t j = cut; j < n1; j++) s.putEntry(obj, y[step * j], t->elem, map ? &y[2 * j + 1] : nullptr, t->value);
      return;
    }
    case XTR_OPTIONAL:
    case XTR_NULLABLE:
    case XTR_NULLISH:
      // Only reached with the inner object present before and after (writebackDescends): its identity is slot [1] of the block.
      xtrWriteBack(s, t->elem, &before.record[1], before.record[1], now.record[1]);
      return;
    default: return;  // scalars and strings: not objects (whoever contains them changes them)
  }
}

}  // namespace xtr

#endif  // XTR_WRITEBACK_H
