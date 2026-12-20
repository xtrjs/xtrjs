// The store file format (docs/store-format.md) and its JavaScript twin (store/format.cjs, store/bytes.cjs): every
// type round-trips, every row of the table of compatible changes, damaged and truncated files, newer files, the
// reference files in tests/fixtures/store-format/, and the same results in both Hermes versions.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { hermes, inHermes } from './hermes.ts';
import bytes from '../packages/xtrjs/store/bytes.cjs';

const { crc32c, units, strings } = bytes as {
  crc32c(b: ArrayBuffer, from: number, to: number): number;
  units(s: string[]): { ends: Uint32Array; units: Uint16Array };
  strings(ends: Uint32Array, units: Uint16Array | Uint8Array): string[];
};

const STORE = fileURLToPath(new URL('../packages/xtrjs/store/', import.meta.url));
const VERSIONS = ['260318099.0.5', '260318099.0.9'];

/** CommonJS files of store/ as one script for Hermes: `mods['format.cjs']`, whose require('./bytes.cjs') works. */
function hermesModules(files = ['bytes.cjs', 'format.cjs']): string {
  const mod = (f: string) => `${JSON.stringify(f)}: function (module, exports, require) {\n${readFileSync(STORE + f, 'utf8')}\n}`;
  return `var mods = (function () {
  var defs = { ${files.map(mod).join(',\n')} };
  var done = {};
  function req(name) {
    var k = name.replace('./', '');
    if (done[k]) return done[k].exports;
    var m = { exports: {} };
    done[k] = m;
    defs[k](m, m.exports, req);
    return m.exports;
  }
  var out = {};
  for (var k in defs) out[k] = req(k);
  return out;
})();\n`;
}

const ascii = (s: string) => new Uint8Array(Array.from(s, (c) => c.charCodeAt(0))).buffer;

// ---- bytes.cjs ----

test('crc32c: the known vector, a range, and the empty range', () => {
  assert.equal(crc32c(ascii('123456789'), 0, 9), 0xe3069283);
  assert.equal(crc32c(ascii('xx123456789yy'), 2, 11), 0xe3069283);
  assert.equal(crc32c(ascii('abc'), 1, 1), 0);
  // Longer than the 8-byte steps, every length from 0 to 40 against the bit-by-bit definition.
  const b = new Uint8Array(40).map((_, i) => (i * 37 + 11) & 0xff);
  const slow = (from: number, to: number) => {
    let c = ~0 >>> 0;
    for (let i = from; i < to; i++) {
      c ^= b[i];
      for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0x82f63b78 : c >>> 1;
    }
    return ~c >>> 0;
  };
  for (let from = 0; from < 9; from++) for (let to = from; to <= 40; to++) assert.equal(crc32c(b.buffer, from, to), slow(from, to), `${from}..${to}`);
});

test('crc32c: a range outside the buffer throws a RangeError', () => {
  assert.throws(() => crc32c(new ArrayBuffer(4), 0, 5), RangeError);
  assert.throws(() => crc32c(new ArrayBuffer(4), 3, 2), RangeError);
  assert.throws(() => crc32c(new ArrayBuffer(4), -1, 2), RangeError);
});

const SAMPLES = ['', 'a', 'héllo', '€ 😀', '\uD800', 'a\uDFFFb\uDBFF', '\u0000ÿ', 'x'.repeat(20000), 'end'];

test('units and strings: code units as they are, lone surrogates and NUL included', () => {
  const u = units(SAMPLES);
  assert.ok(u.ends instanceof Uint32Array && u.units instanceof Uint16Array);
  let total = 0;
  SAMPLES.forEach((s, i) => {
    total += s.length;
    assert.equal(u.ends[i], total);
  });
  assert.equal(u.units.length, total);
  assert.deepEqual(strings(u.ends, u.units), SAMPLES);
  // Latin-1: the same units as bytes.
  const latin = ['', 'abc', '\u0000ÿ', 'é'];
  const l = units(latin);
  assert.deepEqual(strings(l.ends, Uint8Array.from(l.units)), latin);
  assert.deepEqual(strings(new Uint32Array(0), new Uint16Array(0)), []);
});

test('strings: ends that go back or past the units throw a RangeError', () => {
  assert.throws(() => strings(Uint32Array.of(2, 1), new Uint16Array(2)), RangeError);
  assert.throws(() => strings(Uint32Array.of(3), new Uint16Array(2)), RangeError);
});

test('bytes helpers give the same in both Hermes versions', () => {
  const script = `${hermesModules(['bytes.cjs'])}
var b = mods['bytes.cjs'];
var s = ${JSON.stringify(SAMPLES)};
var u = b.units(s);
var a = new Uint8Array(9); for (var i = 0; i < 9; i++) a[i] = '123456789'.charCodeAt(i);
var back = b.strings(u.ends, u.units);
var same = back.length === s.length && back.every(function (x, i) { return x === s[i]; });
print(JSON.stringify([b.crc32c(a.buffer, 0, 9), Array.from(u.ends), u.units.length, same]));`;
  for (const v of VERSIONS) {
    if (hermes(v) === undefined) continue;
    const [crc, ends, n, same] = JSON.parse(inHermes(script, {}, v));
    assert.equal(crc, 0xe3069283, v);
    assert.deepEqual(ends, Array.from(units(SAMPLES).ends), v);
    assert.equal(n, units(SAMPLES).units.length, v);
    assert.equal(same, true, v);
  }
});

// ---- format.cjs ----

type Prim = 'i32' | 'f64' | 'bool' | 'string' | 'date';
type TypedName = 'Int8Array' | 'Uint8Array' | 'Uint8ClampedArray' | 'Int16Array' | 'Uint16Array' | 'Int32Array' | 'Uint32Array' | 'Float32Array' | 'Float64Array';
type RecordShape = { record: readonly (readonly [string, Shape])[] };
/** The type in docs/store-format.md, checked here against what the tests write. */
type Shape =
  | Prim
  | { oneOf: readonly string[] }
  | { oneOf: readonly number[] }
  | { oneOf: readonly boolean[] }
  | { enum: readonly (readonly [string, number])[] }
  | { optional: Shape; absent: 'undefined' | 'null' | 'both' }
  | RecordShape
  | { tuple: readonly Shape[] }
  | { array: Shape }
  | { typed: TypedName }
  | { map: Shape; to: Shape }
  | { set: Shape }
  | { union: string; variants: readonly RecordShape[] }
  | { table: string; row: RecordShape }
  | { no: string };
type Helpers = { crc32c: typeof crc32c; units: typeof units; strings: typeof strings };
type Decoded = { ok: Record<string, unknown> } | { cause: 'damaged' | 'incompatible' | 'newer'; detail: string; old?: Record<string, unknown> };

const format = (await import('../packages/xtrjs/store/format.cjs')).default as {
  encode(shape: Record<string, Shape>, state: Record<string, unknown>, helpers?: Helpers): ArrayBuffer;
  decode(shape: Record<string, Shape>, file: ArrayBuffer, helpers?: Helpers): Decoded;
};
const { encode, decode } = format;

