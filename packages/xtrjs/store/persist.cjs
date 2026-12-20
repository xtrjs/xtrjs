// `xtrjs/store/persist`: persist(), flush() and erase() of stores, in an entry of their own so that an app that never
// saves a store bundles none of it (format.cjs, files.cjs, the lifecycle listener). It requires the core as
// ./index.cjs, the file `xtrjs/store` resolves to, so both entries share one copy of every store's state.
// Plain ES2015 without classes: it runs in Hermes without Babel.
'use strict';

const core = require('./index.cjs');
const { stateOf, selecting, versions: flush, notify, stale } = core[Symbol.for('xtr.store.core')];
const __storePersist = core.__storePersist;

// ---- persist() and flush() ----
// A persisted store has an entry (`entries`), and a subscriber of its own, first in its list: after each action that wrote
// one of its saved fields (the bits of `mask`), it calls changed(). So an action of a store that is not persisted runs
// exactly what it ran before persist existed: no field and no comparison more. The entry writes the store 1 s after the
// last change, at most 5 s after the first unsaved one, at once when the app leaves the foreground
// (lifecycle.native.cjs), and synchronously with flush(). The work is in the files module (files.cjs): native in React
// Native, where a worker thread writes; in memory elsewhere. The native class of Release saves and loads in Rust; the
// JavaScript class (Debug, or Release running the twin) with format.cjs. Entries live in `saved`, by name in lower case,
// until the runtime ends: a persisted store is never collected with changes that are not on disk. Nothing here runs, and
// no timer exists, for a store that is not persisted.
//
// An entry's state: `dirty`, a change that no write has started to save (a write that failed makes it dirty again);
// `ticket`, the last write started; `clean`, that write ended well (or erase() removed the file) and nothing changed since,
// so the file holds the store's saved fields as they are, or nothing after an erase. flush() returns only when `clean` is true, and makes it so.

const SAVE_AFTER = 1000; // ms after the last change
const SAVE_WITHIN = 5000; // ms after the first unsaved change, at most
const CHECK_AFTER = 1000; // ms after a write, persist asks for its result
const CAUSES = ['ok', 'damaged', 'incompatible', 'newer']; // what the native load returns
const WHAT = { damaged: 'is damaged', incompatible: "does not match the store's types", newer: 'was made by a newer version of the app' };
const ONCE = 'create each persisted store once, at the top level of a module (not inside a component), with a name of its own';
const saved = new Map(); // name in lower case (one file on the Mac and iOS file systems) → entry
const entries = new WeakMap(); // the state of a store → its entry, also once it is not saved any more
let listening = false; // the lifecycle listener, added by the first persist() with native files
let warnedNoFiles = false;

function isDev() {
  return typeof __DEV__ !== 'undefined' && !!__DEV__;
}

// A web page: a window and a document, and no Node underneath (Node, Jest and Vitest have one, also with jsdom).
function isBrowser() {
  const p = typeof process === 'object' && process !== null ? process : undefined;
  const node = p !== undefined && p.versions != null && typeof p.versions.node === 'string';
  return typeof window === 'object' && window !== null && typeof document === 'object' && !node;
}

// The module registry this file was loaded in: in Jest it is emptied when the test file ends, and the worker may go on
// with another file. Node, Vitest and Jest give `require.cache`; Metro and Hermes do not.
const registry = typeof require === 'function' && require.cache !== null && typeof require.cache === 'object' ? require.cache : null;

// Whether the module registry of this copy was torn down (Jest, once its test file ended): then nothing of it runs.
function ended() {
  if (registry === null) return false;
  // eslint-disable-next-line no-unused-vars
  for (const k in registry) return false; // one module is enough
  return true;
}

// A timer that never keeps Node or Jest alive, and does nothing once the test file that set it has ended (it requires
// nothing either: what a save needs is loaded by persist()).
function later(f, ms) {
  const t = setTimeout(function () {
    if (!ended()) f();
  }, ms);
  if (t !== null && typeof t === 'object' && typeof t.unref === 'function') t.unref();
  return t;
}

let format = null; // format.cjs, loaded by the first persist(): the timers never require

function formatModule() {
  if (format === null) format = require('./format.cjs');
  return format;
}

