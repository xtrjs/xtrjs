// Real test of the generic registry (xtr_registry, the fixed ABI of packages/xtrjs/cpp/xtr_abi.h): the same
// walk the JSI installer does, without knowing the functions beforehand.
//
//   registry_test list    one line per function: "name arity parameter-types return-type hash names"
//   registry_test calc    reads "<function> <period>\n<f64 hex…>\n", calls through the registry and writes one hex per line
//   registry_test probe   calls the functions of tests/fixtures/ffi_probe.ts through the registry
//   registry_test lists  calls those of tests/fixtures/ffi_lists.ts (Array<T>: nested XtrValues and the output arena)
//   registry_test maps   calls those of tests/fixtures/ffi_maps.ts (Map and Set)
//   registry_test optionals  calls those of tests/fixtures/ffi_optionals.ts (T | undefined, T | null: [state, value])
#include <inttypes.h>
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "xtr_abi.h"
#include "string_ref.h"

static const XtrFunction *lookup(const XtrRegistry *reg, const char *name) {
  for (uint32_t i = 0; i < reg->count; i++)
    if (strcmp(reg->functions[i].name, name) == 0) return &reg->functions[i];
  return NULL;
}

static int list(const XtrRegistry *reg) {
  printf("abi %" PRIu32 " count %" PRIu32 "\n", reg->abi_version, reg->count);
  for (uint32_t i = 0; i < reg->count; i++) {
    const XtrFunction *f = &reg->functions[i];
    printf("%s %" PRIu32 " ", f->name, f->arity);
    for (uint32_t k = 0; k < f->arity; k++) printf(k ? ",%d" : "%d", f->params[k]);
    printf(" %d %s", f->ret, f->hash[0] ? f->hash : "-");
    for (uint32_t k = 0; k < f->arity; k++) printf(" %s", f->param_names[k]);
    printf("\n");
  }
  return 0;
}

static uint64_t bits(double x) {
  uint64_t u;
  memcpy(&u, &x, sizeof u);
  return u;
}

static double from_bits(uint64_t u) {
  double x;
  memcpy(&x, &u, sizeof x);
  return x;
}

static int calc(const XtrRegistry *reg) {
  char name[64];
  int32_t period;
  if (scanf("%63s %" SCNd32, name, &period) != 2) return 2;
  const XtrFunction *f = lookup(reg, name);
  if (f == NULL || f->arity != 2 || f->params[0] != XTR_F64_ARRAY || f->params[1] != XTR_I32 || f->ret != XTR_F64_ARRAY) return 3;
  size_t cap = 16, n = 0;
  double *values = malloc(cap * sizeof(double));
  uint64_t u;
  while (scanf("%" SCNx64, &u) == 1) {
    if (n == cap) values = realloc(values, (cap *= 2) * sizeof(double));
    values[n++] = from_bits(u);
  }
  XtrValue args[2];
  args[0].array.ptr = values;
  args[0].array.len = n;
  args[1].i32 = period;
  XtrValue ret;
  XtrAbiError err = {-1, NULL};
  f->call(args, &ret, &err);
  if (err.code != XTR_OK) {
    fprintf(stderr, "error %d: %s\n", err.code, err.message);
    reg->free_error(err.message);
    return 1;
  }
  const double *out = ret.array.ptr;
  for (size_t i = 0; i < ret.array.len; i++) printf("%016" PRIx64 "\n", bits(out[i]));
  reg->free_array(f->ret, ret.array);
  free(values);
  return 0;
}

static void invoke(const XtrRegistry *reg, const char *name, XtrValue *args, XtrValue *ret, XtrAbiError *err) {
  const XtrFunction *f = lookup(reg, name);
  if (f == NULL) {
    printf("missing %s\n", name);
    exit(4);
  }
  err->code = -1;
  err->message = NULL;
  by_ref(f, args);
  f->call(args, ret, err);
}

static void report_error(const XtrRegistry *reg, const char *key, XtrAbiError *err) {
  printf("%s %d %s\n", key, err->code, err->message ? err->message : "(null)");
  reg->free_error(err->message);
}