// The shape and the state with every type, as JavaScript source, so that Node and Hermes build the same values.
const ALL = String.raw`
function allShape() {
  var Point = { record: [['x', 'f64'], ['y', 'f64']] };
  var Leg = { union: 'kind', variants: [
    { record: [['kind', { oneOf: ['stop'] }], ['id', 'i32'], ['name', 'string']] },
    { record: [['meters', 'f64'], ['kind', { oneOf: ['walk'] }]] },
    { record: [['kind', { oneOf: ['none'] }]] }
  ] };
  var Move = { union: 'dir', variants: [
    { record: [['dir', { enum: [['Up', 0]] }], ['n', 'f64']] },
    { record: [['dir', { enum: [['Down', 1]] }]] }
  ] };
  var Mode = { oneOf: ['bus', 'train', 'walk'] };
  var Dir = { enum: [['Up', 0], ['Down', 1], ['Left', 10], ['Right', 11]] };
  return {
    count: 'i32', total: 'f64', on: 'bool', title: 'string', when: 'date', never: 'date',
    mode: Mode,
    color: { oneOf: ['red', 'green'] },
    step: { oneOf: [1, -1, 0.5] },
    dir: Dir, dirs: { array: Dir },
    yes: { oneOf: [true] },
    maybe: { optional: 'f64', absent: 'undefined' },
    gone: { optional: 'f64', absent: 'undefined' },
    nul: { optional: 'string', absent: 'null' },
    both: { array: { optional: { array: 'i32' }, absent: 'both' } },
    box: { record: [['min', Point], ['max', Point], ['label', { optional: 'string', absent: 'undefined' }]] },
    pair: { tuple: ['string', 'i32'] },
    pairs: { array: { tuple: ['string', { optional: 'f64', absent: 'null' }] } },
    grid: { array: { array: 'f64' } },
    flags: { array: 'bool' },
    i8: { typed: 'Int8Array' }, u8: { typed: 'Uint8Array' }, c8: { typed: 'Uint8ClampedArray' },
    i16: { typed: 'Int16Array' }, u16: { typed: 'Uint16Array' }, i32s: { typed: 'Int32Array' },
    u32: { typed: 'Uint32Array' }, f32: { typed: 'Float32Array' }, f64s: { typed: 'Float64Array' },
    typedIn: { record: [['xs', { typed: 'Float64Array' }], ['n', 'i32']] },
    byName: { map: 'string', to: { array: Point } },
    counts: { map: 'i32', to: { optional: 'i32', absent: 'null' } },
    modes: { map: Mode, to: 'bool' },
    byDir: { map: Dir, to: 'string' },
    tags: { set: 'string' },
    nums: { set: 'f64' },
    legs: { array: Leg },
    leg: Leg,
    moves: { array: Move },
    dates: { array: 'date' },
    words: { array: 'string' },
    empty: { array: { record: [['a', 'i32']] } },
    coins: { table: 'id', row: { record: [['id', 'i32'], ['name', 'string'], ['price', 'f64'], ['note', { optional: 'string', absent: 'undefined' }], ['owner', { optional: 'string', absent: 'null' }], ['active', 'bool'], ['mode', Mode]] } },
    codes: { table: 'code', row: { record: [['code', 'string'], ['n', 'i32']] } },
    none: { table: 'id', row: { record: [['id', 'i32']] } }
  };
}
function allState() {
  var coins = new Map();
  var c = [
    { id: 1, name: 'one', price: 1.5, note: undefined, owner: null, active: true, mode: 'bus' },
    { id: -2147483648, name: '€ 😀', price: NaN, note: 'n', owner: 'o', active: false, mode: 'walk' },
    { id: 2147483647, name: '', price: -0, note: '\uD800', owner: null, active: true, mode: 'train' }
  ];
  for (var i = 0; i < c.length; i++) coins.set(c[i].id, Object.freeze(c[i]));
  return {
    count: -7, total: 5e-324, on: true, title: 'a\uDFFFb\uDBFF\u0000ÿ', when: new Date(Date.UTC(2026, 11, 16, 9, 30)), never: new Date(NaN),
    mode: 'train', color: 'green', step: -1, dir: 42, dirs: [0, 11, 1, 10, 2.5], yes: true,
    maybe: 2.5, gone: undefined, nul: null,
    both: [[1, 2], null, undefined, [], [-1]],
    box: { min: { x: -Infinity, y: 0 }, max: { x: Infinity, y: 1.7976931348623157e308 }, label: undefined },
    pair: ['p', 3],
    pairs: [['a', 1], ['b', null]],
    grid: [[1, 2, 3], [], [NaN, -0]],
    flags: [true, false, false, true, true, true, false, true, true],
    i8: Int8Array.of(-128, 0, 127), u8: Uint8Array.of(0, 255), c8: Uint8ClampedArray.of(0, 128, 255),
    i16: Int16Array.of(-32768, 32767), u16: Uint16Array.of(65535), i32s: Int32Array.of(-2147483648, 2147483647),
    u32: Uint32Array.of(4294967295, 0), f32: Float32Array.of(1.5, NaN, -0, Infinity), f64s: Float64Array.of(NaN, -0, 1e300),
    typedIn: { xs: Float64Array.of(1, 2), n: 2 },
    byName: new Map([['a', [{ x: 1, y: 2 }]], ['b', []], ['', [{ x: 3, y: 4 }, { x: 5, y: 6 }]]]),
    counts: new Map([[3, 1], [-1, null], [0, 0]]),
    modes: new Map([['walk', true], ['bus', false]]),
    byDir: new Map([[10, 'left'], [0, 'up']]),
    tags: new Set(['x', 'y', '']),
    nums: new Set([NaN, 1, Infinity, 0]),
    legs: [{ meters: 3, kind: 'walk' }, { kind: 'stop', id: 9, name: 'Sé' }, { kind: 'none' }, { meters: -0, kind: 'walk' }],
    leg: { kind: 'none' },
    moves: [{ dir: 1 }, { dir: 0, n: 2 }],
    dates: [new Date(0), new Date(-8.64e15), new Date(8.64e15)],
    words: ['latin', 'only'],
    empty: [],
    coins: coins,
    codes: [{ code: 'b', n: 1 }, { code: 'a', n: 2 }],
    none: new Map()
  };
}
// What decode gives for allState(): tables as a Map from key to frozen row, in order.
function allDecoded() {
  var s = allState();
  var codes = new Map();
  s.codes.forEach(function (r) { codes.set(r.code, Object.freeze(r)); });
  s.codes = codes;
  return s;
}
// A text for any decoded value: Node and Hermes compare these.
function show(v) {
  if (v === undefined) return 'u';
  if (v === null) return 'null';
  if (typeof v === 'number') return Object.is(v, -0) ? '-0' : String(v);
  if (typeof v === 'string') return JSON.stringify(v);
  if (typeof v === 'boolean') return String(v);
  if (v instanceof Date) return 'D(' + v.getTime() + ')';
  if (v instanceof Map) { var a = []; v.forEach(function (x, k) { a.push(show(k) + '=>' + show(x)); }); return 'M{' + a.join(',') + '}'; }
  if (v instanceof Set) { var b = []; v.forEach(function (x) { b.push(show(x)); }); return 'S{' + b.join(',') + '}'; }
  if (ArrayBuffer.isView(v)) return Object.prototype.toString.call(v).slice(8, -1) + '[' + Array.prototype.map.call(v, show).join(',') + ']';
  if (Array.isArray(v)) return '[' + v.map(show).join(',') + ']';
  return (Object.isFrozen(v) ? 'F' : '') + '{' + Object.keys(v).map(function (k) { return k + ':' + show(v[k]); }).join(',') + '}';
}
function hex(buf) {
  var u = new Uint8Array(buf), s = '';
  for (var i = 0; i < u.length; i++) s += (u[i] < 16 ? '0' : '') + u[i].toString(16);
  return s;
}
`;
const all = new Function(`${ALL}\nreturn { allShape, allState, allDecoded, show, hex };`)() as {
  allShape(): Record<string, Shape>;
  allState(): Record<string, unknown>;
  allDecoded(): Record<string, unknown>;
  show(v: unknown): string;
  hex(b: ArrayBuffer): string;
};
const { show, hex } = all;
const FIXTURES = fileURLToPath(new URL('./fixtures/store-format/', import.meta.url));

const okOf = (r: Decoded) => {
  if (!('ok' in r)) throw new Error(`not ok: ${r.cause}: ${r.detail}`);
  return r.ok;
};
const causeOf = (r: Decoded) => ('ok' in r ? 'ok' : r.cause);
const again = (shape: Record<string, Shape>, state: Record<string, unknown>, app = shape) => decode(app, encode(shape, state));
const u8 = (b: ArrayBuffer) => new Uint8Array(b);
const Row = (...f: [string, Shape][]): RecordShape => ({ record: f });
const opt = (s: Shape): Shape => ({ optional: s, absent: 'undefined' });

// ---- the bytes of hand-made files ----

const le16 = (x: number) => [x & 0xff, (x >>> 8) & 0xff];
const le32 = (x: number) => [x & 0xff, (x >>> 8) & 0xff, (x >>> 16) & 0xff, x >>> 24];
const lef64 = (x: number) => Array.from(new Uint8Array(Float64Array.of(x).buffer));
const text = (s: string) => [...le32(s.length), ...Array.from(s).flatMap((c) => le16(c.charCodeAt(0)))];
const column = (payload: number[], enc = 0) => { const a = [...le32(payload.length), enc, 0, 0, 0, ...payload]; while (a.length % 8) a.push(0); return a; };
const block = (columns: number[], flags = 0) => [...le32(columns.length), ...le32(flags), ...columns];
/** A record type by hand: its fields' names and types (bytes), each type after its length. */
const rec = (...fields: [string, number[]][]) => [8, ...le32(fields.length), ...fields.flatMap(([n, t]) => [...text(n), ...le32(t.length), ...t])];
/** A file by hand: the fields' names and types (bytes) and their blocks; the header as the specification says. */
function file(fields: [string, number[]][], blocks: number[][], header: { version?: number; required?: number; optional?: number; size?: number; extra?: number[] } = {}): ArrayBuffer {
  const schema = [...le32(fields.length), ...fields.flatMap(([n, t]) => [...text(n), ...le32(t.length), ...t])];
  while (schema.length % 8) schema.push(0);
  const head = header.size ?? 24;
  const body = [...(header.extra ?? []), ...schema, ...blocks.flat()];
  const b = new Uint8Array(24 + body.length);
  b.set([0x58, 0x54, 0x52, 0x53, 0, 0, 0, 0, ...le16(header.version ?? 1), ...le16(head), ...le32(header.required ?? 0), ...le32(header.optional ?? 0), ...le32(b.length)], 0);
  b.set(body, 24);
  return resealed(b).buffer;
}
function resealed(b: Uint8Array) {
  const c = b.slice();
  new DataView(c.buffer).setUint32(4, crc32c(c.buffer, 8, c.length), true);
  return c;
}

test('every type round-trips, with its limits: NaN, -0, infinities, lone surrogates, invalid dates', () => {
  const out = okOf(again(all.allShape(), all.allState()));
  // show() tells -0, NaN, invalid dates, frozen objects, typed array classes and key order apart.
  assert.equal(show(out), show(all.allDecoded()));
  const coins = out.coins as Map<number, object>;
  assert.ok([...coins.values()].every((r) => Object.isFrozen(r)));
  assert.deepEqual(Object.keys(coins.get(1)!), ['id', 'name', 'price', 'note', 'owner', 'active', 'mode']);
  assert.ok(!Object.isFrozen(out.box));
  assert.deepEqual(Object.keys((out.legs as object[])[0]), ['meters', 'kind']);
});

