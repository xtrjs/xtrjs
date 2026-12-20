// The shape of a store (docs/store-format.md, "The shape of a store"): what the compiler says about each field's type,
// `Transient<T>` (TSN155), the bit mask of the saved fields, and the internal accessors that read and set every field
// of a compiled store, `#private` ones included (`__storePersist` of store/index.cjs). The end-to-end test takes the
// state of a real compiled store through `encode` and `decode` and into a new instance, in Node and in both Hermes
// versions. And the text: a file with a store keeps its lines and columns.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { analyze, closureHash, fileHash, hashesWithImports, sourceHash, validate } from '../packages/xtrjs/src/compiler/xtr-file.ts';
import { checker } from '../packages/xtrjs/src/compiler/emit.ts';
import { loadProgram } from '../packages/xtrjs/src/compiler/frontend.ts';
import { persistMeta, SHAPE_RULES, storeShape } from '../packages/xtrjs/src/compiler/shape.ts';
import { createHash } from 'node:crypto';
import { transformSource } from '../packages/xtrjs/src/transform.ts';
import { hermes, inHermes } from './hermes.ts';

const require = createRequire(import.meta.url);
const STORE_DIR = fileURLToPath(new URL('../packages/xtrjs/store/', import.meta.url));
const CORE = require('../packages/xtrjs/store/index.cjs');
const FORMAT = require('../packages/xtrjs/store/format.cjs') as {
  encode(shape: unknown, state: Record<string, unknown>): ArrayBuffer;
  decode(shape: unknown, file: ArrayBuffer): { ok?: Record<string, unknown>; cause?: string; detail?: string };
};
const EVERYTHING = fileURLToPath(new URL('./fixtures/store-shape.xtr.ts', import.meta.url));
const VERSIONS = ['260318099.0.5', '260318099.0.9'];
const HEAD = "import { Store, Table, type Transient } from 'xtrjs/store';\n";

type Info = {
  name: string;
  shape: Record<string, unknown>;
  sources: Record<string, string>;
  mask: number;
  read?: (s: unknown) => Record<string, unknown>;
  write?: (s: unknown, v: Record<string, unknown>) => void;
};
const persistOf = (s: unknown): Info => CORE.__storePersist(s);

/** A file on disk (so that the files it imports are found), and its directory. */
function onDisk(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'xtr-shape-'));
  for (const [n, src] of Object.entries(files)) writeFileSync(join(dir, n), src);
  return dir;
}