static int probe(const XtrRegistry *reg) {
  XtrAbiError err;
  XtrValue a[2], r;
  double xs[] = {1.5, -2.0, 4.0};

  a[0].array.ptr = xs;
  a[0].array.len = 3;
  a[1].i32 = 1;
  invoke(reg, "at", a, &r, &err);
  printf("at_ok %d %g\n", err.code, r.f64);

  a[1].i32 = 7;
  invoke(reg, "at", a, &r, &err);
  report_error(reg, "at_outside", &err);

  a[0].i32 = -1;
  invoke(reg, "zeros", a, &r, &err);
  printf("zeros_neg_ptr %s %zu\n", r.array.ptr == NULL ? "null" : "no-null", r.array.len);
  report_error(reg, "zeros_neg", &err);

  a[0].i32 = 4;
  invoke(reg, "zeros", a, &r, &err);
  printf("zeros_ok %d %zu %g\n", err.code, r.array.len, ((double *)r.array.ptr)[0] + ((double *)r.array.ptr)[3]);
  reg->free_array(XTR_F64_ARRAY, r.array);

  a[0].i32 = 2147483647;
  a[1].i32 = 1;
  invoke(reg, "sum", a, &r, &err);
  printf("sum %d %" PRId32 "\n", err.code, r.i32);

  a[0].f64 = -0.0;
  invoke(reg, "positive", a, &r, &err);
  bool p = r.b;
  a[0].f64 = 3.0;
  invoke(reg, "positive", a, &r, &err);
  printf("positive %d %d %d\n", err.code, p, r.b);

  int32_t is[] = {1, -3, 1073741824};
  a[0].array.ptr = is;
  a[0].array.len = 3;
  invoke(reg, "twice", a, &r, &err);
  const int32_t *d = r.array.ptr;
  printf("twice %d %zu %" PRId32 " %" PRId32 " %" PRId32 "\n", err.code, r.array.len, d[0], d[1], d[2]);
  reg->free_array(XTR_I32_ARRAY, r.array);

  a[0].f64 = 1.0;
  invoke(reg, "nothing", a, &r, &err);
  printf("nothing %d\n", err.code);

  double dst[] = {0.0, 0.0, 9.0};
  double src[] = {1.5, -2.0};
  XtrValue c[3];
  c[0].array.ptr = dst;
  c[0].array.len = 3;
  c[1].array.ptr = src;
  c[1].array.len = 2;
  c[2].f64 = 2.0;
  invoke(reg, "copy", c, &r, &err);
  printf("copy %d %g %g %g\n", err.code, dst[0], dst[1], dst[2]);

  c[1].array.ptr = dst + 2; /* overlaps dst */
  c[1].array.len = 1;
  invoke(reg, "copy", c, &r, &err);
  report_error(reg, "copy_alias", &err);
  printf("copy_alias_intact %g %g %g\n", dst[0], dst[1], dst[2]);

  c[1].array.ptr = src;
  c[1].array.len = 0; /* empty: overlaps nothing */
  c[0].array.len = 0;
  invoke(reg, "copy", c, &r, &err);
  printf("copy_empty %d\n", err.code);

  {
    const XtrFunction *f = lookup(reg, "moves");
    const XtrRecordType *pr = f->param_records[0];
    printf("moves_shape %s %" PRIu32 " %s %d %s %d %s %d %s %d %s %s\n", pr->name, pr->count, pr->field_names[0], pr->field_types[0], pr->field_names[1],
           pr->field_types[1], pr->field_names[2], pr->field_types[2], pr->field_names[3], pr->field_types[3], f->param_records[1] == NULL ? "null" : "no-null",
           f->ret_record == pr ? "same" : "another");
    XtrValue fields[4], output[4], m[2];
    fields[0].f64 = 1.5;
    fields[1].f64 = -0.0;
    fields[2].i32 = 2147483647;
    fields[3].b = true;
    m[0].record = fields;
    m[1].f64 = 2.0;
    r.record = output;
    invoke(reg, "moves", m, &r, &err);
    printf("moves %d %g %g %" PRId32 " %d %d\n", err.code, output[0].f64, output[1].f64, output[2].i32, output[3].b, signbit(output[1].f64) != 0);
  }

  {
    /* The other typed arrays: each by its code, without copying. */
    uint8_t u8[] = {0, 127, 128, 255};
    a[0].array.ptr = u8;
    a[0].array.len = 4;
    invoke(reg, "aInt8", a, &r, &err);
    const int8_t *i8 = r.array.ptr;
    printf("aInt8 %d %zu %d %d %d %d\n", err.code, r.array.len, i8[0], i8[1], i8[2], i8[3]);
    reg->free_array(lookup(reg, "aInt8")->ret, r.array);

    uint8_t px[] = {10, 100, 220};
    a[0].array.ptr = px;
    a[0].array.len = 3;
    a[1].f64 = 1.25;
    invoke(reg, "scale", a, &r, &err);
    printf("scale %d %d %d %d\n", err.code, px[0], px[1], px[2]);

    float fs[] = {1.5f, -0.0f, 3.4028234663852886e38f};
    a[0].array.ptr = fs;
    a[0].array.len = 3;
    invoke(reg, "doubleF32", a, &r, &err);
    const float *f2 = r.array.ptr;
    printf("doubleF32 %d %zu %g %g %g\n", err.code, r.array.len, f2[0], f2[1], f2[2]);
    reg->free_array(lookup(reg, "doubleF32")->ret, r.array);

    uint16_t hi[] = {65535, 1};
    int16_t lo[] = {-1, 2};
    a[0].array.ptr = hi;
    a[0].array.len = 2;
    a[1].array.ptr = lo;
    a[1].array.len = 2;
    invoke(reg, "words", a, &r, &err);
    const uint32_t *w = r.array.ptr;
    printf("words %d %" PRIu32 " %" PRIu32 "\n", err.code, w[0], w[1]);
    reg->free_array(lookup(reg, "words")->ret, r.array);

    /* Writable overlapping an argument of another element size: error, nothing written. */
    float buf[2] = {7.0f, 9.0f};
    a[0].array.ptr = (uint8_t *)buf + 4;
    a[0].array.len = 2;
    a[1].array.ptr = buf;
    a[1].array.len = 2;
    invoke(reg, "mix", a, &r, &err);
    report_error(reg, "mix_alias", &err);
    printf("mix_intact %g %g\n", buf[0], buf[1]);
  }

  {
    /* JS errors thrown with throw: XtrAbiError.code is their class and message their message (NULL without one). */
    a[0].i32 = 1;
    invoke(reg, "throws", a, &r, &err);
    report_error(reg, "throws_range", &err);
    a[0].i32 = 2;
    invoke(reg, "throws", a, &r, &err);
    report_error(reg, "throws_type", &err);
    a[0].i32 = 0;
    invoke(reg, "throws", a, &r, &err);
    printf("throws_ok %d %g\n", err.code, r.f64);
    double w[] = {0.0};
    a[0].array.ptr = w;
    a[0].array.len = 1;
    a[1].f64 = -1.0;
    invoke(reg, "throwsVoid", a, &r, &err);
    printf("throws_void_written %g\n", w[0]);
    report_error(reg, "throws_void", &err);
  }

  printf("still_alive 1\n");
  return 0;
}

