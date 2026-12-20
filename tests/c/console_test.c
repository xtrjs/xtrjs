// console.* from native code through the registry (ABI in packages/xtrjs/cpp/xtr_abi.h), with a test console
// instead of the runtime's: the same path the JSI installer (XtrHost) follows, without Hermes.
//
//   console_test host     "set_host null|ok"
//   console_test run      calls registers() and fails() with the test console; one line per console call
//   console_test nohost   calls registers() without a console: writes nothing and returns its result
//   console_test addCall <function> <x> <n> <class>
//                         calls <function>(x: f64): f64 with a console that throws on its call number n (1, 2…; 0:
//                         never) a value of class <class> (XTR_ERROR … XTR_URI_ERROR, or XTR_OTHER_VALUE);
//                         ends with "ret <code> <number>" or "err <code> <message|(null)>"
//
// Format of each line (the same one tests/console.test.ts serializes from JS):
//   method|arg|arg…   n:<hex bits of the number> (n:nan for NaN), b:0|1, s:<utf-8 in hex>,
//   a:<constructor>:<n:…,n:…>, r:{field=<arg>,…}
#include <inttypes.h>
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "xtr_abi.h"

static const char *METHODS[] = {"log", "info", "warn", "error", "debug"};

static const XtrFunction *lookup(const XtrRegistry *reg, const char *name) {
  for (uint32_t i = 0; i < reg->count; i++)
    if (strcmp(reg->functions[i].name, name) == 0) return &reg->functions[i];
  return NULL;
}

static void number(double x) {
  if (isnan(x)) {
    printf("n:nan");
    return;
  }
  uint64_t u;
  memcpy(&u, &x, sizeof u);
  printf("n:%016" PRIx64, u);
}

// In UTF-8 like Buffer.from(s, 'utf8') in Node: a lone surrogate is U+FFFD.
static void text16(XtrArray a) {
  printf("s:");
  const uint16_t *u = a.ptr;
  size_t n = a.len;
  for (size_t k = 0; k < n; k++) {
    uint32_t c = u[k];
    if (c >= 0xd800 && c < 0xdc00 && k + 1 < n && u[k + 1] >= 0xdc00 && u[k + 1] < 0xe000) c = 0x10000 + ((c - 0xd800) << 10) + (u[++k] - 0xdc00);
    else if (c >= 0xd800 && c < 0xe000) c = 0xfffd;
    if (c < 0x80) printf("%02x", c);
    else if (c < 0x800) printf("%02x%02x", 0xc0 | (c >> 6), 0x80 | (c & 0x3f));
    else if (c < 0x10000) printf("%02x%02x%02x", 0xe0 | (c >> 12), 0x80 | ((c >> 6) & 0x3f), 0x80 | (c & 0x3f));
    else printf("%02x%02x%02x%02x", 0xf0 | (c >> 18), 0x80 | ((c >> 12) & 0x3f), 0x80 | ((c >> 6) & 0x3f), 0x80 | (c & 0x3f));
  }
}

static void scalar(uint8_t type, XtrValue v) {
  switch (type) {
    case XTR_STRING16: text16(v.array); break;
    case XTR_I32: number((double)v.i32); break;
    case XTR_F64: number(v.f64); break;
    case XTR_BOOL: printf("b:%d", v.b ? 1 : 0); break;
    default: printf("?%d", type); break;
  }
}

static void array(uint8_t type, XtrArray a) {
  const char *ctor = "?";
  switch (type) {
    case XTR_F64_ARRAY: ctor = "Float64Array"; break;
    case XTR_I32_ARRAY: ctor = "Int32Array"; break;
    case XTR_F32_ARRAY: ctor = "Float32Array"; break;
    case XTR_I8_ARRAY: ctor = "Int8Array"; break;
    case XTR_I16_ARRAY: ctor = "Int16Array"; break;
    case XTR_U8_ARRAY: ctor = "Uint8Array"; break;
    case XTR_U8_CLAMPED_ARRAY: ctor = "Uint8ClampedArray"; break;
    case XTR_U16_ARRAY: ctor = "Uint16Array"; break;
    case XTR_U32_ARRAY: ctor = "Uint32Array"; break;
  }
  printf("a:%s:", ctor);
  for (size_t i = 0; i < a.len; i++) {
    if (i) printf(",");
    double x = 0;
    switch (type) {
      case XTR_F64_ARRAY: x = ((const double *)a.ptr)[i]; break;
      case XTR_I32_ARRAY: x = ((const int32_t *)a.ptr)[i]; break;
      case XTR_F32_ARRAY: x = ((const float *)a.ptr)[i]; break;
      case XTR_I8_ARRAY: x = ((const int8_t *)a.ptr)[i]; break;
      case XTR_I16_ARRAY: x = ((const int16_t *)a.ptr)[i]; break;
      case XTR_U8_ARRAY:
      case XTR_U8_CLAMPED_ARRAY: x = ((const uint8_t *)a.ptr)[i]; break;
      case XTR_U16_ARRAY: x = ((const uint16_t *)a.ptr)[i]; break;
      case XTR_U32_ARRAY: x = ((const uint32_t *)a.ptr)[i]; break;
    }
    number(x);
  }
}

