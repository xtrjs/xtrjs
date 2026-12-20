// `xtrjs/store/format.cjs`: the store file, written and read by the JavaScript twin. Rust writes the same bytes and
// reads the same files; the format, the writer's rules, the checks and the compatibility rules are in
// docs/store-format.md, which is the specification: change both together.
// Plain ES2015 without classes, no Node or TextEncoder: it runs in Hermes as it is.
'use strict';

const defaultHelpers = require('./bytes.cjs');

/**
 * @typedef {{ record: readonly (readonly [string, Shape])[] }} RecordShape
 * @typedef {'i32' | 'f64' | 'bool' | 'string' | 'date'
 *   | { oneOf: readonly string[] } | { oneOf: readonly number[] } | { oneOf: readonly boolean[] }
 *   | { enum: readonly (readonly [string, number])[] }
 *   | { optional: Shape; absent: 'undefined' | 'null' | 'both' }
 *   | RecordShape | { tuple: readonly Shape[] } | { array: Shape }
 *   | { typed: 'Int8Array' | 'Uint8Array' | 'Uint8ClampedArray' | 'Int16Array' | 'Uint16Array' | 'Int32Array' | 'Uint32Array' | 'Float32Array' | 'Float64Array' }
 *   | { map: Shape; to: Shape } | { set: Shape }
 *   | { union: string; variants: readonly RecordShape[] }
 *   | { table: string; row: RecordShape }
 *   | { no: string }} Shape
 * The type of a saved value; docs/store-format.md explains each form.
 */

const VERSION = 1;
const HEADER = 24;
const KNOWN_REQUIRED = 0; // the required flags this version understands: none
const MAX_DEPTH = 64; // levels of a type: a type with no inner type is 1 level, each inner type one more

// Type tags, as written in the schema; 0 is a field's type that has something this version does not know.
const UNKNOWN = 0;
const I32 = 1, F64 = 2, BOOL = 3, STRING = 4, DATE = 5, ONEOF = 6, OPTIONAL = 7, RECORD = 8, TUPLE = 9, ARRAY = 10,
  TYPED = 11, MAP = 12, SET = 13, UNION = 14, TABLE = 15, ENUM = 16;
const PRIMS = new Map([['i32', { t: I32 }], ['f64', { t: F64 }], ['bool', { t: BOOL }], ['string', { t: STRING }], ['date', { t: DATE }]]);
const PRIM_OF = [null, PRIMS.get('i32'), PRIMS.get('f64'), PRIMS.get('bool'), PRIMS.get('string'), PRIMS.get('date')];
const TYPED_NAMES = [null, 'Int8Array', 'Uint8Array', 'Uint8ClampedArray', 'Int16Array', 'Uint16Array', 'Int32Array', 'Uint32Array', 'Float32Array', 'Float64Array'];
const TYPED_CTORS = [null, Int8Array, Uint8Array, Uint8ClampedArray, Int16Array, Uint16Array, Int32Array, Uint32Array, Float32Array, Float64Array];
const TYPED_WIDTH = [0, 1, 1, 1, 2, 2, 4, 4, 4, 8];
const ABSENT = new Map([['undefined', 1], ['null', 2], ['both', 3]]);
const ABSENT_TEXT = [null, ' | undefined', ' | null', ' | null | undefined'];
const MAX_U32 = 0xffffffff;
const JOIN_UNITS = 1 << 20; // code units joined at a time to look for one above 255

const hasOwn = Object.prototype.hasOwnProperty;
const getProto = Object.getPrototypeOf;
const OBJECT = Object.prototype;
const LITTLE = new Uint8Array(Uint16Array.of(1).buffer)[0] === 1;
const pad8 = (x) => Math.ceil(x / 8) * 8; // exact up to 2^53, not only below 2^31
const isKey = (n) => n.t === I32 || n.t === F64 || n.t === BOOL || n.t === STRING || n.t === ONEOF || n.t === ENUM;
const plus0 = (v) => (v === 0 ? 0 : v); // -0 as +0

function lit(v) {
  if (typeof v === 'string') return `'${v}'`;
  return Object.is(v, -0) ? '-0' : String(v);
}

// How a type reads in a message.
function describe(n) {
  switch (n.t) {
    case I32: return 'i32';
    case F64: return 'f64';
    case BOOL: return 'boolean';
    case STRING: return 'string';
    case DATE: return 'Date';
    case ONEOF: return n.values.map(lit).join(' | ');
    case ENUM: return `an enum (${n.names.join(', ')})`;
    case OPTIONAL: return describe(n.of) + ABSENT_TEXT[n.absent];
    case RECORD: return 'a record';
    case TUPLE: return `a tuple of ${n.types.length}`;
    case ARRAY: return 'an array';
    case TYPED: return TYPED_NAMES[n.kind];
    case MAP: return 'a Map';
    case SET: return 'a Set';
    case UNION: return `a union on '${n.tag}'`;
    default: return `a table keyed by '${n.key}'`;
  }
}

// What a value of the type must be, in a writer's error.
function expected(n) {
  switch (n.t) {
    case I32: return 'an i32';
    case F64: case ENUM: return 'a number';
    case BOOL: return 'a boolean';
    case STRING: return 'a string';
    case DATE: return 'a Date';
    case ONEOF: return 'one of ' + n.values.map(lit).join(' | ');
    case OPTIONAL: return expected(n.of) + (n.absent === 1 ? ' or undefined' : n.absent === 2 ? ' or null' : ', null or undefined');
    case RECORD: case UNION: return 'a record (a plain object)';
    case TUPLE: return `a tuple of ${n.types.length}`;
    case ARRAY: return 'an array';
    case TYPED: return (TYPED_NAMES[n.kind][0] === 'I' ? 'an ' : 'a ') + TYPED_NAMES[n.kind];
    case MAP: return 'a Map';
    case SET: return 'a Set';
    default: return 'a table (an array or a Map of rows)';
  }
}

// ---- Nodes: the normalized shape, from the app's Shape or from a file's schema ----
// Each constructor returns the node, or { error } for the caller to report as a TypeError (app) or damage (file).

function recordNode(names, types) {
  const index = new Map();
  for (let i = 0; i < names.length; i++) {
    if (index.has(names[i])) return { error: `the field '${names[i]}' is repeated` };
    index.set(names[i], i);
  }
  return { t: RECORD, names, types, index };
}

function oneOfNode(prim, values) {
  if (values.length === 0) return { error: 'a literal type has no values' };
  const set = new Set();
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    if (prim === F64 && (v !== v || Object.is(v, -0))) return { error: 'NaN and -0 cannot be literals' };
    if (set.has(v)) return { error: `the value ${lit(v)} is repeated` };
    set.add(v);
  }
  return { t: ONEOF, prim, values, set };
}

function enumNode(names, values) {
  if (names.length === 0) return { error: 'an enum has no members' };
  const byName = new Map(), byValue = new Map();
  for (let i = 0; i < names.length; i++) {
    const v = values[i];
    if (byName.has(names[i])) return { error: `the member '${names[i]}' is repeated` };
    if (Object.is(v, -0)) return { error: 'an enum member cannot be -0' };
    byName.set(names[i], v);
    const same = byValue.get(v);
    if (same === undefined) byValue.set(v, [names[i]]);
    else same.push(names[i]);
  }
  return { t: ENUM, prim: F64, names, values, byName, byValue };
}