test('the writer is deterministic: the same state gives the same bytes, NaN with any payload included', () => {
  const shape = all.allShape();
  assert.equal(hex(encode(shape, all.allState())), hex(encode(shape, all.allState())));
  const odd = new Float64Array(new Uint32Array([1, 0x7ff00001]).buffer)[0];
  const odd32 = new Float32Array(new Uint32Array([0x7f800001]).buffer)[0];
  const s = { x: 'f64', xs: { typed: 'Float64Array' }, ys: { typed: 'Float32Array' } } as Record<string, Shape>;
  const a = encode(s, { x: odd, xs: Float64Array.of(odd), ys: Float32Array.of(odd32) });
  assert.equal(hex(a), hex(encode(s, { x: NaN, xs: Float64Array.of(NaN), ys: Float32Array.of(NaN) })));
  assert.ok(hex(a).includes('000000000000f87f'));
  assert.ok(hex(a).includes('0000c07f'));
});

test('-0 is written as +0 in Map keys, Set elements, literals and enums, and kept elsewhere', () => {
  const tail = (s: Record<string, Shape>, v: unknown) => hex(encode(s, { x: v })).slice(-16);
  const zero = '0000000000000000';
  assert.equal(tail({ x: { set: 'f64' } }, new Set([-0])), zero);
  assert.equal(hex(encode({ x: { map: 'f64', to: 'i32' } }, { x: new Map([[-0, 1]]) })).slice(-48, -32), zero);
  assert.equal(tail({ x: { oneOf: [0, 1] } }, -0), zero);
  assert.equal(tail({ x: { enum: [['A', 0]] } }, -0), zero);
  assert.equal(tail({ x: 'f64' }, -0), '0000000000000080');
  // A -0 that a writer should not have written is read as +0 there.
  const s = { x: { set: 'f64' } } as Record<string, Shape>;
  const f = u8(encode(s, { x: new Set([0]) }));
  f[f.length - 1] = 0x80;
  const out = okOf(decode(s, resealed(f).buffer)).x as Set<number>;
  assert.ok(Object.is([...out][0], 0));
});

test('strings: Latin-1 when every unit of the column is below 256, UTF-16 otherwise, also past the join limit', () => {
  const units8 = encode({ s: { array: 'string' } }, { s: ['abcdefghijklmnop', 'ÿ'] }).byteLength;
  const units16 = encode({ s: { array: 'string' } }, { s: ['abcdefghijklmnop', 'Ā'] }).byteLength;
  assert.equal(units16 - units8, 16);
  const big = ['a'.repeat(700000), 'b'.repeat(700000), 'c'.repeat(700000) + 'Ā'];
  const file = encode({ s: { array: 'string' } }, { s: big });
  assert.equal(file.byteLength > 4_200_000, true); // UTF-16
  assert.deepEqual(okOf(decode({ s: { array: 'string' } }, file)), { s: big });
  assert.ok(encode({ s: { array: 'string' } }, { s: big.slice(0, 2) }).byteLength < 1_500_000); // Latin-1
});

test('helpers given as the last argument are used, with the same bytes and results', () => {
  const calls = { crc32c: 0, units: 0, strings: 0 };
  const h: Helpers = {
    crc32c: (b, f, t) => (calls.crc32c++, crc32c(b, f, t)),
    units: (s) => (calls.units++, units(s)),
    strings: (e, u) => (calls.strings++, strings(e, u)),
  };
  const shape = all.allShape();
  const file = encode(shape, all.allState(), h);
  assert.equal(hex(file), hex(encode(shape, all.allState())));
  assert.equal(show(okOf(decode(shape, file, h))), show(all.allDecoded()));
  assert.ok(calls.crc32c >= 2 && calls.units > 0 && calls.strings > 0);
});

test('encode: a value of the wrong type is a TypeError with its path', () => {
  const bad = (shape: Record<string, Shape>, state: Record<string, unknown>, re: RegExp) => assert.throws(() => encode(shape, state), (e: Error) => e instanceof TypeError && re.test(e.message));
  class Thing { a = 1; }
  bad({ n: 'i32' }, { n: 1.5 }, /\[xtr\] persist: n must be an i32/);
  bad({ n: 'i32' }, { n: 2 ** 31 }, /n must be an i32/);
  bad({ n: 'f64' }, { n: '1' }, /n must be a number/);
  bad({ n: { enum: [['A', 0]] } }, { n: '1' }, /n must be a number/);
  bad({ s: { array: 'string' } }, { s: ['a', 3] }, /s\[\] must be a string/);
  bad({ m: { oneOf: ['a', 'b'] } }, { m: 'c' }, /m must be one of 'a' \| 'b'/);
  bad({ o: { optional: 'f64', absent: 'undefined' } }, { o: null }, /o must be a number or undefined/);
  bad({ o: { optional: 'f64', absent: 'null' } }, { o: 'x' }, /o must be a number or null/);
  bad({ r: Row(['x', 'f64']) }, { r: [] }, /r must be a record/);
  bad({ r: Row(['a', opt('i32')]) }, { r: new Map([['a', 1]]) }, /r must be a record \(a plain object\)/);
  bad({ r: Row(['a', opt('i32')]) }, { r: new Date() }, /r must be a record/);
  bad({ r: Row(['a', 'i32']) }, { r: new Thing() }, /r must be a record/);
  bad({ t: { tuple: ['f64', 'f64'] } }, { t: [1] }, /t must be a tuple of 2/);
  bad({ d: 'date' }, { d: 0 }, /d must be a Date/);
  bad({ x: { typed: 'Int8Array' } }, { x: new Uint8Array(1) }, /x must be an Int8Array/);
  bad({ t: { table: 'id', row: Row(['id', 'i32']) } }, { t: [{ id: 1 }, { id: 1 }] }, /t: the key 1 is repeated/);
  bad({ t: { table: 'id', row: Row(['id', 'i32']) } }, { t: new Map([[1, { id: 2 }]]) }, /t: the row at key 1 has id 2/);
  bad({ u: { union: 'k', variants: [Row(['k', { oneOf: ['a'] }])] } }, { u: { k: 'b' } }, /u\.k must be one of 'a'/);
  // Frozen objects and objects without a prototype are records.
  const bare = Object.create(null);
  bare.a = 1;
  assert.deepEqual(okOf(again({ r: Row(['a', 'i32']), s: Row(['a', 'i32']) }, { r: Object.freeze({ a: 2 }), s: bare })), { r: { a: 2 }, s: { a: 1 } });
});

test('encode: a cycle in the values is an error that names the field', () => {
  const a: unknown[] = [];
  a.push(a);
  assert.throws(() => encode({ grid: { array: { array: 'f64' } } }, { grid: a }), /\[xtr\] persist: grid contains a cycle/);
  const shared = [1, 2];
  const out = okOf(again({ a: { array: 'f64' }, b: { array: 'f64' } }, { a: shared, b: shared }));
  assert.deepEqual(out, { a: [1, 2], b: [1, 2] });
  assert.notEqual(out.a, out.b);
});

test('a shape that cannot be saved, or is not a shape, is a TypeError naming the field', () => {
  assert.throws(() => encode({ f: { no: 'a function' } }, { f: 0 }), /\[xtr\] persist: f cannot be saved: a function/);
  assert.throws(() => decode({ r: Row(['g', { no: 'a class instance' }]) }, new ArrayBuffer(0)), /r\.g cannot be saved: a class instance/);
  assert.throws(() => encode({ x: 'number' as Shape }, { x: 1 }), /\[xtr\] persist: x: not a shape/);
  const loop: { array: unknown } = { array: null };
  loop.array = loop;
  assert.throws(() => encode({ x: loop as Shape }, { x: [] }), /\[xtr\] persist: x: the shape is nested more than 64 levels deep/);
  assert.throws(() => encode({ t: { table: 'id', row: Row(['id', 'f64']) } }, { t: [] }), /t: the key 'id' must be an i32 or string field/);
  assert.throws(() => encode({ e: { enum: [['A', 0], ['A', 1]] } }, { e: 0 }), /e: the member 'A' is repeated/);
});

// Depth: a type with no inner type is one level; each inner type (an element, a field, a record of a union or table)
// one more. 'i32' in 63 arrays, or in 63 records, has 64 levels.
const nest = (k: number, wrap: (s: Shape) => Shape) => {
  let s: Shape = 'i32';
  for (let i = 0; i < k; i++) s = wrap(s);
  return s;
};
const inArray = (s: Shape): Shape => ({ array: s });
const inRecord = (s: Shape): Shape => Row(['a', s]);
const valueIn = (k: number, wrap: (v: unknown) => unknown) => {
  let v: unknown = 1;
  for (let i = 0; i < k; i++) v = wrap(v);
  return v;
};

test('depth: 64 levels are fine and 65 are not, the same in the app and in the file, for arrays and records', () => {
  for (const [wrap, val] of [[inArray, (v: unknown) => [v]], [inRecord, (v: unknown) => ({ a: v })]] as const) {
    const s64 = { x: nest(63, wrap) };
    const file = encode(s64, { x: valueIn(63, val) });
    assert.equal(show(okOf(decode(s64, file))), show({ x: valueIn(63, val) }));
    assert.throws(() => encode({ x: nest(64, wrap) }, { x: valueIn(64, val) }), /nested more than 64 levels deep/);
    // The file of 65 levels, made by hand from the 64-level one: one more wrapper in the schema and in the data.
    const deep = deeper(wrap === inArray);
    const r = decode({ y: 'i32', x: 'i32' }, deep);
    assert.equal(causeOf(r), 'damaged');
    assert.match((r as { detail: string }).detail, /nested more than 64 levels deep/);
  }
});

// ---- the table of compatible changes (design, section 7, as widened in review) ----

test('a new field in the store is left out: it keeps the constructor value', () => {
  assert.deepEqual(okOf(again({ a: 'i32' }, { a: 1 }, { a: 'i32', b: 'string' })), { a: 1 });
});

