// `xtrjs/store/files.cjs` (internal): where persist() keeps its files (and erase() removes them). files() gives the native object of the module `Xtr`
// (cpp/xtr_files_jsi.h: one folder per app, a worker thread that writes `<name>.tmp`, syncs and renames) when it runs in
// React Native, also in Debug; in Node, Jest, Vitest or a web bundle, an in-memory one with the same shape, results and
// errors. null means this build cannot keep files (unavailable() says why): an app built with an older xtrjs, whose
// `Xtr` has no files(), or without the module. It never imports react-native: the module is looked up like the
// wrappers of *.xtr.ts files do (src/transform.ts).
// Plain ES2015 without classes: it runs in Hermes without Babel.
'use strict';

const SLOTS = 65536; // a ticket is seq * SLOTS + the name's slot, as in cpp/xtr_files.cpp
const NAME_RULE =
  'use 1 to 64 characters of A-Z, a-z, 0-9, "_", "." and "-", not starting with "." and not ending in ".tmp", ".old" or ".old-<n>"';
const NAME_CHARS = /^[A-Za-z0-9_.-]{1,64}$/;
const RESERVED = /\.(tmp|old|old-[0-9]+)$/i;

function tag(v) {
  return Object.prototype.toString.call(v);
}

function isArrayBuffer(v) {
  return tag(v) === '[object ArrayBuffer]';
}

// The name as the messages show it: one "?" per UTF-16 unit outside printable ASCII.
function shown(name) {
  let out = '';
  for (let i = 0; i < name.length; i++) {
    const u = name.charCodeAt(i);
    out += u < 0x20 || u > 0x7e ? '?' : name[i];
  }
  return '"' + out + '"';
}

// Throws the error of an invalid file name, the same as the native object's (persist checks a name with it first).
function checkName(name) {
  if (typeof name !== 'string') throw new Error('[xtr] the file name must be a string');
  if (!NAME_CHARS.test(name) || name[0] === '.' || RESERVED.test(name)) throw new Error(`[xtr] invalid file name ${shown(name)}: ${NAME_RULE}`);
}

function isIndex(x, max) {
  return typeof x === 'number' && Number.isInteger(x) && x >= 0 && x <= max;
}

// The byteOffset and length a typed array shows (JavaScript can define its own) fit in its buffer, as the native side checks.
function fits(a, size) {
  const b = a.buffer;
  if (!isArrayBuffer(b)) return false;
  const offset = a.byteOffset;
  return isIndex(offset, b.byteLength) && offset % size === 0 && isIndex(a.length, Math.floor((b.byteLength - offset) / size));
}

// crc32c, units and strings: the checks and messages of the native object, then the plain JavaScript of bytes.cjs.
function byteFunctions(bytes) {
  return {
    crc32c(buffer, from, to) {
      if (!isArrayBuffer(buffer)) throw new Error('[xtr] files.crc32c: the buffer must be an ArrayBuffer');
      if (!isIndex(from, buffer.byteLength) || !isIndex(to, buffer.byteLength) || from > to) {
        throw new Error('[xtr] files.crc32c: from and to must be integers with 0 <= from <= to <= byteLength');
      }
      return bytes.crc32c(buffer, from, to);
    },
    units(list) {
      if (!Array.isArray(list) || !list.every((s) => typeof s === 'string')) throw new Error('[xtr] files.units: the argument must be an array of strings');
      return bytes.units(list);
    },
    strings(ends, units) {
      if (
        tag(ends) !== '[object Uint32Array]' ||
        (tag(units) !== '[object Uint16Array]' && tag(units) !== '[object Uint8Array]') ||
        !fits(ends, 4) ||
        !fits(units, tag(units) === '[object Uint8Array]' ? 1 : 2)
      ) {
        throw new Error('[xtr] files.strings: ends must be a Uint32Array and units a Uint16Array or a Uint8Array');
      }
      let last = 0;
      for (let i = 0; i < ends.length; i++) {
        if (ends[i] < last || ends[i] > units.length) throw new Error('[xtr] files.strings: the ends must not decrease nor pass the units');
        last = ends[i];
      }
      return bytes.strings(ends, units);
    },
  };
}

/**
 * A new in-memory files object (each one its own folder). Writes finish at once. `failWrites(message)` makes every
 * write fail with "[xtr] could not write "<name>": <message>" until `failWrites(null)`, like a full disk.
 * `options.firstSeq` (tests only) numbers the first write, as xtr_files_test_seq does in C++.
 */