// A union: each variant has the tag field, of one literal (`oneOf` of one value) or of one enum member, all alike.
function unionNode(tag, variants) {
  if (variants.length === 0) return { error: 'a union needs a variant' };
  const tags = [], data = [], byTag = new Map();
  let names = null, prim = 0;
  for (let v = 0; v < variants.length; v++) {
    const r = variants[v];
    const at = r.index.get(tag);
    const tt = at === undefined ? null : r.types[at];
    const one = tt !== null && ((tt.t === ONEOF && tt.values.length === 1) || (tt.t === ENUM && tt.names.length === 1));
    if (!one) return { error: `each variant needs the tag field '${tag}' with one literal or one enum member` };
    if (v > 0 && (tt.prim !== prim || (tt.t === ENUM) !== (names !== null))) return { error: 'the tags are not all of one kind' };
    prim = tt.prim;
    if (tt.t === ENUM) (names || (names = [])).push(tt.names[0]);
    const value = tt.values[0];
    if (byTag.has(value)) return { error: `the tag ${lit(value)} is repeated` };
    byTag.set(value, v);
    tags.push(value);
    const dn = [], dt = [];
    for (let i = 0; i < r.names.length; i++) if (i !== at) { dn.push(r.names[i]); dt.push(r.types[i]); }
    data.push(recordNode(dn, dt));
  }
  const byName = new Map();
  if (names !== null) for (let v = 0; v < names.length; v++) byName.set(names[v], v);
  return { t: UNION, tag, prim, tags, names, variants, data, byTag, byName };
}

function tableNode(key, row) {
  const at = row.index.get(key);
  const kt = at === undefined ? null : row.types[at].t;
  if (kt !== I32 && kt !== STRING) return { error: `the key '${key}' must be an i32 or string field` };
  return { t: TABLE, key, row, keyAt: at };
}

// The app's variant for the file's variant `v`: by enum member name when both tag by enum, otherwise by value.
function variantOf(f, a, v) {
  if (f === a) return v;
  if (f.names !== null && a.names !== null) return a.byName.get(f.names[v]);
  return a.byTag.get(f.tags[v]);
}

const shapes = new WeakMap(); // the app's store shape object → { names, nodes, index }

function appShape(shape) {
  let s = shapes.get(shape);
  if (s !== undefined) return s;
  if (shape === null || typeof shape !== 'object') throw new TypeError('[xtr] persist: the shape of a store must be an object');
  const names = Object.keys(shape), nodes = [], index = new Map();
  for (let i = 0; i < names.length; i++) {
    nodes.push(normal(shape[names[i]], names[i], 1, names[i], true));
    index.set(names[i], i);
  }
  s = { names, nodes, index };
  shapes.set(shape, s);
  return s;
}

function shapeError(path, what) {
  return new TypeError(`[xtr] persist: ${path}${what}`);
}

// A Shape object used at several places (the compiler shares one per type) is normalized once: its node, and the
// levels of that node (heights), so that a use at level d is checked as if walked: d + height - 1 at most 64.
const normals = new WeakMap(); // Shape object → node
const heights = new WeakMap(); // node → its levels
PRIMS.forEach((n) => heights.set(n, 1));

function heightOf(n) {
  let h = 0;
  switch (n.t) {
    case OPTIONAL: case ARRAY: case SET: h = heights.get(n.of); break;
    case TUPLE: case RECORD: for (let i = 0; i < n.types.length; i++) h = Math.max(h, heights.get(n.types[i])); break;
    case MAP: h = Math.max(heights.get(n.key), heights.get(n.value)); break;
    case UNION: for (let i = 0; i < n.variants.length; i++) h = Math.max(h, heights.get(n.variants[i])); break;
    case TABLE: h = heights.get(n.row); break;
  }
  return 1 + h;
}

// The node already made for the Shape object `s`, checked at level `depth`; or undefined.
function known(s, depth, root) {
  const n = normals.get(s);
  if (n !== undefined && depth + heights.get(n) - 1 > MAX_DEPTH) throw shapeError(root, `: the shape is nested more than ${MAX_DEPTH} levels deep (or contains itself)`);
  return n;
}

function remember(s, n) {
  heights.set(n, heightOf(n));
  if (n.t !== TABLE) normals.set(s, n); // a table is checked to be a store field at each use
  return n;
}

// The node of the app's Shape `s` at level `depth` (1 for a store field); `root`, the store field.
function normal(s, path, depth, root, top) {
  if (depth > MAX_DEPTH) throw shapeError(root, `: the shape is nested more than ${MAX_DEPTH} levels deep (or contains itself)`);
  if (typeof s === 'string') {
    const p = PRIMS.get(s);
    if (p === undefined) throw shapeError(path, ': not a shape');
    return p;
  }
  if (s === null || typeof s !== 'object') throw shapeError(path, ': not a shape');
  const seen = known(s, depth, root);
  if (seen !== undefined) return seen;
  const d = depth + 1;
  let n;
  if (hasOwn.call(s, 'no')) throw shapeError(path, ` cannot be saved: ${s.no}`);
  else if (hasOwn.call(s, 'oneOf')) {
    const v = s.oneOf;
    if (!Array.isArray(v) || v.length === 0) throw shapeError(path, ': not a shape');
    const ty = typeof v[0];
    const prim = ty === 'string' ? STRING : ty === 'number' ? F64 : ty === 'boolean' ? BOOL : 0;
    if (prim === 0 || !v.every((x) => typeof x === ty)) throw shapeError(path, ': not a shape');
    n = oneOfNode(prim, v.slice());
  } else if (hasOwn.call(s, 'enum')) {
    const m = s.enum;
    if (!Array.isArray(m) || !m.every((x) => Array.isArray(x) && typeof x[0] === 'string' && typeof x[1] === 'number')) throw shapeError(path, ': not a shape');
    n = enumNode(m.map((x) => x[0]), m.map((x) => x[1]));
  } else if (hasOwn.call(s, 'optional')) {
    const absent = ABSENT.get(s.absent);
    const of = normal(s.optional, path, d, root, false);
    if (absent === undefined || of.t === OPTIONAL) throw shapeError(path, ': not a shape');
    n = { t: OPTIONAL, absent, of };
  } else if (hasOwn.call(s, 'record')) {
    n = normalRecord(s, path, depth, root);
  } else if (hasOwn.call(s, 'tuple')) {
    if (!Array.isArray(s.tuple) || s.tuple.length === 0) throw shapeError(path, ': not a shape');
    n = { t: TUPLE, types: s.tuple.map((x, i) => normal(x, `${path}[${i}]`, d, root, false)) };
  } else if (hasOwn.call(s, 'array')) {
    n = { t: ARRAY, of: normal(s.array, `${path}[]`, d, root, false) };
  } else if (hasOwn.call(s, 'typed')) {
    const kind = TYPED_NAMES.indexOf(s.typed);
    if (kind < 1) throw shapeError(path, ': not a shape');
    n = { t: TYPED, kind };
  } else if (hasOwn.call(s, 'map')) {
    n = { t: MAP, key: normal(s.map, `${path}{key}`, d, root, false), value: normal(s.to, `${path}{value}`, d, root, false) };
    if (!isKey(n.key)) throw shapeError(path, ': a Map key must be an i32, number, boolean, string, literal or enum');
  } else if (hasOwn.call(s, 'set')) {
    n = { t: SET, of: normal(s.set, `${path}{}`, d, root, false) };
    if (!isKey(n.of)) throw shapeError(path, ': a Set element must be an i32, number, boolean, string, literal or enum');
  } else if (hasOwn.call(s, 'union')) {
    if (typeof s.union !== 'string' || !Array.isArray(s.variants)) throw shapeError(path, ': not a shape');
    n = unionNode(s.union, s.variants.map((v) => normalRecord(v, path, d, root)));
  } else if (hasOwn.call(s, 'table')) {
    if (!top) throw shapeError(path, ': a table can only be a field of the store');
    if (typeof s.table !== 'string') throw shapeError(path, ': not a shape');
    n = tableNode(s.table, normalRecord(s.row, `${path}[]`, d, root));
  } else throw shapeError(path, ': not a shape');
  if (n.error !== undefined) throw shapeError(path, `: ${n.error}`);
  return remember(s, n);
}

// A record is a level of its own: its fields are one level deeper.
function normalRecord(s, path, depth, root) {
  if (depth > MAX_DEPTH) throw shapeError(root, `: the shape is nested more than ${MAX_DEPTH} levels deep (or contains itself)`);
  if (s === null || typeof s !== 'object' || !Array.isArray(s.record) || s.record.length === 0) throw shapeError(path, ': not a shape');
  const seen = known(s, depth, root);
  if (seen !== undefined) return seen;
  const names = [], types = [];
  for (let i = 0; i < s.record.length; i++) {
    const f = s.record[i];
    if (!Array.isArray(f) || typeof f[0] !== 'string') throw shapeError(path, ': not a shape');
    names.push(f[0]);
    types.push(normal(f[1], `${path}.${f[0]}`, depth + 1, root, false));
  }
  const n = recordNode(names, types);
  if (n.error !== undefined) throw shapeError(path, `: ${n.error}`);
  return remember(s, n);
}