test('a new optional field in a record is undefined, at any depth; one that only admits null is required', () => {
  const v1 = { m: { map: 'string', to: { array: Row(['x', 'f64']) } } } as Record<string, Shape>;
  const v2 = { m: { map: 'string', to: { array: Row(['x', 'f64'], ['note', opt('string')]) } } } as Record<string, Shape>;
  const out = okOf(again(v1, { m: new Map([['k', [{ x: 1 }, { x: 2 }]]]) }, v2));
  assert.deepStrictEqual(out, { m: new Map([['k', [{ x: 1, note: undefined }, { x: 2, note: undefined }]]]) });
  const t1 = { t: { table: 'id', row: Row(['id', 'i32']) } } as Record<string, Shape>;
  const t2 = { t: { table: 'id', row: Row(['id', 'i32'], ['n', { optional: 'i32', absent: 'both' }]) } } as Record<string, Shape>;
  assert.deepStrictEqual(okOf(again(t1, { t: [{ id: 4 }] }, t2)), { t: new Map([[4, Object.freeze({ id: 4, n: undefined })]]) });
  const t3 = { t: { table: 'id', row: Row(['id', 'i32'], ['n', { optional: 'i32', absent: 'null' }]) } } as Record<string, Shape>;
  assert.match((again(t1, { t: [{ id: 4 }] }, t3) as { detail: string }).detail, /t\[\]\.n: a new required field/);
});

test('a removed field is dropped, in the store and in records, also when it is a nested collection', () => {
  const v1 = { a: 'i32', gone: { map: 'string', to: { array: 'string' } }, r: { array: Row(['x', 'f64'], ['old', { array: { optional: 'string', absent: 'null' } }], ['y', 'bool']) } } as Record<string, Shape>;
  const v2 = { r: { array: Row(['y', 'bool'], ['x', 'f64']) }, a: 'i32' } as Record<string, Shape>;
  const out = okOf(again(v1, { a: 1, gone: new Map([['k', ['v']]]), r: [{ x: 1, old: ['s', null], y: true }] }, v2));
  assert.deepEqual(out, { a: 1, r: [{ y: true, x: 1 }] });
  assert.deepEqual(Object.keys(out), ['r', 'a']);
});

test('T converts to every optional form that contains it, and an optional form to any wider one, at any depth', () => {
  const forms: [Shape, unknown][] = [['f64', 2], [opt('f64'), undefined], [{ optional: 'f64', absent: 'null' }, null], [{ optional: 'f64', absent: 'both' }, null]];
  const mask = (s: Shape) => (typeof s === 'object' && 'optional' in s ? { undefined: 1, null: 2, both: 3 }[s.absent] : 0);
  for (const [f, v] of forms) {
    for (const [a] of forms) {
      const wider = (mask(f) & ~mask(a)) === 0;
      const r = again({ x: { array: f } }, { x: [v, 5] }, { x: { array: a } });
      assert.equal(causeOf(r), wider ? 'ok' : 'incompatible', `${JSON.stringify(f)} -> ${JSON.stringify(a)}`);
      if (wider) assert.deepStrictEqual(okOf(r), { x: [v, 5] });
    }
  }
  const v1 = { r: Row(['s', 'string']), m: { map: 'string', to: Row(['x', 'f64']) } } as Record<string, Shape>;
  const v2 = { r: Row(['s', { optional: 'string', absent: 'null' }]), m: { map: 'string', to: { optional: Row(['x', 'f64']), absent: 'both' } } } as Record<string, Shape>;
  const state = { r: { s: 'x' }, m: new Map([['k', { x: 1 }]]) };
  assert.deepStrictEqual(okOf(again(v1, state, v2)), state);
});

test('i32 to f64 converts everywhere: fields, elements, Map keys and values, Set elements, tuples, table rows', () => {
  const mk = (n: Shape): Record<string, Shape> => ({
    a: n, xs: { array: n }, m: { map: n, to: n }, s: { set: n }, t: { tuple: [n, 'string'] }, o: { optional: n, absent: 'null' },
    tab: { table: 'id', row: Row(['id', 'i32'], ['v', n]) },
  });
  const state = { a: -3, xs: [1, 2], m: new Map([[1, 2]]), s: new Set([5]), t: [7, 'x'], o: 1, tab: [{ id: 1, v: 9 }] };
  assert.deepStrictEqual(okOf(again(mk('i32'), state, mk('f64'))), { ...state, tab: new Map([[1, Object.freeze({ id: 1, v: 9 })]]) });
});

test("a new required field in a record is incompatible, and old has the data with the file's types", () => {
  const v1 = { n: 'i32', t: { table: 'id', row: Row(['id', 'i32'], ['gone', 'string']) } } as Record<string, Shape>;
  const v2 = { t: { table: 'id', row: Row(['id', 'i32'], ['price', 'f64']) } } as Record<string, Shape>;
  const r = again(v1, { n: 5, t: [{ id: 1, gone: 'g' }, { id: 2, gone: 'h' }] }, v2);
  assert.ok('cause' in r && r.cause === 'incompatible');
  assert.match(r.detail, /t\[\]\.price: a new required field/);
  assert.deepStrictEqual(r.old, { n: 5, t: [{ id: 1, gone: 'g' }, { id: 2, gone: 'h' }] });
});

test('any other change of type is incompatible, in both directions', () => {
  const cases: [Shape, Shape, unknown, RegExp][] = [
    ['f64', 'i32', 1, /x: f64 in the file, i32 in the app/],
    ['i32', 'string', 1, /x: i32 in the file, string in the app/],
    [opt('f64'), 'f64', 1, /x: f64 \| undefined in the file, f64 in the app/],
    [{ optional: 'f64', absent: 'both' }, opt('f64'), 1, /in the file/],
    [{ optional: 'f64', absent: 'null' }, opt('f64'), 1, /in the file/],
    [{ array: 'f64' }, { array: 'i32' }, [1], /x\[\]: f64 in the file, i32 in the app/],
    [{ array: 'i32' }, { set: 'i32' }, [1], /x: an array in the file, a Set in the app/],
    [{ typed: 'Int32Array' }, { typed: 'Float64Array' }, Int32Array.of(1), /x: Int32Array in the file, Float64Array in the app/],
    [{ tuple: ['f64', 'f64'] }, { tuple: ['f64'] }, [1, 2], /x: a tuple of 2 in the file, a tuple of 1 in the app/],
    ['string', { oneOf: ['a'] }, 'a', /in the file/],
    [{ oneOf: ['a'] }, 'string', 'a', /in the file/],
    [{ oneOf: [1] }, { oneOf: ['1'] }, 1, /in the file/],
    [{ enum: [['A', 1]] }, 'f64', 1, /x: an enum \(A\) in the file, f64 in the app/],
    ['f64', { enum: [['A', 1]] }, 1, /in the file/],
    ['date', 'f64', new Date(0), /x: Date in the file, f64 in the app/],
    [{ map: 'string', to: 'f64' }, { map: 'string', to: 'string' }, new Map([['a', 1]]), /x\{value\}: f64 in the file, string in the app/],
    [{ table: 'id', row: Row(['id', 'i32'], ['code', 'string']) }, { table: 'code', row: Row(['id', 'i32'], ['code', 'string']) }, [{ id: 1, code: 'a' }], /x: a table keyed by 'id' in the file, by 'code' in the app/],
  ];
  for (const [f, a, v, re] of cases) {
    const r = again({ x: f }, { x: v }, { x: a });
    assert.ok('cause' in r && r.cause === 'incompatible', `${JSON.stringify(f)} -> ${JSON.stringify(a)}`);
    assert.match(r.detail, re);
    assert.ok(r.old !== undefined && 'x' in r.old);
  }
});

test('literal unions and string enums by value: a value that is no longer there is incompatible; others are fine', () => {
  const v1 = { m: { array: { oneOf: ['bus', 'train', 'walk'] } } } as Record<string, Shape>;
  const v2 = { m: { array: { oneOf: ['bus', 'train', 'boat'] } } } as Record<string, Shape>;
  assert.deepEqual(okOf(again(v1, { m: ['bus', 'train'] }, v2)), { m: ['bus', 'train'] });
  const r = again(v1, { m: ['bus', 'walk'] }, v2);
  assert.ok('cause' in r && r.cause === 'incompatible');
  assert.match(r.detail, /m\[\]: 'walk' is in the file and not in the app/);
  assert.deepEqual(r.old, { m: ['bus', 'walk'] });
  // A union of number literals is closed and by value: renumbering it changes the values.
  assert.deepEqual(okOf(again({ e: { oneOf: [0, 1, 2] } }, { e: 2 }, { e: { oneOf: [0, 1, 2, 3] } })), { e: 2 });
  assert.equal(causeOf(again({ b: { oneOf: [true, false] } }, { b: false }, { b: { oneOf: [true] } })), 'incompatible');
});

