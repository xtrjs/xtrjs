// `xtrjs/store/bytes.cjs`: the byte work of a store file in plain JavaScript, for the twin (store/format.cjs) and the
// in-memory files of Jest and Vitest: CRC-32C, and strings to UTF-16 code units and back. The native module `Xtr`
// gives the same three functions, faster; both give the same results. Plain ES2015, no Node or TextEncoder: it runs in
// Hermes as it is.
'use strict';

// CRC-32C (Castagnoli, reflected polynomial 0x82F63B78), by tables, 8 bytes per step ("slicing by 8").
let table = null;
function crcTable() {
  if (table !== null) return table;
  const t = new Uint32Array(8 * 256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0x82f63b78 : c >>> 1;
    t[i] = c >>> 0;
  }
  for (let i = 0; i < 256; i++) for (let k = 1; k < 8; k++) t[k * 256 + i] = (t[(k - 1) * 256 + i] >>> 8) ^ t[t[(k - 1) * 256 + i] & 0xff];
  table = t;
  return t;
}

/** The CRC-32C of the bytes [from, to) of `buffer` (an ArrayBuffer). */
function crc32c(buffer, from, to) {
  const b = new Uint8Array(buffer);
  if (!(from >= 0 && from <= to && to <= b.length)) throw new RangeError(`[xtr] crc32c: the range ${from}..${to} is outside the ${b.length} bytes`);
  const t = crcTable();
  let c = ~0 >>> 0;
  let i = from;
  for (; i + 8 <= to; i += 8) {
    const lo = (c ^ (b[i] | (b[i + 1] << 8) | (b[i + 2] << 16) | (b[i + 3] << 24))) >>> 0;
    c =
      t[1792 + (lo & 0xff)] ^ t[1536 + ((lo >>> 8) & 0xff)] ^ t[1280 + ((lo >>> 16) & 0xff)] ^ t[1024 + (lo >>> 24)] ^
      t[768 + b[i + 4]] ^ t[512 + b[i + 5]] ^ t[256 + b[i + 6]] ^ t[b[i + 7]];
  }
  for (; i < to; i++) c = t[(c ^ b[i]) & 0xff] ^ (c >>> 8);
  return ~c >>> 0;
}

/**
 * The UTF-16 code units of `list` (an array of strings), one after another, and where each string ends: `ends[i]` is
 * the number of units of the strings 0..i. Lone surrogates and NUL are units like any other.
 */
function units(list) {
  const n = list.length;
  let total = 0;
  for (let i = 0; i < n; i++) total += list[i].length;
  const ends = new Uint32Array(n);
  const out = new Uint16Array(total);
  let p = 0;
  for (let i = 0; i < n; i++) {
    const s = list[i];
    const m = s.length;
    for (let j = 0; j < m; j++) out[p++] = s.charCodeAt(j);
    ends[i] = p;
  }
  return { ends, units: out };
}

const CHUNK = 8192; // code units per String.fromCharCode call: below every engine's limit on arguments
const fromCharCode = String.fromCharCode;

function text(u, a, b) {
  if (b - a <= CHUNK) return fromCharCode.apply(null, u.subarray(a, b));
  const parts = [];
  for (let i = a; i < b; i += CHUNK) parts.push(fromCharCode.apply(null, u.subarray(i, Math.min(b, i + CHUNK))));
  return parts.join('');
}

/**
 * The strings whose units are `units` (a Uint16Array, or a Uint8Array of Latin-1 units, each byte one unit) and end
 * at `ends` (as `units` gives them). Throws a RangeError if an end goes back or past the units.
 */
function strings(ends, u) {
  const n = ends.length;
  let last = 0;
  for (let i = 0; i < n; i++) {
    const e = ends[i];
    if (e < last || e > u.length) throw new RangeError(`[xtr] strings: end ${e} of string ${i} is outside ${last}..${u.length}`);
    last = e;
  }
  const out = new Array(n);
  // One text for every unit, cut into strings: far fewer calls than one String.fromCharCode per string.
  const all = text(u, 0, last);
  let a = 0;
  for (let i = 0; i < n; i++) {
    const e = ends[i];
    out[i] = all.slice(a, e);
    a = e;
  }
  return out;
}

module.exports = { crc32c, units, strings };