/* Array<T> (tests/fixtures/ffi_lists.ts): nested input XtrValues and Rust's output arena. */
static void release(const XtrRegistry *reg, const char *key) {
  void *o = reg->take_output();
  printf("%s_arena %s", key, o == NULL ? "null" : "no-null");
  reg->free_output(o);
  printf(" %s\n", reg->take_output() == NULL ? "empty" : "continues");
}

static int lists(const XtrRegistry *reg) {
  XtrAbiError err;
  XtrValue a[2], r;

  {
    const XtrFunction *f = lookup(reg, "shift");
    const XtrType *p = f->param_types[0];
    const XtrRecordType *rt = p->elem->record;
    printf("shape %d %d %d %s %" PRIu32 " %s %d %d %d %d %s\n", f->params[0], p->kind, p->elem->kind, rt->name, rt->count, rt->field_names[0], rt->field_types[0],
           rt->fields[1].kind, f->param_types[1]->kind, f->ret_type->kind, f->ret_type->elem->record == rt ? "same" : "another");
  }

  XtrValue xs[] = {{.f64 = 2.0}, {.f64 = 3.0}}, ys[] = {{.f64 = 4.0}, {.f64 = 5.0}}, fields[2];
  a[0].array.ptr = xs;
  a[0].array.len = 2;
  a[1].array.ptr = ys;
  a[1].array.len = 2;
  r.record = fields;
  invoke(reg, "center", a, &r, &err);
  printf("center %d %g %g\n", err.code, fields[0].f64, fields[1].f64);
  release(reg, "center");

  XtrValue p0[] = {{.f64 = 1.0}, {.f64 = -0.0}}, p1[] = {{.f64 = 2.5}, {.f64 = 7.0}}, ps[2];
  ps[0].record = p0;
  ps[1].record = p1;
  a[0].array.ptr = ps;
  a[0].array.len = 2;
  a[1].f64 = 0.5;
  invoke(reg, "shift", a, &r, &err);
  {
    const XtrValue *o = r.array.ptr;
    printf("shift %d %zu %g %g %g %g %d\n", err.code, r.array.len, o[0].record[0].f64, o[0].record[1].f64, o[1].record[0].f64, o[1].record[1].f64,
           signbit(o[0].record[1].f64) != 0);
  }
  release(reg, "shift");

  a[0].array.ptr = NULL;
  a[0].array.len = 0;
  invoke(reg, "shift", a, &r, &err);
  printf("shift_empty %d %zu\n", err.code, r.array.len);
  release(reg, "shift_empty");

  a[0].i32 = 4;
  invoke(reg, "rows", a, &r, &err);
  printf("rows %d %zu", err.code, r.array.len);
  for (size_t i = 0; i < r.array.len; i++) {
    const XtrValue *row = ((const XtrValue *)r.array.ptr)[i].array.ptr;
    printf(" [");
    for (size_t j = 0; j < ((const XtrValue *)r.array.ptr)[i].array.len; j++) printf(j ? ",%" PRId32 : "%" PRId32, row[j].i32);
    printf("]");
  }
  printf("\n");
  release(reg, "rows");

  XtrValue bs[] = {{.b = true}, {.b = false}, {.b = true}};
  a[0].array.ptr = bs;
  a[0].array.len = 3;
  invoke(reg, "count", a, &r, &err);
  printf("count %d %" PRId32 "\n", err.code, r.i32);

  XtrValue ls[] = {{.f64 = 1.0}, {.f64 = 2.0}, {.f64 = 3.0}};
  a[0].array.ptr = ls;
  a[0].array.len = 3;
  a[1].i32 = 1;
  invoke(reg, "length", a, &r, &err);
  printf("length %d %zu %g\n", err.code, r.array.len, ((const XtrValue *)r.array.ptr)[0].f64);
  release(reg, "length");
  a[1].i32 = -1;
  invoke(reg, "length", a, &r, &err);
  report_error(reg, "negative_length", &err);
  release(reg, "negative_length");
  a[1].i32 = 5;
  invoke(reg, "length", a, &r, &err);
  report_error(reg, "length_grows", &err);
  release(reg, "length_grows");

  {
    /* Array<string>: the elements are XTR_STRING16 (UTF-16 units in value.array), in the output arena. */
    const XtrFunction *f = lookup(reg, "chunks");
    printf("chunks_shape %d %d %d %d\n", f->params[0], f->ret, f->ret_type->kind, f->ret_type->elem->kind);
    uint16_t text[] = {'a', ',', 0xD800, ',', ',', 'b'}, comma[] = {','};
    a[0].array.ptr = text;
    a[0].array.len = 6;
    a[1].array.ptr = comma;
    a[1].array.len = 1;
    invoke(reg, "chunks", a, &r, &err);
    printf("chunks %d %zu", err.code, r.array.len);
    for (size_t i = 0; i < r.array.len; i++) {
      const XtrArray u = ((const XtrValue *)r.array.ptr)[i].array;
      printf(" [");
      for (size_t j = 0; j < u.len; j++) printf(j ? ".%x" : "%x", ((const uint16_t *)u.ptr)[j]);
      printf("]");
    }
    printf("\n");
    release(reg, "chunks");
    uint16_t x0[] = {'h', 'i'}, x2[] = {0xDC00};
    XtrValue xs3[3];
    xs3[0].array.ptr = x0;
    xs3[0].array.len = 2;
    xs3[1].array.ptr = NULL;
    xs3[1].array.len = 0;
    xs3[2].array.ptr = x2;
    xs3[2].array.len = 1;
    a[0].array.ptr = xs3;
    a[0].array.len = 3;
    invoke(reg, "unite", a, &r, &err);
    printf("unite %d", err.code);
    for (size_t j = 0; j < r.array.len; j++) printf(j ? ".%x" : " %x", ((const uint16_t *)r.array.ptr)[j]);
    printf("\n");
    reg->free_array(XTR_STRING16, r.array);
    release(reg, "unite");
  }

  {
    /* Record with an Array inside: the pts field is an XTR_LIST of records; the result leaves the fields in the caller's
       slot and the list in the arena. */
    const XtrFunction *f = lookup(reg, "lengthen");
    const XtrRecordType *rt = f->param_records[0];
    printf("lengthen_shape %d %s %" PRIu32 " %d %d %d %s\n", f->params[0], rt->name, rt->count, rt->field_types[0], rt->field_types[1], rt->fields[1].elem->kind,
           rt->fields[1].elem->record->name);
    XtrValue c0[] = {{.f64 = 1.0}, {.f64 = 2.0}}, list[1], leg[2], point[] = {{.f64 = -3.0}, {.f64 = 4.5}}, output[2], args[2];
    list[0].record = c0;
    leg[0].i32 = 7;
    leg[1].array.ptr = list;
    leg[1].array.len = 1;
    args[0].record = leg;
    args[1].record = point;
    r.record = output;
    invoke(reg, "lengthen", args, &r, &err);
    const XtrValue *ps = output[1].array.ptr;
    printf("lengthen %d %" PRId32 " %zu %g %g %g %g\n", err.code, output[0].i32, output[1].array.len, ps[0].record[0].f64, ps[0].record[1].f64, ps[1].record[0].f64,
           ps[1].record[1].f64);
    release(reg, "lengthen");

    XtrValue pa[] = {{.f64 = 0.0}, {.f64 = 0.0}}, pb[] = {{.f64 = 3.0}, {.f64 = 4.0}}, line[2];
    line[0].record = pa;
    line[1].record = pb;
    args[0].record = line;
    invoke(reg, "lineLen", args, &r, &err);
    printf("lineLen %d %d %g\n", lookup(reg, "lineLen")->params[0], err.code, r.f64);
  }

  /* A null pointer with a length: panic (not undefined behaviour). */
  a[0].array.ptr = NULL;
  a[0].array.len = 2;
  invoke(reg, "count", a, &r, &err);
  report_error(reg, "count_null", &err);
  printf("still_alive 1\n");
  return 0;
}

