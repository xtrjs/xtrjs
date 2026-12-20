// The files of persisted stores (xtrjs/store persist()): one folder per app, one file per store `name`, written on a
// single worker thread per process and read on the calling thread. Platform-independent and without JSI (the JS object
// is cpp/xtr_files_jsi.h); the folder is set by whoever registers the module (iOS: ios/XtrInstaller.mm, Application
// Support/xtr-store; Android: XtrPackage through android/src/main/cpp/OnLoad.cpp, files/xtr-store). Available in Debug
// too and without Rust code: Rust hands its bytes to the same queue through xtr_files_write.
//
// Writing `name`: under an exclusive flock on the folder (other processes of the app wait), `<name>.tmp` is created and
// written, synced (F_FULLFSYNC on Apple), renamed over `<name>`, and the folder is synced. A write that fails, or a
// process that dies at any step, leaves the previous `<name>` whole; a failed write deletes its `<name>.tmp`, and the
// first operation of each process deletes the ones a killed process left. A write queued for a `name` that has not started
// is replaced by a newer one for the same `name`. The queue belongs to the process, not to a runtime: a reload of the
// runtime does not cut a write in progress.
//
// Names: 1 to 64 characters of [A-Za-z0-9_.-], not starting with a dot, and not ending in .tmp, .old or .old-<digits> in
// any case (the temporary and kept files: a store name can never be one of them).
#pragma once

#include <cstddef>
#include <cstdint>
#include <functional>
#include <optional>
#include <stdexcept>
#include <string>
#include <string_view>
#include <vector>

#include "xtr_abi.h"

namespace xtr::files {

/** An operation failed; what() is the message JavaScript sees ("[xtr] …"). */
class Failure : public std::runtime_error {
 public:
  using std::runtime_error::runtime_error;
};

struct Setup {
  /** The folder (created with its parents on first use). Empty: this process has no storage. */
  std::string dir;
  /** true when the queue gets work, false when it is empty again (iOS: background time). Called with the queue's lock held,
   * from the JS thread or the worker. May be empty. */
  std::function<void(bool)> busy;
};

/** Sets the folder for the process. The first non-empty folder stays; a later call can only replace `busy`. */
void configure(Setup setup);
/** true if configure() set a folder. */
bool available();

/** "" if `name` is a valid file name; otherwise the error message. */
std::string check(std::string_view name);

/** The whole file, after the writes queued for `name` finish; nothing if it does not exist. Throws Failure. */
std::optional<std::vector<uint8_t>> read(std::string_view name);
/** Queues `body` for `name`; returns its ticket (> 0). Throws Failure for an invalid name or without a folder. */
uint64_t write(std::string_view name, std::vector<uint8_t> body);
/** Queues a write whose bytes `produce` gives on the worker (see XtrFileProduce in xtr_abi.h). `release(ctx)` is called
 * exactly once, also when it throws or the write is replaced. */
uint64_t write(std::string_view name, void *ctx, XtrFileProduce produce, XtrFileRelease release);
/** Blocks until `ticket` is done: its bytes, or a newer write or removal of its name that replaced it, have reached the
 * disk (a write replaced by a removal is done once the files are gone). Throws the Failure of the last job of that name
 * (write or removal) if it failed. */
void wait(uint64_t ticket);
/** The error of the last finished write of `name` if it failed, once; nothing otherwise (also after a later success of
 * that name). A write whose bytes are in place but whose folder could not be synced is a failure too ("wrote … but
 * could not sync its folder"): a read returns the new bytes, which may not survive a power cut. Throws Failure for an
 * invalid name. */
std::optional<std::string> failed(std::string_view name);
/** Renames the file `name` aside, to the kept file after the newest one: `<name>.old`, `<name>.old-2`, `<name>.old-3`;
 * with `.old-3` taken, the oldest is dropped and the others move down. Returns the new name. Throws Failure. */
std::string keep(std::string_view name);
/** Queues the removal of `name`, `<name>.tmp` and every kept file of it, after the writes of `name` queued before (a
 * queued one is cancelled), then a sync of the folder; returns its ticket for wait(), like a write's. The file itself
 * goes first, the kept files last, so a process killed halfway leaves nothing the store would load. Missing files are
 * not an error. Throws Failure for an invalid name or without a folder. */
uint64_t remove(std::string_view name);

/** CRC-32C (Castagnoli) of n bytes: in hardware on arm64 when the CPU has it. */
uint32_t crc32c(const uint8_t *p, size_t n);
/** The table version, always (tests compare both). */
uint32_t crc32cTable(const uint8_t *p, size_t n);

} // namespace xtr::files

#ifdef XTR_FILES_TEST_HOOKS
// Tests only (never defined in an app build): called at each step of a write on the worker, with its name
// ("open", "chunk", "written", "synced", "renamed", "done"), and of keep() ("rotate-1", "rotate-2", "kept").
extern "C" void (*xtr_files_test_step)(const char *step);
// Tests only: an errno for the step ("open", "folder", "rotate", "keep") to fail with, or 0.
extern "C" int (*xtr_files_test_errno)(const char *step);
// Tests only: the next write's sequence number is `next` (tickets above 2^32 without 65 536 writes).
extern "C" void xtr_files_test_seq(uint64_t next);
#endif