// ---- Writing ----

function u32(a, x) { a.push(x & 0xff, (x >>> 8) & 0xff, (x >>> 16) & 0xff, x >>> 24); }
function text(a, s) {
  u32(a, s.length);
  for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); a.push(c & 0xff, c >>> 8); }
}
const f64Cell = new Float64Array(1);
const f64Bytes = new Uint8Array(f64Cell.buffer);
function f64(a, v) {
  f64Cell[0] = v;
  if (v !== v) { a.push(0, 0, 0, 0, 0, 0, 0xf8, 0x7f); return; }
  for (let k = 0; k < 8; k++) a.push(f64Bytes[k]);
}

function typeOut(a, n) {
  a.push(n.t);
  switch (n.t) {
    case ONEOF:
      a.push(n.prim);
      u32(a, n.values.length);
      for (let i = 0; i < n.values.length; i++) {
        const v = n.values[i];
        if (n.prim === STRING) text(a, v);
        else if (n.prim === BOOL) a.push(v ? 1 : 0);
        else f64(a, v);
      }
      break;
    case ENUM:
      u32(a, n.names.length);
      for (let i = 0; i < n.names.length; i++) { text(a, n.names[i]); f64(a, n.values[i]); }
      break;
    case OPTIONAL: a.push(n.absent); typeOut(a, n.of); break;
    case RECORD: fieldsOut(a, n.names, n.types); break;
    case TUPLE: u32(a, n.types.length); for (let i = 0; i < n.types.length; i++) typeOut(a, n.types[i]); break;
    case ARRAY: case SET: typeOut(a, n.of); break;
    case TYPED: a.push(n.kind); break;
    case MAP: typeOut(a, n.key); typeOut(a, n.value); break;
    case UNION:
      text(a, n.tag);
      u32(a, n.variants.length);
      for (let i = 0; i < n.variants.length; i++) typeOut(a, n.variants[i]);
      break;
    case TABLE: text(a, n.key); typeOut(a, n.row); break;
  }
}

// Fields (of a record, or of the store): u32 k, then k × (text name, u32 length of the type, the type).
function fieldsOut(a, names, types) {
  u32(a, names.length);
  for (let i = 0; i < names.length; i++) {
    text(a, names[i]);
    const at = a.length;
    u32(a, 0);
    typeOut(a, types[i]);
    const len = a.length - at - 4;
    a[at] = len & 0xff; a[at + 1] = (len >>> 8) & 0xff; a[at + 2] = (len >>> 16) & 0xff; a[at + 3] = len >>> 24;
  }
}

const bytesOf = (a) => new Uint8Array(a.buffer, a.byteOffset, a.byteLength);

// The columns and field blocks written so far, and their bytes.
function Columns(h) {
  this.h = h;
  this.list = [];
  this.total = 0;
}
Columns.prototype.add = function (enc, a, b) {
  const size = a.byteLength + (b === undefined ? 0 : b.byteLength);
  if (size > MAX_U32) throw new RangeError('[xtr] persist: a column is larger than 4 GiB');
  this.list.push({ block: false, size, enc, a: bytesOf(a), b: b === undefined ? null : bytesOf(b) });
  this.total += 8 + pad8(size);
};
// A field's block: its header now, its length once its columns are written (close).
Columns.prototype.open = function () {
  const m = { block: true, size: 0, at: this.total };
  this.list.push(m);
  this.total += 8;
  return m;
};
Columns.prototype.close = function (m) {
  m.size = this.total - m.at - 8;
  if (m.size > MAX_U32) throw new RangeError('[xtr] persist: a field is larger than 4 GiB');
};

function wrong(path, n) {
  return new TypeError(`[xtr] persist: ${path} must be ${expected(n)}`);
}

function bits(vals, test) {
  const n = vals.length, b = new Uint8Array((n + 7) >>> 3);
  for (let i = 0; i < n; i++) if (test(vals[i])) b[i >>> 3] |= 1 << (i & 7);
  return b;
}

// An f64 column; `zero`: -0 is written as +0 (keys, literals and enums).
function putNumbers(c, shown, vals, path, zero) {
  const m = vals.length, a = new Float64Array(m);
  let nans = null;
  for (let i = 0; i < m; i++) {
    const v = vals[i];
    if (typeof v !== 'number') throw wrong(path, shown);
    if (v !== v) (nans || (nans = [])).push(i);
    a[i] = zero && v === 0 ? 0 : v;
  }
  if (nans !== null) canonicalNaN64(a, nans);
  c.add(0, a);
}

// Every NaN as 0x7FF8000000000000, whatever its payload.
function canonicalNaN64(a, at) {
  const w = new Uint32Array(a.buffer, a.byteOffset, a.length * 2);
  for (let i = 0; i < at.length; i++) { w[2 * at[i]] = 0; w[2 * at[i] + 1] = 0x7ff80000; }
}

const WIDE = /[^\u0000-ÿ]/; // a code unit above 255 (no u flag: a lone surrogate is a unit too)

// Whether some string of `vals` has a unit above 255: a native regex over the joined strings (far faster in Hermes than
// looking at each unit), joined at most JOIN_UNITS units at a time so that no text is too long for the engine.
function wide(vals) {
  let from = 0, units = 0;
  for (let i = 0; i < vals.length; i++) {
    units += vals[i].length;
    if (units >= JOIN_UNITS) {
      if (WIDE.test(i === from ? vals[i] : vals.slice(from, i + 1).join(''))) return true;
      from = i + 1;
      units = 0;
    }
  }
  return from < vals.length && WIDE.test(vals.slice(from).join(''));
}

function putStrings(c, shown, vals, path) {
  for (let i = 0; i < vals.length; i++) if (typeof vals[i] !== 'string') throw wrong(path, shown);
  const u = c.h.units(vals);
  if (wide(vals)) c.add(2, u.ends, u.units);
  else c.add(1, u.ends, new Uint8Array(u.units));
}

// A record value: a plain object (a frozen one, or one without a prototype, too); not an array, Map, Date or instance.
function isRecord(v) {
  if (typeof v !== 'object' || v === null) return false;
  const p = getProto(v);
  return p === OBJECT || p === null;
}