/** The module of `file` (and of the *.xtr.ts files it imports, from the same directory), evaluated in Node. */
function load(file: string, dev = true, src = readFileSync(file, 'utf8')): Record<string, any> {
  const done = new Map<string, Record<string, unknown>>();
  const one = (f: string, text: string): Record<string, unknown> => {
    if (done.has(f)) return done.get(f)!;
    const js = ts.transpileModule(transformSource(f, text, { dev })!, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
    const module = { exports: {} as Record<string, unknown> };
    done.set(f, module.exports);
    const req = (m: string) => {
      if (m === 'xtrjs/store') return CORE;
      const g = join(f, '..', m.replace(/\.xtr(\.ts)?$/, '') + '.xtr.ts');
      return one(g, readFileSync(g, 'utf8'));
    };
    new Function('require', 'module', 'exports', js)(req, module, module.exports);
    return module.exports;
  };
  return one(file, src);
}

/** The store `name` of a one-file source, as `analyze` describes it. */
function described(src: string, name?: string) {
  const dir = onDisk({ 'a.xtr.ts': src });
  const r = analyze(join(dir, 'a.xtr.ts'), src);
  assert.deepEqual(r.diagnostics.map((d) => `${d.code} ${d.line}:${d.col} ${d.message}`), []);
  const s = name ? r.stores.find((x) => x.name === name)! : r.stores[0];
  return s.persist;
}

const codes = (src: string) => {
  const dir = onDisk({ 'a.xtr.ts': src });
  return analyze(join(dir, 'a.xtr.ts'), src).diagnostics.map((d) => `${d.code} ${d.line}:${d.col}`);
};

const MODE = { oneOf: ['bus', 'walk'] };
const POINT = { record: [['x', 'f64'], ['y', 'f64']] };
const DIR = { enum: [['Up', 0], ['Down', 5], ['Left', 6], ['Back', 5]] };
const LEG = {
  union: 'kind',
  variants: [
    { record: [['kind', { oneOf: ['stop'] }], ['id', 'i32']] },
    { record: [['kind', { oneOf: ['walk'] }], ['m', 'f64'], ['note', { optional: 'string', absent: 'undefined' }]] },
  ],
};

/** The shape of tests/fixtures/store-shape.xtr.ts, field by field. */
const EVERYTHING_SHAPE: [string, unknown][] = [
  ['i', 'i32'], ['f', 'f64'], ['b', 'bool'], ['s', 'string'], ['d', 'date'],
  ['mode', MODE], ['small', { oneOf: [1, 2, 3] }], ['yes', { oneOf: [true] }], ['color', { oneOf: ['g', 'r'] }], ['dir', DIR],
  ['maybe', { optional: 'string', absent: 'undefined' }], ['nul', { optional: MODE, absent: 'null' }], ['both', { optional: 'i32', absent: 'both' }],
  ['at', POINT], ['pair', { tuple: ['i32', 'string'] }], ['list', { array: 'f64' }], ['modes', { array: MODE }],
  ['i8', { typed: 'Int8Array' }], ['u8', { typed: 'Uint8Array' }], ['u8c', { typed: 'Uint8ClampedArray' }], ['i16', { typed: 'Int16Array' }],
  ['u16', { typed: 'Uint16Array' }], ['i32s', { typed: 'Int32Array' }], ['u32', { typed: 'Uint32Array' }], ['f32', { typed: 'Float32Array' }],
  ['f64s', { typed: 'Float64Array' }],
  ['points', { map: 'string', to: POINT }], ['ids', { set: 'i32' }], ['leg', LEG], ['legs', { array: LEG }],
  ['moved', { union: 'dir', variants: [{ record: [['dir', { enum: [['Up', 0]] }], ['n', 'i32']] }, { record: [['dir', { enum: [['Down', 5]] }]] }] }],
  ['byDir', { map: DIR, to: { array: MODE } }],
  ['coins', { table: 'id', row: { record: [['id', 'i32'], ['name', 'string'], ['price', 'f64'], ['mode', { optional: MODE, absent: 'undefined' }], ['dir', DIR]] } }],
  ['tags', { table: 'name', row: { record: [['name', 'string'], ['hits', 'i32'], ['on', 'bool']] } }],
];

// ---- the shape the compiler gives ----

test('shape: every type a store field can have, in declaration order, without the Transient field', () => {
  const p = described(readFileSync(EVERYTHING, 'utf8'));
  assert.deepEqual(p.fields, EVERYTHING_SHAPE.map(([n, s]) => [`#${n}`, s]));
  // 35 fields: the transient one is the 35th and shares bit 30 with the 31st to the 34th, which are saved.
  assert.equal(p.mask, 0x7fffffff);
});

test('shape: the module gives the same shape, by field name, in Debug and in Release', () => {
  for (const dev of [true, false]) {
    const m = load(EVERYTHING, dev);
    const info = persistOf(new m.Everything());
    assert.equal(info.name, 'Everything');
    assert.deepEqual(Object.entries(info.shape), EVERYTHING_SHAPE, dev ? 'debug' : 'release');
    assert.deepEqual(Object.keys(info.sources), EVERYTHING_SHAPE.map(([n]) => n));
    assert.equal(info.sources.i32s, '#i32s');
    assert.ok(Object.isFrozen(info.shape) && Object.isFrozen(info.shape.coins));
    // The same object for each use of a type: Point in `at` and in the Map's values.
    assert.equal((info.shape.points as { to: unknown }).to, info.shape.at);
    assert.equal(persistOf(new m.Everything()), info);
  }
});

test('shape: what cannot be saved is { no } where it is, with a reason', () => {
  const src = `${HEAD}class Pt { x: f64 = 0; }
type H = { name: string; run: (x: f64) => f64 };
export class Nos extends Store {
  #f: (x: f64) => f64 = (x: f64): f64 => x;
  #nf: Intl.NumberFormat = new Intl.NumberFormat('en');
  #p: Pt = new Pt();
  #hs: H[] = [];
  #ok: i32 = 0;
  get n(): f64 { return this.#p.x; }
}
`;
  assert.deepEqual(described(src).fields, [
    ['#f', { no: 'a function' }],
    ['#nf', { no: 'an Intl object' }],
    ['#p', { no: 'a class instance' }],
    ['#hs', { array: { record: [['name', 'string'], ['run', { no: 'a function' }]] } }],
    ['#ok', 'i32'],
  ]);
  // encode names the place and the reason.
  const n = new (load(join(onDisk({ 'n.xtr.ts': src }), 'n.xtr.ts')).Nos)();
  const info = persistOf(n);
  assert.throws(() => FORMAT.encode(info.shape, info.read!(n)), /\[xtr\] persist: f cannot be saved: a function/);
});

test('shape: record and table rows from another module, string and number literals sorted, enums with computed members', () => {
  const dir = onDisk({
    'kinds.xtr.ts': `export enum Bits { A = 1 << 2, B = A | 1, C }\nexport type Coin = { id: i32; mode: 'z' | 'a'; bits: Bits; at?: f64 };\nexport type Spot = { lat: f64; near?: Spot2 };\nexport type Spot2 = { k: Bits };\n`,
    'm.xtr.ts': `import { Store, Table } from 'xtrjs/store';\nimport { type Coin, type Spot, Bits } from './kinds.xtr';\nexport class M extends Store {\n  #coins = new Table<Coin>('id');\n  #spots: Spot[] = [];\n  #b: Bits = Bits.C;\n  #n: -1 | 2.5 | 0 = 0;\n  get n(): i32 { return this.#coins.size; }\n}\n`,
  });
  const r = analyze(join(dir, 'm.xtr.ts'), readFileSync(join(dir, 'm.xtr.ts'), 'utf8'));
  assert.deepEqual(r.diagnostics, []);
  const BITS = { enum: [['A', 4], ['B', 5], ['C', 6]] };
  assert.deepEqual(r.stores[0].persist.fields, [
    ['#coins', { table: 'id', row: { record: [['id', 'i32'], ['mode', { oneOf: ['a', 'z'] }], ['bits', BITS], ['at', { optional: 'f64', absent: 'undefined' }]] } }],
    ['#spots', { array: { record: [['lat', 'f64'], ['near', { optional: { record: [['k', BITS]] }, absent: 'undefined' }]] } }],
    ['#b', BITS],
    ['#n', { oneOf: [-1, 0, 2.5] }],
  ]);
  const m = load(join(dir, 'm.xtr.ts'));
  assert.deepEqual(persistOf(new m.M()).shape.b, BITS);
});

test('shape: generic records, and the same shape when the file is compiled with others (as `build` does)', () => {
  const dir = onDisk({
    'first.xtr.ts': `export type Order = 'walk' | 'bus' | 'tram';\nexport function pick(o: Order): Order { return o === 'tram' ? 'walk' : o; }\n`,
    'g.xtr.ts': `${HEAD}type Box<T> = { v: T; tag: 'tram' | 'bus' };\nexport class G extends Store {\n  #b: Box<f64> = { v: 0, tag: 'bus' };\n  #c: Box<string>[] = [];\n  #m: 'walk' | 'bus' = 'walk';\n  get n(): f64 { return this.#b.v; }\n}\n`,
  });
  const alone = analyze(join(dir, 'g.xtr.ts'), readFileSync(join(dir, 'g.xtr.ts'), 'utf8')).stores[0].persist;
  assert.deepEqual(alone.fields, [
    ['#b', { record: [['v', 'f64'], ['tag', { oneOf: ['bus', 'tram'] }]] }],
    ['#c', { array: { record: [['v', 'string'], ['tag', { oneOf: ['bus', 'tram'] }]] } }],
    ['#m', { oneOf: ['bus', 'walk'] }],
  ]);
  // The other file makes TypeScript create 'walk', 'bus' and 'tram' first, in another order.
  const v = validate([join(dir, 'first.xtr.ts'), join(dir, 'g.xtr.ts')], { jsi: true });
  assert.deepEqual(v.diagnostics, []);
  assert.deepEqual(storeShape(v.emitted!.classes.get('G')!, checker()), alone);
});

test('shape: a type used many times is written once, so the text grows linearly with nesting', () => {
  // T0 = { v: i32 }, Tk = { a: T(k-1); b: T(k-1) }: as a tree, the shape of T20 has 2^20 leaves.
  const types = ['type T0 = { v: i32 };', ...Array.from({ length: 20 }, (_, k) => `type T${k + 1} = { a: T${k}; b: T${k} };`)].join('\n');
  const src = `${HEAD}${types}\nexport class Deep extends Store {\n  #t: T20 = mk();\n  #u: Map<string, T20> = new Map();\n  #n: i32 = 0;\n  get n(): i32 { return this.#n; }\n}\nfunction mk(): T20 { throw new Error('unused'); }\n`;
  const out = transformSource('/app/deep.xtr.ts', src, { dev: true })!;
  const call = out.split('\n').find((l) => l.startsWith('__xtrSC(Deep'))!;
  assert.ok(call.length < 2000, `${call.length} characters`);
  const Deep = load(join(onDisk({ 'deep.xtr.ts': src }), 'deep.xtr.ts')).Deep;
  const info = persistOf(Object.create(Deep.prototype));
  const t = info.shape.t as { record: [string, { record: unknown[] }][] };
  assert.equal(t.record[0][1], t.record[1][1]);
  assert.equal((info.shape.u as { to: unknown }).to, t);
});

test('shape: a type nested more than 64 levels deep cannot be saved', () => {
  const nest = (n: number) => 'f64' + '[]'.repeat(n);
  const src = `${HEAD}export class D extends Store {\n  #ok: ${nest(63)} = [];\n  #deep: ${nest(64)} = [];\n  get n(): i32 { return this.#ok.length; }\n}\n`;
  const f = described(src).fields;
  assert.equal(JSON.stringify(f[0][1]).split('array').length - 1, 63);
  assert.deepEqual(f[1], ['#deep', { no: 'its type is nested more than 64 levels deep' }]);
});

// ---- Transient<T> and TSN155 ----

test('Transient: not in the shape nor in the mask, also renamed and around a table; the store still works', () => {
  const src = `import { Store, Table, type Transient as Keep } from 'xtrjs/store';
type Coin = { id: i32; price: f64 };
export class T extends Store {
  #a: i32 = 0;
  #cache: Keep<Map<string, f64>> = new Map();
  #b = 'x';
  #onTick: Keep<(x: f64) => f64> = (x: f64): f64 => x;
  #seen: Keep<Table<Coin>> = new Table<Coin>('id');
  bump(): void { this.#a++; this.#cache.set('k', this.#onTick(1)); this.#seen.set({ id: 1, price: 2 }); }
  get a(): i32 { return this.#a; }
  get seen(): i32 { return this.#seen.size; }
}
`;
  const p = described(src);
  assert.deepEqual(p.fields, [['#a', 'i32'], ['#b', 'string']]);
  assert.equal(p.mask, 0b101);
  for (const dev of [true, false]) {
    const t = new (load(join(onDisk({ 't.xtr.ts': src }), 't.xtr.ts'), dev).T)();
    t.bump();
    assert.equal(t.seen, 1);
    assert.deepEqual(persistOf(t).read!(t), { a: 1, b: 'x' });
  }
});

test('Transient: the mask is conservative past 31 fields', () => {
  const fields = (k: number, transient: (i: number) => boolean) =>
    Array.from({ length: k }, (_, i) => `  #f${i}: ${transient(i) ? 'Transient<i32>' : 'i32'} = 0;`).join('\n');
  const src = (k: number, t: (i: number) => boolean) => `${HEAD}export class W extends Store {\n${fields(k, t)}\n  get n(): i32 { return this.#f0; }\n}\n`;
  // Fields 30 and up share bit 30: one saved field among them sets it.
  assert.equal(described(src(33, (i) => i === 30 || i === 31)).mask, 0x7fffffff);
  assert.equal(described(src(33, (i) => i >= 30)).mask, 0x3fffffff);
  assert.equal(described(src(33, (i) => i < 30)).mask, 1 << 30);
});

test('TSN155: Transient<T> anywhere but the whole type of an instance field of a store', () => {
  const at = (body: string) => codes(`${HEAD}${body}`);
  assert.deepEqual(at('export function f(x: Transient<f64>): f64 { return x; }\n'), ['TSN155 2:22']);
  assert.deepEqual(at('type R = { a: Transient<f64> };\nexport function f(r: R): f64 { return r.a; }\n'), ['TSN155 2:15']);
  assert.deepEqual(at('class C { #a: Transient<f64> = 0; get a(): f64 { return this.#a; } }\nexport function f(): f64 { return new C().a; }\n'), ['TSN155 2:15']);
  assert.deepEqual(at('export class S extends Store {\n  #a: Transient<f64>[] = [];\n  #b: Transient<i32> | undefined = undefined;\n  get n(): i32 { return this.#a.length; }\n}\n'), ['TSN155 3:7', 'TSN155 4:7']);
  assert.deepEqual(at('export class S extends Store {\n  static readonly K: Transient<i32> = 1;\n  #a: i32 = 0;\n  get n(): i32 { return this.#a; }\n}\n'), ['TSN155 3:22']);
  assert.deepEqual(at('export class S extends Store {\n  #a: Transient<i32> = 0;\n  get n(): i32 { const x: Transient<i32> = this.#a; return x; }\n}\n'), ['TSN155 4:27']);
});

test('the language: a store has only #private fields (TSN090), never generic (TSN091), never a subclass (TSN151)', () => {
  assert.deepEqual(codes(`${HEAD}export class S extends Store {\n  a: i32 = 0;\n}\n`), ['TSN090 3:3']);
  assert.deepEqual(codes(`${HEAD}export class S<T> extends Store {\n  #a: T[] = [];\n  get n(): i32 { return this.#a.length; }\n}\n`), ['TSN091 2:16']);
  assert.deepEqual(codes(`${HEAD}export class S extends Store {\n  #a: i32 = 0;\n}\nexport class U extends S {\n  #b: i32 = 0;\n}\n`).filter((c) => c.startsWith('TSN151')).length > 0, true);
});

test('shape: readonly fields, fields set by the constructor and getters; static fields are not state', () => {
  const src = `${HEAD}export class R extends Store {
  static readonly LIMIT: i32 = 3;
  readonly #id: string;
  #n: i32;
  constructor(id: string, n: i32) { super(); this.#id = id; this.#n = n; }
  get id(): string { return this.#id; }
  get n(): i32 { return this.#n; }
  set n(v: i32) { this.#n = v; }
}
`;
  assert.deepEqual(described(src).fields, [['#id', 'string'], ['#n', 'i32']]);
  const R = load(join(onDisk({ 'r.xtr.ts': src }), 'r.xtr.ts')).R;
  const a = new R('a', 1), b = new R('b', 2);
  const info = persistOf(a);
  info.write!(b, info.read!(a));
  assert.deepEqual([b.id, b.n], ['a', 1]);
});

// ---- the accessors ----

test('accessors: read gives every saved field in order, a table as the twin\'s own Map (no copy)', () => {
  const e = new (load(EVERYTHING).Everything)();
  e.fill();
  const info = persistOf(e);
  const v = info.read!(e);
  assert.deepEqual(Object.keys(v), EVERYTHING_SHAPE.map(([n]) => n));
  assert.equal(v.i, -7);
  assert.ok(Object.is(v.f, -0));
  assert.ok(v.coins instanceof Map);
  assert.deepEqual([...(v.coins as Map<number, unknown>).keys()], [2, 1]);
  assert.ok(Object.isFrozen((v.coins as Map<number, unknown>).get(1)));
  // The same Map each time, and later changes are in it: read never copies the rows.
  assert.equal(info.read!(e).coins, v.coins);
  e.addCoin(7, 1);
  assert.equal((v.coins as Map<number, unknown>).size, 3);
  assert.equal(e.ticks, 5);
});

test('accessors: write sets the given fields only, at once, without a notice; a table is rebuilt through the twin', () => {
  for (const dev of [true, false]) {
    const m = load(EVERYTHING, dev);
    const e = new m.Everything();
    const info = persistOf(e);
    const seen: unknown[] = [];
    CORE.subscribe(e, (s: any) => s.count, (x: unknown) => seen.push(x));
    const coins = new Map([[5, { id: -0, name: 'five', price: 5, dir: 0, extra: 1 }], [3, { id: 3, name: 'three', price: 3, dir: 6 }]]);
    info.write!(e, { i: 9, coins });
    assert.deepEqual(seen, []);
    assert.equal(e.count, 9);
    assert.equal(e.coinCount(), 2);
    const rows = [...(info.read!(e).coins as Map<number, Record<string, unknown>>)];
    // Keys from the rows; i32 -0 stored as 0; declared fields only, frozen, a missing optional as undefined.
    assert.deepEqual(rows.map(([k]) => k), [0, 3]);
    assert.ok(Object.is(rows[0][1].id, 0));
    assert.deepEqual(Object.keys(rows[0][1]), ['id', 'name', 'price', 'mode', 'dir']);
    assert.ok(rows.every(([, r]) => Object.isFrozen(r)));
    assert.equal(info.read!(e).s, '');
    // The table is the same object the members use: a later change through them is in the next read.
    e.addCoin(1, 1);
    assert.equal(e.firstCoinName(), 'c1');
    assert.equal(e.coinCount(), 3);
    // An array of rows works too.
    info.write!(e, { tags: [{ name: 'a', hits: 1, on: false }, { name: 'a', hits: 2, on: true }] });
    assert.deepEqual([...(info.read!(e).tags as Map<string, unknown>).values()], [{ name: 'a', hits: 2, on: true }]);
  }
});

test('accessors: a write that fails changes nothing; an unknown field is an error; a native class has no accessors', () => {
  const m = load(EVERYTHING);
  const e = new m.Everything();
  const info = persistOf(e);
  assert.throws(() => info.write!(e, { i: 4, tags: 7 }), TypeError);
  assert.equal(e.count, 0);
  assert.throws(() => info.write!(e, { i: 4, ticks: 1 }), /\[xtr\] persist: Everything has no saved field "ticks"/);
  assert.throws(() => info.write!(e, { i: 4, nope: 1 }), /no saved field "nope"/);
  assert.equal(e.count, 0);
  // Not a store, or a store class without a shape (written by hand): undefined.
  assert.equal(CORE.__storePersist({}), undefined);
  class Plain extends CORE.Store {}
  assert.equal(CORE.__storePersist(new Plain()), undefined);
  // A JavaScript subclass of a compiled store has its parent's shape.
  class Sub extends m.Everything {}
  assert.equal(persistOf(new Sub()), info);
  // The native class of Release (a class registered with a shape but without the accessor): shape, no read or write.
  class Native extends CORE.Store {}
  CORE.__storeClass(Native, {}, [[['#a', 'i32']], 1]);
  const n = persistOf(new Native());
  assert.deepEqual([n.shape, n.mask, n.read, n.write], [{ a: 'i32' }, 1, undefined, undefined]);
});

// ---- end to end ----

/** A value as JSON, with what JSON loses spelled out: -0, NaN, Infinity, undefined, Map, Set, Date, typed arrays. */
const DUMP = `function dump(v) {
  return JSON.stringify(v, function (k, x) {
    const raw = this[k];
    if (typeof raw === 'number' && (raw !== raw || !isFinite(raw) || Object.is(raw, -0))) return 'num:' + (Object.is(raw, -0) ? '-0' : String(raw));
    if (raw === undefined) return 'undefined';
    if (raw instanceof Map) return { map: Array.from(raw.entries()) };
    if (raw instanceof Set) return { set: Array.from(raw.values()) };
    if (raw instanceof Date) return { date: raw.getTime() };
    if (ArrayBuffer.isView(raw)) return { [raw.constructor.name]: Array.from(raw, (y) => Object.is(y, -0) ? 'num:-0' : y !== y || !isFinite(y) ? 'num:' + y : y) };
    return x;
  });
}`;

/** Fills a store, saves it, loads the file into a new one, and prints both states and what the new one's members say. */
const ROUND_TRIP = `
function roundTrip(Everything, store, format) {
  const a = new Everything();
  a.fill();
  const info = store.__storePersist(a);
  const file = format.encode(info.shape, info.read(a));
  const r = format.decode(info.shape, file);
  if (!r.ok) throw new Error('decode: ' + r.cause + ' ' + r.detail);
  const b = new Everything();
  info.write(b, r.ok);
  return [dump(info.read(a)), dump(info.read(b)), b.coinCount(), b.firstCoinName(), b.ticks, file.byteLength];
}`;

test('end to end in Node: a filled store, saved and loaded into a new one, reads the same', () => {
  for (const dev of [true, false]) {
    const m = load(EVERYTHING, dev);
    const run = new Function('Everything', 'store', 'format', `${DUMP}\n${ROUND_TRIP}\nreturn roundTrip(Everything, store, format);`);
    const [before, after, count, first, ticks] = run(m.Everything, CORE, FORMAT);
    assert.equal(after, before);
    assert.match(before, /"coins":\{"map":\[\[2,\{"id":2,"name":"two"/);
    assert.match(before, /"f":"num:-0"/);
    // The members see the loaded table; the transient field keeps its initial value.
    assert.deepEqual([count, first, ticks], [2, 'one', 0]);
  }
});

/** store/*.cjs as one script for Hermes (`mods['index.cjs']`…), then the compiled module of tests/fixtures/store-shape.xtr.ts. */
function hermesScript(): string {
  const mod = (f: string) => `${JSON.stringify(f)}: function (module, exports, require) {\n${readFileSync(STORE_DIR + f, 'utf8')}\n}`;
  const js = ts.transpileModule(transformSource(EVERYTHING, readFileSync(EVERYTHING, 'utf8'), { dev: true })!, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  return `var mods = (function () {
  var defs = { ${['bytes.cjs', 'format.cjs', 'index.cjs'].map(mod).join(',\n')} };
  var done = {};
  function req(name) {
    var k = name.replace('./', '');
    if (done[k]) return done[k].exports;
    var m = { exports: {} };
    done[k] = m;
    defs[k](m, m.exports, req);
    return m.exports;
  }
  return { store: req('index.cjs'), format: req('format.cjs') };
})();
var compiled = (function () {
  var module = { exports: {} }, exports = module.exports;
  (function (require) {\n${js}\n})(function (s) { if (s === 'xtrjs/store') return mods.store; throw new Error(s); });
  return module.exports;
})();
${DUMP}
${ROUND_TRIP}
print(JSON.stringify(roundTrip(compiled.Everything, mods.store, mods.format)));
`;
}

for (const v of VERSIONS) {
  const skip = hermes(v) === undefined && `no Hermes ${v} on the host (see tests/hermes.ts)`;
  test(`end to end in Hermes ${v}: the same state and the same bytes as in Node`, { skip }, () => {
    const [before, after, count, first, ticks, size] = JSON.parse(inHermes(hermesScript(), {}, v).trim()) as [string, string, number, string, number, number];
    const node = new Function('Everything', 'store', 'format', `${DUMP}\n${ROUND_TRIP}\nreturn roundTrip(Everything, store, format);`)(load(EVERYTHING).Everything, CORE, FORMAT);
    assert.equal(after, before);
    assert.equal(before, node[0]);
    assert.deepEqual([count, first, ticks, size], [node[2], node[3], node[4], node[5]]);
  });
}

// ---- the text ----

test('the text: a store keeps every line and column; the accessor goes at the end of the line that opens the class', () => {
  const src = readFileSync(EVERYTHING, 'utf8');
  const lines = src.split('\n');
  const open = lines.findIndex((l) => l.startsWith('export class Everything'));
  for (const dev of [true, false]) {
    const out = transformSource(EVERYTHING, src, { dev })!.split('\n');
    for (let i = 0; i < lines.length - 1; i++) {
      const want = dev ? lines[i] : lines[i].replace(/^export (?=class )/, '       ');
      if (i === open) assert.ok(out[i].startsWith(want) && out[i].length > want.length, `line ${i + 1}`);
      // A `new Table` becomes `__xT(k)` in its own place (tests/table.test.ts).
      else if (lines[i].includes('new Table')) assert.equal(out[i].length, want.length, `line ${i + 1}`);
      else assert.equal(out[i], want, `line ${i + 1}`);
    }
    assert.match(out[open], /\{ static \[Symbol\.for\('xtr\.io'\)\]\(s: any, v\?: any\): any \{ return v \? \[s\.#i, s\.#f, /);
  }
});

test('the text: a class on one line gets its accessor after its last member, without moving any member', () => {
  const src = `${HEAD}export class One extends Store { #n: i32 = 0; inc(): void { this.#n++; } get n(): i32 { return this.#n; } }\n`;
  const line = src.split('\n')[1];
  const end = line.lastIndexOf(' }');
  for (const dev of [true, false]) {
    const out = transformSource('/app/one.xtr.ts', src, { dev })!.split('\n')[1];
    assert.equal(out.slice(0, end), dev ? line.slice(0, end) : line.slice(0, end).replace(/^export /, '       '));
    assert.ok(out.endsWith("; static [Symbol.for('xtr.io')](s: any, v?: any): any { return v ? [s.#n] = v : [s.#n]; } }"), out);
    const One = load(join(onDisk({ 'one.xtr.ts': src }), 'one.xtr.ts'), dev).One;
    const o = new One();
    o.inc();
    assert.deepEqual(persistOf(o).read!(o), { n: 1 });
  }
});

test('the text: a file without stores has no accessor and no shape', () => {
  const src = 'export class P { #x: f64 = 0; get x(): f64 { return this.#x; } }\nexport function f(): f64 { return 1; }\n';
  for (const dev of [true, false]) assert.ok(!transformSource('/app/p.xtr.ts', src, { dev })!.includes('xtr.io'));
});

// ---- the same shape in every build, in the fingerprint, and the accessor after any member ----

/** Every order of a list. */
function orders<T>(xs: T[]): T[][] {
  return xs.length <= 1 ? [xs] : xs.flatMap((x, i) => orders([...xs.slice(0, i), ...xs.slice(i + 1)]).map((o) => [x, ...o]));
}

test('shape: a union is the same alone and compiled with other files in any order: variants by tag, the tag by name', () => {
  const dir = onDisk({
    'types.xtr.ts': [
      "export type A = { kind: 'a'; x: f64 };",
      "export type B = { kind: 'b'; y: string };",
      // Two fields tell P and Q apart: the compiler takes the first one of the union it registers first.
      "export type P = { n: 2; k: 'y' };",
      "export type Q = { k: 'x'; n: 1 };",
      'export enum E { Z = 9, M = 3 }',
      'export type Zz = { e: E.Z; z: i32 };',
      'export type Mm = { e: E.M };',
      "export type T = { ok: true; v: i32 };",
      "export type F = { ok: false; why: string };",
      '',
    ].join('\n'),
    // The other order of each union, registered first when this file comes first.
    'other.xtr.ts': `import { type A, type B, type P, type Q, type Zz, type Mm, type T, type F } from './types.xtr';\nexport type AB = A | B;\nexport type PQ = P | Q;\nexport type ZM = Zz | Mm;\nexport type TF = T | F;\nexport function f(v: AB, w: PQ, z: ZM, t: TF): f64 { return v.kind === 'a' ? v.x : w.n + z.e + (t.ok ? 1 : 0); }\n`,
    's.xtr.ts': `import { Store } from 'xtrjs/store';\nimport { type A, type B, type P, type Q, type Zz, type Mm, type T, type F } from './types.xtr';\nexport class S extends Store {\n  #x: B | A = { kind: 'a', x: 1 };\n  #y: Q | P = { k: 'x', n: 1 };\n  #z: Mm | Zz = { e: 3 };\n  #t: F | T = { ok: true, v: 1 };\n  get n(): f64 { return this.#x.kind === 'a' ? this.#x.x : 0; }\n}\n`,
  });
  const S_FILE = join(dir, 's.xtr.ts');
  const text = readFileSync(S_FILE, 'utf8');
  const want = [
    ['#x', { union: 'kind', variants: [{ record: [['kind', { oneOf: ['a'] }], ['x', 'f64']] }, { record: [['kind', { oneOf: ['b'] }], ['y', 'string']] }] }],
    ['#y', { union: 'k', variants: [{ record: [['k', { oneOf: ['x'] }], ['n', { oneOf: [1] }]] }, { record: [['n', { oneOf: [2] }], ['k', { oneOf: ['y'] }]] }] }],
    ['#z', { union: 'e', variants: [{ record: [['e', { enum: [['M', 3]] }]] }, { record: [['e', { enum: [['Z', 9]] }], ['z', 'i32']] }] }],
    ['#t', { union: 'ok', variants: [{ record: [['ok', { oneOf: [false] }], ['why', 'string']] }, { record: [['ok', { oneOf: [true] }], ['v', 'i32']] }] }],
  ];
  const alone = analyze(S_FILE, text);
  assert.deepEqual(alone.diagnostics, []);
  assert.deepEqual(alone.stores[0].persist.fields, want);
  const files = ['types.xtr.ts', 'other.xtr.ts', 's.xtr.ts'].map((f) => join(dir, f));
  // What Metro checks (the wrapper's fingerprint of s, mixed with that of types.xtr.ts) is what `build` records.
  const metro = closureHash(fileHash(text, true), [sourceHash(readFileSync(files[0], 'utf8'))]);
  for (const order of orders(files)) {
    const v = validate(order, { jsi: true });
    assert.deepEqual(v.diagnostics, []);
    const built = storeShape(v.emitted!.classes.get('S')!, checker());
    assert.deepEqual(built.fields, want, order.join());
    assert.equal(persistMeta(built), persistMeta(alone.stores[0].persist));
    assert.equal(hashesWithImports(loadProgram(order).program).get(S_FILE), metro, order.join());
  }
});

test('fingerprint: a file with stores covers the version of the shape rules, the same in the wrapper and in `build`; others keep their own', () => {
  const store = `${HEAD}export class S extends Store {\n  #a: 'x' | 'y' = 'x';\n  get n(): i32 { return 0; }\n}\n`;
  const plain = 'export function f(x: f64): f64 { return x * 2; }\n';
  const dir = onDisk({ 's.xtr.ts': store, 'p.xtr.ts': plain });
  const own = (out: string) => /const __xtrH: string = "([0-9a-f]{16})";/.exec(out)![1];
  const hashes = hashesWithImports(loadProgram([join(dir, 's.xtr.ts'), join(dir, 'p.xtr.ts')]).program);
  // Without stores: the text's, as before.
  assert.equal(own(transformSource(join(dir, 'p.xtr.ts'), plain, { dev: false })!), sourceHash(plain));
  assert.equal(hashes.get(join(dir, 'p.xtr.ts')), sourceHash(plain));
  // With stores: the text and the version of the rules that give it its shape (a function of the text and the compiler).
  const h = sourceHash(`${store}\0shape ${SHAPE_RULES}`);
  assert.equal(own(transformSource(join(dir, 's.xtr.ts'), store, { dev: false })!), h);
  assert.equal(hashes.get(join(dir, 's.xtr.ts')), h);
});

test('fingerprint: as Metro caches it, a store whose imported enum changes still matches what `build` records', () => {
  const dir = onDisk({
    'k.xtr.ts': 'export enum K { A, B }\nexport function f(): f64 { return 1; }\n',
    's.xtr.ts': `import { Store } from 'xtrjs/store';\nimport { K } from './k.xtr';\nexport class S extends Store {\n  #k: K = K.A;\n  get n(): f64 { return this.#k; }\n}\n`,
  });
  const S_FILE = join(dir, 's.xtr.ts'), K_FILE = join(dir, 'k.xtr.ts');
  // Metro transforms s once and keeps that output while the text of s does not change.
  const cached = transformSource(S_FILE, readFileSync(S_FILE, 'utf8'), { dev: false })!;
  writeFileSync(K_FILE, 'export enum K { A, B, C }\nexport function f(): f64 { return 1; }\n');
  // k is transformed again; at run time the wrapper of s mixes its own fingerprint with the one k exports.
  const ownS = /__xtrMix\("([0-9a-f]{16})" \+ ':'/.exec(cached)![1];
  const ownK = /const __xtrH: string = "([0-9a-f]{16})";/.exec(transformSource(K_FILE, readFileSync(K_FILE, 'utf8'), { dev: false })!)![1];
  const built = hashesWithImports(loadProgram([K_FILE, S_FILE]).program);
  assert.equal(closureHash(ownS, [ownK]), built.get(S_FILE));
  assert.equal(ownS, fileHash(readFileSync(S_FILE, 'utf8'), true));
});

const RULES = fileURLToPath(new URL('./fixtures/store-rules.xtr.ts', import.meta.url));
const MIXED = 'members of a numeric enum mixed with numbers or with members of another enum: saved by value, a member would load as another one after the enum is renumbered; use members of one enum, or numbers';
const MIXED_TAGS = 'a union whose variants are told apart only by members of a numeric enum mixed with numbers or with members of another enum: saved by value, a variant would load as another one after the enum is renumbered; tag every variant with a member of one enum, or with a number or a string';

test('shape: the reference store of the rules (tests/fixtures/store-rules.xtr.ts), field by field', () => {
  const PT = { record: [['x', 'f64'], ['y', 'f64']] };
  assert.deepEqual(described(readFileSync(RULES, 'utf8')).fields, [
    ['#sorted', { union: 'k', variants: [{ record: [['k', { oneOf: ['b'] }]] }, { record: [['k', { oneOf: ['m'] }], ['p', PT]] }, { record: [['k', { oneOf: ['z'] }], ['a', 'i32']] }] }],
    ['#bool', { union: 'ok', variants: [{ record: [['ok', { oneOf: [false] }], ['why', 'string']] }, { record: [['ok', { oneOf: [true] }], ['v', 'i32']] }] }],
    ['#two', { union: 'k', variants: [{ record: [['k', { oneOf: ['x'] }], ['n', { oneOf: [1] }]] }, { record: [['n', { oneOf: [2] }], ['k', { oneOf: ['y'] }]] }] }],
    ['#oneKind', { union: 's', variants: [{ record: [['e', { enum: [['X', 1]] }], ['s', { oneOf: ['a'] }]] }, { record: [['e', { enum: [['A', 3]] }], ['s', { oneOf: ['b'] }]] }] }],
    ['#mixed', { no: MIXED_TAGS }],
    ['#alias', { union: 'd', variants: [{ record: [['d', { enum: [['Up', 0]] }], ['n', 'i32']] }, { record: [['d', { enum: [['Down', 5]] }]] }] }],
    ['#lits', { oneOf: ['a', 'b', 'c'] }],
    ['#nums', { oneOf: [-1, 3, Infinity] }],
    ['#odd', { enum: [['Nan', NaN], ['Inf', Infinity], ['Neg', -Infinity]] }],
    ['#dup', { enum: [['Down', 5], ['Back', 5], ['Up', 0]] }],
    ['#mixedField', { no: MIXED }],
    ['#twoEnums', { no: MIXED }],
    ['#count', 'f64'], ['#name', 'string'], ['#on', 'bool'], ['#lit', { oneOf: [2] }],
    ['#shared', { map: 'string', to: PT }],
    ['#more', { array: PT }],
  ]);
});

test('fingerprint: SHAPE_RULES is raised whenever the shape of a reference store changes', () => {
  // The SHA-256 of the shape texts of tests/fixtures/store-shape.xtr.ts (every type) and store-rules.xtr.ts (every rule)
  // under each version of the rules. When the compiler gives them another shape, raise SHAPE_RULES in shape.ts and add
  // the new hash here: an unchanged file then gets another fingerprint, and a bundle never uses native code that
  // describes its stores otherwise.
  const KNOWN: Record<number, string> = { 1: '3503130f5b859799' };
  const text = [EVERYTHING, RULES].map((f) => persistMeta(analyze(f, readFileSync(f, 'utf8')).stores[0].persist)).join('\n');
  assert.equal(createHash('sha256').update(text).digest('hex').slice(0, 16), KNOWN[SHAPE_RULES], `SHAPE_RULES ${SHAPE_RULES}`);
});

test('shape: a numeric enum member is never saved by value alone: mixed with numbers or another enum, it is { no }', () => {
  // `D` renumbered (`A = 7, B = 3`) would load a saved D.A as D.B: the shape keeps the names, or refuses.
  const src = `${HEAD}enum D { A = 3, B = 7 }\nenum E { X = 1, Y = 2 }\ntype R = { a: 1 | D.A; b: (D.A | E.X)[] };\ntype U = { k: 1 } | { k: D.A; v: i32 } | { k: D.B; v: i32 };\ntype U3 = { k: D.A } | { k: E.X };\nexport class S extends Store {\n  #r: R = { a: 1, b: [] };\n  #m: Map<D.A | 2, D.B | E.Y> = new Map();\n  #s: Set<E.X | 0> = new Set();\n  #o: (D.A | 5) | undefined = undefined;\n  #one: D.A | D.B = D.A;\n  #u: U = { k: 1 };\n  #u3: U3 = { k: D.A };\n  get n(): i32 { return 0; }\n}\n`;
  assert.deepEqual(described(src).fields, [
    ['#r', { record: [['a', { no: MIXED }], ['b', { array: { no: MIXED } }]] }],
    ['#m', { map: { no: MIXED }, to: { no: MIXED } }],
    ['#s', { set: { no: MIXED } }],
    ['#o', { optional: { no: MIXED }, absent: 'undefined' }],
    ['#one', { enum: [['A', 3], ['B', 7]] }],
    ['#u', { no: MIXED_TAGS }],
    ['#u3', { no: MIXED_TAGS }],
  ]);
});

test('TSN121: records that a literal and an enum member of the same value do not tell apart, without a crash', () => {
  const src = `${HEAD}enum D { A = 3, B = 4 }\ntype U = { k: 3; x: i32 } | { k: D.A };\nexport class S extends Store {\n  #u: U = { k: 3, x: 1 };\n  get n(): i32 { return this.#u.k === 3 ? 1 : 0; }\n  m(): void { const w: U = { k: D.A }; this.#u = w; }\n}\n`;
  assert.deepEqual(codes(src), ['TSN121 3:10']);
});

test('TSN155: on the result of a getter, and inside another type, it says where', () => {
  const r = analyze(join(onDisk({ 'a.xtr.ts': '' }), 'a.xtr.ts'), `${HEAD}export class S extends Store {\n  #a: i32 = 0;\n  get n(): Transient<i32> { return this.#a; }\n  m(): i32 { const xs = new Map<string, Transient<i32>>(); return xs.size; }\n}\n`).diagnostics;
  assert.deepEqual(r.map((d) => `${d.code} ${d.line}:${d.col} ${d.message.split(':')[0]}`), [
    'TSN155 4:12 `Transient<i32>` on the result of a function, a method or a getter',
    'TSN155 5:41 `Transient<i32>` inside another type',
  ]);
});

test('shape: a field without an annotation has the base type of its value; a literal annotation stays a literal', () => {
  const src = (k: string, r: string) => `${HEAD}enum Dir { Up, Down }\nexport class S extends Store {\n  #b = false;\n  #s = '';\n  #n = 0;\n  readonly #k = ${k};\n  readonly #r = ${r};\n  readonly #t = true;\n  readonly #neg = -1;\n  readonly #lit: 1 = 1;\n  readonly #word: 'x' = 'x';\n  readonly #no: false = false;\n  readonly #d: Dir.Up = Dir.Up;\n  #e: Dir = Dir.Up;\n  get n(): i32 { return 0; }\n}\n`;
  const p = described(src("'x'", '5'));
  assert.deepEqual(p.fields, [
    ['#b', 'bool'], ['#s', 'string'], ['#n', 'f64'], ['#k', 'string'], ['#r', 'f64'], ['#t', 'bool'], ['#neg', 'f64'],
    ['#lit', { oneOf: [1] }], ['#word', { oneOf: ['x'] }], ['#no', { oneOf: [false] }], ['#d', { enum: [['Up', 0]] }], ['#e', { enum: [['Up', 0], ['Down', 1]] }],
  ]);
  // Another constant in an update: the same shape, so a saved file still loads.
  assert.equal(persistMeta(described(src("'other'", '6'))), persistMeta(p));
});

test('shape: NaN and ±Infinity in an enum and in a literal survive the generated text', () => {
  const src = `${HEAD}enum Nn { A = 0 / 0, B = 1 }\nenum Inf { P = 1 / 0, M = -1 / 0, Z = 0 }\ntype Tagged = { k: Nn.A; v: i32 } | { k: Nn.B };\nexport class S extends Store {\n  #nan: Nn = Nn.A;\n  #inf: Inf = Inf.P;\n  #big: 1e999 | 1 = 1;\n  #small: -1e999 | 2 = 2;\n  #tag: Tagged = { k: Nn.B };\n  set(): void { this.#big = 1e999; this.#small = -1e999; this.#tag = { k: Nn.A, v: 3 }; }\n  get n(): i32 { return 0; }\n}\n`;
  const want = [
    ['#nan', { enum: [['A', NaN], ['B', 1]] }],
    ['#inf', { enum: [['P', Infinity], ['M', -Infinity], ['Z', 0]] }],
    ['#big', { oneOf: [1, Infinity] }],
    ['#small', { oneOf: [-Infinity, 2] }],
    // The variants by the value of their tag, NaN last.
    ['#tag', { union: 'k', variants: [{ record: [['k', { enum: [['B', 1]] }]] }, { record: [['k', { enum: [['A', NaN]] }], ['v', 'i32']] }] }],
  ];
  const p = described(src);
  assert.deepEqual(p.fields, want);
  assert.equal(
    persistMeta(p),
    '[[["#nan",{"enum":[["A",0/0],["B",1]]}],["#inf",{"enum":[["P",1/0],["M",-1/0],["Z",0]]}],["#big",{"oneOf":[1,1/0]}],["#small",{"oneOf":[-1/0,2]}],' +
      '["#tag",{"union":"k","variants":[{"record":[["k",{"enum":[["B",1]]}]]},{"record":[["k",{"enum":[["A",0/0]]}],["v","i32"]]}]}]],31]',
  );
  for (const dev of [true, false]) {
    const S = load(join(onDisk({ 's.xtr.ts': src }), 's.xtr.ts'), dev).S;
    const a = new S();
    a.set();
    const info = persistOf(a);
    assert.deepEqual(Object.entries(info.shape), want.map(([k, v]) => [(k as string).slice(1), v]));
    const back = FORMAT.decode(info.shape, FORMAT.encode(info.shape, info.read!(a)));
    assert.deepEqual(back.ok, { nan: NaN, inf: Infinity, big: Infinity, small: -Infinity, tag: { k: NaN, v: 3 } });
  }
  // -0 is not an enum value (the format has none): the compiler already rejects such a member.
  assert.deepEqual(codes(`${HEAD}enum Z { M = -0, P = 1 }\nexport class S extends Store {\n  #z: Z = Z.P;\n  get n(): i32 { return 0; }\n}\n`), ['TSN099 2:14']);
});

test('shape: a tag written with an enum member that shares its value is the first member with it, in declaration order', () => {
  const src = `${HEAD}enum Dir { Up, Down = 5, Back = 5 }\nenum Rev { Back = 5, Down = 5, Up = 0 }\ntype Moved = { dir: Dir.Up } | { dir: Dir.Back; n: i32 };\ntype Turned = { dir: Rev.Down } | { dir: Rev.Up };\nexport class S extends Store {\n  #m: Moved = { dir: Dir.Back, n: 1 };\n  #t: Turned = { dir: Rev.Up };\n  get n(): i32 { return 0; }\n}\n`;
  assert.deepEqual(described(src).fields, [
    ['#m', { union: 'dir', variants: [{ record: [['dir', { enum: [['Up', 0]] }]] }, { record: [['dir', { enum: [['Down', 5]] }], ['n', 'i32']] }] }],
    ['#t', { union: 'dir', variants: [{ record: [['dir', { enum: [['Up', 0]] }]] }, { record: [['dir', { enum: [['Back', 5]] }]] }] }],
  ]);
});

test('TSN155: in a type alias it is one error, where the alias is; parentheses around the whole type are the whole type', () => {
  const alias = analyze(join(onDisk({ 'a.xtr.ts': '' }), 'a.xtr.ts'), `${HEAD}type Tr = Transient<i32>;\nexport class S extends Store {\n  #a: Tr = 0;\n  get n(): i32 { return this.#a; }\n}\n`).diagnostics;
  assert.deepEqual(alias.map((d) => `${d.code} ${d.line}:${d.col}`), ['TSN155 2:11']);
  assert.match(alias[0].message, /^`Transient<i32>` in the type alias `Tr` \(write it on the field itself\): /);
  const src = `${HEAD}type Coin = { id: i32 };\nexport class S extends Store {\n  #a: (Transient<i32>) = 0;\n  #c: (Transient<(Table<Coin>)>) = new Table<Coin>('id');\n  #b: i32 = 0;\n  get n(): i32 { return (this.#a + this.#b + this.#c.size) | 0; }\n}\n`;
  const p = described(src);
  assert.deepEqual([p.fields, p.mask], [[['#b', 'i32']], 0b100]);
});

test('the text: the accessor after the last member of a class on one line, whatever that member is', () => {
  const cases = [
    'export class S extends Store { get n(): i32 { return this.#a } #a: i32 = 0 }',
    'export class S extends Store { get n(): i32 { return this.#a } #a: i32 = 0; }',
    'export class S extends Store { #a: i32 = 0; get n(): i32 { return this.#a } }',
    'export class S extends Store { #a: i32 = 0; get n(): i32 { return this.#a } set n(v: i32) { this.#a = v } }',
    'export class S extends Store { #a: i32 = 0; inc(): void { this.#a = (this.#a + 1) | 0 } }',
    'export class S extends Store { get n(): i32 { return this.#a } #a: i32 = 0 /* the count */ }',
    'export class S extends Store { get n(): i32 { return this.#a } #a: i32 = 0; /* the count */ }',
    'export class S extends Store { get n(): i32 { return this.#a } #a: i32 = 0 } // the count',
    'export class S extends Store { get n(): i32 { return this.#a } #a: i32 = 0; static readonly K: i32 = 1 }',
    'export class S extends Store { get n(): i32 { return this.#a } #a: i32 = 0;; }',
    // Something after the `{`: after the last member, on another line.
    'export class S extends Store { // the count\n  #a: i32 = 0\n  get n(): i32 { return this.#a } // read it\n}',
    'export class S extends Store { /* the count */\n  get n(): i32 { return this.#a }\n  #a: i32 = 0 // last\n}',
  ];
  for (const c of cases) {
    const src = `${HEAD}${c}\n`;
    for (const dev of [true, false]) {
      const out = transformSource('/app/s.xtr.ts', src, { dev })!;
      const errors = ts.transpileModule(out, { reportDiagnostics: true, compilerOptions: { target: ts.ScriptTarget.ES2022 } }).diagnostics!;
      assert.deepEqual(errors.map((d) => ts.flattenDiagnosticMessageText(d.messageText, '\n')), [], `${c} (${dev ? 'dev' : 'release'})`);
      // Nothing before the accessor moves; a comment after the last member stays after it.
      const at = out.indexOf("; static [Symbol.for('xtr.io')]");
      assert.ok(at > 0, c);
      const before = out.slice(0, at);
      assert.equal(before, (dev ? src : src.replace('export class', '       class')).slice(0, at), c);
      const S = load(join(onDisk({ 's.xtr.ts': src }), 's.xtr.ts'), dev).S;
      const a = new S(), b = new S();
      persistOf(a).write!(b, { a: 7 });
      assert.deepEqual(persistOf(a).read!(b), { a: 7 }, c);
    }
  }
});
