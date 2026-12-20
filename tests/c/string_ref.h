/* For the registry's test callers (C): a string parameter with XTR_PARAM_STRING_REF in param_flags is not
 * {units, len} but an XtrStringRef (cpp/xtr_abi.h). by_ref() replaces in place those arguments of args, which
 * arrive with their units, with references to them; string_text() gives the units of a string in a result, also when it is
 * one of those references (len XTR_STRING_REF_LEN), which is not freed with free_array. */
#ifndef XTR_STRING_REF_H
#define XTR_STRING_REF_H

#include <string.h>

#include "xtr_abi.h"

typedef struct {
  XtrStringRef base;
  const uint16_t *units;
} StringRef;

static inline void string_ref_read(const XtrStringRef *s, uint16_t *dest) {
  if (s->len) memcpy(dest, ((const StringRef *)s)->units, s->len * sizeof(uint16_t));
}

static StringRef strings_ref[32];

static inline void by_ref(const XtrFunction *f, XtrValue *args) {
  for (uint32_t k = 0; k < f->arity && k < 32; k++) {
    if (f->param_flags == NULL || (f->param_flags[k] & XTR_PARAM_STRING_REF) == 0) continue;
    strings_ref[k].base.len = args[k].array.len;
    strings_ref[k].base.read = string_ref_read;
    strings_ref[k].units = (const uint16_t *)args[k].array.ptr;
    args[k].array.ptr = &strings_ref[k];
  }
}

/* The units and length of a returned string (XtrValue.array). */
static inline const uint16_t *string_text(XtrArray a, size_t *len) {
  if (a.len == XTR_STRING_REF_LEN) {
    const StringRef *r = (const StringRef *)a.ptr;
    *len = r->base.len;
    return r->units;
  }
  *len = a.len;
  return (const uint16_t *)a.ptr;
}

/* Frees a string from a result unless it is a reference to a parameter (not owned by the registry). */
static inline void string_release(const XtrRegistry *reg, XtrArray a) {
  if (a.len != XTR_STRING_REF_LEN) reg->free_array(XTR_STRING16, a);
}

#endif