// `vals`, the values of type `n` at `path`, as columns. `shown`: the type an error names (an optional's, for the values
// it holds); `key`: Map keys and Set elements, whose -0 is written as +0.
function put(c, n, vals, path, shown, key) {
  const m = vals.length;
  if (shown === undefined) shown = n;
  switch (n.t) {
    case I32: {
      const a = new Int32Array(m);
      for (let i = 0; i < m; i++) {
        const v = vals[i];
        if ((v | 0) !== v) throw wrong(path, shown);
        a[i] = v;
      }
      c.add(0, a);
      return;
    }
    case F64: putNumbers(c, shown, vals, path, key === true); return;
    case ENUM: putNumbers(c, shown, vals, path, true); return;
    case BOOL:
      for (let i = 0; i < m; i++) if (typeof vals[i] !== 'boolean') throw wrong(path, shown);
      c.add(0, bits(vals, (v) => v));
      return;
    case STRING: putStrings(c, shown, vals, path); return;
    case DATE: {
      const t = new Array(m);
      for (let i = 0; i < m; i++) {
        const v = vals[i];
        if (!(v instanceof Date)) throw wrong(path, shown);
        t[i] = v.getTime();
      }
      putNumbers(c, shown, t, path, false);
      return;
    }
    case ONEOF:
      for (let i = 0; i < m; i++) if (!n.set.has(vals[i])) throw wrong(path, shown);
      if (n.prim === STRING) putStrings(c, shown, vals, path);
      else if (n.prim === F64) putNumbers(c, shown, vals, path, true);
      else c.add(0, bits(vals, (v) => v));
      return;
    case OPTIONAL: {
      const present = [];
      for (let i = 0; i < m; i++) {
        const v = vals[i];
        if (v === undefined ? n.absent === 2 : v === null ? n.absent === 1 : false) throw wrong(path, shown);
        if (v !== undefined && v !== null) present.push(v);
      }
      c.add(0, bits(vals, (v) => v !== undefined && v !== null));
      if (n.absent === 3) c.add(0, bits(vals, (v) => v === null));
      put(c, n.of, present, path, shown, key);
      return;
    }
    case RECORD:
      for (let i = 0; i < m; i++) if (!isRecord(vals[i])) throw wrong(path, shown);
      putFields(c, n, vals, path);
      return;
    case TUPLE: {
      const k = n.types.length;
      for (let i = 0; i < m; i++) if (!Array.isArray(vals[i]) || vals[i].length !== k) throw wrong(path, shown);
      for (let j = 0; j < k; j++) {
        const col = new Array(m);
        for (let i = 0; i < m; i++) col[i] = vals[i][j];
        put(c, n.types[j], col, `${path}[${j}]`);
      }
      return;
    }
    case ARRAY: {
      const ends = new Uint32Array(m), all = [];
      for (let i = 0; i < m; i++) {
        const v = vals[i];
        if (!Array.isArray(v)) throw wrong(path, shown);
        for (let j = 0; j < v.length; j++) all.push(v[j]);
        ends[i] = all.length;
      }
      c.add(0, ends);
      put(c, n.of, all, `${path}[]`);
      return;
    }
    case TYPED: {
      const Ctor = TYPED_CTORS[n.kind], ends = new Uint32Array(m);
      let total = 0;
      for (let i = 0; i < m; i++) {
        const v = vals[i];
        if (!(v instanceof Ctor)) throw wrong(path, shown);
        total += v.length;
        if (total > MAX_U32) throw new RangeError(`[xtr] persist: ${path} has more than 2^32 - 1 elements`);
        ends[i] = total;
      }
      const out = new Ctor(total);
      let p = 0;
      for (let i = 0; i < m; i++) { out.set(vals[i], p); p += vals[i].length; }
      if (n.kind === 8) {
        const words = new Uint32Array(out.buffer);
        for (let i = 0; i < total; i++) if (out[i] !== out[i]) words[i] = 0x7fc00000;
      } else if (n.kind === 9) {
        const nans = [];
        for (let i = 0; i < total; i++) if (out[i] !== out[i]) nans.push(i);
        if (nans.length) canonicalNaN64(out, nans);
      }
      c.add(0, ends);
      c.add(0, out);
      return;
    }
    case MAP: case SET: {
      const isMap = n.t === MAP, Kind = isMap ? Map : Set;
      const ends = new Uint32Array(m), keys = [], values = [];
      for (let i = 0; i < m; i++) {
        const v = vals[i];
        if (!(v instanceof Kind)) throw wrong(path, shown);
        if (isMap) v.forEach((x, k) => { keys.push(k); values.push(x); });
        else v.forEach((k) => { keys.push(k); });
        ends[i] = keys.length;
      }
      c.add(0, ends);
      if (isMap) {
        put(c, n.key, keys, `${path}{key}`, undefined, true);
        put(c, n.value, values, `${path}{value}`);
      } else put(c, n.of, keys, `${path}{}`, undefined, true);
      return;
    }
    case UNION: {
      const idx = new Uint32Array(m), lists = n.variants.map(() => []);
      for (let i = 0; i < m; i++) {
        const v = vals[i];
        if (!isRecord(v)) throw wrong(path, shown);
        const at = n.byTag.get(v[n.tag]);
        if (at === undefined || typeof v[n.tag] !== typeof n.tags[0]) throw new TypeError(`[xtr] persist: ${path}.${n.tag} must be one of ${n.tags.map(lit).join(' | ')}`);
        idx[i] = at;
        lists[at].push(v);
      }
      c.add(0, idx);
      for (let k = 0; k < n.data.length; k++) putFields(c, n.data[k], lists[k], `${path}<${n.tag} = ${lit(n.tags[k])}>`);
      return;
    }
    case TABLE: {
      if (m !== 1) throw wrong(path, shown);
      const v = vals[0], key = n.key;
      let rows;
      if (v instanceof Map) {
        rows = [];
        v.forEach((r, k) => {
          const rk = isRecord(r) ? r[key] : undefined;
          if (rk !== k) throw new TypeError(`[xtr] persist: ${path}: the row at key ${lit(k)} has ${key} ${lit(rk)}`);
          rows.push(r);
        });
      } else if (Array.isArray(v)) {
        rows = v;
        const seen = new Set();
        for (let i = 0; i < rows.length; i++) {
          const k = isRecord(rows[i]) ? rows[i][key] : undefined;
          if (seen.has(k)) throw new TypeError(`[xtr] persist: ${path}: the key ${lit(k)} is repeated`);
          seen.add(k);
        }
      } else throw wrong(path, shown);
      c.add(0, Uint32Array.of(rows.length));
      put(c, n.row, rows, `${path}[]`);
      return;
    }
  }
}

function putFields(c, n, vals, path) {
  const m = vals.length;
  for (let j = 0; j < n.names.length; j++) {
    const name = n.names[j], t = n.types[j], block = c.open();
    if (t.t === I32) {
      // Numbers straight from the records, without a column of values first (the common table row).
      const a = new Int32Array(m);
      for (let i = 0; i < m; i++) {
        const v = vals[i][name];
        if ((v | 0) !== v) throw wrong(`${path}.${name}`, t);
        a[i] = v;
      }
      c.add(0, a);
    } else {
      const col = new Array(m);
      for (let i = 0; i < m; i++) col[i] = vals[i][name];
      put(c, t, col, `${path}.${name}`);
    }
    c.close(block);
  }
}

// Whether `v` reaches itself through arrays, plain objects, maps and sets (only on the error path of a write).
function cyclic(v, stack, budget) {
  if (v === null || typeof v !== 'object' || ArrayBuffer.isView(v) || v instanceof Date) return false;
  if (stack.indexOf(v) !== -1) return true;
  if (stack.length >= 200 || budget.left-- <= 0) return false;
  stack.push(v);
  let found = false;
  const visit = (x) => { if (!found && cyclic(x, stack, budget)) found = true; };
  if (Array.isArray(v)) v.forEach(visit);
  else if (v instanceof Map) v.forEach((x, k) => { visit(k); visit(x); });
  else if (v instanceof Set) v.forEach(visit);
  else Object.keys(v).forEach((k) => visit(v[k]));
  stack.pop();
  return found;
}

function checkEndian() {
  if (!LITTLE) throw new Error('[xtr] persist: store files need a little-endian machine');
}

/**
 * The file of a store: `shape`, its fields' types (Shape by field name); `state`, their values (a table as an array of
 * its rows in order, or the twin's Map from key to row). Throws a TypeError naming the field for a value that does not
 * match its type, a cycle, or a type that cannot be saved.
 */
function encode(shape, state, helpers) {
  checkEndian();
  const h = helpers || defaultHelpers;
  const s = appShape(shape);
  const schema = [];
  fieldsOut(schema, s.names, s.nodes);
  while (schema.length % 8) schema.push(0);

  const c = new Columns(h);
  for (let i = 0; i < s.names.length; i++) {
    const name = s.names[i], v = state[name], block = c.open();
    try {
      put(c, s.nodes[i], [v], name);
    } catch (e) {
      if (e instanceof TypeError && cyclic(v, [], { left: 100000 })) throw new TypeError(`[xtr] persist: ${name} contains a cycle`);
      throw e;
    }
    c.close(block);
  }

  const total = HEADER + schema.length + c.total;
  if (total > MAX_U32) throw new RangeError('[xtr] persist: the store file would be larger than 4 GiB');
  const buf = new ArrayBuffer(total), out = new Uint8Array(buf), dv = new DataView(buf);
  out.set([0x58, 0x54, 0x52, 0x53], 0); // "XTRS"
  dv.setUint16(8, VERSION, true);
  dv.setUint16(10, HEADER, true);
  dv.setUint32(20, total, true);
  out.set(schema, HEADER);
  let p = HEADER + schema.length;
  const list = c.list;
  for (let k = 0; k < list.length; k++) {
    const col = list[k];
    dv.setUint32(p, col.size, true); // a block's flags, and a column's reserved bytes, stay 0
    if (col.block) { p += 8; continue; }
    out[p + 4] = col.enc;
    out.set(col.a, p + 8);
    if (col.b !== null) out.set(col.b, p + 8 + col.a.length);
    p += 8 + pad8(col.size);
  }
  dv.setUint32(4, h.crc32c(buf, 8, total), true);
  return buf;
}

