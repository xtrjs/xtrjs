// What a cached transform of a *.xtr.ts was made from, besides its own text. Metro keys its cache by a file's own text
// (and the transformer's getCacheKey), but the text generated for a *.xtr.ts also depends on the *.xtr.ts files it
// imports, transitively: the shape `persist` saves, the checks of each `JSON.parse`, the fingerprints. So the
// transformer appends to that text one export that lists those files, relative to the project root, with a hash of
// each text:
//
//   ;export const __xtrI: string = "xtr:imports src/types.xtr.ts=9f1c0e2a7b3d4c5e #3a5b7c9d0e1f2a4b :xtr";
//
// and withXtr wraps the cache stores: an entry whose record no longer matches the files on disk is a miss, so Metro
// transforms the file again. An export and not a comment: a minifier, or a Babel config without comments, drops
// comments, never an export. It costs one string per module that imports a *.xtr.ts; it shows the app's file names, as
// a source map or Metro's module paths in Debug do.
//
// Where the record ends up depends on the transform: it is appended last, but Metro's experimentalImportSupport (on by
// default in Expo) moves every `exports.X = X` after it, and a minifier may move it too. So it is searched for in the
// whole text, from the end. The `#` word is a hash of the others: a string of the user's code that looks like a record
// is not one. A module whose text names `__xtrI` and carries no record that checks is a miss: the record was lost, and a
// stale entry is never served for it.
'use strict';
const { createHash } = require('node:crypto');
const { readFileSync, statSync } = require('node:fs');
const path = require('node:path');

const START = 'xtr:imports ';
const END = ' :xtr';
// Where the record usually is (after it, only the end of Metro's module wrapper): looked at first.
const TAIL = 64;
const NAME = '__xtrI';
// A path as a word of the record: no space, `=`, quote or backslash, and the same text in any quote style.
const word = (p) => encodeURIComponent(p).replace(/%2F/g, '/');

/** The hash of a file's text (that of sourceHash in compiler/xtr-file.ts), without a byte order mark. */
function hash(text) {
  const t = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  return createHash('sha256').update(t, 'utf8').digest('hex').slice(0, 16);
}

/** The `#` word of a record: a hash of its other words. */
function seal(words) {
  return '#' + createHash('sha256').update('xtr:imports\0' + words).digest('hex').slice(0, 16);
}

/** The export for `files` (absolute paths and the text read), with paths relative to `root` and `/` as separator. */
function record(root, files) {
  const words = files.map((f) => `${word(path.relative(root, f.file).split(path.sep).join('/'))}=${hash(f.text)}`).join(' ');
  return `\n;export const ${NAME}: string = ${JSON.stringify(`${START}${words} ${seal(words)}${END}`)};\n`;
}

/** The words of the record that starts at `start` in `code` if its seal checks, or null. */
function sealed(code, start) {
  const end = code.indexOf(END, start);
  if (end < 0) return null;
  const inner = code.slice(start + START.length, end);
  const cut = inner.lastIndexOf(' #');
  if (cut < 0) return null;
  const words = inner.slice(0, cut);
  return seal(words) === inner.slice(cut + 1) ? words : null;
}

/** The words of the last record in `code` whose seal checks, or null. Forward searches: V8's are much the fastest. */
function find(code) {
  const tail = code.indexOf(START, code.length - TAIL - 512);
  if (tail >= 0 && code.indexOf(START, tail + 1) < 0) {
    const words = sealed(code, tail);
    if (words !== null) return words;
  }
  let found = null;
  for (let at = code.indexOf(START); at >= 0; at = code.indexOf(START, at + 1)) {
    const words = sealed(code, at);
    if (words !== null) found = words;
  }
  return found;
}

// Hashes of the files read, by path: a file is read again only when its size, mtime, ctime or inode changed, so a
// watching server sees every edit, and one build hashes each imported file once.
const hashes = new Map();
function hashOf(file) {
  const st = statSync(file, { bigint: true });
  const stamp = `${st.size}:${st.mtimeNs}:${st.ctimeNs}:${st.ino}`;
  const known = hashes.get(file);
  if (known !== undefined && known.stamp === stamp) return known.hash;
  const h = hash(readFileSync(file, 'utf8'));
  hashes.set(file, { stamp, hash: h });
  return h;
}

/**
 * Whether `code` is stale under `root`: its record no longer matches the files (one changed or is missing), or it
 * names `__xtrI` and has no record that checks.
 */
function stale(root, code) {
  const words = find(code);
  if (words === null) return code.includes(NAME);
  if (words === '') return false;
  for (const w of words.split(' ')) {
    const eq = w.lastIndexOf('=');
    if (eq < 0) return true; // a record this version cannot read
    let h;
    try {
      h = hashOf(path.resolve(root, decodeURIComponent(w.slice(0, eq))));
    } catch {
      return true; // missing
    }
    if (h !== w.slice(eq + 1)) return true;
  }
  return false;
}

/** Whether a value read from Metro's cache (a transform result: `{ dependencies, output: [{ data: { code } }] }`) is stale. */
function staleEntry(root, value) {
  const output = value != null && typeof value === 'object' ? value.output : undefined;
  if (!Array.isArray(output)) return false;
  for (const o of output) {
    const code = o != null && o.data != null ? o.data.code : undefined;
    if (typeof code === 'string' && stale(root, code)) return true;
  }
  return false;
}

const WRAPPED = Symbol.for('xtr.cacheStore');

/** A cache store that answers a miss for a stale entry, and passes everything else (set, clear, name…) to `store`. */
function wrapStore(root, store) {
  if (store == null || typeof store !== 'object' || store[WRAPPED]) return store;
  const get = function (key) {
    const v = store.get(key);
    if (v != null && typeof v.then === 'function') return v.then((x) => (staleEntry(root, x) ? null : x));
    return staleEntry(root, v) ? null : v;
  };
  return new Proxy(store, {
    get(target, prop) {
      if (prop === 'get') return get;
      if (prop === WRAPPED) return true;
      const v = Reflect.get(target, prop, target);
      return typeof v === 'function' && prop !== 'constructor' ? v.bind(target) : v;
    },
  });
}

module.exports = { START, END, hash, record, stale, staleEntry, wrapStore, _hashes: hashes };
