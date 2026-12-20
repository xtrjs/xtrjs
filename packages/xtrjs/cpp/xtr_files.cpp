// See xtr_files.h.
#include "xtr_files.h"

#include <dirent.h>
#include <errno.h>
#include <fcntl.h>
#include <sys/file.h>
#include <sys/stat.h>
#include <unistd.h>

#include <array>
#include <condition_variable>
#include <cstring>
#include <deque>
#include <mutex>
#include <thread>
#include <unordered_map>
#include <utility>

#if defined(__aarch64__) && defined(__ANDROID__)
#include <sys/auxv.h>
#ifndef HWCAP_CRC32
#define HWCAP_CRC32 (1 << 7)
#endif
#endif

#ifdef XTR_FILES_TEST_HOOKS
extern "C" void (*xtr_files_test_step)(const char *step) = nullptr;
extern "C" int (*xtr_files_test_errno)(const char *step) = nullptr;
#define XTR_STEP(s)                                  \
  do {                                               \
    if (xtr_files_test_step != nullptr) xtr_files_test_step(s); \
  } while (0)
// An errno the test wants `step` to fail with (0: none).
#define XTR_FAULT(s) (xtr_files_test_errno != nullptr ? xtr_files_test_errno(s) : 0)
#else
#define XTR_STEP(s) \
  do {              \
  } while (0)
#define XTR_FAULT(s) 0
#endif

namespace xtr::files {

namespace {

constexpr uint64_t kSlotBits = 16;
constexpr uint64_t kSlots = uint64_t{1} << kSlotBits;
constexpr const char *kNoFolder = "[xtr] this process has no folder for files";

// ---- names and messages ----

bool endsWith(std::string_view s, std::string_view tail) {
  if (s.size() < tail.size()) return false;
  for (size_t i = 0; i < tail.size(); i++) {
    char c = s[s.size() - tail.size() + i];
    if (c >= 'A' && c <= 'Z') c = static_cast<char>(c - 'A' + 'a');
    if (c != tail[i]) return false;
  }
  return true;
}

// The temporary and kept files, in any case (the Mac and the iOS simulator do not tell "X.TMP" from "x.tmp").
bool reserved(std::string_view s) {
  if (endsWith(s, ".tmp") || endsWith(s, ".old")) return true;
  size_t k = s.size();
  while (k > 0 && s[k - 1] >= '0' && s[k - 1] <= '9') k--;
  return k < s.size() && endsWith(s.substr(0, k), ".old-");
}

// The name as the messages show it: anything outside printable ASCII becomes "?" (store/files.cjs does the same per UTF-16 unit).
std::string shown(std::string_view s) {
  std::string out(s);
  for (char &c : out) {
    if (static_cast<unsigned char>(c) < 0x20 || static_cast<unsigned char>(c) > 0x7e) c = '?';
  }
  return out;
}

std::string quoted(std::string_view name) { return "\"" + shown(name) + "\""; }

[[maybe_unused]] const char *pickMessage(int r, const char *buf) { return r == 0 ? buf : "Unknown error"; }  // XSI strerror_r
[[maybe_unused]] const char *pickMessage(const char *r, const char *) { return r; }                       // GNU strerror_r

// "<system text> (errno N)", the same on both platforms apart from the system text.
std::string systemText(int e) {
  char buf[256] = {0};
  return std::string(pickMessage(strerror_r(e, buf, sizeof buf), buf)) + " (errno " + std::to_string(e) + ")";
}

// ---- CRC-32C ----

const std::array<std::array<uint32_t, 256>, 8> &tables() {
  static const auto t = [] {
    std::array<std::array<uint32_t, 256>, 8> t{};
    for (uint32_t i = 0; i < 256; i++) {
      uint32_t c = i;
      for (int k = 0; k < 8; k++) c = (c & 1) ? (c >> 1) ^ 0x82F63B78u : c >> 1;
      t[0][i] = c;
    }
    for (size_t i = 0; i < 256; i++)
      for (size_t k = 1; k < 8; k++) t[k][i] = (t[k - 1][i] >> 8) ^ t[0][t[k - 1][i] & 0xFF];
    return t;
  }();
  return t;
}

#if defined(__aarch64__)
__attribute__((target("crc"))) uint32_t crcHardware(const uint8_t *p, size_t n) {
  uint32_t c = ~0u;
  for (; n >= 8; p += 8, n -= 8) {
    uint64_t v;
    std::memcpy(&v, p, 8);
    c = __builtin_arm_crc32cd(c, v);
  }
  for (; n > 0; p++, n--) c = __builtin_arm_crc32cb(c, *p);
  return ~c;
}

bool hasHardwareCrc() {
#if defined(__APPLE__)
  return true;  // every Apple arm64 CPU
#elif defined(__ANDROID__) || defined(__linux__)
  static const bool has = (getauxval(AT_HWCAP) & HWCAP_CRC32) != 0;
  return has;
#else
  return false;
#endif
}
#endif

// ---- the queue ----

// The bytes of a write: a finished buffer, or a producer called on the worker; or the removal of the name's files
// (remove()). Releases its context once, when destroyed.
class Payload {
 public:
  Payload() = default;
  static Payload removal() {
    Payload p;
    p.remove_ = true;
    return p;
  }
  bool removes() const { return remove_; }
  explicit Payload(std::vector<uint8_t> body) : body_(std::move(body)) {}
  Payload(void *ctx, XtrFileProduce produce, XtrFileRelease release) : ctx_(ctx), produce_(produce), release_(release) {}
  Payload(Payload &&o) noexcept { *this = std::move(o); }
  Payload &operator=(Payload &&o) noexcept {
    if (this != &o) {
      reset();
      body_ = std::move(o.body_);
      ctx_ = std::exchange(o.ctx_, nullptr);
      produce_ = std::exchange(o.produce_, nullptr);
      release_ = std::exchange(o.release_, nullptr);
      remove_ = std::exchange(o.remove_, false);
    }
    return *this;
  }
  Payload(const Payload &) = delete;
  Payload &operator=(const Payload &) = delete;
  ~Payload() { reset(); }

