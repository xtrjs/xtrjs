// Real test of the C layer generated with --jsi (used by tests/jsi.test.ts).
//
//   ffi_test calc   reads "ema|rsi <period>\n<space-separated f64 hex values>\n" from stdin,
//                   calls xtr_ema/xtr_rsi and writes one hex per line (like tests/runner/main.rs).
//   ffi_test probe  calls the functions of tests/fixtures/ffi_probe.ts, including two panics,
//                   and writes one "key value" line per check.
#include <inttypes.h>
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "xtr.h"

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

static int calc(void) {
  char name[16];
  int32_t period;
  if (scanf("%15s %" SCNd32, name, &period) != 2) return 2;
  size_t cap = 16, n = 0;
  double *values = malloc(cap * sizeof(double));
  uint64_t u;
  while (scanf("%" SCNx64, &u) == 1) {
    if (n == cap) values = realloc(values, (cap *= 2) * sizeof(double));
    values[n++] = from_bits(u);
  }
  XtrError err = {-1, NULL};
  XtrF64Array out;
  if (strcmp(name, "ema") == 0) out = xtr_ema(values, n, period, &err);
  else if (strcmp(name, "rsi") == 0) out = xtr_rsi(values, n, period, &err);
  else return 2;
  if (err.code != XTR_OK) {
    fprintf(stderr, "error %d: %s\n", err.code, err.message);
    xtr_free_error(err.message);
    return 1;
  }
  for (size_t i = 0; i < out.len; i++) printf("%016" PRIx64 "\n", bits(out.ptr[i]));
  xtr_free_f64(out);
  free(values);
  return 0;
}

static void report_error(const char *key, XtrError *err) {
  printf("%s %d %s\n", key, err->code, err->message ? err->message : "(null)");
  xtr_free_error(err->message);
  err->code = -1;
  err->message = NULL;
}

static int probe(void) {
  XtrError err = {-1, NULL};
  const double xs[] = {1.5, -2.0, 4.0};

  double v = xtr_at(xs, 3, 1, &err);
  printf("at_ok %d %g\n", err.code, v);

  // Index out of range: a Rust panic, which must not cross the boundary.
  v = xtr_at(xs, 3, 7, &err);
  report_error("at_outside", &err);

  // Negative length: a JS RangeError (not a panic), with its class code.
  XtrF64Array z = xtr_zeros(-1, &err);
  printf("zeros_neg_ptr %s %zu\n", z.ptr == NULL ? "null" : "no-null", z.len);
  report_error("zeros_neg", &err);

  // Null pointer with length > 0: also an error, not undefined behavior.
  v = xtr_at(NULL, 3, 0, &err);
  report_error("at_null", &err);

  z = xtr_zeros(4, &err);
  printf("zeros_ok %d %zu %g\n", err.code, z.len, z.ptr[0] + z.ptr[3]);
  xtr_free_f64(z);

  z = xtr_zeros(0, &err);
  printf("zeros_empty %d %zu\n", err.code, z.len);
  xtr_free_f64(z);

  int32_t s = xtr_sum(2147483647, 1, &err);
  printf("sum %d %" PRId32 "\n", err.code, s);

  bool p = xtr_positive(-0.0, &err);
  bool q = xtr_positive(3.0, &err);
  printf("positive %d %d %d\n", err.code, p, q);

  const int32_t is[] = {1, -3, 1073741824};
  XtrI32Array d = xtr_twice(is, 3, &err);
  printf("twice %d %zu %" PRId32 " %" PRId32 " %" PRId32 "\n", err.code, d.len, d.ptr[0], d.ptr[1], d.ptr[2]);
  xtr_free_i32(d);

  // Empty input with a null pointer (what a zero-length ArrayBuffer gives).
  d = xtr_twice(NULL, 0, &err);
  printf("double_empty %d %zu\n", err.code, d.len);
  xtr_free_i32(d);

  xtr_nothing(1.0, &err);
  printf("nothing %d\n", err.code);

  // err == NULL is allowed: the error is lost, but no panic crosses the boundary.
  v = xtr_at(xs, 3, 99, NULL);
  printf("no_err %g\n", v);

  // JS errors raised with throw: their class code and the message in UTF-8 (NULL without a message).
  v = xtr_throws(1, &err);
  printf("throws_value %s %d\n", isnan(v) ? "nan" : "no-nan", err.code == XTR_RANGE_ERROR);
  report_error("throws_range", &err);
  v = xtr_throws(2, &err);
  report_error("throws_type", &err);
  v = xtr_throws(3, &err);
  report_error("throws_error", &err);
  v = xtr_throws(0, &err);
  printf("throws_ok %d %g\n", err.code, v);
  double dst[] = {0.0};
  xtr_throwsVoid(dst, 1, -2.5, &err);
  printf("throws_void_written %g\n", dst[0]);
  report_error("throws_void", &err);
  printf("codes %d %d %d %d %d %d %d\n", XTR_ERROR, XTR_EVAL_ERROR, XTR_RANGE_ERROR, XTR_REFERENCE_ERROR, XTR_SYNTAX_ERROR, XTR_TYPE_ERROR, XTR_URI_ERROR);
  // err == NULL with a thrown error: it is lost, with no leaks or crashes.
  v = xtr_throws(1, NULL);

  printf("still_alive 1\n");
  return 0;
}

int main(int argc, char **argv) {
  if (argc > 1 && strcmp(argv[1], "calc") == 0) return calc();
  if (argc > 1 && strcmp(argv[1], "probe") == 0) return probe();
  fprintf(stderr, "usage: ffi_test calc|probe\n");
  return 2;
}