function cancel(e) {
  if (e.timer !== null) clearTimeout(e.timer);
  if (e.check !== null) clearTimeout(e.check);
  e.timer = e.check = null;
}

/**
 * Loads `store` from the file `options.name` now, synchronously, and saves it from then on: 1 s after the last change, at
 * most 5 s after the first unsaved one, when the app goes to the background, and with flush(). See persist.d.cts.
 */
function persist(store, options) {
  if (options === null || typeof options !== 'object') throw new TypeError('[xtr] persist: the options must be an object with a name: persist(store, { name })');
  const name = options.name;
  const F = require('./files.cjs');
  F.checkName(name);
  const onMismatch = options.onMismatch;
  if (onMismatch !== undefined && typeof onMismatch !== 'function') throw new TypeError('[xtr] persist: onMismatch must be a function');
  const st = stateOf(store, 'persist');
  if (selecting()) throw new Error(`[xtr] persist: a selector only reads: ${ONCE}`);
  const info = __storePersist(store);
  if (info === undefined || (info.read === undefined && info.save === undefined)) {
    throw new TypeError(`[xtr] persist: ${store.constructor.name} is not a store class made by the xtrjs compiler`);
  }
  const mine = entries.get(st);
  if (mine !== undefined) throw new Error(`[xtr] persist: this store is already saved as "${mine.name}"`);
  const key = name.toLowerCase();
  const other = saved.get(key);
  if (other !== undefined) {
    const which = `"${other.name}"${other.name === name ? '' : ` (as "${name}" here: names that differ only in case are one file on some systems)`}`;
    if (!isDev()) throw new Error(`[xtr] persist: another store is already saved as ${which}: ${ONCE}`);
    console.warn(`[xtr] persist: another store was saved as ${which}: this one replaces it, and the other one is not saved any more. This is for Fast Refresh, which evaluates a module again; in Release it is an error. ${ONCE.charAt(0).toUpperCase() + ONCE.slice(1)}: in development, React's StrictMode runs a component's code twice and keeps the first store`);
    retire(other);
  }
  const fs = F.files();
  const e = { name, store, st, info, fs, mask: info.mask, sub: null, seen: 0, rescue: false, dirty: false, clean: false, first: 0, last: 0, timer: null, check: null, ticket: 0, failing: false, off: null, erasable: false, erases: 0 };
  saved.set(key, e);
  entries.set(st, e);
  if (fs === null) {
    e.off = F.unavailable();
    if (!warnedNoFiles) {
      warnedNoFiles = true;
      console.warn(`[xtr] persist: stores are not saved in this build (${e.off}): "${name}" starts with its constructor's values`);
    }
    return;
  }
  if (!warnedNoFiles && fs.kind === 'memory' && isBrowser()) {
    warnedNoFiles = true;
    console.warn(`[xtr] persist: in a web page xtrjs keeps the files of stores in memory, not on disk: "${name}" starts with its constructor's values every time the page loads`);
  }
  if (!listening && fs.kind === 'native') {
    listening = true;
    require('xtrjs/store/lifecycle')(saveAll);
  }
  const before = st.version; // what the store did before persist is saved too
  let r;
  try {
    r = load(e);
  } catch (err) {
    const hinted = withHint(err);
    if (hinted !== err) {
      // A field that cannot be saved: an error of the program, the same in both builds and at every start.
      saved.delete(key);
      entries.delete(st);
      throw hinted;
    }
    // Anything else (a file that exists but cannot be read: EIO, EACCES, iOS before the first unlock; a panic of the
    // native load) must not stop the app from starting: the file is left as it is, and this run does not save the store.
    e.off = 'the file could not be read';
    e.erasable = true; // erase() removes the file, and saving starts again
    console.error(`${err !== null && typeof err === 'object' ? err.message : String(err)}; the file is left as it is, and the store "${name}" is not saved until the app starts again`);
    return;
  }
  watch(e);
  if (r === LOADED) {
    // One action: one notice, if anyone subscribes. Only the load's own version is not a change: what subscribers write
    // during its notice is. Inside an action, the load is part of it, and saved with it.
    if (st.depth !== 0) {
      st.pending |= e.mask;
    } else {
      st.dirty |= e.mask;
      st.version++;
      flush(st);
      e.seen = st.version;
      if (before !== 0) changed(e);
      if (!st.notifying && st.subs.length !== 0) notify(st, store);
    }
    return;
  }
  if (r === NONE) {
    if (before !== 0) changed(e);
    return;
  }
  // A file that cannot be read is set aside first, so that nothing onMismatch does (or throws) can lose it; then the
  // store's present state is written in its place.
  let keptAs;
  try {
    keptAs = fs.keep(name);
  } catch (err) {
    e.off = `the file ${WHAT[r.kind]} and could not be kept aside`;
    e.erasable = true;
    unwatch(e);
    console.error(`[xtr] persist: the file "${name}" ${WHAT[r.kind]} (${r.detail}) and could not be kept aside (${err.message}): it is left as it is, and this store is not saved until the app starts again`);
    return;
  }
  e.dirty = true;
  e.first = e.last = Date.now();
  e.timer = later(function () { due(e); }, SAVE_AFTER);
  if (onMismatch === undefined) {
    console.warn(`[xtr] persist: the file "${name}" ${WHAT[r.kind]} (${r.detail}): the store starts with its constructor's values, and the file was kept as "${keptAs}"`);
    return;
  }
  // What onMismatch does is often the only copy of the old data outside the kept file, which persist never reads again:
  // it is written at once, and persist waits for it, as flush does. Inside an action, once the action ends (its state
  // may not be final yet): by the store's own subscriber, at the start of the action's notice. If onMismatch throws, its
  // error comes out of persist, and what the store holds is written 1 s later like any change; the kept file stays.
  const erases = e.erases;
  onMismatch({ kind: r.kind, detail: r.detail, keptAs }, r.old);
  if (e.erases !== erases) return; // onMismatch erased what is saved: nothing to rescue
  if (st.depth !== 0) e.rescue = true;
  else rescue(e);
}