// ---- Reading ----

// A problem with the file: { cause, detail }. Anything else thrown while reading is a bug, and is not caught.
function Problem(cause, detail) {
  this.cause = cause;
  this.detail = detail;
}
const damaged = (detail) => new Problem('damaged', detail);
const newer = (detail) => new Problem('newer', detail);
const incompatible = (detail) => new Problem('incompatible', detail);

// The schema: a cursor over the file's bytes.
function Bytes(buf, from, to) {
  this.u8 = new Uint8Array(buf);
  this.dv = new DataView(buf);
  this.pos = from;
  this.end = to;
}
Bytes.prototype.need = function (k) {
  if (this.end - this.pos < k) throw damaged('the schema is cut short');
};
Bytes.prototype.byte = function () { this.need(1); return this.u8[this.pos++]; };
Bytes.prototype.u32 = function () { this.need(4); const x = this.dv.getUint32(this.pos, true); this.pos += 4; return x; };
Bytes.prototype.f64 = function () { this.need(8); const x = this.dv.getFloat64(this.pos, true); this.pos += 8; return x; };
Bytes.prototype.count = function (least) {
  // A count of things that take at least `least` bytes each: never more than the bytes left justify.
  const k = this.u32();
  if (k > (this.end - this.pos) / least) throw damaged('a count in the schema is larger than the bytes left');
  return k;
};
Bytes.prototype.text = function () {
  const k = this.count(2), codes = new Array(k);
  for (let i = 0; i < k; i++) codes[i] = this.dv.getUint16(this.pos + 2 * i, true);
  this.pos += 2 * k;
  let s = '';
  for (let i = 0; i < k; i += 8192) s += String.fromCharCode.apply(null, codes.slice(i, i + 8192));
  return s;
};

// A type of the schema at level `depth`. Each check is made as soon as the bytes it needs are read, except the checks
// that compare a type's parts, made once its last inner type is parsed (docs/store-format.md, "Reading a type").
// Throws a Problem: newer for a tag, primitive or kind this version does not know.
function typeIn(b, depth, top) {
  if (depth > MAX_DEPTH) throw damaged(`the schema is nested more than ${MAX_DEPTH} levels deep`);
  const t = b.byte(), d = depth + 1;
  let n;
  switch (t) {
    case I32: case F64: case BOOL: case STRING: case DATE: return PRIM_OF[t];
    case ONEOF: {
      const prim = b.byte();
      if (prim !== STRING && prim !== F64 && prim !== BOOL) throw newer(`a literal type of kind ${prim}`);
      const k = b.count(1), values = [];
      for (let i = 0; i < k; i++) {
        if (prim === STRING) values.push(b.text());
        else if (prim === F64) values.push(b.f64());
        else {
          const x = b.byte();
          if (x > 1) throw damaged('a boolean literal is not 0 or 1');
          values.push(x === 1);
        }
      }
      n = oneOfNode(prim, values);
      break;
    }
    case ENUM: {
      const k = b.count(12), names = [], values = [];
      for (let i = 0; i < k; i++) { names.push(b.text()); values.push(b.f64()); }
      n = enumNode(names, values);
      break;
    }
    case OPTIONAL: {
      const absent = b.byte();
      if (absent < 1 || absent > 3) throw damaged('an optional type is not valid');
      const of = typeIn(b, d, false);
      if (of.t === OPTIONAL) throw damaged('an optional type is inside another');
      n = { t: OPTIONAL, absent, of };
      break;
    }
    case RECORD: return recordIn(b, depth);
    case TUPLE: {
      const k = b.count(1);
      if (k === 0) throw damaged('a tuple has no elements');
      const types = [];
      for (let i = 0; i < k; i++) types.push(typeIn(b, d, false));
      n = { t: TUPLE, types };
      break;
    }
    case ARRAY: n = { t: ARRAY, of: typeIn(b, d, false) }; break;
    case TYPED: {
      const kind = b.byte();
      if (kind < 1 || kind > 9) throw newer(`a typed array of kind ${kind}`);
      n = { t: TYPED, kind };
      break;
    }
    case MAP: n = { t: MAP, key: typeIn(b, d, false), value: typeIn(b, d, false) }; if (!isKey(n.key)) throw damaged('a Map key type is not valid'); break;
    case SET: n = { t: SET, of: typeIn(b, d, false) }; if (!isKey(n.of)) throw damaged('a Set element type is not valid'); break;
    case UNION: {
      const tag = b.text(), k = b.count(1), variants = [];
      if (k === 0) throw damaged('schema: a union needs a variant');
      for (let i = 0; i < k; i++) {
        if (b.byte() !== RECORD) throw damaged('a union variant is not a record');
        variants.push(recordIn(b, d));
      }
      for (let i = 0; i < k; i++) unknownField(variants[i], tag);
      n = unionNode(tag, variants);
      break;
    }
    case TABLE: {
      if (!top) throw damaged('a table is not a field of the store');
      const key = b.text();
      if (b.byte() !== RECORD) throw damaged('a table row is not a record');
      const row = recordIn(b, d);
      unknownField(row, key);
      n = tableNode(key, row);
      break;
    }
    default: throw newer(`a type with the tag ${t}`);
  }
  if (n.error !== undefined) throw damaged(`schema: ${n.error}`);
  return n;
}

// A union's tag field or a table's key field whose type this version does not know makes the whole type unknown.
function unknownField(record, name) {
  const at = record.index.get(name);
  if (at !== undefined && record.types[at].t === UNKNOWN) throw newer(record.types[at].detail);
}

// A record's body (its tag byte already read) at level `depth`: its fields are one level deeper.
function recordIn(b, depth) {
  if (depth > MAX_DEPTH) throw damaged(`the schema is nested more than ${MAX_DEPTH} levels deep`);
  return fieldsIn(b, depth, false);
}

// The fields of a record at level `depth`, or of the store (`top`, depth 0): each a name, the length of its type and
// its type. A field whose type has something this version does not know gets the type { t: UNKNOWN, detail }: the
// file is newer only if the app reads that field.
function fieldsIn(b, depth, top) {
  const k = b.count(9);
  if (k === 0 && !top) throw damaged('a record has no fields');
  const names = [], types = [];
  for (let i = 0; i < k; i++) {
    const name = b.text(), len = b.count(1);
    if (len === 0) throw damaged(`schema: the type of '${name}' is empty`);
    const end = b.pos + len, outer = b.end;
    b.end = end;
    let t;
    try {
      t = typeIn(b, depth + 1, top);
    } catch (e) {
      if (!(e instanceof Problem) || e.cause !== 'newer') throw e;
      t = { t: UNKNOWN, detail: e.detail };
      b.pos = end;
    }
    if (b.pos !== end) throw damaged(`schema: the type of '${name}' does not fill its length`);
    b.end = outer;
    names.push(name);
    types.push(t);
  }
  const n = recordNode(names, types);
  if (n.error !== undefined) throw damaged(`schema: ${n.error}`);
  return n;
}