test('numeric enums are matched by member name: renumbered, removed, aliased, and numbers that are not members', () => {
  const E = (...m: [string, number][]): Record<string, Shape> => ({ e: { array: { enum: m } } });
  // A member inserted before B renumbers it: the stored B (1) reads as B (2).
  assert.deepEqual(okOf(again(E(['A', 0], ['B', 1], ['C', 2]), { e: [1, 2, 0] }, E(['A', 0], ['X', 1], ['B', 2], ['C', 3]))), { e: [2, 3, 0] });
  // A removed member: incompatible if a value has it, fine otherwise.
  const gone = again(E(['A', 0], ['B', 1]), { e: [1] }, E(['A', 0]));
  assert.equal(causeOf(gone), 'incompatible');
  assert.match((gone as { detail: string }).detail, /e\[\]: B is in the file and not in the app/);
  assert.deepEqual((gone as { old: unknown }).old, { e: [1] });
  assert.deepEqual(okOf(again(E(['A', 0], ['B', 1]), { e: [0] }, E(['A', 0]))), { e: [0] });
  // Two names with one value: fine while the app gives them one value (or has only one of them); not if it splits them.
  assert.deepEqual(okOf(again(E(['A', 1], ['B', 1]), { e: [1] }, E(['B', 5], ['A', 5]))), { e: [5] });
  assert.deepEqual(okOf(again(E(['A', 1], ['B', 1]), { e: [1] }, E(['B', 7]))), { e: [7] });
  assert.match((again(E(['A', 1], ['B', 1]), { e: [1] }, E(['A', 1], ['B', 2])) as { detail: string }).detail, /the members A and B had one value in the file and have different values in the app/);
  // A number that is no member stays as it is, unless the app now has a member with that value.
  assert.deepEqual(okOf(again(E(['A', 0]), { e: [7.5, NaN] }, E(['A', 1]))), { e: [7.5, NaN] });
  assert.match((again(E(['A', 0]), { e: [7] }, E(['A', 0], ['S', 7])) as { detail: string }).detail, /e\[\]: 7 was not a member in the file and is S in the app/);
  // A union of number literals that becomes an enum, and back: by value.
  assert.deepEqual(okOf(again({ e: { array: { oneOf: [0, 1] } } }, { e: [1] }, E(['A', 0], ['B', 1]))), { e: [1] });
  assert.deepEqual(okOf(again(E(['A', 0], ['B', 1]), { e: [1] }, { e: { array: { oneOf: [0, 1] } } })), { e: [1] });
  assert.equal(causeOf(again(E(['A', 0], ['B', 1]), { e: [5] }, { e: { array: { oneOf: [0, 1] } } })), 'incompatible');
  // Map keys of an enum and a union tagged by enum members follow the names too.
  assert.deepEqual(okOf(again({ m: { map: { enum: [['A', 0], ['B', 1]] }, to: 'i32' } }, { m: new Map([[1, 9]]) }, { m: { map: { enum: [['B', 4], ['A', 0]] }, to: 'i32' } })), { m: new Map([[4, 9]]) });
  const U = (up: number, down: number): Record<string, Shape> => ({ u: { array: { union: 'd', variants: [Row(['d', { enum: [['Up', up]] }], ['n', 'f64']), Row(['d', { enum: [['Down', down]] }])] } } });
  assert.deepEqual(okOf(again(U(0, 1), { u: [{ d: 1 }, { d: 0, n: 3 }] }, U(5, 6))), { u: [{ d: 6 }, { d: 5, n: 3 }] });
});

test('enum keys that merge in the app are incompatible; keys repeated in the file stay damaged', () => {
  const M = (...m: [string, number][]): Shape => ({ map: { enum: m }, to: 'i32' });
  const S = (...m: [string, number][]): Shape => ({ set: { enum: m } });
  // A and B were 0 and 1; the app makes B an alias of A: two keys of the file would be one.
  const map = again({ x: M(['A', 0], ['B', 1]) }, { x: new Map([[0, 1], [1, 2]]) }, { x: M(['A', 0], ['B', 0]) });
  assert.deepEqual(map, { cause: 'incompatible', detail: 'x: two keys of the file are one key in the app', old: { x: new Map([[0, 1], [1, 2]]) } });
  assert.equal(causeOf(again({ x: S(['A', 0], ['B', 1]) }, { x: new Set([0, 1]) }, { x: S(['A', 0], ['B', 0]) })), 'incompatible');
  // Only one of them in each Set: fine. Swapped values: fine, by name.
  assert.deepEqual(okOf(again({ x: { array: S(['A', 0], ['B', 1]) } }, { x: [new Set([0]), new Set([1])] }, { x: { array: S(['A', 0], ['B', 0]) } })), { x: [new Set([0]), new Set([0])] });
  assert.deepEqual(okOf(again({ x: M(['A', 0], ['B', 1]) }, { x: new Map([[0, 5], [1, 6]]) }, { x: M(['A', 1], ['B', 0]) })), { x: new Map([[1, 5], [0, 6]]) });
  // A key repeated in the file itself is damaged, also when the app's enum differs.
  const dup = file([['x', [13, 16, ...le32(2), ...text('A'), ...lef64(0), ...text('B'), ...lef64(1)]]], [block([...column(le32(2)), ...column([...lef64(1), ...lef64(1)])])]);
  assert.deepEqual(decode({ x: S(['A', 5], ['B', 6]) }, dup), { cause: 'damaged', detail: 'x: a key is repeated' });
  assert.deepEqual(decode({ x: S(['A', 0], ['B', 1]) }, dup), { cause: 'damaged', detail: 'x: a key is repeated' });
});

test('an enum member that is NaN matches itself (SameValueZero)', () => {
  const E = (...m: [string, number][]): Record<string, Shape> => ({ e: { array: { enum: m } } });
  assert.equal(show(okOf(again(E(['A', 0], ['N', NaN]), { e: [NaN, 0] }, E(['N', NaN], ['A', 1])))), '{e:[NaN,1]}');
  assert.equal(show(okOf(again(E(['A', 0], ['N', NaN]), { e: [NaN] }, E(['N', 4])))), '{e:[4]}');
});

test('two problems in one file: the order of the checks decides the cause, as the specification says', () => {
  const x = ['x', [1]] as [string, number[]];
  const xBlock = block(column(le32(7)));
  const bad = (f: ArrayBuffer) => { const c = u8(f).slice(); c[4] ^= 1; return c.buffer; }; // a checksum that does not match
  // Header: the version before the checksum; the checksum before the flags; required flags before the file size.
  assert.equal(causeOf(decode({ x: 'i32' }, bad(file([x], [xBlock], { version: 2 })))), 'newer');
  assert.equal(causeOf(decode({ x: 'i32' }, bad(file([x], [xBlock], { required: 1 })))), 'damaged');
  const sized = u8(file([x], [xBlock], { required: 1 }));
  new DataView(sized.buffer).setUint32(20, 999, true);
  assert.equal(causeOf(decode({ x: 'i32' }, resealed(sized).buffer)), 'newer');
  // A type: its inner types before the checks that compare its parts. A Map whose key is an array and whose value has
  // an unknown tag is unknown (newer where read); one whose key type is damaged before the unknown value is damaged.
  const mapBadKey = file([['m', [12, 10, 1, 99]]], [block([])]);
  assert.equal(causeOf(decode({ m: { map: 'i32', to: 'i32' } }, mapBadKey)), 'newer');
  assert.deepEqual(okOf(decode({ x: 'i32' }, mapBadKey)), {});
  assert.equal(causeOf(decode({ m: { map: 'i32', to: 'i32' } }, file([['m', [12, 7, 9, 1, 99]]], [block([])]))), 'damaged');
  // The whole schema before compatibility: damage in a field the app does not read beats an unknown field it reads.
  const schemaBoth = file([['n', [99]], ['z', [7, 9, 1]]], [block([]), block([])]);
  assert.equal(causeOf(decode({ n: 'i32' }, schemaBoth)), 'damaged');
  assert.equal(causeOf(decode({ q: 'i32' }, file([x, ['z', [7, 9, 1]]], [xBlock, block([])]))), 'damaged');
  // Compatibility in the app's field order: the first problem, newer or incompatible.
  const ab = file([['a', [99]], ['b', [1]]], [block([]), xBlock]);
  assert.equal(causeOf(decode({ a: 'i32', b: 'string' }, ab)), 'newer');
  assert.deepEqual(decode({ b: 'string', a: 'i32' }, ab), { cause: 'incompatible', detail: 'b: i32 in the file, string in the app', old: { b: 7 } });
  // Data, in the file's order: field flags (newer) in x before a damaged column in y, and the other way round.
  const flagged = block(column(le32(7)), 1), short = block(column([1, 2, 3]));
  assert.equal(causeOf(decode({ x: 'i32', y: 'i32' }, file([x, ['y', [1]]], [flagged, short]))), 'newer');
  assert.equal(causeOf(decode({ x: 'i32', y: 'i32' }, file([['y', [1]], x], [short, flagged]))), 'damaged');
  // A column: its header and padding before its encoding.
  assert.equal(causeOf(decode({ x: 'i32' }, file([x], [block([...le32(4), 9, 1, 0, 0, ...le32(7), 0, 0, 0, 0])]))), 'damaged');
  assert.equal(causeOf(decode({ x: 'i32' }, file([x], [block([...le32(4), 9, 0, 0, 0, ...le32(7), 0, 0, 0, 0])]))), 'newer');
  // A Map: its keys and values are read before its keys are compared: an unknown encoding in the values wins.
  const m = (values: number[]) => file([['m', [12, 1, 1]]], [block([...column(le32(2)), ...column([...le32(4), ...le32(4)]), ...values])]);
  assert.equal(causeOf(decode({ m: { map: 'i32', to: 'i32' } }, m(column([...le32(1), ...le32(2)], 9)))), 'newer');
  assert.equal(causeOf(decode({ m: { map: 'i32', to: 'i32' } }, m(column([...le32(1), ...le32(2)])))), 'damaged');
  // Incompatible values: the cause is the old data's reading of the whole file, every field in the file's order.
  const lit = ['s', [6, 4, ...le32(2), ...text('a'), ...text('b')]] as [string, number[]], b = block(column([...le32(1), 0x62], 1));
  const app = { s: { oneOf: ['a'] } } as Record<string, Shape>;
  assert.deepEqual(decode(app, file([lit], [b])), { cause: 'incompatible', detail: "s: 'b' is in the file and not in the app", old: { s: 'b' } });
  assert.equal(causeOf(decode(app, file([lit, x], [b, block(column(le32(7)), 2)]))), 'newer');
  assert.equal(causeOf(decode(app, file([lit, x], [b, short]))), 'damaged');
  assert.equal(causeOf(decode(app, file([lit, x], [b, block([...le32(4), 9, 0, 0, 0, ...le32(7), 0, 0, 0, 0])]))), 'newer');
  assert.equal(causeOf(decode(app, file([x, lit], [short, b]))), 'damaged');
  // In one column, every value's damage check comes before any conversion, whatever the order of the values: a value
  // the app lacks ('b', incompatible) and one the file's type lacks ('c', damaged) are damaged both ways, even with a
  // newer field before them (the old data would have found it).
  const z = ['z', [1]] as [string, number[]], zNewer = block(column(le32(1)), 1);
  const ab2 = ['x', [10, 6, 4, ...le32(2), ...text('a'), ...text('b')]] as [string, number[]];
  const strs = (a: string, b: string) => block([...column(le32(2)), ...column([...le32(1), ...le32(2), a.charCodeAt(0), b.charCodeAt(0)], 1)]);
  for (const [p, q] of [['b', 'c'], ['c', 'b']]) {
    assert.deepEqual(decode({ x: { array: { oneOf: ['a'] } } }, file([z, ab2], [zNewer, strs(p, q)])), { cause: 'damaged', detail: "x[]: 'c' is not one of the file's values" });
  }
  const nums = ['x', [10, 6, 2, ...le32(2), ...lef64(0), ...lef64(1)]] as [string, number[]];
  for (const vals of [[1, 5], [5, 1]]) {
    const r = decode({ x: { array: { oneOf: [0] } } }, file([z, nums], [zNewer, block([...column(le32(2)), ...column(vals.flatMap(lef64))])]));
    assert.deepEqual(r, { cause: 'damaged', detail: "x[]: 5 is not one of the file's values" });
  }
  // Keys: repeated in the file in any Map or Set of the column before merged in the app in any of them.
  const en = ['x', [10, 13, 16, ...le32(2), ...text('A'), ...lef64(0), ...text('B'), ...lef64(1)]] as [string, number[]];
  const sets = (first: number[], second: number[]) => block([...column(le32(2)), ...column([...le32(2), ...le32(4)]), ...column([...first, ...second].flatMap(lef64))]);
  for (const [p, q] of [[[0, 1], [5, 5]], [[5, 5], [0, 1]]]) {
    assert.deepEqual(decode({ x: { array: { set: { enum: [['A', 0], ['B', 0]] } } } }, file([z, en], [zNewer, sets(p, q)])), { cause: 'damaged', detail: 'x[]: a key is repeated' });
  }
  // Names repeated in the fields of the store or of a record are checked after all those fields are read, so after a
  // newer type in a later field (which does not stop the reading) and after damage in a later field's type.
  assert.deepEqual(decode({ n: 'i32' }, file([['n', [1]], ['n', [99]]], [block([]), block([])])), { cause: 'damaged', detail: "schema: the field 'n' is repeated" });
  assert.deepEqual(decode({ n: 'i32' }, file([['n', [1]], ['n', [1]], ['q', [7, 9, 1]]], [block([]), block([]), block([])])), { cause: 'damaged', detail: 'an optional type is not valid' });
  assert.deepEqual(decode({ r: Row(['a', 'i32']) }, file([['r', rec(['a', [1]], ['a', [99]])]], [block([])])), { cause: 'damaged', detail: "schema: the field 'a' is repeated" });
});