function memoryFiles(options) {
  const disk = new Map(); // name → ArrayBuffer
  const names = []; // per slot: { name, issued, ok, failure, unreported }
  const slots = new Map();
  let seq = options != null && options.firstSeq != null ? options.firstSeq - 1 : 0;
  let failing = null;

  function slotOf(name) {
    let s = slots.get(name);
    if (s === undefined) {
      if (names.length >= SLOTS) throw new Error('[xtr] too many file names in this process');
      s = names.length;
      names.push({ name, issued: 0, ok: 0, failure: '', unreported: null });
      slots.set(name, s);
    }
    return s;
  }

  return Object.assign(
    {
      kind: 'memory',
      read(name) {
        checkName(name);
        const b = disk.get(name);
        return b === undefined ? null : b.slice(0);
      },
      write(name, body) {
        checkName(name);
        if (!isArrayBuffer(body)) throw new Error('[xtr] files.write: the body must be an ArrayBuffer');
        const s = slotOf(name);
        const n = names[s];
        n.issued = ++seq;
        if (failing !== null) {
          n.failure = `[xtr] could not write ${shown(name)}: ${failing}`;
          n.unreported = n.failure;
        } else {
          disk.set(name, body.slice(0));
          n.ok = seq;
          n.unreported = null;
        }
        return seq * SLOTS + s;
      },
      wait(ticket) {
        const ok = isIndex(ticket, Number.MAX_SAFE_INTEGER) && ticket > 0;
        const s = ok ? ticket % SLOTS : 0;
        const q = ok ? Math.floor(ticket / SLOTS) : 0;
        if (q === 0 || s >= names.length || q > names[s].issued) throw new Error(`[xtr] unknown write ticket ${String(ticket)}`);
        if (names[s].ok < q) throw new Error(names[s].failure);
      },
      failed(name) {
        checkName(name);
        const s = slots.get(name);
        if (s === undefined) return null;
        const e = names[s].unreported;
        names[s].unreported = null;
        return e;
      },
      keep(name) {
        checkName(name);
        if (!disk.has(name)) throw new Error(`[xtr] there is no file ${shown(name)} to keep`);
        const kept = [name + '.old', name + '.old-2', name + '.old-3'];
        // After the newest kept file, as cpp/xtr_files.cpp does; with .old-3 taken, the others move down.
        let highest = -1;
        for (let i = 0; i < 3; i++) if (disk.has(kept[i])) highest = i;
        let target;
        if (highest < 2) {
          target = kept[highest + 1];
        } else {
          disk.set(kept[0], disk.get(kept[1]));
          disk.set(kept[1], disk.get(kept[2]));
          target = kept[2];
        }
        disk.set(target, disk.get(name));
        disk.delete(name);
        return target;
      },
      // The file, its .tmp and its kept files, as cpp/xtr_files.cpp does; missing ones are not an error, and failWrites
      // does not apply (a full disk still lets files be removed). Its ticket is waited for like a write's.
      remove(name) {
        checkName(name);
        const s = slotOf(name);
        const n = names[s];
        n.issued = ++seq;
        [name, name + '.tmp', name + '.old', name + '.old-2', name + '.old-3'].forEach((k) => disk.delete(k));
        n.ok = seq;
        n.unreported = null;
        return seq * SLOTS + s;
      },
      failWrites(message) {
        failing = message == null ? null : String(message);
      },
    },
    byteFunctions(require('./bytes.cjs')),
  );
}

let chosen; // undefined until files() runs: then the object, or null
let reason = null;

/** The files of this runtime: native in React Native (Debug and Release), in memory elsewhere; null without storage. */
function files() {
  if (chosen !== undefined) return chosen;
  const g = globalThis;
  const reactNative = typeof g.__turboModuleProxy === 'function' || g.nativeModuleProxy != null;
  if (!reactNative) {
    chosen = memoryFiles();
    return chosen;
  }
  chosen = null;
  let m = null;
  try {
    m = typeof g.__turboModuleProxy === 'function' ? g.__turboModuleProxy('Xtr') : g.nativeModuleProxy.Xtr;
  } catch (e) {
    reason = `the native module "Xtr" could not be loaded (${String(e)})`;
    return chosen;
  }
  if (m == null) {
    reason = 'there is no native module "Xtr" in this app: install xtrjs and rebuild the app (Xcode or Gradle)';
  } else if (typeof m.files !== 'function') {
    reason = 'the native module "Xtr" was built with an older version of xtrjs, without files: rebuild the app (Xcode or Gradle)';
  } else {
    const f = m.files();
    if (f == null) reason = 'the native module "Xtr" has no folder for files in this process';
    else chosen = f;
  }
  return chosen;
}

/** Why files() is null; null when it is not. */
function unavailable() {
  files();
  return chosen === null ? reason : null;
}

module.exports = { files, memoryFiles, unavailable, checkName };
