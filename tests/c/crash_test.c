// A native crash in XTR code (tests/symbolicate.test.ts): spin() of tests/fixtures/stack.ts stopped by a signal while it
// runs (a recursion that is too deep no longer overflows the stack: it throws, recursion.ts). The handler prints the
// load address and the frames' addresses, as a crash report does; the test symbolicates them with the dSYM (atos) and
// maps them to the .xtr.ts with `xtr symbolicate`.
#include <execinfo.h>
#include <mach-o/dyld.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <sys/time.h>
#include <unistd.h>

#include "xtr.h"

static void handler(int sig) {
  (void)sig;
  void *frames[8];
  int n = backtrace(frames, 8);
  printf("load %p\n", (void *)_dyld_get_image_header(0));
  for (int i = 0; i < n; i++) printf("frame %p\n", frames[i]);
  fflush(stdout);
  _exit(3);
}

int main(int argc, char **argv) {
  static char alt[1 << 16];
  stack_t ss = {.ss_sp = alt, .ss_size = sizeof alt, .ss_flags = 0};
  sigaltstack(&ss, NULL);
  struct sigaction sa = {0};
  sa.sa_handler = handler;
  sa.sa_flags = SA_ONSTACK;
  sigaction(SIGSEGV, &sa, NULL);
  sigaction(SIGBUS, &sa, NULL);
  sigaction(SIGALRM, &sa, NULL);
  struct itimerval t = {.it_value = {.tv_sec = 0, .tv_usec = 200000}};
  setitimer(ITIMER_REAL, &t, NULL);
  XtrError err;
  double r = xtr_spin(argc > 1 ? atof(argv[1]) : 1e15, &err);
  printf("result %g code %d\n", r, err.code);
  return 0;
}