test('a Shape object used at many places is normalized once, with the same depth rule and the same bytes', () => {
  // Doubling at each of 40 levels: 2^40 places, one object per level.
  let s: Shape = 'i32';
  for (let i = 0; i < 40; i++) s = Row(['a', s], ['b', s]);
  const t = Date.now();
  assert.equal(causeOf(decode({ x: s }, new ArrayBuffer(0))), 'damaged');
  assert.ok(Date.now() - t < 2000, `${Date.now() - t} ms`);
  // A shared type of 60 levels: fine at level 5 (64 levels), not at level 6, also when first seen higher up.
  const deep = nest(59, inArray);
  assert.doesNotThrow(() => decode({ x: deep, y: nest(4, (v) => ({ array: v === 'i32' ? deep : v })) }, new ArrayBuffer(0)));
  assert.throws(() => decode({ x: deep, y: nest(5, (v) => ({ array: v === 'i32' ? deep : v })) }, new ArrayBuffer(0)), /\[xtr\] persist: y: the shape is nested more than 64 levels deep/);
  // The same bytes as the same shape written out as a tree.
  const P = Row(['x', 'f64'], ['y', 'f64']), shared = { a: P, b: { array: P }, c: { map: 'string', to: P } } as Record<string, Shape>;
  const tree = JSON.parse(JSON.stringify(shared)) as Record<string, Shape>;
  const state = { a: { x: 1, y: 2 }, b: [{ x: 3, y: 4 }], c: new Map([['k', { x: 5, y: 6 }]]) };
  assert.equal(hex(encode(shared, state)), hex(encode(tree, state)));
});

test('discriminated unions: variants matched by tag; a variant that is gone is incompatible only if it is used', () => {
  const Stop = Row(['kind', { oneOf: ['stop'] }], ['id', 'i32']);
  const Walk = Row(['kind', { oneOf: ['walk'] }], ['m', 'f64']);
  const Boat = Row(['kind', { oneOf: ['boat'] }]);
  const v1 = { l: { array: { union: 'kind', variants: [Stop, Walk] } } } as Record<string, Shape>;
  const v2 = { l: { array: { union: 'kind', variants: [Boat, Row(['kind', { oneOf: ['stop'] }], ['id', 'f64'], ['n', opt('string')])] } } } as Record<string, Shape>;
  assert.deepStrictEqual(okOf(again(v1, { l: [{ kind: 'stop', id: 1 }] }, v2)), { l: [{ kind: 'stop', id: 1, n: undefined }] });
  const r = again(v1, { l: [{ kind: 'stop', id: 1 }, { kind: 'walk', m: 2 }] }, v2);
  assert.ok('cause' in r && r.cause === 'incompatible');
  assert.match(r.detail, /l\[\]: the variant kind = 'walk' is in the file and not in the app/);
  assert.deepEqual(r.old, { l: [{ kind: 'stop', id: 1 }, { kind: 'walk', m: 2 }] });
  const v3 = { l: { array: { union: 'kind', variants: [Row(['kind', { oneOf: ['stop'] }], ['id', 'string'])] } } } as Record<string, Shape>;
  assert.match((again(v1, { l: [] }, v3) as { detail: string }).detail, /l\[\]<kind = 'stop'>\.id: i32 in the file, string in the app/);
});

test('going back to an older app: what it cannot represent is incompatible, never silently wrong', () => {
  const newer = { p: 'f64', o: opt('string'), m: { array: { oneOf: ['a', 'b', 'c'] } }, e: { enum: [['A', 0], ['N', 1]] } } as Record<string, Shape>;
  const older = { p: 'i32', o: 'string', m: { array: { oneOf: ['a', 'b'] } }, e: { enum: [['A', 0]] } } as Record<string, Shape>;
  const file = encode(newer, { p: 1, o: 'x', m: ['c'], e: 1 });
  for (const k of ['p', 'o', 'm', 'e']) assert.equal(causeOf(decode({ [k]: older[k] }, file)), 'incompatible', k);
});

// The file of nest(64, wrap) by hand, which the writer refuses to make: 65 levels.
function deeper(array: boolean): ArrayBuffer {
  let t: number[] = [1];
  let cols = column(le32(1));
  for (let i = 0; i < 64; i++) {
    t = array ? [10, ...t] : rec(['a', t]);
    cols = array ? [...column(le32(1)), ...cols] : block(cols);
  }
  return file([['x', t]], [block(cols)]);
}

test('a file made by hand from the specification: the same bytes as the writer, read back', () => {
  // e: Array<enum { A = 0, B = 5 }> = [5, 0, 7]; o: Array<i32 | null | undefined> = [1, null, undefined];
  // w: Set<string> = {'Ā', 'b'} (UTF-16); u: Array<{ k: 'p'; x: f64 } | { k: 'q' }> = [{ k: 'q' }, { k: 'p', x: 1.5 }].
  const shape: Record<string, Shape> = {
    e: { array: { enum: [['A', 0], ['B', 5]] } },
    o: { array: { optional: 'i32', absent: 'both' } },
    w: { set: 'string' },
    u: { array: { union: 'k', variants: [Row(['k', { oneOf: ['p'] }], ['x', 'f64']), Row(['k', { oneOf: ['q'] }])] } },
  };
  const hand = file(
    [
      ['e', [10, 16, ...le32(2), ...text('A'), ...lef64(0), ...text('B'), ...lef64(5)]],
      ['o', [10, 7, 3, 1]],
      ['w', [13, 4]],
      ['u', [10, 14, ...text('k'), ...le32(2), ...rec(['k', [6, 4, ...le32(1), ...text('p')]], ['x', [2]]), ...rec(['k', [6, 4, ...le32(1), ...text('q')]])]],
    ],
    [
      block([...column(le32(3)), ...column([...lef64(5), ...lef64(0), ...lef64(7)])]),
      block([...column(le32(3)), ...column([0b001]), ...column([0b010]), ...column(le32(1))]),
      block([...column(le32(2)), ...column([...le32(1), ...le32(2), 0x00, 0x01, 0x62, 0x00], 2)]),
      // the array's ends; the variant of each value; variant p's field x in its own block; variant q has no field
      block([...column(le32(2)), ...column([...le32(1), ...le32(0)]), ...block(column(lef64(1.5)))]),
    ],
  );
  const state = { e: [5, 0, 7], o: [1, null, undefined], w: new Set(['Ā', 'b']), u: [{ k: 'q' }, { k: 'p', x: 1.5 }] };
  assert.equal(hex(encode(shape, state)), hex(hand));
  assert.equal(show(okOf(decode(shape, hand))), show(state));
  if (process.env.XTR_WRITE_STORE_FIXTURES === '1') writeFileSync(FIXTURES + 'hand.xtrs', u8(hand));
  assert.equal(readFileSync(FIXTURES + 'hand.xtrs').toString('hex'), hex(hand));
});