// Writes a store that onMismatch has just filled and waits for it. A failure is reported like that of any write, and
// tried again 1 s later by itself (nothing else may change the store soon); it does not throw.
function rescue(e) {
  e.rescue = false;
  if (e.off !== null) return;
  try {
    flushEntry(e);
  } catch (err) {
    e.failing = false; // flushEntry marks a failure it throws as reported: here it is reported now
    report(e, err.message);
    e.first = e.last = Date.now();
    if (e.timer === null) e.timer = later(function () { due(e); }, SAVE_AFTER);
  }
}

const LOADED = 1, NONE = 2;

// Reads the file of `e` into its store: LOADED, NONE (no file) or what could not be read, { kind, detail, old }. Throws,
// before reading anything, for a field that cannot be saved, also when there is no file (the same error in both builds).
function load(e) {
  const fs = e.fs, info = e.info, file = fs.read(e.name);
  const format = formatModule();
  if (info.load !== undefined) {
    const c = info.load.call(e.store, file === null ? new Uint8Array(0) : new Uint8Array(file));
    if (file === null) return NONE;
    if (c === 0) return LOADED;
    const kind = CAUSES[c];
    if (kind === undefined) {
      throw new Error(`[xtr] persist: the native code of the store read the file "${e.name}" with a result it should not give (${String(c)}): its JavaScript and its native code may come from different versions of xtrjs (rebuild the app)`);
    }
    // Native code gives only the cause; the twin reads the file again for the detail and the old data. Its shape is the
    // one in this module's JavaScript, which Metro's cache can leave stale after a type changed in an imported file: if
    // the twin reads the file otherwise, the native cause stands, without old data (the file is kept all the same).
    let r;
    try {
      r = format.decode(info.shape, file, fs);
    } catch (err) {
      r = { cause: 'unreadable', detail: err.message };
    }
    if (r.cause === kind) return { kind, detail: r.detail, old: r.old };
    return { kind, detail: `the native code reads it as ${kind}, and this module's JavaScript as ${r.cause === undefined ? 'readable' : r.cause}: its text may be stale (clear Metro's cache)`, old: undefined };
  }
  const r = format.decode(info.shape, file === null ? new ArrayBuffer(0) : file, fs);
  if (file === null) return NONE;
  if (r.ok === undefined) return { kind: r.cause, detail: r.detail, old: r.old };
  info.write(e.store, r.ok);
  return LOADED;
}

