// Write-back through the registry (XTR_PARAM_WRITEBACK) with the real planner (cpp/xtr_writeback.h), without JSI:
// reads the function name and its arguments from stdin, calls it through the registry and prints the error, the result
// and the operations the installer would perform on the JS objects. tests/writeback-boundary.test.ts applies those
// operations to JS objects in Node and compares with what the JavaScript version of the function does.
//
//   writeback_test flags     one line per function: "name flags" (param_flags, "-" if NULL)
//   writeback_test call      stdin: "<function> <tokens of each argument>"; stdout: "err …", "ret …", "op …"
//
// Values as tokens, by XtrType: i32 in decimal; f64 in hex (bits); boolean 0/1; string: length and units;
// Array: length and elements; record: its fields; Map: entry count and key value…; Set: count and elements;
// optional (T | undefined, T | null): 0 undefined, 1 null, or 2 followed by the value.
// The objects of the parameters written back are numbered in preorder (the parameter, and inside it, elements,
// fields and values in order), starting at 0 and continuing from one parameter to the next.
#include <cinttypes>
#include <cstdio>
#include <cstring>
#include <deque>
#include <iostream>
#include <memory>
#include <sstream>
#include <string>
#include <unordered_map>
#include <vector>

#include "xtr_abi.h"
#include "xtr_writeback.h"
#include "string_ref.h"