  void reset() {
    body_ = {};
    XtrFileRelease r = std::exchange(release_, nullptr);
    void *c = std::exchange(ctx_, nullptr);
    produce_ = nullptr;
    if (r != nullptr) r(c);
  }
  // Gives the bytes through sink; 0, or the producer's code.
  int32_t give(void *sink, XtrFileSink write) {
    if (produce_ == nullptr) {
      write(sink, body_.data(), body_.size());
      return 0;
    }
    return produce_(ctx_, sink, write);
  }

 private:
  std::vector<uint8_t> body_;
  void *ctx_ = nullptr;
  XtrFileProduce produce_ = nullptr;
  XtrFileRelease release_ = nullptr;
  bool remove_ = false;
};

struct Job {
  uint64_t seq = 0;
  uint32_t slot = 0;
  Payload payload;
};

// One per name this process wrote or read: seq of the newest write issued, of the newest one finished (a replaced
// write finishes with the one that replaced it) and of the newest on disk; the message of the last failure.
struct Name {
  std::string name;
  uint64_t issued = 0, finished = 0, ok = 0;
  std::string failure;
  std::optional<std::string> unreported;  // the failure of the last finished write, until failed(name) gives it
};

struct Queue {
  std::mutex m;
  std::condition_variable work, done;
  std::deque<Job> jobs;
  bool running = false, thread = false;
  std::deque<Name> names;  // stable references: waits hold one while others are added
  std::unordered_map<std::string, uint32_t> slots;
  uint64_t seq = 0;
  std::string dir;
  std::function<void(bool)> busy;
  std::mutex sweepLock;
  bool swept = false;
};

// Never destroyed: the worker may still be writing when the process exits (static destructors run on another thread).
Queue &queue() {
  static Queue *q = new Queue();
  return *q;
}

// The platform's callback (iOS: background time). It must not stop the queue: whatever it throws is ignored.
void callBusy(Queue &q, bool busy) {
  if (!q.busy) return;
  try {
    q.busy(busy);
  } catch (...) {
  }
}

uint32_t slotOf(Queue &q, std::string_view name) {
  auto it = q.slots.find(std::string(name));
  if (it != q.slots.end()) return it->second;
  if (q.names.size() >= kSlots) throw Failure("[xtr] too many file names in this process");
  auto slot = static_cast<uint32_t>(q.names.size());
  q.names.push_back(Name{std::string(name)});
  q.slots.emplace(std::string(name), slot);
  return slot;
}

// Waits (lock held) until the writes queued for `name` finish.
void settled(Queue &q, std::unique_lock<std::mutex> &lock, std::string_view name) {
  auto it = q.slots.find(std::string(name));
  if (it == q.slots.end()) return;
  Name &n = q.names[it->second];
  q.done.wait(lock, [&] { return n.finished >= n.issued; });
}

// ---- the folder ----

int openDir(const std::string &dir) {
  int fd;
  do fd = ::open(dir.c_str(), O_RDONLY | O_DIRECTORY | O_CLOEXEC);
  while (fd < 0 && errno == EINTR);
  return fd;
}

int syncFd(int fd, bool folder);

// mkdir -p; 0 or the errno. Each folder it creates is synced into its parent, so a power cut does not lose the folder
// with the first file in it.
int makeDirs(const std::string &dir) {
  struct stat st;
  if (::stat(dir.c_str(), &st) == 0) return S_ISDIR(st.st_mode) ? 0 : ENOTDIR;
  for (size_t i = 1; i <= dir.size(); i++) {
    if (i != dir.size() && dir[i] != '/') continue;
    std::string part = dir.substr(0, i);
    if (::mkdir(part.c_str(), 0700) != 0) {
      if (errno == EEXIST) continue;
      return errno;
    }
    size_t cut = part.find_last_of('/');
    int parent = openDir(cut == 0 ? std::string("/") : part.substr(0, cut));
    if (parent < 0) return errno;
    int e = syncFd(parent, true);
    ::close(parent);
    if (e != 0) return e;
  }
  return 0;
}

int lockDir(int fd, int op) {
  int r;
  do r = ::flock(fd, op);
  while (r != 0 && errno == EINTR);
  return r == 0 ? 0 : errno;
}

// Under the folder's lock, once per process: deletes the .tmp files a killed process left (a live one holds the lock
// while its .tmp exists).
void sweep(int dfd) {
  Queue &q = queue();
  std::lock_guard<std::mutex> hold(q.sweepLock);
  if (q.swept) return;
  int copy = ::dup(dfd);
  if (copy < 0) return;
  DIR *d = ::fdopendir(copy);
  if (d == nullptr) {
    ::close(copy);
    return;
  }
  std::vector<std::string> stale;
  while (dirent *e = ::readdir(d)) {
    std::string_view n(e->d_name);
    if (n.size() > 4 && n.substr(n.size() - 4) == ".tmp") stale.emplace_back(n);
  }
  ::closedir(d);
  for (const auto &n : stale) ::unlinkat(dfd, n.c_str(), 0);
  q.swept = true;
}

bool swept() {
  Queue &q = queue();
  std::lock_guard<std::mutex> hold(q.sweepLock);
  return q.swept;
}

// Flushes a file (or the folder) to the disk itself: F_FULLFSYNC on Apple, where fsync stops at the drive's cache.
// The test hooks see each sync that succeeded ("synced-file", "synced-folder"): a power cut keeps only what was synced.
int syncFd(int fd, bool folder) {
  int r;
#if defined(__APPLE__)
  r = ::fcntl(fd, F_FULLFSYNC);
  if (r == 0) {
    XTR_STEP(folder ? "synced-folder" : "synced-file");
    return 0;
  }
#endif
  do r = ::fsync(fd);
  while (r != 0 && errno == EINTR);
  // Some file systems do not sync folders: the rename is already done.
  if (r == 0 || (folder && (errno == EINVAL || errno == ENOTSUP || errno == EBADF))) {
    XTR_STEP(folder ? "synced-folder" : "synced-file");
    return 0;
  }
  return errno;
}

struct Sink {
  int fd;
  int error = 0;
};

void sinkWrite(void *s, const uint8_t *bytes, size_t len) {
  auto *k = static_cast<Sink *>(s);
  if (k->error != 0) return;
  while (len > 0) {
    ssize_t w = ::write(k->fd, bytes, len);
    if (w < 0) {
      if (errno == EINTR) continue;
      k->error = errno;
      return;
    }
    bytes += w;
    len -= static_cast<size_t>(w);
  }
  XTR_STEP("chunk");
}

// The folder, open and locked against the other processes of the app (and against keep() in this one). The destructor unlocks.
class Locked {
 public:
  int fd = -1;
  int error = 0;
  Locked(const std::string &dir, bool create) {
    if (create && (error = makeDirs(dir)) != 0) return;
    fd = openDir(dir);
    if (fd < 0) {
      error = errno;
      return;
    }
    if ((error = lockDir(fd, LOCK_EX)) != 0) return;
    sweep(fd);
  }
  ~Locked() {
    if (fd >= 0) {
      lockDir(fd, LOCK_UN);
      ::close(fd);
    }
  }
  Locked(const Locked &) = delete;
  Locked &operator=(const Locked &) = delete;
};

// Writes `name` (see xtr_files.h); "" or the error message.
std::string writeFile(const std::string &dir, const std::string &name, Payload &payload) {
  const std::string fail = "[xtr] could not write " + quoted(name) + ": ";
  Locked d(dir, true);
  if (d.error != 0) return fail + systemText(d.error);
  if (int e = XTR_FAULT("open")) return fail + systemText(e);
  const std::string tmp = name + ".tmp";
  int fd;
  do fd = ::openat(d.fd, tmp.c_str(), O_WRONLY | O_CREAT | O_TRUNC | O_CLOEXEC, 0600);
  while (fd < 0 && errno == EINTR);
  if (fd < 0) return fail + systemText(errno);
  XTR_STEP("open");
  std::string error;
  Sink sink{fd};
  int32_t code = 0;
  std::string thrown;
  try {
    code = payload.give(&sink, sinkWrite);
  } catch (const std::exception &e) {
    thrown = e.what();
  } catch (...) {
    thrown = "an unknown exception";
  }
  if (!thrown.empty()) {
    error = fail + "its producer threw: " + thrown;
  } else if (code == XTR_FILE_TOO_LARGE) {
    error = fail + "the store file would be larger than 4 GiB";  // the twin's message (store/index.cjs, write)
  } else if (code != 0) {
    error = fail + "its bytes could not be produced (code " + std::to_string(code) + ")";
  } else if (sink.error != 0) {
    error = fail + systemText(sink.error);
  } else {
    XTR_STEP("written");
    if (int e = syncFd(fd, false)) error = fail + systemText(e);
  }
  if (::close(fd) != 0 && error.empty() && errno != EINTR) error = fail + systemText(errno);
  if (error.empty()) {
    XTR_STEP("synced");
    if (::renameat(d.fd, tmp.c_str(), d.fd, name.c_str()) != 0) error = fail + systemText(errno);
  }
  if (!error.empty()) {
    ::unlinkat(d.fd, tmp.c_str(), 0);
    return error;
  }
  XTR_STEP("renamed");
  // The new bytes are already the file (a read gets them); what failed is making the rename survive a power cut. It is
  // this write's error, with its own words: wait() throws it and the next write of the name tries again.
  int e = XTR_FAULT("folder");
  if (e == 0) e = syncFd(d.fd, true);
  if (e != 0) return "[xtr] wrote " + quoted(name) + " but could not sync its folder, so it may not survive a power cut: " + systemText(e);
  XTR_STEP("done");
  return "";
}

// Removes `name`, then its .tmp, then its kept files from the oldest (see xtr_files.h), and syncs the folder; "" or the
// error message. The file itself goes first: a process killed at any step leaves nothing the store would load, and
// the kept files that remain keep their order, which the next keep() continues.
std::string removeFiles(const std::string &dir, const std::string &name) {
  const std::string fail = "[xtr] could not erase " + quoted(name) + ": ";
  Locked d(dir, false);
  if (d.error == ENOENT) return "";  // no folder: nothing to remove
  if (d.error != 0) return fail + systemText(d.error);
  const std::string all[5] = {name, name + ".tmp", name + ".old", name + ".old-2", name + ".old-3"};
  [[maybe_unused]] const char *steps[5] = {"removed", "removed-tmp", "removed-old", "removed-old-2", "removed-old-3"};
  for (int i = 0; i < 5; i++) {
    int e = XTR_FAULT("remove");
    if (e == 0 && ::unlinkat(d.fd, all[i].c_str(), 0) != 0 && errno != ENOENT) e = errno;
    if (e != 0) return fail + systemText(e);
    XTR_STEP(steps[i]);
  }
  if (int e = syncFd(d.fd, true)) return fail + systemText(e);
  XTR_STEP("removed-synced");
  return "";
}

[[noreturn]] void worker() {
  Queue &q = queue();
  for (;;) {
    Job job;
    std::string dir, name;
    {
      std::unique_lock<std::mutex> lock(q.m);
      q.work.wait(lock, [&] { return !q.jobs.empty(); });
      job = std::move(q.jobs.front());
      q.jobs.pop_front();
      q.running = true;
      dir = q.dir;
      name = q.names[job.slot].name;
    }
    // Nothing may leave the worker: an exception (bad_alloc, a producer or release that throws) is this write's error.
    std::string error;
    const char *verb = job.payload.removes() ? "[xtr] could not erase " : "[xtr] could not write ";
    try {
      error = job.payload.removes() ? removeFiles(dir, name) : writeFile(dir, name, job.payload);
    } catch (const std::exception &e) {
      error = verb + quoted(name) + ": " + e.what();
    } catch (...) {
      error = verb + quoted(name) + ": an unknown exception";
    }
    try {
      job.payload.reset();  // the producer's context, once, before anyone sees the write finished
    } catch (...) {
    }
    std::lock_guard<std::mutex> lock(q.m);
    Name &n = q.names[job.slot];
    n.finished = job.seq;
    if (error.empty()) {
      n.ok = job.seq;
      n.unreported.reset();
    } else {
      n.failure = error;
      n.unreported = error;
    }
    q.running = false;
    if (q.jobs.empty()) callBusy(q, false);
    q.done.notify_all();
  }
}

uint64_t enqueue(std::string_view name, Payload payload) {
  std::string why = check(name);
  if (!why.empty()) throw Failure(why);
  Queue &q = queue();
  Payload replaced;  // released after the lock
  std::lock_guard<std::mutex> lock(q.m);
  if (q.dir.empty()) throw Failure(kNoFolder);
  uint32_t slot = slotOf(q, name);
  if (!q.thread) {
    try {
      std::thread(worker).detach();
    } catch (const std::system_error &e) {
      throw Failure(std::string("[xtr] could not start the files thread: ") + e.what());
    }
    q.thread = true;
  }
  uint64_t seq = q.seq + 1;
  // A queued job of the name is replaced by this one: a newer write makes an older one useless, and a removal cancels
  // the writes before it. A queued removal is never replaced by a write: the kept files must go too.
  Job *same = nullptr;
  for (Job &j : q.jobs) {
    if (j.slot == slot) same = &j;  // the last one of the name
  }
  if (same != nullptr && same->payload.removes() && !payload.removes()) same = nullptr;
  if (same != nullptr) {
    replaced = std::move(same->payload);
    same->payload = std::move(payload);
    same->seq = seq;
  } else {
    bool idle = q.jobs.empty() && !q.running;
    q.jobs.push_back(Job{seq, slot, std::move(payload)});  // may throw: nothing was counted yet
    if (idle) callBusy(q, true);
    q.work.notify_one();
  }
  q.seq = seq;
  q.names[slot].issued = seq;
  return (seq << kSlotBits) | slot;
}

} // namespace

// ---- public ----

void configure(Setup setup) {
  Queue &q = queue();
  std::lock_guard<std::mutex> lock(q.m);
  if (q.dir.empty()) q.dir = std::move(setup.dir);
  if (setup.busy) q.busy = std::move(setup.busy);
}

bool available() {
  Queue &q = queue();
  std::lock_guard<std::mutex> lock(q.m);
  return !q.dir.empty();
}

std::string check(std::string_view name) {
  bool ok = !name.empty() && name.size() <= 64 && name[0] != '.' && !reserved(name);
  for (char c : name) {
    if (!((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '_' || c == '.' || c == '-')) ok = false;
  }
  if (ok) return "";
  return "[xtr] invalid file name " + quoted(name) +
         ": use 1 to 64 characters of A-Z, a-z, 0-9, \"_\", \".\" and \"-\", not starting with \".\" and not ending in \".tmp\", \".old\" or "
         "\".old-<n>\"";
}

std::optional<std::vector<uint8_t>> read(std::string_view name) {
  std::string why = check(name);
  if (!why.empty()) throw Failure(why);
  Queue &q = queue();
  std::string dir;
  {
    std::unique_lock<std::mutex> lock(q.m);
    if (q.dir.empty()) throw Failure(kNoFolder);
    settled(q, lock, name);
    dir = q.dir;
  }
  const std::string fail = "[xtr] could not read " + quoted(name) + ": ";
  if (!swept()) {
    // Deletes what a killed process left before anything else reads the folder (the rename is atomic: no lock is needed to read).
    Locked d(dir, false);
    if (d.error != 0 && d.error != ENOENT) throw Failure(fail + systemText(d.error));
  }
  std::string path = dir + "/" + std::string(name);
  int fd;
  do fd = ::open(path.c_str(), O_RDONLY | O_CLOEXEC);
  while (fd < 0 && errno == EINTR);
  if (fd < 0) {
    if (errno == ENOENT) return std::nullopt;
    throw Failure(fail + systemText(errno));
  }
  std::vector<uint8_t> out;
  struct stat st;
  if (::fstat(fd, &st) == 0 && st.st_size > 0) {
    if (static_cast<uint64_t>(st.st_size) > SIZE_MAX / 2) {  // off_t is 64 bits, size_t may be 32
      ::close(fd);
      throw Failure(fail + systemText(EFBIG));
    }
    out.reserve(static_cast<size_t>(st.st_size));
  }
  uint8_t buf[65536];
  for (;;) {
    ssize_t r = ::read(fd, buf, sizeof buf);
    if (r < 0) {
      if (errno == EINTR) continue;
      int e = errno;
      ::close(fd);
      throw Failure(fail + systemText(e));
    }
    if (r == 0) break;
    out.insert(out.end(), buf, buf + r);
  }
  ::close(fd);
  return out;
}

uint64_t write(std::string_view name, std::vector<uint8_t> body) { return enqueue(name, Payload(std::move(body))); }

uint64_t remove(std::string_view name) { return enqueue(name, Payload::removal()); }

uint64_t write(std::string_view name, void *ctx, XtrFileProduce produce, XtrFileRelease release) {
  Payload payload(ctx, produce, release);
  if (produce == nullptr) throw Failure("[xtr] could not write " + quoted(name) + ": no producer");
  return enqueue(name, std::move(payload));
}

void wait(uint64_t ticket) {
  Queue &q = queue();
  uint64_t seq = ticket >> kSlotBits;
  auto slot = static_cast<uint32_t>(ticket & (kSlots - 1));
  std::unique_lock<std::mutex> lock(q.m);
  if (seq == 0 || slot >= q.names.size() || seq > q.names[slot].issued) throw Failure("[xtr] unknown write ticket " + std::to_string(ticket));
  Name &n = q.names[slot];
  q.done.wait(lock, [&] { return n.finished >= seq; });
  if (n.ok >= seq) return;
  throw Failure(n.failure);
}

std::optional<std::string> failed(std::string_view name) {
  std::string why = check(name);
  if (!why.empty()) throw Failure(why);
  Queue &q = queue();
  std::lock_guard<std::mutex> lock(q.m);
  auto it = q.slots.find(std::string(name));
  if (it == q.slots.end()) return std::nullopt;
  return std::exchange(q.names[it->second].unreported, std::nullopt);
}

std::string keep(std::string_view name) {
  std::string why = check(name);
  if (!why.empty()) throw Failure(why);
  Queue &q = queue();
  std::string dir;
  {
    std::unique_lock<std::mutex> lock(q.m);
    if (q.dir.empty()) throw Failure(kNoFolder);
    settled(q, lock, name);
    dir = q.dir;
  }
  const std::string n(name);
  const std::string none = "[xtr] there is no file " + quoted(name) + " to keep";
  const std::string fail = "[xtr] could not keep " + quoted(name) + " aside: ";
  Locked d(dir, false);
  if (d.error == ENOENT) throw Failure(none);
  if (d.error != 0) throw Failure(fail + systemText(d.error));
  struct stat st;
  if (::fstatat(d.fd, n.c_str(), &st, AT_SYMLINK_NOFOLLOW) != 0) {
    if (errno == ENOENT) throw Failure(none);
    throw Failure(fail + systemText(errno));
  }
  // The newest kept file is the highest one that exists; the new one goes right after it. With .old-3 taken, the others
  // move down first, each rename replacing the one below in one step: only the oldest is dropped, at the moment the next
  // one takes its place, and a process killed between two renames leaves the order that the next keep() continues.
  const std::string kept[3] = {n + ".old", n + ".old-2", n + ".old-3"};
  int highest = -1;
  for (int i = 0; i < 3; i++) {
    if (::fstatat(d.fd, kept[i].c_str(), &st, AT_SYMLINK_NOFOLLOW) == 0) highest = i;
    else if (errno != ENOENT) throw Failure(fail + systemText(errno));
  }
  std::string target;
  if (highest < 2) {
    target = kept[highest + 1];
  } else {
    for (int i = 1; i < 3; i++) {
      int e = XTR_FAULT("rotate");
      if (e == 0 && ::renameat(d.fd, kept[i].c_str(), d.fd, kept[i - 1].c_str()) != 0 && errno != ENOENT) e = errno;
      if (e != 0) throw Failure(fail + systemText(e));
      XTR_STEP(i == 1 ? "rotate-1" : "rotate-2");
    }
    target = kept[2];
  }
  if (int e = XTR_FAULT("keep")) throw Failure(fail + systemText(e));
  if (::renameat(d.fd, n.c_str(), d.fd, target.c_str()) != 0) throw Failure(fail + systemText(errno));
  XTR_STEP("kept");
  if (int e = syncFd(d.fd, true)) throw Failure(fail + systemText(e));
  return target;
}

uint32_t crc32cTable(const uint8_t *p, size_t n) {
  const auto &t = tables();
  uint32_t c = ~0u;
  for (; n >= 8; p += 8, n -= 8) {
    uint32_t lo = c ^ (uint32_t{p[0]} | uint32_t{p[1]} << 8 | uint32_t{p[2]} << 16 | uint32_t{p[3]} << 24);
    uint32_t hi = uint32_t{p[4]} | uint32_t{p[5]} << 8 | uint32_t{p[6]} << 16 | uint32_t{p[7]} << 24;
    c = t[7][lo & 0xFF] ^ t[6][(lo >> 8) & 0xFF] ^ t[5][(lo >> 16) & 0xFF] ^ t[4][lo >> 24] ^ t[3][hi & 0xFF] ^ t[2][(hi >> 8) & 0xFF] ^
        t[1][(hi >> 16) & 0xFF] ^ t[0][hi >> 24];
  }
  for (; n > 0; p++, n--) c = t[0][(c ^ *p) & 0xFF] ^ (c >> 8);
  return ~c;
}

uint32_t crc32c(const uint8_t *p, size_t n) {
#if defined(__aarch64__)
  if (hasHardwareCrc()) return crcHardware(p, n);
#endif
  return crc32cTable(p, n);
}

} // namespace xtr::files

extern "C" uint64_t xtr_files_write(const char *name, size_t name_len, void *ctx, XtrFileProduce produce, XtrFileRelease release) {
  try {
    return xtr::files::write(std::string_view(name == nullptr ? "" : name, name == nullptr ? 0 : name_len), ctx, produce, release);
  } catch (...) {
    return 0;  // the Payload released ctx
  }
}

#ifdef XTR_FILES_TEST_HOOKS
extern "C" void xtr_files_test_seq(uint64_t next) {
  auto &q = xtr::files::queue();
  std::lock_guard<std::mutex> lock(q.m);
  q.seq = next - 1;
}
#endif