/** The header, the checksum, the schema and the store fields' blocks. Throws a Problem. */
function open(buf, h) {
  const size = buf.byteLength, u8 = new Uint8Array(buf);
  // Only the magic and the version (offset 8) are the same in every version: a later version may change everything
  // else, the checksum included, and this one still reads it as newer.
  if (size < 10 || u8[0] !== 0x58 || u8[1] !== 0x54 || u8[2] !== 0x52 || u8[3] !== 0x53) throw damaged('not a store file');
  const dv = new DataView(buf);
  const version = dv.getUint16(8, true);
  if (version > VERSION) throw newer(`format version ${version}; this app reads version ${VERSION}`);
  if (h.crc32c(buf, 8, size) !== dv.getUint32(4, true)) throw damaged('the checksum does not match');
  if (version === 0) throw damaged('format version 0');
  if (size < HEADER) throw damaged('the header is cut short');
  const required = dv.getUint32(12, true);
  if ((required & ~KNOWN_REQUIRED) !== 0) throw newer(`required flags 0x${required.toString(16)} that this app does not know`);
  if (dv.getUint32(20, true) !== size) throw damaged(`the header says ${dv.getUint32(20, true)} bytes; the file has ${size}`);
  const header = dv.getUint16(10, true);
  if (header < HEADER || header % 8 !== 0 || header > size) throw damaged('the header size is not valid');
  const b = new Bytes(buf, header, size);
  const store = fieldsIn(b, 0, true), names = store.names, k = names.length;
  zeros(u8, b.pos, pad8(b.pos), size, 'the schema');
  let p = pad8(b.pos);
  const starts = [], ends = [], flags = [];
  for (let i = 0; i < k; i++) {
    if (size - p < 8) throw damaged(`${names[i]}: the field is cut short`);
    const len = dv.getUint32(p, true);
    if (len % 8 !== 0 || len > size - p - 8) throw damaged(`${names[i]}: the field's length is not valid`);
    flags.push(dv.getUint32(p + 4, true));
    starts.push(p + 8);
    ends.push(p + 8 + len);
    p += 8 + len;
  }
  if (p !== size) throw damaged('bytes after the last field');
  return { buf, u8, dv, h, names, types: store.types, index: store.index, starts, ends, flags };
}

function zeros(u8, from, to, end, what) {
  if (to > end) throw damaged(`${what} is cut short`);
  for (let i = from; i < to; i++) if (u8[i] !== 0) throw damaged(`${what}: padding bytes are not zero`);
}

// The columns of one field block: a cursor; `ok`, values for the app (tables as Maps of frozen rows) or the old data.
function Reader(f, from, to, ok) {
  this.buf = f.buf;
  this.u8 = f.u8;
  this.dv = f.dv;
  this.h = f.h;
  this.pos = from;
  this.end = to; // the end of the innermost field block
  this.ok = ok;
  this.off = 0; // the last column's payload: where it starts, its size and encoding
  this.size = 0;
  this.enc = 0;
}
// The next column's header and padding; `text`: a text column (encoding 1 or 2), otherwise encoding 0.
Reader.prototype.column = function (path, text) {
  const p = this.pos, u8 = this.u8;
  if (this.end - p < 8) throw damaged(`${path}: a column is missing`);
  const size = this.dv.getUint32(p, true);
  if (u8[p + 5] | u8[p + 6] | u8[p + 7]) throw damaged(`${path}: reserved bytes are not zero`);
  if (size > this.end - p - 8) throw damaged(`${path}: a column is longer than its field`);
  this.off = p + 8;
  this.size = size;
  this.enc = u8[p + 4];
  this.pos = pad8(p + 8 + size);
  zeros(u8, p + 8 + size, this.pos, this.end, path);
  if (text ? this.enc !== 1 && this.enc !== 2 : this.enc !== 0) throw newer(`${path}: a column of encoding ${this.enc}`);
};
// A column of `m` values of `width` bytes each.
Reader.prototype.fixed = function (m, width, path) {
  this.column(path, false);
  if (this.size !== m * width) throw damaged(`${path}: a column has the wrong size for ${m} values`);
  return this.off;
};

// A bitmap of `m` bits (bit i in byte i >> 3, value 1 << (i & 7)); its unused bits are zero.
function bitmap(r, m, path) {
  r.column(path, false);
  const len = Math.ceil(m / 8);
  if (r.size !== len) throw damaged(`${path}: a column has the wrong size for ${m} values`);
  if (m % 8 !== 0 && r.u8[r.off + len - 1] >>> (m % 8) !== 0) throw damaged(`${path}: unused bits are not zero`);
  return r.off;
}

// An optional's presence (and null) bitmaps: the number of present values, and where the bitmaps are.
function presence(r, f, m, path) {
  const at = bitmap(r, m, path);
  const nulls = f.absent === 3 ? bitmap(r, m, path) : -1;
  const u8 = r.u8;
  let k = 0;
  for (let i = 0; i < Math.ceil(m / 8); i++) {
    let x = u8[at + i];
    if (nulls >= 0 && (x & u8[nulls + i]) !== 0) throw damaged(`${path}: a value is both present and null`);
    for (; x !== 0; x &= x - 1) k++;
  }
  return { k, at, nulls };
}

function ends(r, m, path) {
  const off = r.fixed(m, 4, path), e = new Uint32Array(r.buf, off, m);
  let last = 0;
  for (let i = 0; i < m; i++) {
    if (e[i] < last) throw damaged(`${path}: the lengths go back`);
    last = e[i];
  }
  return e;
}

// A text column of `m` strings: its ends checked; the units' view.
function textColumn(r, m, path) {
  r.column(path, true);
  const w = r.enc;
  if (r.size < 4 * m || (r.size - 4 * m) % w !== 0) throw damaged(`${path}: a text column has the wrong size for ${m} values`);
  const off = r.off, units = (r.size - 4 * m) / w;
  const e = new Uint32Array(r.buf, off, m);
  let last = 0;
  for (let i = 0; i < m; i++) {
    if (e[i] < last) throw damaged(`${path}: the text lengths go back`);
    last = e[i];
  }
  if (last !== units) throw damaged(`${path}: the text lengths do not match the column`);
  return { e, u: w === 1 ? new Uint8Array(r.buf, off + 4 * m, units) : new Uint16Array(r.buf, off + 4 * m, units) };
}

// The variant numbers of `m` union values, and how many of each.
function variants(r, f, m, path) {
  const k = f.variants.length, idx = new Uint32Array(r.buf, r.fixed(m, 4, path), m), counts = new Array(k).fill(0);
  for (let i = 0; i < m; i++) {
    if (idx[i] >= k) throw damaged(`${path}: a variant number is out of range`);
    counts[idx[i]]++;
  }
  return { idx, counts };
}

const total = (e, m) => (m === 0 ? 0 : e[m - 1]);

// The block of a record field at the reader's position: checks its header's length, and gives where the block ends.
function fieldBlock(r, path) {
  const p = r.pos;
  if (r.end - p < 8) throw damaged(`${path}: the field is cut short`);
  const len = r.dv.getUint32(p, true);
  if (len % 8 !== 0 || len > r.end - p - 8) throw damaged(`${path}: the field's length is not valid`);
  return p + 8 + len;
}

// Skips the blocks of a record's fields.
function skipFields(r, f, path) {
  for (let j = 0; j < f.names.length; j++) r.pos = fieldBlock(r, `${path}.${f.names[j]}`);
}

// The app's value for each value of the file's numeric enum `f` read as the app's enum `a`: matched by member name.
function enumPlan(f, a, path) {
  const plan = new Map();
  f.byValue.forEach((names, v) => {
    let to, problem = null;
    for (let i = 0; i < names.length; i++) {
      const x = a.byName.get(names[i]);
      if (x === undefined) continue;
      if (to !== undefined && !Object.is(to, x) && !(to !== to && x !== x)) problem = `${path}: the members ${names.join(' and ')} had one value in the file and have different values in the app`;
      to = x;
    }
    if (to === undefined) problem = `${path}: ${names.join(' = ')} is in the file and not in the app`;
    plan.set(v, problem === null ? { to } : { problem });
  });
  return plan;
}