/* Map and Set (tests/fixtures/ffi_maps.ts): XTR_MAP is {key/value pairs, number of entries}. */
static int maps(const XtrRegistry *reg) {
  XtrAbiError err;
  XtrValue a[1], r;
  {
    const XtrFunction *f = lookup(reg, "reverse");
    printf("shape %d %d %d %d %d %d\n", f->params[0], f->param_types[0]->kind, f->param_types[0]->elem->kind, f->param_types[0]->value->kind, f->ret,
           f->ret_type->elem->kind);
  }
  XtrValue m[] = {{.f64 = -0.0}, {.i32 = 5}, {.f64 = NAN}, {.i32 = 7}};
  a[0].array.ptr = m;
  a[0].array.len = 2;
  invoke(reg, "sumValues", a, &r, &err);
  printf("sumValues %d %" PRId32 "\n", err.code, r.i32);

  XtrValue m2[] = {{.i32 = 3}, {.f64 = 1.5}, {.i32 = -1}, {.f64 = -0.0}, {.i32 = 9}, {.f64 = 1.5}};
  a[0].array.ptr = m2;
  a[0].array.len = 3;
  invoke(reg, "reverse", a, &r, &err);
  printf("reverse %d %zu", err.code, r.array.len);
  for (size_t i = 0; i < r.array.len; i++) {
    const XtrValue *e = r.array.ptr;
    printf(" %g:%" PRId32 "%s", e[2 * i].f64, e[2 * i + 1].i32, signbit(e[2 * i].f64) ? "-" : "");
  }
  printf("\n");
  release(reg, "reverse");

  XtrValue xs[] = {{.f64 = 2.0}, {.f64 = NAN}, {.f64 = 2.0}, {.f64 = -0.0}, {.f64 = 0.0}, {.f64 = NAN}};
  a[0].array.ptr = xs;
  a[0].array.len = 6;
  invoke(reg, "uniques", a, &r, &err);
  printf("uniques %d %zu", err.code, r.array.len);
  for (size_t i = 0; i < r.array.len; i++) printf(" %g%s", ((const XtrValue *)r.array.ptr)[i].f64, signbit(((const XtrValue *)r.array.ptr)[i].f64) ? "-" : "");
  printf("\n");
  release(reg, "uniques");

  XtrValue bs[] = {{.b = false}, {.b = true}};
  a[0].array.ptr = bs;
  a[0].array.len = 2;
  invoke(reg, "truthy", a, &r, &err);
  printf("truthy %d %" PRId32 "\n", err.code, r.i32);
  return 0;
}

