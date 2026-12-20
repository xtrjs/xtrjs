// Strings through the registry (ABI in packages/xtrjs/cpp/xtr_abi.h) without Hermes: the same path the JSI
// installer follows with XTR_STRING16 and XtrHost.string_op.
//
//   strings_test <host> <function> <arg>…
//     host: none (no set_host), plain (console without string_op) or js (console and test string_op)
//     arg: a string as UTF-16 units in hex separated by '.' ("-" is the empty string), or i:<n> for an i32
//   Output: "ret s:<hex>" | "ret n:<n>" | "err <code> <message16 in hex|(null)> <message utf-8|(null)>"
//
// The test string_op: XTR_STRING_UPPER and NORMALIZE return "H" + the form (0…3) + the text, to show that the
// native code asked the host for it; ERROR_MESSAGE and ERROR_NAME, "msg<n>" and "TypeError". The console always throws
// (exception number 1, of class TypeError) if the first argument starts with '!'.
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

static uint16_t *readUnits(const char *s, size_t *len) {
  *len = 0;
  uint16_t *out = malloc(sizeof(uint16_t) * (strlen(s) + 1));
  if (strcmp(s, "-") == 0) return out;
  const char *p = s;
  while (*p) {
    char *end;
    out[(*len)++] = (uint16_t)strtoul(p, &end, 16);
    p = *end == '.' ? end + 1 : end;
  }
  return out;
}

static void hex(const uint16_t *u, size_t n) {
  if (n == 0) printf("-");
  for (size_t i = 0; i < n; i++) printf(i ? ".%x" : "%x", u[i]);
}

static int32_t consoleLog(void *ctx, uint8_t method, const XtrLogArg *args, uint32_t count) {
  (void)ctx;
  (void)method;
  if (count > 0 && args[0].type == XTR_STRING16 && args[0].value.array.len > 0 && ((const uint16_t *)args[0].value.array.ptr)[0] == '!') {
    return XTR_HOST_THROW(1, XTR_TYPE_ERROR);
  }
  return XTR_OK;
}

static int32_t operate(void *ctx, uint8_t op, const uint16_t *text, size_t len, int32_t arg, void *sink, XtrSink sink_fn) {
  (void)ctx;
  char buf[32];
  switch (op) {
    case XTR_STRING_UPPER:
    case XTR_STRING_NORMALIZE:
      snprintf(buf, sizeof buf, "H%d", op == XTR_STRING_UPPER ? 9 : arg);
      sink_fn(sink, true, buf, strlen(buf));
      sink_fn(sink, false, text, len); // in two chunks: the native code has to join them
      return 0;
    case XTR_STRING_ERROR_MESSAGE:
      snprintf(buf, sizeof buf, "msg%d", arg);
      sink_fn(sink, true, buf, strlen(buf));
      return 0;
    case XTR_STRING_ERROR_NAME: sink_fn(sink, true, "TypeError", 9); return 0;
    default: return 1;
  }
}

int main(int argc, char **argv) {
  if (argc < 3) return 2;
  const XtrRegistry *reg = xtr_registry();
  if (reg->abi_version != XTR_ABI_VERSION) return 3;
  XtrHost plain = {NULL, consoleLog, NULL};
  XtrHost js = {NULL, consoleLog, operate};
  if (strcmp(argv[1], "plain") == 0) reg->set_host(&plain);
  if (strcmp(argv[1], "js") == 0) reg->set_host(&js);
  const XtrFunction *f = lookup(reg, argv[2]);
  if (!f || (uint32_t)(argc - 3) != f->arity) return 4;
  XtrValue args[8];
  uint16_t *texts[8] = {0};
  for (uint32_t i = 0; i < f->arity; i++) {
    if (f->params[i] == XTR_I32) {
      args[i].i32 = atoi(argv[3 + i] + 2);
    } else {
      size_t len;
      texts[i] = readUnits(argv[3 + i], &len);
      args[i].array = (XtrArray){texts[i], len};
    }
  }
  XtrValue ret;
  XtrAbiError err = {XTR_OK, NULL, NULL, 0};
  by_ref(f, args);
  f->call(args, &ret, &err);
  if (err.code != XTR_OK) {
    printf("err %d ", err.code);
    if (err.message16) hex(err.message16, err.message16_len);
    else printf("(null)");
    printf(" %s\n", err.message ? err.message : "(null)");
    if (err.message16) reg->free_array(XTR_STRING16, (XtrArray){err.message16, err.message16_len});
    reg->free_error(err.message);
    for (uint32_t i = 0; i < f->arity; i++) free(texts[i]);
    return 0;
  }
  if (f->ret == XTR_STRING16) {
    size_t n;
    const uint16_t *u = string_text(ret.array, &n);
    printf("ret s:");
    hex(u, n);
    printf("\n");
    string_release(reg, ret.array);
  } else {
    printf("ret n:%d\n", ret.i32);
  }
  for (uint32_t i = 0; i < f->arity; i++) free(texts[i]);
  return 0;
}