// `m` values of the file's `oneOf` or enum `f`, as the app's `oneOf` or enum `a` (literals, enums and their mixes).
// Every value is checked against the file's type (damaged) before any is converted (incompatible).
function readChoices(r, f, a, m, path) {
  const vals = f.prim === STRING ? strings(r, m, path) : f.prim === BOOL ? read(r, PRIM_OF[BOOL], PRIM_OF[BOOL], m, path) : null;
  const raw = vals === null ? new Float64Array(r.buf, r.fixed(m, 8, path), m) : null;
  if (f.t === ONEOF) {
    for (let i = 0; i < m; i++) {
      const v = vals === null ? plus0(raw[i]) : vals[i];
      if (!f.set.has(v)) throw damaged(`${path}: ${lit(v)} is not one of the file's values`);
    }
  }
  if (vals !== null) {
    for (let i = 0; i < m; i++) if (!a.set.has(vals[i])) throw incompatible(`${path}: ${lit(vals[i])} is in the file and not in the app`);
    return vals;
  }
  const out = new Array(m);
  const plan = f.t === ENUM && a.t === ENUM && f !== a ? enumPlan(f, a, path) : null;
  for (let i = 0; i < m; i++) {
    const v = plus0(raw[i]);
    if (plan !== null) {
      const p = plan.get(v);
      if (p === undefined) {
        // A number that was not a member: kept, unless the app now has a member with that value.
        const now = a.byValue.get(v);
        if (now !== undefined) throw incompatible(`${path}: ${lit(v)} was not a member in the file and is ${now.join(' = ')} in the app`);
        out[i] = v;
      } else if (p.problem !== undefined) throw incompatible(p.problem);
      else out[i] = p.to;
    } else {
      if (a.t === ONEOF && !a.set.has(v)) throw incompatible(`${path}: ${lit(v)} is in the file and not in the app`);
      out[i] = v;
    }
  }
  return out;
}

// `m` values of the file's type `f`, as the app's type `a` (the same node when reading the old data); an array, or a
// typed array view for i32 and f64 columns. The types were checked before (compat); this checks the values.
function read(r, f, a, m, path) {
  if (a.t === OPTIONAL && f.t !== OPTIONAL) return read(r, f, a.of, m, path); // T as an optional: all present
  switch (f.t) {
    case I32: return new Int32Array(r.buf, r.fixed(m, 4, path), m);
    case F64: return new Float64Array(r.buf, r.fixed(m, 8, path), m);
    case BOOL: {
      const off = bitmap(r, m, path), u8 = r.u8, out = new Array(m);
      for (let i = 0; i < m; i++) out[i] = (u8[off + (i >>> 3)] & (1 << (i & 7))) !== 0;
      return out;
    }
    case STRING: return strings(r, m, path);
    case DATE: {
      const t = new Float64Array(r.buf, r.fixed(m, 8, path), m), out = new Array(m);
      for (let i = 0; i < m; i++) {
        const x = t[i];
        if (x === x && (Math.floor(x) !== x || x < -8.64e15 || x > 8.64e15 || Object.is(x, -0))) throw damaged(`${path}: ${x} is not a time value`);
        out[i] = new Date(x);
      }
      return out;
    }
    case ONEOF: case ENUM: return readChoices(r, f, a, m, path);
    case OPTIONAL: {
      const p = presence(r, f, m, path), u8 = r.u8;
      const inner = read(r, f.of, a.of, p.k, path), out = new Array(m), none = f.absent === 2 ? null : undefined;
      let j = 0;
      for (let i = 0; i < m; i++) {
        if (u8[p.at + (i >>> 3)] & (1 << (i & 7))) out[i] = inner[j++];
        else out[i] = p.nulls >= 0 && u8[p.nulls + (i >>> 3)] & (1 << (i & 7)) ? null : none;
      }
      return out;
    }
    case RECORD: return readRecord(r, f, a, m, path, null, undefined, false);
    case TUPLE: {
      const k = f.types.length, cols = [];
      for (let j = 0; j < k; j++) cols.push(read(r, f.types[j], a.types[j], m, `${path}[${j}]`));
      const out = new Array(m);
      for (let i = 0; i < m; i++) {
        const t = new Array(k);
        for (let j = 0; j < k; j++) t[j] = cols[j][i];
        out[i] = t;
      }
      return out;
    }
    case ARRAY: {
      const e = ends(r, m, path);
      const inner = read(r, f.of, a.of, total(e, m), `${path}[]`), out = new Array(m);
      let from = 0;
      for (let i = 0; i < m; i++) {
        const to = e[i], x = new Array(to - from);
        for (let j = from; j < to; j++) x[j - from] = inner[j];
        out[i] = x;
        from = to;
      }
      return out;
    }
    case TYPED: {
      const e = ends(r, m, path), w = TYPED_WIDTH[f.kind], Ctor = TYPED_CTORS[f.kind];
      const off = r.fixed(total(e, m), w, path), out = new Array(m);
      let from = 0;
      for (let i = 0; i < m; i++) {
        out[i] = new Ctor(r.buf.slice(off + from * w, off + e[i] * w));
        from = e[i];
      }
      return out;
    }
    case MAP: case SET: {
      const isMap = f.t === MAP, e = ends(r, m, path), n = total(e, m);
      const kf = isMap ? f.key : f.of, ka = isMap ? a.key : a.of, where = isMap ? `${path}{key}` : `${path}{}`;
      // Enum keys read by member name can merge: two keys of the file that become one key of the app. Then the keys
      // are also read with the file's type, to tell a key repeated in the file (damaged) from keys merged (incompatible).
      let own = null;
      if (kf.t === ENUM && ka.t === ENUM && kf !== ka) {
        const start = r.pos;
        own = read(r, kf, kf, n, where);
        r.pos = start;
      }
      const keys = read(r, kf, ka, n, where);
      const values = isMap ? read(r, f.value, a.value, n, `${path}{value}`) : null;
      const out = new Array(m);
      // Keys repeated in the file, in every Map or Set of the column, before keys that merge in the app.
      if (own !== null) {
        for (let i = 0, from = 0; i < m; i++) {
          const seen = new Set();
          for (let j = from; j < e[i]; j++) seen.add(own[j]);
          if (seen.size !== e[i] - from) throw damaged(`${path}: a key is repeated`);
          from = e[i];
        }
      }
      let from = 0;
      for (let i = 0; i < m; i++) {
        const to = e[i];
        // Map.prototype.set and Set.prototype.add store -0 as +0 in every engine (new Set(array) does not in Hermes).
        const x = isMap ? new Map() : new Set();
        if (isMap) for (let j = from; j < to; j++) x.set(keys[j], values[j]);
        else for (let j = from; j < to; j++) x.add(keys[j]);
        if (x.size !== to - from) {
          if (own !== null) throw incompatible(`${path}: two keys of the file are one key in the app`);
          throw damaged(`${path}: a key is repeated`);
        }
        out[i] = x;
        from = to;
      }
      return out;
    }
    case UNION: {
      const v = variants(r, f, m, path), k = f.variants.length, lists = [];
      for (let w = 0; w < k; w++) {
        const where = `${path}<${f.tag} = ${lit(f.tags[w])}>`;
        const av = variantOf(f, a, w);
        if (av === undefined) {
          if (v.counts[w] > 0) throw incompatible(`${path}: the variant ${f.tag} = ${lit(f.names !== null ? f.names[w] : f.tags[w])} is in the file and not in the app`);
          skipFields(r, f.data[w], where);
          lists.push(null);
        } else lists.push(readRecord(r, f.data[w], a.variants[av], v.counts[w], where, f.tag, a.tags[av], false));
      }
      const out = new Array(m), at = new Array(k).fill(0);
      for (let i = 0; i < m; i++) out[i] = lists[v.idx[i]][at[v.idx[i]]++];
      return out;
    }
    case TABLE: {
      const e = ends(r, m, path);
      if (m !== 1) throw damaged(`${path}: a table is not a field of the store`);
      const rows = readRecord(r, f.row, a.row, e[0], `${path}[]`, null, undefined, r.ok), key = a.key;
      const byKey = new Map();
      for (let i = 0; i < rows.length; i++) {
        const k = rows[i][key];
        if (byKey.has(k)) throw damaged(`${path}: the key ${lit(k)} is repeated`);
        byKey.set(k, rows[i]);
      }
      return [r.ok ? byKey : rows];
    }
  }
  throw damaged(`${path}: unknown type`);
}