namespace {

std::deque<std::vector<XtrValue>> blocks;
std::deque<std::vector<uint16_t>> texts;

XtrValue *block(size_t n) {
  blocks.emplace_back(n == 0 ? 1 : n);
  return blocks.back().data();
}

void readValue(std::istream &in, const XtrType *t, XtrValue &out) {
  switch (t->kind) {
    case XTR_I32: in >> out.i32; return;
    case XTR_BOOL: {
      int b;
      in >> b;
      out.b = b != 0;
      return;
    }
    case XTR_F64: {
      std::string h;
      in >> h;
      const uint64_t u = std::stoull(h, nullptr, 16);
      std::memcpy(&out.f64, &u, 8);
      return;
    }
    case XTR_STRING16: {
      size_t n;
      in >> n;
      texts.emplace_back(n);
      for (size_t i = 0; i < n; i++) in >> texts.back()[i];
      out.array = {n ? texts.back().data() : nullptr, n};
      return;
    }
    case XTR_RECORD: {
      const XtrRecordType *r = t->record;
      XtrValue *b = block(r->count);
      for (uint32_t i = 0; i < r->count; i++) {
        const XtrType ft = xtr::writebackField(r, i);
        readValue(in, &ft, b[i]);
      }
      out.record = b;
      return;
    }
    case XTR_LIST:
    case XTR_SET:
    case XTR_MAP: {
      size_t n;
      in >> n;
      const bool map = t->kind == XTR_MAP;
      XtrValue *b = block(map ? 2 * n : n);
      for (size_t i = 0; i < n; i++) {
        if (map) {
          readValue(in, t->elem, b[2 * i]);
          readValue(in, t->value, b[2 * i + 1]);
        } else {
          readValue(in, t->elem, b[i]);
        }
      }
      out.array = {b, n};
      return;
    }
    case XTR_OPTIONAL:
    case XTR_NULLABLE:
    case XTR_NULLISH: {
      // [state, value]: 0 undefined, 1 null, 2 the value (which follows).
      XtrValue *b = block(2);
      in >> b[0].i32;
      b[1].i32 = 0;
      if (b[0].i32 == 2) readValue(in, t->elem, b[1]);
      out.record = b;
      return;
    }
    default: std::fprintf(stderr, "type %d not supported\n", t->kind); std::exit(2);
  }
}

void write(std::ostream &o, const XtrType *t, const XtrValue &v) {
  switch (t->kind) {
    case XTR_I32: o << ' ' << v.i32; return;
    case XTR_BOOL: o << ' ' << (v.b ? 1 : 0); return;
    case XTR_F64: {
      uint64_t u;
      std::memcpy(&u, &v.f64, 8);
      char b[20];
      std::snprintf(b, sizeof b, "%016" PRIx64, u);
      o << ' ' << b;
      return;
    }
    case XTR_STRING16: {
      size_t n;
      const uint16_t *u = string_text(v.array, &n);
      o << ' ' << n;
      for (size_t i = 0; i < n; i++) o << ' ' << u[i];
      return;
    }
    case XTR_RECORD: {
      const XtrRecordType *r = t->record;
      for (uint32_t i = 0; i < r->count; i++) {
        const XtrType ft = xtr::writebackField(r, i);
        write(o, &ft, v.record[i]);
      }
      return;
    }
    case XTR_LIST:
    case XTR_SET:
    case XTR_MAP: {
      const auto *e = static_cast<const XtrValue *>(v.array.ptr);
      o << ' ' << v.array.len;
      for (size_t i = 0; i < v.array.len; i++) {
        if (t->kind == XTR_MAP) {
          write(o, t->elem, e[2 * i]);
          write(o, t->value, e[2 * i + 1]);
        } else {
          write(o, t->elem, e[i]);
        }
      }
      return;
    }
    case XTR_OPTIONAL:
    case XTR_NULLABLE:
    case XTR_NULLISH:
      o << ' ' << v.record[0].i32;
      if (v.record[0].i32 == 2) write(o, t->elem, v.record[1]);
      return;
    default: o << " ?"; return;
  }
}

/** Numbers the objects of the read tree in preorder (each JS object's identity: its slot). */
void numberSlots(const XtrType *t, const XtrValue *slot, std::unordered_map<const XtrValue *, int> &ids) {
  // An optional that is present: its object, in slot [1] of the block.
  if (xtr::writebackOptional(t)) {
    if (slot->record[0].i32 == 2) numberSlots(t->elem, &slot->record[1], ids);
    return;
  }
  if (!xtr::writebackObject(t)) return;
  ids.emplace(slot, static_cast<int>(ids.size()));
  if (t->kind == XTR_RECORD) {
    for (uint32_t i = 0; i < t->record->count; i++) {
      const XtrType ft = xtr::writebackField(t->record, i);
      numberSlots(&ft, &slot->record[i], ids);
    }
  } else if (t->kind == XTR_LIST) {
    const auto *e = static_cast<const XtrValue *>(slot->array.ptr);
    for (size_t i = 0; i < slot->array.len; i++) numberSlots(t->elem, &e[i], ids);
  } else if (t->kind == XTR_MAP) {
    const auto *e = static_cast<const XtrValue *>(slot->array.ptr);
    for (size_t i = 0; i < slot->array.len; i++) numberSlots(t->value, &e[2 * i + 1], ids);
  }
}

/** The planner sink: prints each operation with the object number. */
struct Prints {
  std::unordered_map<const XtrValue *, int> &ids;
  int id(const XtrValue *o) {
    auto it = ids.find(o);
    if (it == ids.end()) {
      std::fprintf(stderr, "object without a number\n");
      std::exit(3);
    }
    return it->second;
  }
  void length(const XtrValue *o, size_t n) { std::cout << "op len " << id(o) << ' ' << n << '\n'; }
  void index(const XtrValue *o, size_t i, const XtrValue &v, const XtrType *t) {
    std::cout << "op idx " << id(o) << ' ' << i;
    write(std::cout, t, v);
    std::cout << '\n';
  }
  void field(const XtrValue *o, uint32_t k, const XtrValue &v, const XtrType *t) {
    std::cout << "op fld " << id(o) << ' ' << k;
    write(std::cout, t, v);
    std::cout << '\n';
  }
  void erase(const XtrValue *o, const XtrValue &k, const XtrType *tk) {
    std::cout << "op del " << id(o);
    write(std::cout, tk, k);
    std::cout << '\n';
  }
  void putEntry(const XtrValue *o, const XtrValue &k, const XtrType *tk, const XtrValue *v, const XtrType *tv) {
    std::cout << "op put " << id(o);
    write(std::cout, tk, k);
    if (v != nullptr) write(std::cout, tv, *v);
    std::cout << '\n';
  }
};

const XtrFunction *lookup(const XtrRegistry *reg, const std::string &name) {
  for (uint32_t i = 0; i < reg->count; i++)
    if (name == reg->functions[i].name) return &reg->functions[i];
  return nullptr;
}

int invoke(const XtrRegistry *reg) {
  std::string name;
  std::cin >> name;
  const XtrFunction *f = lookup(reg, name);
  if (f == nullptr) return 4;
  std::vector<XtrValue> in(f->arity == 0 ? 1 : f->arity);
  for (uint32_t k = 0; k < f->arity; k++) readValue(std::cin, f->param_types[k], in[k]);
  // What was read (the tree slots do not change: the call only replaces in[k]).
  const std::vector<XtrValue> before = in;
  std::unordered_map<const XtrValue *, int> ids;
  for (uint32_t k = 0; k < f->arity; k++) {
    if (f->param_flags != nullptr && (f->param_flags[k] & XTR_PARAM_WRITEBACK) != 0) numberSlots(f->param_types[k], &before[k], ids);
  }
  XtrValue out{};
  if (f->ret == XTR_RECORD) out.record = block(f->ret_record->count);
  XtrAbiError err{XTR_OK, nullptr, nullptr, 0};
  by_ref(f, in.data());
  f->call(in.data(), &out, &err);
  void *arena = reg->take_output();
  std::cout << "err " << err.code << ' ' << (err.message ? err.message : "-") << '\n';
  if (err.code == XTR_OK && f->ret != XTR_VOID) {
    std::cout << "ret";
    write(std::cout, f->ret_type, out);
    std::cout << '\n';
  }
  // On a panic the call writes nothing back (in[k] stays as it was): the planner does nothing.
  Prints s{ids};
  for (uint32_t k = 0; k < f->arity; k++) {
    if (f->param_flags == nullptr || (f->param_flags[k] & XTR_PARAM_WRITEBACK) == 0) continue;
    xtr::xtrWriteBack(s, f->param_types[k], &before[k], before[k], in[k]);
  }
  if (err.message != nullptr) reg->free_error(err.message);
  if (err.message16 != nullptr) reg->free_array(XTR_STRING16, {err.message16, err.message16_len});
  if (arena != nullptr) reg->free_output(arena);
  return 0;
}

}  // namespace

int main(int argc, char **argv) {
  const XtrRegistry *reg = xtr_registry();
  if (reg == nullptr || reg->abi_version != XTR_ABI_VERSION) return 1;
  if (argc > 1 && std::strcmp(argv[1], "flags") == 0) {
    for (uint32_t i = 0; i < reg->count; i++) {
      const XtrFunction *f = &reg->functions[i];
      std::cout << f->name << ' ';
      if (f->param_flags == nullptr) std::cout << '-';
      for (uint32_t k = 0; f->param_flags != nullptr && k < f->arity; k++) std::cout << (k ? "," : "") << static_cast<int>(f->param_flags[k]);
      std::cout << '\n';
    }
    return 0;
  }
  if (argc > 1 && std::strcmp(argv[1], "call") == 0) return invoke(reg);
  return 2;
}