typedef struct Test {
  int fails_at;      /* method that "throws" (returns != 0), or -1 */
  int calls;
  int fails_on_call; /* call number (1, 2…) that "throws", or 0 */
  int cls;         /* class of the thrown value (XTR_ERROR … XTR_OTHER_VALUE) */
  int thrown;      /* exceptions "stored" so far (the n of XTR_HOST_THROW) */
} Test;

static int32_t consoleLog(void *ctx, uint8_t method, const XtrLogArg *args, uint32_t count) {
  Test *p = ctx;
  p->calls++;
  printf("%s", method < 5 ? METHODS[method] : "?");
  for (uint32_t i = 0; i < count; i++) {
    const XtrLogArg *a = &args[i];
    printf("|");
    if (a->type == XTR_STRING) {
      printf("s:");
      for (size_t k = 0; k < a->value.array.len; k++) printf("%02x", ((const uint8_t *)a->value.array.ptr)[k]);
    } else if (a->type == XTR_STRING16) {
      text16(a->value.array);
    } else if (a->type == XTR_RECORD) {
      printf("r:{");
      for (uint32_t k = 0; k < a->record->count; k++) {
        printf("%s%s=", k ? "," : "", a->record->field_names[k]);
        scalar(a->record->field_types[k], a->value.record[k]);
      }
      printf("}");
    } else if (a->type == XTR_I32 || a->type == XTR_F64 || a->type == XTR_BOOL) {
      scalar(a->type, a->value);
    } else {
      array(a->type, a->value.array);
    }
  }
  printf("\n");
  if (method == p->fails_at || p->calls == p->fails_on_call) return XTR_HOST_THROW(++p->thrown, p->cls);
  return 0;
}

static double registers(const XtrRegistry *reg, XtrAbiError *err) {
  const XtrFunction *f = lookup(reg, "registers");
  if (f == NULL) exit(4);
  double a[] = {0.5, -0.0, NAN};
  int32_t b[] = {1, 2, 3};
  uint8_t u[] = {0, 128, 255};
  XtrValue fields[4];
  fields[0].f64 = -0.0;
  fields[1].f64 = 2.5;
  fields[2].i32 = 42;
  fields[3].b = true;
  XtrValue args[6], ret;
  args[0].f64 = 1.5;
  args[1].i32 = -7;
  args[2].array.ptr = a;
  args[2].array.len = 3;
  args[3].array.ptr = b;
  args[3].array.len = 3;
  args[4].array.ptr = u;
  args[4].array.len = 3;
  args[5].record = fields;
  err->code = -1;
  err->message = NULL;
  f->call(args, &ret, err);
  return ret.f64;
}

static void fails(const XtrRegistry *reg, XtrAbiError *err) {
  const XtrFunction *f = lookup(reg, "fails");
  if (f == NULL) exit(4);
  XtrValue args[1], ret;
  args[0].f64 = 2.0;
  err->code = -1;
  err->message = NULL;
  f->call(args, &ret, err);
}

int main(int argc, char **argv) {
  const XtrRegistry *reg = xtr_registry();
  if (reg == NULL || reg->abi_version != XTR_ABI_VERSION) return 5;
  if (argc > 1 && strcmp(argv[1], "host") == 0) {
    printf("set_host %s\n", reg->set_host == NULL ? "null" : "ok");
    return 0;
  }
  XtrAbiError err;
  if (argc > 1 && strcmp(argv[1], "nohost") == 0) {
    double r = registers(reg, &err);
    printf("ret %d ", err.code);
    number(r);
    printf("\n");
    return 0;
  }
  if (argc > 1 && strcmp(argv[1], "run") == 0) {
    Test p = {-1, 0, 0, XTR_ERROR, 0};
    XtrHost host = {&p, consoleLog};
    const XtrHost *previous = reg->set_host(&host);
    double r = registers(reg, &err);
    printf("ret %d ", err.code);
    number(r);
    printf("\n");
    /* A console that throws in console.error: the native function ends there with the host's error (no catch). */
    p.fails_at = XTR_CONSOLE_ERROR;
    fails(reg, &err);
    printf("err %d %s\n", err.code, err.message ? err.message : "(null)");
    reg->free_error(err.message);
    /* set_host returns the previous host (the installer restores it on return: nested calls). */
    printf("restore %s %s\n", reg->set_host(previous) == &host ? "ok" : "bad", previous == NULL ? "null" : "other");
    return 0;
  }
  if (argc == 6 && strcmp(argv[1], "addCall") == 0) {
    const XtrFunction *f = lookup(reg, argv[2]);
    if (f == NULL) return 4;
    Test p = {-1, 0, atoi(argv[4]), atoi(argv[5]), 0};
    XtrHost host = {&p, consoleLog};
    const XtrHost *previous = reg->set_host(&host);
    XtrValue args[1], ret;
    args[0].f64 = strtod(argv[3], NULL);
    err.code = -1;
    err.message = NULL;
    f->call(args, &ret, &err);
    reg->set_host(previous);
    if (err.code == XTR_OK) {
      printf("ret 0 ");
      number(ret.f64);
      printf("\n");
    } else {
      printf("err %d %s\n", err.code, err.message ? err.message : "(null)");
      reg->free_error(err.message);
    }
    return 0;
  }
  fprintf(stderr, "usage: console_test host|run|nohost|addCall\n");
  return 2;
}
