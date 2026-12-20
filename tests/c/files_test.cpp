// packages/xtrjs/cpp/xtr_files.cpp on the Mac, built with -DXTR_FILES_TEST_HOOKS under ASan or TSan by
// tests/store-files.test.ts. One scenario per process:
//   files_test <dir> <scenario> [args…]
// prints "ok" (and, for some scenarios, what the test reads) and exits 0; a failed CHECK prints "FAIL …" and exits 1.
#include "xtr_files.h"

#include <dirent.h>
#include <signal.h>
#include <sys/resource.h>
#include <sys/stat.h>
#include <unistd.h>

#include <algorithm>
#include <atomic>
#include <chrono>
#include <condition_variable>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <stdexcept>
#include <mutex>
#include <string>
#include <thread>
#include <vector>

namespace f = xtr::files;

#define CHECK(c)                                                              \
  do {                                                                        \
    if (!(c)) {                                                               \
      std::printf("FAIL %s:%d: %s\n", __FILE__, __LINE__, #c);                \
      std::fflush(stdout);                                                    \
      std::_Exit(1);                                                          \
    }                                                                         \
  } while (0)

namespace {

std::string dir;

std::vector<uint8_t> bytes(const std::string &s) { return {s.begin(), s.end()}; }
std::string text(const std::optional<std::vector<uint8_t>> &b) { return b ? std::string(b->begin(), b->end()) : "<none>"; }

// The message of the Failure `fn` throws ("<none>" if it does not throw).
template <class F>
std::string thrown(F fn) {
  try {
    fn();
  } catch (const f::Failure &e) {
    return e.what();
  }
  return "<none>";
}

bool exists(const std::string &name) {
  struct stat st;
  return ::stat((dir + "/" + name).c_str(), &st) == 0;
}

std::vector<std::string> listing() {
  std::vector<std::string> out;
  DIR *d = ::opendir(dir.c_str());
  if (d == nullptr) return out;
  while (dirent *e = ::readdir(d)) {
    if (e->d_name[0] != '.') out.emplace_back(e->d_name);
  }
  ::closedir(d);
  std::sort(out.begin(), out.end());
  return out;
}

void setup() { f::configure({dir, nullptr}); }

// A body that checks itself: [u32 length][u32 CRC-32C of the payload][payload].
std::vector<uint8_t> sealed(const std::string &payload) {
  std::vector<uint8_t> b(8 + payload.size());
  uint32_t n = static_cast<uint32_t>(payload.size());
  std::memcpy(b.data(), &n, 4);
  uint32_t c = f::crc32c(reinterpret_cast<const uint8_t *>(payload.data()), payload.size());
  std::memcpy(b.data() + 4, &c, 4);
  std::memcpy(b.data() + 8, payload.data(), payload.size());
  return b;
}
bool whole(const std::vector<uint8_t> &b) {
  if (b.size() < 8) return false;
  uint32_t n, c;
  std::memcpy(&n, b.data(), 4);
  std::memcpy(&c, b.data() + 4, 4);
  return n == b.size() - 8 && c == f::crc32c(b.data() + 8, n);
}

// ---- a producer for the C function: counts its calls, can block and can fail ----
struct Producer {
  std::string body;
  int32_t code = 0;
  size_t chunk = 0;  // 0: all at once
  std::mutex *gate = nullptr;
  std::atomic<int> *produced = nullptr;
  std::atomic<int> *released = nullptr;
};
int32_t produce(void *ctx, void *sink, XtrFileSink write) {
  auto *p = static_cast<Producer *>(ctx);
  if (p->gate != nullptr) std::lock_guard<std::mutex> hold(*p->gate);  // blocks while the test holds the gate
  if (p->produced != nullptr) (*p->produced)++;
  if (p->code == -99) throw std::runtime_error("boom");
  if (p->code != 0) return p->code;
  const auto *b = reinterpret_cast<const uint8_t *>(p->body.data());
  size_t step = p->chunk == 0 ? p->body.size() : p->chunk;
  for (size_t i = 0; i < p->body.size(); i += step) write(sink, b + i, std::min(step, p->body.size() - i));
  return 0;
}
void release(void *ctx) {
  auto *p = static_cast<Producer *>(ctx);
  if (p->released != nullptr) (*p->released)++;
  delete p;
}

// ---- scenarios ----

void crc() {
  const char *v = "123456789";
  CHECK(f::crc32c(reinterpret_cast<const uint8_t *>(v), 9) == 0xE3069283u);
  CHECK(f::crc32cTable(reinterpret_cast<const uint8_t *>(v), 9) == 0xE3069283u);
  CHECK(f::crc32c(nullptr, 0) == 0);
  std::vector<uint8_t> b(4096 + 8);
  uint32_t s = 7;
  for (auto &x : b) x = static_cast<uint8_t>((s = s * 1103515245u + 12345u) >> 16);
  for (size_t off = 0; off < 8; off++)
    for (size_t n : {0, 1, 3, 7, 8, 9, 15, 16, 17, 63, 64, 65, 255, 1000, 4096}) CHECK(f::crc32c(b.data() + off, n) == f::crc32cTable(b.data() + off, n));
}

void names() {
  const std::string z64(64, 'z'), z65(65, 'z');
  for (std::string ok : {std::string("a"), std::string("market"), std::string("A-b_c.d"), std::string("x.tmp2"), std::string("x.old-"), std::string("x.olds"), std::string("x.old-2a"), std::string("1"), std::string("ab.TMPx"), z64}) {
    if (!f::check(ok).empty()) std::printf("valid name rejected: %s\n", ok.c_str());
    CHECK(f::check(ok).empty());
  }
  for (std::string bad : {std::string(""), std::string(".a"), std::string(".."), std::string("a/b"), std::string("a b"), std::string("é"), std::string("x.tmp"), std::string("X.TMP"), std::string("x.old"), std::string("x.Old"), std::string("x.old-2"), std::string("x.old-10"), std::string(".tmp"), std::string("a\0b", 3), z65}) {
    if (f::check(bad).empty()) std::printf("invalid name accepted: %s\n", bad.c_str());
    CHECK(!f::check(bad).empty());
  }
  std::printf("%s\n", f::check("a/b").c_str());
  setup();
  std::printf("%s\n", thrown([] { f::write("a/b", bytes("x")); }).c_str());
  std::printf("%s\n", thrown([] { f::read(".x"); }).c_str());
  std::printf("%s\n", thrown([] { f::keep("x.tmp"); }).c_str());
  std::printf("%s\n", thrown([] { f::wait(0); }).c_str());
  std::printf("%s\n", thrown([] { f::wait((uint64_t{5} << 16) | 3); }).c_str());
  std::atomic<int> released{0};
  auto *p = new Producer{"x"};
  p->released = &released;
  CHECK(xtr_files_write("a/b", 3, p, produce, release) == 0);
  CHECK(released == 1);
  CHECK(listing().empty());
}

void unconfigured() {
  std::printf("%s\n", thrown([] { f::write("a", bytes("x")); }).c_str());
  std::printf("%s\n", thrown([] { f::read("a"); }).c_str());
  CHECK(!f::available());
  std::atomic<int> released{0};
  auto *p = new Producer{"x"};
  p->released = &released;
  CHECK(xtr_files_write("a", 1, p, produce, release) == 0);
  CHECK(released == 1);
}

void roundtrip() {
  setup();
  CHECK(f::available());
  CHECK(!f::read("x").has_value());
  uint64_t t = f::write("x", bytes("hello"));
  CHECK(t > 0);
  f::wait(t);
  f::wait(t);  // twice: the same answer
  CHECK(text(f::read("x")) == "hello");
  f::wait(f::write("empty", {}));
  auto e = f::read("empty");
  CHECK(e.has_value() && e->empty());
  // A big file through the C function in small pieces.
  std::string big(300000, 'q');
  for (size_t i = 0; i < big.size(); i++) big[i] = static_cast<char>('a' + i % 26);
  std::atomic<int> produced{0}, released{0};
  auto *p = new Producer{big};
  p->chunk = 4093;
  p->produced = &produced;
  p->released = &released;
  uint64_t tb = xtr_files_write("big", 3, p, produce, release);
  CHECK(tb > 0);
  f::wait(tb);
  CHECK(produced == 1 && released == 1);
  CHECK(text(f::read("big")) == big);
  CHECK(!f::failed("big").has_value());
  CHECK((listing() == std::vector<std::string>{"big", "empty", "x"}));
}

// While the worker is busy with "a", three writes for "x": the second and third replace the queued one; a read of "x" waits.
void replace() {
  setup();
  std::mutex gate;
  std::atomic<int> producedA{0}, releasedA{0}, produced{0}, released{0};
  gate.lock();
  auto *a = new Producer{"A"};
  a->gate = &gate;
  a->produced = &producedA;
  a->released = &releasedA;
  uint64_t ta = xtr_files_write("a", 1, a, produce, release);
  std::vector<uint64_t> tx;
  for (const char *body : {"x1", "x2", "x3"}) {
    auto *p = new Producer{body};
    p->produced = &produced;
    p->released = &released;
    tx.push_back(xtr_files_write("x", 1, p, produce, release));
  }
  CHECK(tx[0] < tx[1] && tx[1] < tx[2] && ta < tx[0]);
  CHECK(released == 2 && produced == 0);  // x1 and x2 replaced without running
  std::string seen;
  std::thread reader([&] { seen = text(f::read("x")); });
  std::this_thread::sleep_for(std::chrono::milliseconds(50));
  CHECK(seen.empty());  // still waiting for the queued write
  gate.unlock();
  reader.join();
  CHECK(seen == "x3");
  for (uint64_t t : tx) f::wait(t);
  f::wait(ta);
  CHECK(producedA == 1 && releasedA == 1 && produced == 1 && released == 3);
  CHECK(text(f::read("a")) == "A");
  CHECK((listing() == std::vector<std::string>{"a", "x"}));
}

// Many writes of the same names from two threads, with reads in between: the last one stays, never an older one.
void stress() {
  setup();
  std::vector<std::thread> ts;
  for (int k = 0; k < 2; k++) {
    ts.emplace_back([k] {
      std::string name = "n" + std::to_string(k);
      uint64_t last = 0;
      for (int i = 0; i < 300; i++) {
        last = f::write(name, bytes(std::to_string(i)));
        if (i % 37 == 0) f::wait(last);
        if (i % 53 == 0) {
          auto r = f::read(name);
          CHECK(r.has_value() && text(r) == std::to_string(i));
        }
        (void)f::failed(name);
      }
      f::wait(last);
      CHECK(text(f::read(name)) == "299");
    });
  }
  for (auto &t : ts) t.join();
}

void producerError() {
  setup();
  f::wait(f::write("x", bytes("before")));
  auto *p = new Producer{"after"};
  p->code = 7;
  uint64_t t = xtr_files_write("x", 1, p, produce, release);
  std::printf("%s\n", thrown([t] { f::wait(t); }).c_str());
  // Another name's success does not hide it (failed() is per name).
  f::wait(f::write("other", bytes("fine")));
  CHECK(!f::failed("other").has_value());
  auto first = f::failed("x");
  CHECK(first.has_value());
  std::printf("%s\n", first->c_str());
  CHECK(!f::failed("x").has_value());  // once
  CHECK(text(f::read("x")) == "before");
  CHECK((listing() == std::vector<std::string>{"other", "x"}));
  // The next write works and wait() on the failed ticket now says it is on disk (newer bytes are).
  uint64_t t2 = f::write("x", bytes("again"));
  f::wait(t2);
  f::wait(t);
  CHECK(!f::failed("x").has_value());
  // A failure followed by a success of the same name, unread: the success clears it.
  auto *q = new Producer{"no"};
  q->code = 8;
  xtr_files_write("x", 1, q, produce, release);
  f::wait(f::write("x", bytes("yes")));
  CHECK(!f::failed("x").has_value());
  std::printf("%s\n", thrown([] { f::failed("x.tmp"); }).substr(0, 30).c_str());
  // A store's file past 4 GiB: the twin's message.
  auto *big = new Producer{"big"};
  big->code = XTR_FILE_TOO_LARGE;
  std::printf("%s\n", thrown([&] { f::wait(xtr_files_write("x", 1, big, produce, release)); }).c_str());
  CHECK(text(f::read("x")) == "yes");
}

void permissions() {
  setup();
  f::wait(f::write("x", bytes("before")));
  CHECK(::chmod(dir.c_str(), 0500) == 0);
  uint64_t t = f::write("x", bytes("after"));
  std::printf("%s\n", thrown([t] { f::wait(t); }).c_str());
  CHECK(f::failed("x").has_value());
  CHECK(text(f::read("x")) == "before");
  std::printf("%s\n", thrown([] { f::keep("x"); }).c_str());
  CHECK(::chmod(dir.c_str(), 0000) == 0);
  std::printf("%s\n", thrown([] { f::read("x"); }).c_str());
  CHECK(::chmod(dir.c_str(), 0700) == 0);
  CHECK(text(f::read("x")) == "before");
  CHECK((listing() == std::vector<std::string>{"x"}));
}

// The file system refuses the bytes halfway (RLIMIT_FSIZE, like a full disk): the previous file stays and no .tmp is left.
void full() {
  setup();
  ::signal(SIGXFSZ, SIG_IGN);
  f::wait(f::write("x", bytes(std::string(500, 'o'))));
  rlimit lim{4096, RLIM_INFINITY};
  CHECK(::setrlimit(RLIMIT_FSIZE, &lim) == 0);
  uint64_t t = f::write("x", bytes(std::string(100000, 'n')));
  std::printf("%s\n", thrown([t] { f::wait(t); }).c_str());
  CHECK(text(f::read("x")) == std::string(500, 'o'));
  CHECK((listing() == std::vector<std::string>{"x"}));
}

void keep() {
  setup();
  std::printf("%s\n", thrown([] { f::keep("x"); }).c_str());
  for (int i = 1; i <= 5; i++) {
    f::wait(f::write("x", bytes("v" + std::to_string(i))));
    std::printf("%s\n", f::keep("x").c_str());
    CHECK(!f::read("x").has_value());
  }
  // .old was v1, .old-2 v2, .old-3 v3; the 4th and 5th dropped the oldest each time: v3, v4, v5 remain in order.
  auto at = [](const char *n) {
    FILE *fp = std::fopen((dir + "/" + n).c_str(), "rb");
    if (fp == nullptr) return std::string("<none>");
    char buf[64];
    size_t k = std::fread(buf, 1, sizeof buf, fp);
    std::fclose(fp);
    return std::string(buf, k);
  };
  std::printf("%s %s %s\n", at("x.old").c_str(), at("x.old-2").c_str(), at("x.old-3").c_str());
  CHECK((listing() == std::vector<std::string>{"x.old", "x.old-2", "x.old-3"}));
}

// A producer that throws, and a busy callback that throws: the write fails (or not) and the worker goes on.
void throwing() {
  f::configure({dir, [](bool) { throw std::runtime_error("busy"); }});
  f::wait(f::write("x", bytes("before")));
  std::atomic<int> released{0};
  auto *p = new Producer{"after"};
  p->code = -99;
  p->released = &released;
  uint64_t t = xtr_files_write("x", 1, p, produce, release);
  std::printf("%s\n", thrown([t] { f::wait(t); }).c_str());
  CHECK(released == 1);
  CHECK(text(f::read("x")) == "before");
  CHECK((listing() == std::vector<std::string>{"x"}));
  f::wait(f::write("x", bytes("after")));
  CHECK(text(f::read("x")) == "after");
}

// The rename is done but the folder cannot be synced: the new bytes are the file, and it is reported as this write's error.
void folderSync() {
  setup();
  f::wait(f::write("x", bytes("before")));
  xtr_files_test_errno = [](const char *step) { return std::strcmp(step, "folder") == 0 ? EIO : 0; };
  uint64_t t = f::write("x", bytes("after"));
  std::printf("%s\n", thrown([t] { f::wait(t); }).c_str());
  CHECK(text(f::read("x")) == "after");
  CHECK(f::failed("x").has_value());
  xtr_files_test_errno = nullptr;
  f::wait(f::write("x", bytes("again")));
  f::wait(t);
  CHECK(!f::failed("x").has_value());
}

// The folder and its parents do not exist yet.
void nested() {
  dir += "/a/b/xtr-store";
  setup();
  f::wait(f::write("x", bytes("deep")));
  CHECK(text(f::read("x")) == "deep");
}

// Tickets above 2^32 (the sequence number starts at 2^20).
void bigTickets() {
  setup();
  xtr_files_test_seq(uint64_t{1} << 20);
  uint64_t t = f::write("x", bytes("v"));
  CHECK(t > (uint64_t{1} << 32));
  f::wait(t);
  std::printf("%llu\n", static_cast<unsigned long long>(t));
  std::printf("%s\n", thrown([t] { f::wait(t + (uint64_t{1} << 16)); }).c_str());
}

// keep() with the three kept files taken, failing at the first rename: nothing is lost and the order stays.
void keepFault() {
  setup();
  for (int i = 1; i <= 3; i++) {
    f::wait(f::write("x", bytes("v" + std::to_string(i))));
    f::keep("x");
  }
  f::wait(f::write("x", bytes("v4")));
  xtr_files_test_errno = [](const char *step) { return std::strcmp(step, "rotate") == 0 ? EIO : 0; };
  std::printf("%s\n", thrown([] { f::keep("x"); }).c_str());
  xtr_files_test_errno = nullptr;
  CHECK((listing() == std::vector<std::string>{"x", "x.old", "x.old-2", "x.old-3"}));
  std::printf("%s\n", f::keep("x").c_str());
}

std::string contents(const char *n) {
  FILE *fp = std::fopen((dir + "/" + n).c_str(), "rb");
  if (fp == nullptr) return "-";
  char buf[64];
  size_t k = std::fread(buf, 1, sizeof buf, fp);
  std::fclose(fp);
  return std::string(buf, k);
}

void printKept() { std::printf("%s %s %s %s\n", contents("x").c_str(), contents("x.old").c_str(), contents("x.old-2").c_str(), contents("x.old-3").c_str()); }

// x, its kept files (v1 v2 v3 from the oldest) and a .tmp a killed process left.
void withKept() {
  for (int i = 1; i <= 3; i++) {
    f::wait(f::write("x", bytes("v" + std::to_string(i))));
    f::keep("x");
  }
  f::wait(f::write("x", bytes("v4")));
  FILE *fp = std::fopen((dir + "/x.tmp").c_str(), "wb");
  std::fputs("half", fp);
  std::fclose(fp);
}

// remove(): every file of the name goes, missing ones are not an error, a fault leaves them, and it orders with writes.
void removeAll() {
  setup();
  f::wait(f::remove("x"));  // nothing there yet
  withKept();
  f::wait(f::write("other", bytes("o")));
  xtr_files_test_errno = [](const char *step) { return std::strcmp(step, "remove") == 0 ? EIO : 0; };
  uint64_t bad = f::remove("x");
  std::printf("%s\n", thrown([bad] { f::wait(bad); }).c_str());
  xtr_files_test_errno = nullptr;
  CHECK((listing() == std::vector<std::string>{"other", "x", "x.old", "x.old-2", "x.old-3", "x.tmp"}));
  CHECK(f::failed("x").has_value());
  f::wait(f::remove("x"));
  CHECK((listing() == std::vector<std::string>{"other"}));
  CHECK(!f::failed("x").has_value());
  // Queued behind a write of another name: a queued write of x is cancelled by the removal, and a write after the
  // removal does not replace it (the kept files still go), then runs after it.
  withKept();
  std::mutex gate;
  gate.lock();
  auto *p = new Producer{"held"};
  p->gate = &gate;
  uint64_t held = xtr_files_write("other", 5, p, produce, release);
  uint64_t before = f::write("x", bytes("before"));
  uint64_t removal = f::remove("x");
  uint64_t after = f::write("x", bytes("after"));
  uint64_t later = f::write("x", bytes("later"));  // replaces "after", behind the removal
  gate.unlock();
  f::wait(held);
  f::wait(before);  // replaced by the removal, which succeeded: on disk means "superseded"
  f::wait(removal);
  f::wait(after);
  f::wait(later);
  std::printf("%s\n", contents("x").c_str());
  CHECK((listing() == std::vector<std::string>{"other", "x"}));
}

// remove() killed at a step: the file goes first, so no step leaves it with its kept files gone.
void removeKill(const char *step) {
  setup();
  withKept();
  static std::string target;
  target = step;
  xtr_files_test_step = [](const char *s) {
    if (target == s) ::raise(SIGKILL);
  };
  f::wait(f::remove("x"));
  std::printf("not killed\n");
}

void removeAfter() {
  std::string seen;
  for (const auto &n : listing()) seen += (seen.empty() ? "" : " ") + n;
  std::printf("%s\n", seen.empty() ? "-" : seen.c_str());
  setup();
  f::wait(f::remove("x"));
  CHECK(listing().empty());
}

// keep() killed at a step of the rotation.
void keepKill(const char *step) {
  setup();
  for (int i = 1; i <= 3; i++) {
    f::wait(f::write("x", bytes("v" + std::to_string(i))));
    f::keep("x");
  }
  f::wait(f::write("x", bytes("v4")));
  static std::string target;
  target = step;
  xtr_files_test_step = [](const char *s) {
    if (target == s) ::raise(SIGKILL);
  };
  f::keep("x");
  std::printf("not killed\n");
}

// What the next process finds after keepKill, and the next keep().
void keepAfter() {
  setup();
  printKept();
  if (f::read("x").has_value()) std::printf("%s\n", f::keep("x").c_str());
  printKept();
}

// The very first write of a name, killed at a step.
void firstKill(const char *step) {
  setup();
  static std::string target;
  target = step;
  xtr_files_test_step = [](const char *s) {
    if (target == s) ::raise(SIGKILL);
  };
  f::wait(f::write("x", sealed(std::string(1000, 'n'))));
  std::printf("not killed\n");
}

void firstAfter() {
  setup();
  auto r = f::read("x");
  CHECK(!r.has_value() || whole(*r));
  std::printf("content %s\n", r.has_value() ? "new" : "none");
  CHECK(!exists("x.tmp"));
}

// ---- SIGKILL at each step of a write, and what the next process finds ----

void kill(const char *step, int nth) {
  setup();
  f::wait(f::write("x", sealed(std::string(20000, 'o'))));
  static std::string target;
  static int left;
  target = step;
  left = nth;
  xtr_files_test_step = [](const char *s) {
    if (target == s && --left == 0) ::raise(SIGKILL);
  };
  auto body = sealed(std::string(200000, 'n'));
  auto *p = new Producer{std::string(body.begin(), body.end())};
  p->chunk = 65536;
  f::wait(xtr_files_write("x", 1, p, produce, release));
  std::printf("not killed\n");
}

void afterKill() {
  // Before this process touches the folder: is there a .tmp left?
  std::printf("tmp-before %d\n", exists("x.tmp") ? 1 : 0);
  setup();
  auto r = f::read("x");
  CHECK(r.has_value());
  CHECK(whole(*r));
  std::printf("content %s\n", r->size() > 100000 ? "new" : "old");
  std::printf("tmp-after %d\n", exists("x.tmp") ? 1 : 0);
}

// ---- processes writing the same name ----

void many(const char *id) {
  setup();
  uint64_t last = 0;
  for (int i = 0; i < 150; i++) {
    std::string payload = std::string(id) + ":" + std::to_string(i) + ":" + std::string(static_cast<size_t>(1000 + (i * 7919) % 30000), id[0]);
    last = f::write("shared", sealed(payload));
    if (i % 3 == 0) f::wait(last);
    if (i % 5 == 0) {
      auto r = f::read("shared");
      CHECK(r.has_value() && whole(*r));
    }
  }
  f::wait(last);
}

void verify() {
  setup();
  auto r = f::read("shared");
  CHECK(r.has_value() && whole(*r));
  CHECK((listing() == std::vector<std::string>{"shared"}));
}

} // namespace

int main(int argc, char **argv) {
  if (argc < 3) return 2;
  dir = argv[1];
  std::string s = argv[2];
  if (s == "crc") crc();
  else if (s == "names") names();
  else if (s == "unconfigured") unconfigured();
  else if (s == "roundtrip") roundtrip();
  else if (s == "replace") replace();
  else if (s == "stress") stress();
  else if (s == "producer-error") producerError();
  else if (s == "permissions") permissions();
  else if (s == "full") full();
  else if (s == "keep") keep();
  else if (s == "kill" && argc == 5) kill(argv[3], std::atoi(argv[4]));
  else if (s == "after-kill") afterKill();
  else if (s == "many" && argc == 4) many(argv[3]);
  else if (s == "verify") verify();
  else if (s == "throwing") throwing();
  else if (s == "folder-sync") folderSync();
  else if (s == "nested") nested();
  else if (s == "big-tickets") bigTickets();
  else if (s == "keep-fault") keepFault();
  else if (s == "keep-kill" && argc == 4) keepKill(argv[3]);
  else if (s == "keep-after") keepAfter();
  else if (s == "first-kill" && argc == 4) firstKill(argv[3]);
  else if (s == "first-after") firstAfter();
  else if (s == "remove") removeAll();
  else if (s == "remove-kill" && argc == 4) removeKill(argv[3]);
  else if (s == "remove-after") removeAfter();
  else return 2;
  std::printf("ok\n");
  return 0;
}