// ---- damaged, hostile, newer and future files ----

const SMALL_SHAPE: Record<string, Shape> = { n: 'i32', tags: { array: { optional: 'string', absent: 'undefined' } }, t: { table: 'id', row: Row(['id', 'i32'], ['ok', 'bool']) } };
const SMALL_STATE = { n: 7, tags: ['é', undefined], t: [{ id: 3, ok: true }] };

test('a file truncated at any byte, or with any byte changed, is damaged (newer if the change makes a later version)', () => {
  const f = u8(encode(SMALL_SHAPE, SMALL_STATE));
  for (let i = 0; i < f.length; i++) {
    const r = decode(SMALL_SHAPE, f.slice(0, i).buffer);
    assert.ok('cause' in r && r.cause === 'damaged' && r.old === undefined, `cut at ${i}`);
  }
  for (let i = 0; i < f.length; i++) {
    for (const x of [0x01, 0x80, 0xff]) {
      const c = f.slice();
      c[i] ^= x;
      const r = decode(SMALL_SHAPE, c.buffer);
      // The version is read before the checksum: a later version may compute it otherwise.
      const want = new DataView(c.buffer).getUint16(8, true) > 1 ? 'newer' : 'damaged';
      assert.ok('cause' in r && r.cause === want && r.old === undefined, `byte ${i} ^ ${x}`);
    }
  }
});

test('a hostile file (any byte changed and the checksum made right again) never throws, hangs or reads out of bounds', () => {
  const f = u8(encode(SMALL_SHAPE, SMALL_STATE));
  const seen = new Set<string>();
  for (let i = 8; i < f.length; i++) {
    for (const x of [0x01, 0x02, 0x10, 0x80, 0xff, 0x7f]) {
      const c = f.slice();
      c[i] ^= x;
      seen.add(causeOf(decode(SMALL_SHAPE, resealed(c).buffer)));
    }
  }
  assert.ok(seen.has('damaged') && seen.has('newer'));
});

test('fuzz: 3 000 files with every type, one to four random bytes changed and the checksum made right, never throw', () => {
  const shape = all.allShape();
  const f = u8(encode(shape, all.allState()));
  let seed = 7;
  const rnd = (n: number) => {
    seed = (Math.imul(seed, 1103515245) + 12345) | 0;
    return ((seed >>> 8) % n + n) % n;
  };
  const seen: Record<string, number> = {};
  for (let k = 0; k < 3000; k++) {
    const c = f.slice();
    const times = 1 + rnd(4);
    for (let j = 0; j < times; j++) c[24 + rnd(c.length - 24)] = rnd(256);
    for (const app of [shape, { coins: shape.coins, legs: shape.legs }]) {
      const r = decode(app, resealed(c).buffer);
      seen[causeOf(r)] = (seen[causeOf(r)] ?? 0) + 1;
      if ('cause' in r && r.cause !== 'incompatible') assert.equal(r.old, undefined);
    }
  }
  assert.ok(seen.damaged > 0 && seen.ok > 0 && seen.incompatible > 0);
});

test('crafted files: a correct one reads, and huge counts, deep nesting and bad lengths are damaged', () => {
  const ok = file([['x', [10, 3]]], [block([...column(le32(3)), ...column([0b101])])]);
  assert.deepEqual(okOf(decode({ x: { array: 'bool' } }, ok)), { x: [true, false, true] });
  const huge = file([['x', [10, 3]]], [block([...column(le32(0xffffffff)), ...column([0b101])])]);
  assert.equal(causeOf(decode({ x: { array: 'bool' } }, huge)), 'damaged');
  const huge2 = file([['x', [10, ...rec(['b', [3]])]]], [block([...column(le32(0xffffffff)), ...block(column([1]))])]);
  assert.equal(causeOf(decode({ x: { array: Row(['c', opt('f64')]) } }, huge2)), 'damaged');
  const deep = file([['x', [...new Array(100000).fill(10), 3]]], [block([])]);
  assert.equal(causeOf(decode({ x: 'i32' }, deep)), 'damaged');
  assert.equal(causeOf(decode({ x: 'i32' }, file([['x', [8, ...le32(0x7fffffff)]]], [block([])]))), 'damaged');
  const back = file([['x', [10, 4]]], [block([...column(le32(2)), ...column([...le32(2), ...le32(1), 97, 98], 1)])]);
  assert.equal(causeOf(decode({ x: { array: 'string' } }, back)), 'damaged');
  const dup = file([['x', [13, 1]]], [block([...column(le32(2)), ...column([...le32(4), ...le32(4)])])]);
  assert.match((decode({ x: { set: 'i32' } }, dup) as { detail: string }).detail, /repeated/);
  const dupKey = file([['t', [15, ...text('id'), ...rec(['id', [1]])]]], [block([...column(le32(2)), ...block(column([...le32(4), ...le32(4)]))])]);
  assert.match((decode({ t: { table: 'id', row: Row(['id', 'i32']) } }, dupKey) as { detail: string }).detail, /repeated/);
  const range = file([['u', [14, ...text('k'), ...le32(1), ...rec(['k', [6, 4, ...le32(1), ...text('a')]])]]], [block([...column(le32(1))])]);
  assert.match((decode({ u: { union: 'k', variants: [Row(['k', { oneOf: ['a'] }])] } }, range) as { detail: string }).detail, /out of range/);
  // A type whose length in the schema is not its length.
  assert.equal(causeOf(decode({ x: 'i32' }, file([['x', [1, 1]]], [block(column(le32(1)))]))), 'damaged');
});