/* T | undefined, T | null and T | null | undefined (tests/fixtures/ffi_optionals.ts): a block of 2 XtrValues, [0].i32
 * the state (0 undefined, 1 null, 2 present) and [1] the value. */
static void state(const XtrValue *b) {
  if (b[0].i32 == 2) printf(" %g", b[1].f64);
  else printf(" %s", b[0].i32 == 0 ? "undefined" : b[0].i32 == 1 ? "null" : "?");
}

static void text(const XtrArray a) {
  printf(" ");
  for (size_t i = 0; i < a.len; i++) putchar(((const uint16_t *)a.ptr)[i]);
}

static int optionals(const XtrRegistry *reg) {
  XtrAbiError err;
  XtrValue a[2], r;
  {
    const XtrFunction *f = lookup(reg, "half");
    const XtrFunction *e = lookup(reg, "label");
    const XtrFunction *n = lookup(reg, "note");
    const XtrRecordType *rt = n->param_types[0]->record;
    printf("shape %d,%d %d %d %d %d %d %d %d,%d,%d,%d %d %d\n", f->params[0], f->params[1], f->param_types[0]->elem->kind, f->ret, e->params[0],
           e->param_types[0]->elem->kind, n->params[0], rt->count, rt->field_types[0], rt->field_types[1], rt->field_types[2], rt->field_types[3],
           rt->fields[2].elem->kind, rt->fields[3].elem->kind);
  }
  /* half(x?: f64, k: f64 = 2): the missing one arrives as undefined (that is how the JSI bridge fills the ones JS doesn't pass). */
  XtrValue x[2], k[2];
  x[0].i32 = 2, x[1].f64 = 3.0;
  k[0].i32 = 0, k[1].i32 = 0;
  a[0].record = x;
  a[1].record = k;
  invoke(reg, "half", a, &r, &err);
  printf("half %d", err.code);
  state(r.record);
  k[0].i32 = 2, k[1].f64 = 4.0;
  invoke(reg, "half", a, &r, &err);
  state(r.record);
  x[0].i32 = 0;
  invoke(reg, "half", a, &r, &err);
  state(r.record);
  printf("\n");
  release(reg, "half");

  const uint16_t hola[] = {'h', 'o', 'l', 'a'};
  XtrValue s[2];
  a[0].record = s;
  printf("label");
  for (int32_t e = 0; e < 3; e++) {
    s[0].i32 = e;
    s[1].array.ptr = (void *)hola;
    s[1].array.len = 4;
    invoke(reg, "label", a, &r, &err);
    printf(" %d", err.code);
    text(r.array);
    reg->free_array(XTR_STRING16, r.array);
  }
  printf("\n");

  /* note({ id: 7, value: undefined, loc: { x: 1, y: 2 }, ps: [0.5, 1.5] }) */
  XtrValue pt[] = {{.f64 = 1.0}, {.f64 = 2.0}}, pts[] = {{.f64 = 0.5}, {.f64 = 1.5}};
  XtrValue value[] = {{.i32 = 0}, {.i32 = 0}}, loc[2], ps[2], fields[4];
  loc[0].i32 = 2, loc[1].record = pt;
  ps[0].i32 = 2, ps[1].array.ptr = pts, ps[1].array.len = 2;
  fields[0].i32 = 7, fields[1].record = value, fields[2].record = loc, fields[3].record = ps;
  a[0].record = fields;
  XtrValue output[4]; /* a returned record: its fields go in the slot the caller provides */
  r.record = output;
  invoke(reg, "note", a, &r, &err);
  {
    const XtrValue *o = r.record;
    const XtrValue *d = o[2].record, *p = o[3].record;
    printf("note %d %d", err.code, o[0].i32);
    state(o[1].record);
    printf(" %d %g %g %d %zu %g %g\n", d[0].i32, d[1].record[0].f64, d[1].record[1].f64, p[0].i32, p[1].array.len, ((const XtrValue *)p[1].array.ptr)[0].f64,
           ((const XtrValue *)p[1].array.ptr)[1].f64);
  }
  release(reg, "note");
  value[0].i32 = 2, value[1].f64 = 1.25;
  loc[0].i32 = 1;
  ps[0].i32 = 0;
  r.record = output;
  invoke(reg, "note", a, &r, &err);
  {
    const XtrValue *o = r.record;
    printf("note_none %d %d", err.code, o[0].i32);
    state(o[1].record);
    printf(" %d %d\n", o[2].record[0].i32, o[3].record[0].i32);
  }
  release(reg, "note_none");

  /* nulls([1.5, null, -0]): Map<i32, f64 | undefined> */
  XtrValue e0[] = {{.i32 = 2}, {.f64 = 1.5}}, e1[] = {{.i32 = 1}, {.i32 = 0}}, e2[] = {{.i32 = 2}, {.f64 = -0.0}}, xs[3];
  xs[0].record = e0, xs[1].record = e1, xs[2].record = e2;
  a[0].array.ptr = xs;
  a[0].array.len = 3;
  invoke(reg, "nulls", a, &r, &err);
  printf("nulls %d %zu", err.code, r.array.len);
  for (size_t i = 0; i < r.array.len; i++) {
    const XtrValue *m = r.array.ptr;
    printf(" %" PRId32 ":", m[2 * i].i32);
    state(m[2 * i + 1].record);
  }
  printf("\n");
  release(reg, "nulls");

  /* An async function through its call (the same one the pool runs on another thread). */
  x[0].i32 = 2, x[1].f64 = 5.0;
  a[0].record = x;
  invoke(reg, "halfAsync", a, &r, &err);
  printf("halfAsync %d", err.code);
  state(r.record);
  x[0].i32 = 0;
  invoke(reg, "halfAsync", a, &r, &err);
  state(r.record);
  printf("\n");
  release(reg, "halfAsync");
  return 0;
}

int main(int argc, char **argv) {
  const XtrRegistry *reg = xtr_registry();
  if (reg == NULL) return 5;
  if (argc > 1 && strcmp(argv[1], "list") == 0) return list(reg);
  if (argc > 1 && strcmp(argv[1], "calc") == 0) return calc(reg);
  if (argc > 1 && strcmp(argv[1], "probe") == 0) return probe(reg);
  if (argc > 1 && strcmp(argv[1], "lists") == 0) return lists(reg);
  if (argc > 1 && strcmp(argv[1], "maps") == 0) return maps(reg);
  if (argc > 1 && strcmp(argv[1], "optionals") == 0) return optionals(reg);
  fprintf(stderr, "usage: registry_test list|calc|probe|lists|maps|optionals\n");
  return 2;
}
