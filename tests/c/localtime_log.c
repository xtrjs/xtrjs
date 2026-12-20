// For tests/dates-cache.test.ts (macOS): a library inserted with DYLD_INSERT_LIBRARIES into Hermes or into the
// native binary that logs to XTR_LOCALTIME_LOG every instant the process asks localtime_r for (interposed with
// __DATA,__interpose, so it also sees the calls from hermesvm.framework). With the same offset cache, both
// sides ask for the same instants in the same order.
#include <stdio.h>
#include <stdlib.h>
#include <time.h>
static struct tm *registerFn(const time_t *t, struct tm *r) {
  const char *f = getenv("XTR_LOCALTIME_LOG");
  if (f) { FILE *o = fopen(f, "a"); if (o) { fprintf(o, "%lld\n", (long long)*t); fclose(o); } }
  return localtime_r(t, r);
}
__attribute__((used)) static const struct { const void *updated; const void *old; } interposed[] __attribute__((section("__DATA,__interpose"))) = {
  {(const void *)registerFn, (const void *)localtime_r},
};