// `m` records: the file's fields `f`, each in its block, read or skipped (the app has no such field, or reading the old
// data and the type is unknown), as the app's record `a`, in the app's field order; `tag`/`tagValue`, the constant tag
// field of a union variant.
function readRecord(r, f, a, m, path, tag, tagValue, freeze) {
  const cols = new Array(a.names.length);
  for (let j = 0; j < f.names.length; j++) {
    const name = f.names[j], at = a.index.get(name), where = `${path}.${name}`, t = f.types[j];
    const p = r.pos, end = fieldBlock(r, where);
    if (at === undefined || t.t === UNKNOWN) {
      // Every type gives each value at least a bit of its first column: a block of m values has at least ⌈m / 8⌉ bytes.
      // Checked here, so that m records are not built from a few bytes when no field of theirs is read.
      if (end - p - 8 < Math.ceil(m / 8)) throw damaged(`${where}: the field is too short for ${m} values`);
      r.pos = end;
      continue;
    }
    const flags = r.dv.getUint32(p + 4, true), outer = r.end;
    if (flags !== 0) throw newer(`${where}: field flags 0x${flags.toString(16)} that this app does not know`);
    r.pos = p + 8;
    r.end = end;
    cols[at] = read(r, t, a.types[at], m, where);
    if (r.pos !== end) throw damaged(`${where}: bytes after its columns`);
    r.end = outer;
  }
  const names = a.names, keep = [], out = new Array(m);
  for (let j = 0; j < names.length; j++) if (a.types[j].t !== UNKNOWN) keep.push(j);
  const k = keep.length;
  for (let i = 0; i < m; i++) {
    const o = {};
    for (let q = 0; q < k; q++) {
      const j = keep[q];
      const name = names[j], v = name === tag ? tagValue : cols[j] === undefined ? undefined : cols[j][i];
      if (name === '__proto__') Object.defineProperty(o, name, { value: v, writable: true, enumerable: true, configurable: true });
      else o[name] = v;
    }
    out[i] = freeze ? Object.freeze(o) : o;
  }
  return out;
}

function strings(r, m, path) {
  const t = textColumn(r, m, path);
  return r.h.strings(t.e, t.u);
}

// Why the file's type `f` cannot be read as the app's type `a` (a Problem: newer for a type this version does not know,
// otherwise incompatible), or null. Only the types, depth first in the order of docs/store-format.md: the values are
// checked as they are read (a literal, enum member or union variant that the app no longer has).
function compat(f, a, path) {
  if (f.t === UNKNOWN) return newer(`${path}: ${f.detail}`);
  if (f.t === OPTIONAL || a.t === OPTIONAL) {
    // Optional forms by their absent values (1 undefined, 2 null): the app's must include the file's.
    const fm = f.t === OPTIONAL ? f.absent : 0, am = a.t === OPTIONAL ? a.absent : 0;
    if ((fm & ~am) !== 0) return mismatch(f, a, path);
    return compat(f.t === OPTIONAL ? f.of : f, a.t === OPTIONAL ? a.of : a, path);
  }
  if (f.t !== a.t) {
    if (f.t === I32 && a.t === F64) return null;
    if ((f.t === ENUM || f.t === ONEOF) && (a.t === ENUM || a.t === ONEOF) && f.prim === F64 && a.prim === F64) return null;
    return mismatch(f, a, path);
  }
  switch (f.t) {
    case ONEOF: return f.prim === a.prim ? null : mismatch(f, a, path);
    case RECORD: return compatRecord(f, a, path, null);
    case TUPLE: {
      if (f.types.length !== a.types.length) return mismatch(f, a, path);
      for (let i = 0; i < f.types.length; i++) {
        const why = compat(f.types[i], a.types[i], `${path}[${i}]`);
        if (why !== null) return why;
      }
      return null;
    }
    case ARRAY: return compat(f.of, a.of, `${path}[]`);
    case TYPED: return f.kind === a.kind ? null : mismatch(f, a, path);
    case MAP: return compat(f.key, a.key, `${path}{key}`) || compat(f.value, a.value, `${path}{value}`);
    case SET: return compat(f.of, a.of, `${path}{}`);
    case UNION: {
      if (f.tag !== a.tag || f.prim !== a.prim) return mismatch(f, a, path);
      for (let v = 0; v < f.tags.length; v++) {
        const av = variantOf(f, a, v);
        if (av === undefined) continue; // checked by value
        const why = compatRecord(f.data[v], a.variants[av], `${path}<${f.tag} = ${lit(f.tags[v])}>`, f.tag);
        if (why !== null) return why;
      }
      return null;
    }
    case TABLE:
      if (f.key !== a.key) return incompatible(`${path}: a table keyed by '${f.key}' in the file, by '${a.key}' in the app`);
      return compatRecord(f.row, a.row, `${path}[]`, null);
  }
  return null;
}

function compatRecord(f, a, path, tag) {
  for (let j = 0; j < a.names.length; j++) {
    const name = a.names[j];
    if (name === tag) continue;
    const at = f.index.get(name);
    if (at === undefined) {
      const t = a.types[j];
      if (t.t !== OPTIONAL || (t.absent & 1) === 0) return incompatible(`${path}.${name}: a new required field`);
      continue;
    }
    const why = compat(f.types[at], a.types[j], `${path}.${name}`);
    if (why !== null) return why;
  }
  return null;
}

function mismatch(f, a, path) {
  return incompatible(`${path}: ${describe(f)} in the file, ${describe(a)} in the app`);
}

function assign(o, name, v) {
  if (name === '__proto__') Object.defineProperty(o, name, { value: v, writable: true, enumerable: true, configurable: true });
  else o[name] = v;
}

// A field's values, as the app's type `a` (or its own type for the old data, a === undefined).
function readField(f, i, a) {
  if (f.flags[i] !== 0) throw newer(`${f.names[i]}: field flags 0x${f.flags[i].toString(16)} that this app does not know`);
  const n = f.types[i], r = new Reader(f, f.starts[i], f.ends[i], a !== undefined);
  const v = read(r, n, a === undefined ? n : a, 1, f.names[i])[0];
  if (r.pos !== r.end) throw damaged(`${f.names[i]}: bytes after its columns`);
  return v;
}

// Every field of the file, with the file's types: tables as arrays of rows. A field whose type this version does not
// know is left out.
function readOld(f) {
  const old = {};
  for (let i = 0; i < f.names.length; i++) {
    if (f.types[i].t === UNKNOWN) continue;
    assign(old, f.names[i], readField(f, i, undefined));
  }
  return old;
}

/**
 * The state in `file` as the app's `shape`: `{ ok }` with the fields that the file has (a table as a Map from key to
 * frozen row, in order), or why not: `damaged` (no old data), `newer` (made by a later version; no old data) or
 * `incompatible`, with `old`, the file's data with the file's types. Throws only for a shape that is not valid.
 */
function decode(shape, file, helpers) {
  checkEndian();
  const h = helpers || defaultHelpers;
  const app = appShape(shape);
  let buf = file;
  if (ArrayBuffer.isView(file)) buf = file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength);
  let f;
  try {
    f = open(buf, h);
    // The compatibility of the types, in the app's field order.
    for (let i = 0; i < app.names.length; i++) {
      const at = f.index.get(app.names[i]);
      if (at === undefined) continue;
      const why = compat(f.types[at], app.nodes[i], app.names[i]);
      if (why !== null) throw why;
    }
    const values = new Map();
    for (let i = 0; i < f.names.length; i++) {
      const at = app.index.get(f.names[i]);
      if (at !== undefined) values.set(f.names[i], readField(f, i, app.nodes[at]));
    }
    const ok = {};
    for (let i = 0; i < app.names.length; i++) if (values.has(app.names[i])) assign(ok, app.names[i], values.get(app.names[i]));
    return { ok };
  } catch (e) {
    if (!(e instanceof Problem)) throw e;
    if (e.cause !== 'incompatible') return { cause: e.cause, detail: e.detail };
    try {
      return { cause: 'incompatible', detail: e.detail, old: readOld(f) };
    } catch (e2) {
      if (!(e2 instanceof Problem)) throw e2;
      return { cause: e2.cause, detail: e2.detail };
    }
  }
}

module.exports = { encode, decode };