test('a field the app does not read is skipped by its length: only its block header is checked', () => {
  // r: Array<{ a: i32; gone: i32[] }> with two records, by hand; `gone` as given.
  const make = (goneType: number[], gone: number[]) =>
    file([['r', [10, ...rec(['a', [1]], ['gone', goneType])]]], [block([...column(le32(2)), ...block(column([...le32(1), ...le32(2)])), ...gone])]);
  const wide = { r: { array: Row(['a', 'i32'], ['gone', { array: 'i32' }]) } } as Record<string, Shape>;
  const narrow = { r: { array: Row(['a', 'i32']) } } as Record<string, Shape>;
  const good = make([10, 1], block([...column([...le32(2), ...le32(2)]), ...column([...le32(7), ...le32(8)])]));
  assert.deepEqual(okOf(decode(wide, good)), { r: [{ a: 1, gone: [7, 8] }, { a: 2, gone: [] }] });
  // Ends that go back: damaged where it is read, not looked at where it is skipped.
  const back = make([10, 1], block([...column([...le32(2), ...le32(1)]), ...column([...le32(7), ...le32(8)])]));
  assert.match((decode(wide, back) as { detail: string }).detail, /r\[\]\.gone: the lengths go back/);
  assert.deepEqual(okOf(decode(narrow, back)), { r: [{ a: 1 }, { a: 2 }] });
  // A column of an encoding this version does not know, and field flags: newer where read, ignored where skipped.
  const enc = make([10, 1], block([...column([...le32(2), ...le32(2)]), ...column([...le32(7), ...le32(8)], 9)]));
  assert.equal(causeOf(decode(wide, enc)), 'newer');
  assert.deepEqual(okOf(decode(narrow, enc)), { r: [{ a: 1 }, { a: 2 }] });
  const flags = make([10, 1], block([...column([...le32(2), ...le32(2)]), ...column([...le32(7), ...le32(8)])], 4));
  assert.match((decode(wide, flags) as { detail: string }).detail, /r\[\]\.gone: field flags 0x4/);
  assert.deepEqual(okOf(decode(narrow, flags)), { r: [{ a: 1 }, { a: 2 }] });
  // A type this version does not know, in a record field: ok where skipped, newer where read; the old data leaves it out.
  const later = make([99, 5, 5], block(column([1, 2, 3])));
  assert.deepEqual(okOf(decode(narrow, later)), { r: [{ a: 1 }, { a: 2 }] });
  assert.deepEqual(decode(wide, later), { cause: 'newer', detail: 'r[].gone: a type with the tag 99' });
  assert.deepEqual(decode({ r: { array: Row(['a', 'string']) } }, later), { cause: 'incompatible', detail: 'r[].a: i32 in the file, string in the app', old: { r: [{ a: 1 }, { a: 2 }] } });
  // The block's length is checked even when skipped.
  const long = make([10, 1], [...le32(64), ...le32(0)]);
  assert.match((decode(narrow, long) as { detail: string }).detail, /r\[\]\.gone: the field's length is not valid/);
  const odd = make([10, 1], [...le32(4), ...le32(0), 0, 0, 0, 0, 0, 0, 0, 0]);
  assert.equal(causeOf(decode(narrow, odd)), 'damaged');
  // The same in a table's rows.
  const t = file([['t', [15, ...text('id'), ...rec(['id', [1]], ['x', [99]])]]], [block([...column(le32(1)), ...block(column(le32(4))), ...block(column([5]))])]);
  assert.deepEqual(okOf(decode({ t: { table: 'id', row: Row(['id', 'i32']) } }, t)), { t: new Map([[4, Object.freeze({ id: 4 })]]) });
  // A skipped block holds at least ⌈m / 8⌉ bytes for m values: so 2^32 - 1 records whose only field is skipped are damaged,
  // not built from a few bytes.
  const many = file([['r', [10, ...rec(['b', [3]])]]], [block([...column(le32(0xffffffff)), ...block(column([1]))])]);
  assert.match((decode({ r: { array: Row(['c', opt('f64')]) } }, many) as { detail: string }).detail, /r\[\]\.b: the field is too short for 4294967295 values/);
});

test('future files: what this version does not know is newer where it is needed and ignored where it is not', () => {
  const x = ['x', [1]] as [string, number[]];
  const xBlock = block(column(le32(7)));
  const later = ['later', [99, 1, 2, 3]] as [string, number[]];
  const laterBlock = block(column([1, 2, 3, 4]));
  // An unknown type in a field the app does not have: ok; old data leaves it out. In a field it has: newer.
  assert.deepEqual(okOf(decode({ x: 'i32' }, file([x, later], [xBlock, laterBlock]))), { x: 7 });
  assert.match((decode({ later: 'i32' }, file([x, later], [xBlock, laterBlock])) as { detail: string }).detail, /a type with the tag 99/);
  assert.equal(causeOf(decode({ later: 'i32' }, file([x, later], [xBlock, laterBlock]))), 'newer');
  const inc = decode({ x: 'string' }, file([x, later], [xBlock, laterBlock]));
  assert.deepEqual(inc, { cause: 'incompatible', detail: 'x: i32 in the file, string in the app', old: { x: 7 } });
  assert.equal(causeOf(decode({ x: { typed: 'Int8Array' } }, file([['x', [11, 10]]], [block([])]))), 'newer');
  assert.equal(causeOf(decode({ x: { oneOf: ['a'] } }, file([['x', [6, 9, ...le32(0)]]], [block([])]))), 'newer');
  // Header: a later version, a required flag (compression, encryption…) newer; an optional flag and a longer header ignored.
  assert.deepEqual(decode({ x: 'i32' }, file([x], [xBlock], { version: 2 })), { cause: 'newer', detail: 'format version 2; this app reads version 1' });
  // A later version may change everything after the version: a 12-byte file of version 2 is newer, not damaged.
  assert.equal(causeOf(decode({ x: 'i32' }, resealed(Uint8Array.of(0x58, 0x54, 0x52, 0x53, 0, 0, 0, 0, 2, 0, 9, 9)).buffer)), 'newer');
  assert.equal(causeOf(decode({ x: 'i32' }, file([x], [xBlock], { required: 1 }))), 'newer');
  assert.equal(causeOf(decode({ x: 'i32' }, file([x], [xBlock], { required: 2 }))), 'newer');
  assert.deepEqual(okOf(decode({ x: 'i32' }, file([x], [xBlock], { optional: 0xffffffff }))), { x: 7 });
  assert.deepEqual(okOf(decode({ x: 'i32' }, file([x], [xBlock], { size: 32, extra: [1, 2, 3, 4, 5, 6, 7, 8] }))), { x: 7 });
  // Field flags: newer if the field is read, ignored if not.
  assert.equal(causeOf(decode({ x: 'i32' }, file([x], [block(column(le32(7)), 1)]))), 'newer');
  assert.deepEqual(okOf(decode({ y: 'i32' }, file([x], [block(column(le32(7)), 1)]))), {});
  assert.deepEqual(decode({ x: 'i32' }, new ArrayBuffer(0)), { cause: 'damaged', detail: 'not a store file' });
  assert.equal(causeOf(decode({ x: 'i32' }, file([x], [xBlock], { version: 0 }))), 'damaged');
});

// ---- reference files: written once, never to change ----

const REFERENCES: Record<string, () => { shape: Record<string, Shape>; state: Record<string, unknown>; decoded: Record<string, unknown> }> = {
  'small.xtrs': () => ({ shape: SMALL_SHAPE, state: SMALL_STATE, decoded: { ...SMALL_STATE, t: new Map([[3, Object.freeze({ id: 3, ok: true })]]) } }),
  'table.xtrs': () => {
    const rows = Array.from({ length: 50 }, (_, i) => ({ id: i * 7 - 100, name: i % 5 ? `item ${i}` : `ítem ${i} ☃`, price: i / 3, category: i % 4 }));
    const shape = { items: { table: 'id', row: Row(['id', 'i32'], ['name', 'string'], ['price', 'f64'], ['category', 'i32']) } } as Record<string, Shape>;
    return { shape, state: { items: rows }, decoded: { items: new Map(rows.map((r) => [r.id, Object.freeze(r)])) } };
  },
  'all.xtrs': () => ({ shape: all.allShape(), state: all.allState(), decoded: all.allDecoded() }),
};

test('the reference files: the writer still produces them byte for byte, and the reader still reads them', () => {
  for (const [name, make] of Object.entries(REFERENCES)) {
    const { shape, state, decoded } = make();
    const bytes = encode(shape, state);
    if (process.env.XTR_WRITE_STORE_FIXTURES === '1') writeFileSync(FIXTURES + name, u8(bytes));
    const ref = readFileSync(FIXTURES + name);
    assert.equal(hex(bytes), ref.toString('hex'), name);
    const buf = ref.buffer.slice(ref.byteOffset, ref.byteOffset + ref.byteLength);
    assert.equal(show(okOf(decode(shape, buf))), show(decoded), name);
  }
});

test('the annotated file in docs/store-format.md is small.xtrs, byte for byte', () => {
  const doc = readFileSync(fileURLToPath(new URL('../docs/store-format.md', import.meta.url)), 'utf8');
  const dump = doc.split('<!-- small.xtrs -->')[1].split('```').find((b) => b.startsWith('\noffset'))!;
  const bytesInDoc: number[] = [];
  for (const line of dump.split('\n')) {
    const m = /^0x([0-9a-f]+)\s+([^#]*)#/.exec(line);
    if (!m) continue;
    assert.equal(parseInt(m[1], 16), bytesInDoc.length, `offset of: ${line}`);
    for (const b of m[2].trim().split(/\s+/).filter(Boolean)) bytesInDoc.push(parseInt(b, 16));
  }
  assert.equal(Buffer.from(bytesInDoc).toString('hex'), readFileSync(FIXTURES + 'small.xtrs').toString('hex'));
});

// ---- the same in Hermes ----

const HERMES_SCRIPT = `${ALL}
var f = mods['format.cjs'];
var shape = allShape();
var file = f.encode(shape, allState());
var out = [hex(file), show(f.decode(shape, file).ok)];
var b = mods['bytes.cjs'];
var u = new Uint8Array(f.encode(SMALL, SMALL_STATE));
var causes = [];
function cause(r) { return r.ok ? 'ok' : r.cause; }
function reseal(c) { new DataView(c.buffer).setUint32(4, b.crc32c(c.buffer, 8, c.length), true); return c; }
for (var i = 0; i < u.length; i++) causes.push(cause(f.decode(SMALL, u.slice(0, i).buffer)));
for (var j = 0; j < u.length; j++) {
  var c = u.slice();
  c[j] ^= 0xff;
  causes.push(cause(f.decode(SMALL, c.buffer)));
  if (j >= 8) causes.push(cause(f.decode(SMALL, reseal(c).buffer)));
}
out.push(causes.join(','));
// -0: written as +0 in keys and read as +0 (Set.prototype.add), kept in an f64.
var z = f.decode({ s: { set: 'f64' }, x: 'f64' }, f.encode({ s: { set: 'f64' }, x: 'f64' }, { s: new Set([-0]), x: -0 })).ok;
out.push(show(z));
print(JSON.stringify(out));`;

function sweepNode(): string {
  const u = u8(encode(SMALL_SHAPE, SMALL_STATE));
  const causes: string[] = [];
  for (let i = 0; i < u.length; i++) causes.push(causeOf(decode(SMALL_SHAPE, u.slice(0, i).buffer)));
  for (let j = 0; j < u.length; j++) {
    const c = u.slice();
    c[j] ^= 0xff;
    causes.push(causeOf(decode(SMALL_SHAPE, c.buffer)));
    if (j >= 8) causes.push(causeOf(decode(SMALL_SHAPE, resealed(c).buffer)));
  }
  return causes.join(',');
}

test('Hermes writes the same bytes, reads the same values and finds the same problems as Node, in both versions', () => {
  const shape = all.allShape();
  const z = okOf(decode({ s: { set: 'f64' }, x: 'f64' }, encode({ s: { set: 'f64' }, x: 'f64' }, { s: new Set([-0]), x: -0 })));
  const node = [hex(encode(shape, all.allState())), show(all.allDecoded()), sweepNode(), show(z)];
  assert.equal(show(z), '{s:S{0},x:-0}');
  const script = `${hermesModules()}\nvar SMALL = ${JSON.stringify(SMALL_SHAPE)};\nvar SMALL_STATE = ${JSON.stringify(SMALL_STATE).replace('null', 'undefined')};\n${HERMES_SCRIPT}`;
  let ran = 0;
  for (const v of VERSIONS) {
    if (hermes(v) === undefined) continue;
    assert.deepEqual(JSON.parse(inHermes(script, {}, v)), node, v);
    ran++;
  }
  if (hermes(VERSIONS[0]) !== undefined) assert.equal(ran, VERSIONS.length);
});