// The error of a field that cannot be saved, with what to do about it.
function withHint(err) {
  const m = err !== null && typeof err === 'object' ? err.message : undefined;
  if (typeof m === 'string' && m.indexOf('[xtr] persist: ') === 0 && m.indexOf(' cannot be saved: ') !== -1) {
    return new TypeError(`${m}; mark the field Transient<T> to leave it out`);
  }
  return err;
}

// The subscriber of a persisted store, first in its list: notify() runs it once per round of changes (an action, or
// several inside a notice), also when no one else subscribes.
function watch(e) {
  const st = e.st;
  e.seen = st.version;
  e.sub = {
    active: true,
    run() {
      const v = st.version;
      if (v === e.seen) return;
      const since = e.seen;
      e.seen = v;
      flush(st); // the versions of the fields changed since: the bits of `mask` among them are a change
      if (e.rescue) rescue(e); // the action that called persist with an onMismatch has ended
      else if (stale(st.at, e.mask, since)) changed(e);
    },
  };
  st.subs = [e.sub].concat(st.subs);
}

function unwatch(e) {
  const sub = e.sub;
  if (sub === null) return;
  sub.active = false;
  e.st.subs = e.st.subs.filter((s) => s !== sub);
  e.sub = null;
}

// An action wrote a saved field.
function changed(e) {
  if (e.off !== null) return;
  const now = Date.now();
  e.last = now;
  e.clean = false;
  if (!e.dirty) {
    e.dirty = true;
    e.first = now;
  }
  if (e.timer === null) e.timer = later(function () { due(e); }, SAVE_AFTER);
}

function due(e) {
  e.timer = null;
  if (e.off !== null || !e.dirty) return;
  const now = Date.now(), at = Math.min(e.last + SAVE_AFTER, e.first + SAVE_WITHIN);
  if (now >= at) save(e);
  else e.timer = later(function () { due(e); }, at - now);
}

// Starts writing the store now, without waiting for the write; its result is asked for CHECK_AFTER later.
function save(e) {
  if (e.timer !== null) {
    clearTimeout(e.timer);
    e.timer = null;
  }
  asked(e); // a failure of the previous write is reported before this one replaces it
  e.dirty = false;
  e.clean = false;
  try {
    e.ticket = write(e);
  } catch (err) {
    e.dirty = true;
    report(e, err.message);
    return;
  }
  if (e.check !== null) clearTimeout(e.check);
  e.check = later(function () {
    e.check = null;
    verify(e);
  }, CHECK_AFTER);
}

// One write of the store: its ticket (files.wait).
function write(e) {
  if (e.info.save !== undefined) {
    const t = e.info.save.call(e.store, e.name); // the values now; encoded and written by the files worker
    if (t === 0) throw new Error(`[xtr] could not write "${e.name}": the native code of the store has no folder for files`);
    return t;
  }
  let body;
  try {
    body = formatModule().encode(e.info.shape, e.info.read(e.store), e.fs);
  } catch (err) {
    // The message native code gives on its worker (cpp/xtr_files.cpp, XTR_FILE_TOO_LARGE), so both builds say the same.
    if (err instanceof RangeError && err.message === '[xtr] persist: the store file would be larger than 4 GiB') {
      throw new Error(`[xtr] could not write "${e.name}": the store file would be larger than 4 GiB`);
    }
    throw err;
  }
  return e.fs.write(e.name, body);
}

// A failure of the writes of `e` that finished so far, without waiting for one that has not (a later success clears it).
function asked(e) {
  const err = e.fs.failed(e.name);
  if (err !== null) {
    e.dirty = true; // written again with the next change, when the app leaves the foreground, or by flush()
    e.clean = false;
    report(e, err);
  }
}

// The result of the last write, CHECK_AFTER after it started: by then it has almost always ended, and wait() returns at
// once (otherwise it waits for it). A success ends a streak of failures; failed() could not say so, as it is also null
// while the write runs.
function verify(e) {
  try {
    e.fs.wait(e.ticket);
    e.failing = false;
    if (!e.dirty) e.clean = true;
  } catch (err) {
    e.fs.failed(e.name); // the same failure: reported here
    e.dirty = true;
    report(e, err.message);
  }
}

// Once per streak of failures.
function report(e, message) {
  if (e.failing) return;
  e.failing = true;
  console.error(`${message} (persist tries again with the next change, when the app leaves the foreground, or with flush)`);
}

// Returns once the file holds the store's saved fields as they are now (writing them if it must, and waiting for the
// write); throws the reason otherwise.
function flushEntry(e) {
  if (e.timer !== null) {
    clearTimeout(e.timer);
    e.timer = null;
  }
  if (e.clean) return;
  if (!e.dirty && e.ticket !== 0) {
    try {
      e.fs.wait(e.ticket);
      e.fs.failed(e.name); // an older write's failure, if unreported, is past
      e.failing = false;
      e.clean = true;
      return;
    } catch (err) {
      e.dirty = true; // the last write failed: write again
    }
  }
  e.dirty = false;
  try {
    e.ticket = write(e);
    e.fs.wait(e.ticket);
  } catch (err) {
    e.dirty = true;
    e.failing = true; // thrown here: not reported again
    throw err;
  }
  e.failing = false;
  e.clean = true;
  if (e.check !== null) {
    clearTimeout(e.check);
    e.check = null;
  }
}

/** Writes `store` now and returns once its state is on disk; throws the reason if it cannot. See persist.d.cts. */
function flushStore(store) {
  const e = entries.get(stateOf(store, 'flush'));
  if (e === undefined) throw new Error('[xtr] flush: this store is not saved: call persist(store, { name }) first');
  if (e.off !== null) throw new Error(`[xtr] flush: "${e.name}" is not saved: ${e.off}`);
  flushEntry(e);
}

/**
 * Deletes what is saved of `store`: its file, its .tmp and every kept file, and returns once they are gone and the folder
 * is synced; throws the reason otherwise. The state in memory stays, nobody is notified, the pending save is cancelled,
 * and the store stays persisted: its next change saves it again. See persist.d.cts.
 */
function erase(store) {
  const e = entries.get(stateOf(store, 'erase'));
  if (e === undefined) throw new Error('[xtr] erase: this store is not saved: call persist(store, { name }) first');
  if (e.off !== null && !e.erasable) throw new Error(`[xtr] erase: "${e.name}" is not saved: ${e.off}`);
  if (typeof e.fs.remove !== 'function') {
    throw new Error('[xtr] erase: the native module "Xtr" was built with an older version of xtrjs, without erase: rebuild the app (Xcode or Gradle)');
  }
  const wasDirty = e.dirty;
  cancel(e);
  e.dirty = false;
  e.rescue = false;
  e.erases++;
  try {
    e.fs.wait(e.fs.remove(e.name));
  } catch (err) {
    e.fs.failed(e.name); // thrown here: not reported again by the next save
    // Some files may be gone: what was saved is no longer known to be on disk, and flush writes it again.
    e.clean = false;
    e.ticket = 0;
    if (wasDirty && e.off === null) {
      // What was not saved yet is saved as before: an erase that failed must not lose it.
      e.dirty = true;
      e.timer = later(function () { due(e); }, SAVE_AFTER);
    }
    throw err;
  }
  // Nothing is on disk, and that counts as saved: flush, the background and a Fast Refresh replacement write nothing
  // until the next change, which is saved as usual.
  e.ticket = 0;
  e.clean = true;
  e.failing = false;
  if (e.off !== null) {
    // The file that could not be read or kept aside is gone: from now on the store is saved.
    e.off = null;
    e.erasable = false;
    watch(e);
  }
}

// Another store takes the name of `e` (Fast Refresh): its unsaved changes are written first, so the new store loads them.
function retire(e) {
  if (e.off === null) {
    try {
      flushEntry(e);
    } catch (err) {
      console.error(String(err && err.message));
    }
  }
  cancel(e);
  unwatch(e);
  e.off = 'another store took its name';
  saved.delete(e.name.toLowerCase());
}

// The app leaves the foreground: every persisted store with unsaved changes, or whose last write failed, starts a write
// now, without waiting for it.
function saveAll() {
  saved.forEach(function (e) {
    if (e.off !== null) return;
    asked(e);
    if (e.dirty) save(e);
  });
}

exports.persist = persist;
exports.flush = flushStore;
exports.erase = erase;
exports.__persistBackground = saveAll; // internal, not in persist.d.cts: what the lifecycle listener runs (tests)
