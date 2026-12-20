// Table<T>, Row<T> and Rows<T> of `xtrjs/store` in the compiler: their types, their rules (TSN152, TSN153, TSN154), the
// generated module, which builds the JavaScript twin of each table with its row shape, and the Rust of the operations
// and queries: tests/fixtures/market.xtr.ts in both builds through the real bridge (Debug, the twin; Release, Rust).
import '../packages/xtrjs/types/runtime.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { validate } from '../packages/xtrjs/src/compiler/xtr-file.ts';
import { transformSource } from '../packages/xtrjs/src/transform.ts';
import { cargoCheck } from './support.ts';
import { hermes } from './hermes.ts';
import { linked, runner, runScript } from './bridge.ts';

const IMPORT = "import { Store, Table, type Row, type Rows } from 'xtrjs/store';\n";
const COIN = 'export type Coin = { id: i32; name: string; price: f64 };\n';

function validateSrc(src: string) {
  const dir = mkdtempSync(join(tmpdir(), 'xtr-table-'));
  const file = join(dir, 'f.xtr.ts');
  writeFileSync(file, src);
  return validate([file], { jsi: true });
}
const diagnosticsOf = (src: string) => validateSrc(src).diagnostics;
const show = (ds: { code: string; line: number; message: string }[]) => JSON.stringify(ds.map((d) => `${d.code} ${d.line} ${d.message}`), null, 1);

/** No diagnostics, and the Rust builds (`cargo check`). */
function compiles(src: string) {
  const r = validateSrc(src);
  assert.deepEqual(r.diagnostics.map((d) => `${d.code} ${d.line} ${d.message}`), []);
  const check = cargoCheck(r.emitted!.code);
  assert.ok(check.ok, check.stderr);
  return r.emitted!.code;
}

// The class of section 3 of the store design.
const MARKET = `${IMPORT}${COIN}
export class Market extends Store {
  #coins = new Table<Coin>('id');
  #onlyCheap = false;

  load(json: string): void { this.#coins.replaceAll(JSON.parse(json) as Coin[]); }
  setPrice(id: i32, price: f64): boolean { return this.#coins.patch(id, { price }); }
  applyTick(ids: Int32Array, prices: Float64Array): void {
    for (let i: i32 = 0; i < ids.length && i < prices.length; i++) this.#coins.patch(ids[i], { price: prices[i] });
  }
  toggleCheap(): void { this.#onlyCheap = !this.#onlyCheap; }

  get size(): i32 { return this.#coins.size; }
  coin(id: i32): Row<Coin> | undefined { return this.#coins.get(id); }
  top(n: i32): Rows<Coin> {
    return this.#coins.rows()
      .filter((c) => !this.#onlyCheap || c.price < 10)
      .sort((a, b) => b.price - a.price)
      .slice(0, n);
  }
}
`;

test('table: the Market class of the design compiles to Rust', () => {
  compiles(MARKET);
});

test('table: the key in the type, an annotated field and a renamed import are the same table', () => {
  const rust = (src: string) => {
    const r = validateSrc(src);
    assert.deepEqual(r.diagnostics.map((d) => `${d.code} ${d.line} ${d.message}`), []);
    return r.emitted!.code;
  };
  const base = rust(MARKET);
  assert.equal(rust(MARKET.replace("new Table<Coin>('id')", "new Table<Coin, 'id'>('id')")), base);
  assert.equal(rust(MARKET.replace("#coins = new Table<Coin>('id');", "#coins: Table<Coin, 'id'> = new Table('id');")), base);
  assert.equal(rust(MARKET.replace("#coins = new Table<Coin>('id');", "#coins: Table<Coin> = new Table<Coin>('id');")), base);
  assert.equal(rust(MARKET.replace('Table, type Row', 'Table as T, type Row').replace("new Table<Coin>('id')", "new T<Coin>('id')")), base);
});

test('table: a class of the file named `Table` is still the file\'s own', () => {
  const src = `class Table { n: f64 = 0; }\nexport function f(): f64 { const t = new Table(); return t.n; }`;
  assert.deepEqual(diagnosticsOf(src).map((d) => d.code), []);
});

const STORE = (body: string, extra = '') => `${IMPORT}${COIN}${extra}export class M extends Store {\n  #coins = new Table<Coin>('id');\n${body}\n}\n`;

const ACCEPTED: [string, string][] = [
  ['a string key', `${IMPORT}type Tag = { name: string; n: i32 };\nexport class M extends Store { #t = new Table<Tag>('name'); has(k: string): boolean { return this.#t.has(k); } }`],
  ['an optional flat field, and patch setting it to undefined explicitly', `${IMPORT}type C = { id: i32; note?: string; p: f64 };\nexport class M extends Store { #t = new Table<C>('id'); clear(id: i32): boolean { return this.#t.patch(id, { note: undefined }); } }`],
  ['patch with a shorthand and an expression', STORE('  set(id: i32, price: f64): boolean { return this.#coins.patch(id, { price, name: "x" }); }')],
  ['enum and literal fields', `${IMPORT}enum Side { Buy, Sell }\ntype O = { id: i32; side: Side; kind: 'a' | 'b' };\nexport class M extends Store { #t = new Table<O>('id'); n(): i32 { return this.#t.size; } }`],
  ['Row and Rows as locals and parameters of a private method', STORE('  #best(r: Rows<Coin>): Row<Coin> | undefined { return r[0]; }\n  best(): f64 { const rs: Rows<Coin> = this.#coins.rows(); const b = this.#best(rs); return b ? b.price : 0; }')],
  ['Row as a parameter of a function of the file that is not exported', STORE('  first(): f64 { const r = this.#coins.get(1); return r ? priceOf(r) : 0; }', 'function priceOf(r: Row<Coin>): f64 { return r.price; }\n')],
  ['Rows as the result of an exported function that takes the store', STORE('  all(): Rows<Coin> { return this.#coins.rows(); }', '') + 'export function cheap(m: M): Rows<Coin> { return m.all().filter((c) => c.price < 1); }\n'],
  ['length, an index, for…of, map and reduce on Rows', STORE('  sum(): f64 { const rs = this.#coins.rows(); let s: f64 = rs.length; for (const r of rs) s += r.price; s += rs.map((r) => r.price).length; return rs.reduce((a: f64, r) => a + r.price, s) + (rs.length > 0 ? rs[0].price : 0); }')],
  ['a callback with the index', STORE('  even(): Rows<Coin> { return this.#coins.rows().filter((r, i) => i % 2 === 0); }')],
  ['a public member and an exported function that return a row as the plain record (JavaScript gets a copy)', STORE('  coin(id: i32): Coin | undefined { return this.#coins.get(id); }\n  get first(): Coin | undefined { return this.#coins.rows()[0]; }', '') + 'export function best(m: M): Coin | undefined { return m.coin(1); }\n'],
  ['a row read by helpers that destructure the record', STORE('  f(): f64 { const r = this.#coins.get(1); return r ? price(r) + this.#p(r) : 0; }\n  #p(c: Coin): f64 { const { price, id } = c; return price + id; }', 'function price(c: Coin): f64 { const { price } = c; return price; }\n')],
  ['a public member that returns an asserted row as the plain record', STORE('  casted(): Coin { return this.#coins.get(1)! as Coin; }\n  pick1(): Coin | undefined { return (this.#coins.get(1) as Coin | undefined); }')],
  ['a row read by a function of the file that only reads the record', STORE('  f(): f64 { const r = this.#coins.get(1); return r ? price(r) + this.#p(r) : 0; }\n  #p(c: Coin): f64 { return c.price * 2; }', 'function price(c: Coin): f64 { return c.price + c.id; }\n')],
  ['set with a row, a spread copy and a reduce that keeps the best row', STORE('  f(): f64 { const r = this.#coins.get(1); if (r) { this.#coins.set(r); const c: Coin = { ...r }; c.price = 2; } const rs = this.#coins.rows(); if (rs.length < 1) return 0; const b = rs.reduce((x: Row<Coin>, y) => (y.price > x.price ? y : x), rs[0]); return b.price; }')],
  ['JSON.stringify and console.log of a row', STORE('  f(): string { const r = this.#coins.get(1); if (r) { console.log(r); return JSON.stringify(r); } return ""; }')],
  ['a key from an Int32Array, a length, a bitwise expression, i32(x) and an i32 field', STORE('  #sel: i32 = 0;\n  f(ids: Int32Array, x: f64): boolean { return this.#coins.has(ids[0] ?? -1) || this.#coins.has(ids.length) || this.#coins.has(ids[1] | 0) || this.#coins.has(i32(x)) || this.#coins.has(this.#sel); }')],
  ['a key from a row, a loop over i32 and a callback', STORE('  f(ids: i32[], c: Coin): i32 { let n: i32 = 0; const r = this.#coins.get(c.id); if (r && this.#coins.has(r.id)) n = 1; for (const id of ids) this.#coins.remove(id); ids.forEach((id) => { this.#coins.remove(id); }); const k = 3; return (this.#coins.pick([1, k]).length + n) | 0; }')],
  ['pick with an array of keys, set, remove and clear', STORE('  some(ids: i32[]): Rows<Coin> { return this.#coins.pick(ids); }\n  put(c: Coin): void { this.#coins.set(c); }\n  drop(id: i32): boolean { return this.#coins.remove(id); }\n  reset(): void { this.#coins.clear(); }')],
  ['replaceAll with Rows of the same row type: filter, sort, slice, pick, a local and another table', STORE('  #old = new Table<Coin>("id");\n  f(ids: Int32Array, xs: i32[]): void { this.#coins.replaceAll(this.#coins.rows().filter((c) => c.price > 1)); this.#coins.replaceAll(this.#coins.rows().sort((a, b) => a.id - b.id).slice(0, 10)); this.#coins.replaceAll(this.#coins.pick(ids)); this.#coins.replaceAll(this.#coins.pick(xs)); const rs = this.#coins.rows(); this.#coins.replaceAll(rs); this.#old.replaceAll(this.#coins.rows()); }')],
  ['pick with an Int32Array, a parameter and a new one', STORE('  f(ids: Int32Array): f64 { return this.#coins.pick(ids).length + this.#coins.pick(new Int32Array([1, 2])).length + this.#coins.pick(ids.subarray(0, ids.length)).length; }')],
  ['destructuring a row, in a declaration and in for…of, with a default for an optional field', `${IMPORT}type C = { id: i32; name: string; note?: string; p: f64 };\nexport class M extends Store { #t = new Table<C>('id'); f(): string { const r = this.#t.get(1); if (!r) return ''; const { name, note = '-', p: price } = r; let s = name + note + price; for (const { id, note: n = '' } of this.#t.rows()) s += id + n; for (let { p } of this.#t.rows()) { p += 1; s += p; } return s; } }`],
];

for (const [what, src] of ACCEPTED) {
  test(`table: accepted and compiled, ${what}`, () => {
    compiles(src);
  });
}

const REJECTIONS: [string, string, string][] = [
  // TSN152: where a table lives and how it is used.
  ['TSN152', 'a table in a local', STORE('  f(): i32 { const t = new Table<Coin>("id"); return t.size; }')],
  ['TSN152', 'a table as a parameter', STORE('  #f(t: Table<Coin>): i32 { return t.size; }')],
  ['TSN152', 'a table in a public field', `${IMPORT}${COIN}export class M extends Store { coins = new Table<Coin>('id'); }`],
  ['TSN152', 'a table in a class that is not a store', `${IMPORT}${COIN}class H { #coins = new Table<Coin>('id'); }\nexport function f(): f64 { return 1; }`],
  ['TSN152', 'a table in a record', `${IMPORT}${COIN}type R = { t: Table<Coin> };\nexport function f(): f64 { return 1; }`],
  ['TSN152', 'a table field without its `new Table` in the declaration', `${IMPORT}${COIN}export class M extends Store { #coins: Table<Coin, 'id'>; constructor() { super(); this.#coins = new Table('id'); } }`],
  ['TSN152', 'an optional table field', `${IMPORT}${COIN}export class M extends Store { #coins?: Table<Coin, 'id'> = new Table('id'); }`],
  ['TSN152', 'a table assigned', STORE("  reset(): void { this.#coins = new Table<Coin>('id'); }")],
  ['TSN152', 'a table in a local variable', STORE('  f(): i32 { const t = this.#coins; return t.size; }')],
  ['TSN152', 'a table passed', STORE('  f(): i32 { return count(this.#coins); }', 'function count(t: Table<Coin>): i32 { return t.size; }\n')],
  ['TSN152', 'a table returned', STORE("  #f(): Table<Coin> { return this.#coins; }")],
  ['TSN152', 'a table method as a value', STORE('  f(): boolean { const g = this.#coins.has; return g(1); }')],
  ['TSN152', 'a key that is not a literal', `${IMPORT}${COIN}const K = 'id';\nexport class M extends Store { #coins = new Table<Coin>(K); }`],
  ['TSN152', 'a key that is not a field', `${IMPORT}${COIN}export class M extends Store { // @ts-ignore\n#coins = new Table<Coin>('nope'); }`],
  ['TSN152', 'an f64 key', `${IMPORT}${COIN}export class M extends Store { // @ts-ignore\n#coins = new Table<Coin>('price'); }`],
  ['TSN152', 'an optional key', `${IMPORT}type C = { id?: i32; p: f64 };\nexport class M extends Store { // @ts-ignore\n#t = new Table<C>('id'); }`],
  ['TSN152', 'a key in the type that differs from the argument', `${IMPORT}${COIN}export class M extends Store { // @ts-ignore\n#coins = new Table<Coin, 'name'>('id'); }`],
  ['TSN152', 'patch with something that is not a literal', STORE('  f(id: i32, c: Coin): boolean { return this.#coins.patch(id, c); }')],
  ['TSN152', 'patch with a spread', STORE('  f(id: i32, c: Coin): boolean { return this.#coins.patch(id, { ...c }); }')],
  ['TSN152', 'patch with a computed name', STORE('  f(id: i32): boolean { return this.#coins.patch(id, { ["price"]: 1 }); }')],
  ['TSN152', 'patch with the key (short form)', STORE('  f(id: i32): boolean { return this.#coins.patch(id, { id: 2 }); }')],
  ['TSN152', 'patch with an optional field set to undefined implicitly', `${IMPORT}type C = { id: i32; note?: string };\nexport class M extends Store { #t = new Table<C>('id'); f(id: i32, n: string | undefined): boolean { return this.#t.patch(id, { note: n }); } }`],
  ['TSN152', 'patch with a required field set to undefined', STORE('  f(id: i32): boolean { return this.#coins.patch(id, { price: undefined }); }')],
  ['TSN152', 'get with a key of the wrong type (short form)', STORE('  f(): boolean { return this.#coins.get("x") !== undefined; }')],
  ['TSN152', 'has with a key of the wrong type (short form)', STORE('  f(): boolean { return this.#coins.has("x"); }')],
  ['TSN152', 'remove with a key of the wrong type (short form)', STORE('  f(): boolean { return this.#coins.remove("x"); }')],
  ['TSN152', 'patch with a key of the wrong type (short form)', STORE('  f(): boolean { return this.#coins.patch("x", { price: 1 }); }')],
  ['TSN152', 'pick with keys of the wrong type (short form)', STORE('  f(): Rows<Coin> { return this.#coins.pick(["x"]); }')],
  // TSN153: rows are flat records.
  ['TSN153', 'a row that is not a record', `${IMPORT}export class M extends Store { // @ts-ignore\n#t = new Table<string>('length'); }`],
  ['TSN153', 'a row with a nested record', `${IMPORT}type P = { x: f64 };\ntype C = { id: i32; p: P };\nexport class M extends Store { #t = new Table<C>('id'); }`],
  ['TSN153', 'a row with an array', `${IMPORT}type C = { id: i32; xs: f64[] };\nexport class M extends Store { #t = new Table<C>('id'); }`],
  ['TSN153', 'a row with a Date', `${IMPORT}type C = { id: i32; at: Date };\nexport class M extends Store { #t = new Table<C>('id'); }`],
  ['TSN153', 'a row with a union of records', `${IMPORT}type A = { k: 'a'; x: f64 };\ntype B = { k: 'b'; y: f64 };\ntype C = { id: i32; v: A | B };\nexport class M extends Store { #t = new Table<C>('id'); }`],
  ['TSN153', 'a row with a function', `${IMPORT}type C = { id: i32; f: (x: f64) => f64 };\nexport class M extends Store { #t = new Table<C>('id'); }`],
  // A record cannot hold an instance at all (TSN045), in a table or elsewhere.
  ['TSN045', 'a row with an instance', `${IMPORT}class K { n: f64 = 0; }\ntype C = { id: i32; k: K };\nexport class M extends Store { #t = new Table<C>('id'); }`],
  ['TSN153', 'a row with a field named __proto__', `${IMPORT}type C = { id: i32; __proto__: f64 };\nexport class M extends Store { #t = new Table<C>('id'); }`],
  ['TSN153', 'Row of a nested record', `${IMPORT}type P = { x: f64 };\ntype C = { id: i32; p: P };\nfunction f(r: Row<C>): f64 { return r.p.x; }\nexport function g(): f64 { return 1; }`],
  // TSN154: where Row and Rows live and what they do.
  ['TSN154', 'Row in a field', STORE('  #last: Row<Coin> | undefined = undefined;')],
  ['TSN154', 'Row in a field, inferred', STORE('  #first = this.#coins.get(1);')],
  ['TSN154', 'Rows in a field', STORE('  #all: Rows<Coin> = this.#coins.rows();')],
  ['TSN154', 'Row in an array', STORE('  #f(): Row<Coin>[] { return []; }')],
  ['TSN154', 'Row in a ReadonlyArray', STORE('  #f(xs: ReadonlyArray<Row<Coin>>): i32 { return xs.length; }')],
  ['TSN154', 'Row in a Map', STORE('  #f(m: Map<i32, Row<Coin>>): i32 { return m.size; }')],
  ['TSN154', 'Row in a record', `${IMPORT}${COIN}type P = { r: Row<Coin> };\nexport function f(): f64 { return 1; }`],
  ['TSN154', 'Row in a tuple', STORE('  #f(t: [Row<Coin>, i32]): i32 { return t[1]; }')],
  ['TSN154', 'Rows in an array, inferred', STORE('  f(): i32 { const xs = [this.#coins.rows()]; return xs.length; }')],
  ['TSN154', 'Row in a record that a member returns, inferred', STORE('  f(): i32 { const p = { r: this.#coins.get(1) }; return p.r ? 1 : 0; }')],
  ['TSN154', 'a spread of Rows', STORE('  f(): i32 { const xs = [...this.#coins.rows()]; return xs.length; }')],
  ['TSN154', 'Row as a parameter of a public method', STORE('  price(r: Row<Coin>): f64 { return r.price; }')],
  ['TSN154', 'Rows as a parameter of an exported function', STORE('', 'export function n(rs: Rows<Coin>): i32 { return rs.length; }\n')],
  ['TSN154', 'writing a field of a Row', STORE('  f(): void { const r = this.#coins.get(1); // @ts-ignore\nif (r) r.price = 2; }')],
  ['TSN154', 'writing an element of Rows', STORE('  f(): void { const rs = this.#coins.rows(); // @ts-ignore\nrs[0] = rs[1]; }')],
  ['TSN154', 'sort as a statement', STORE('  f(): Rows<Coin> { const rs = this.#coins.rows(); rs.sort((a, b) => a.price - b.price); return rs; }')],
  ['TSN154', 'filter as a statement', STORE('  f(): void { this.#coins.rows().filter((a) => a.price > 1); }')],
  ['TSN154', 'slice as a statement', STORE('  f(): void { this.#coins.rows().slice(0, 1); }')],
  ['TSN154', 'a method Rows does not have (indexOf)', STORE('  f(): i32 { const rs = this.#coins.rows(); return rs.indexOf(rs[0]); }')],
  ['TSN154', 'a method Rows does not have (forEach)', STORE('  f(): void { this.#coins.rows().forEach((r) => { r.price; }); }')],
  ['TSN154', 'a method Rows does not have (concat)', STORE('  f(): i32 { return this.#coins.rows().concat([]).length; }')],
  ['TSN154', 'map with a this argument (the array overload)', STORE('  f(): i32 { return this.#coins.rows().map((r) => r.price, this).length; }')],
  ['TSN154', 'reduce without an initial value', STORE('  f(): Row<Coin> { return this.#coins.rows().reduce((a, b) => (a.price > b.price ? a : b)); }')],
  ['TSN152', 'an f64 key for an i32 key', STORE('  f(x: f64): boolean { return this.#coins.has(x); }')],
  ['TSN152', 'an f64 local for an i32 key', STORE('  f(): boolean { const k = 1.5; return this.#coins.remove(k); }')],
  ['TSN152', 'f64 keys in pick', STORE('  f(xs: f64[]): Rows<Coin> { return this.#coins.pick(xs); }')],
  ['TSN152', 'a parenthesized key that is not a field', `${IMPORT}${COIN}export class M extends Store { // @ts-ignore\n#coins = new Table<Coin>(('nope')); }`],
  ['TSN152', 'patch with the key under a parenthesized key', `${IMPORT}${COIN}export class M extends Store { #coins = new Table<Coin>(('id')); f(id: i32): boolean { return this.#coins.patch(id, { id: 2 }); } }`],
  ['TSN152', 'a type alias of Table', `${IMPORT}${COIN}type T = Table<Coin>;\nexport function f(): f64 { return 1; }`],
  ['TSN154', 'an element access on Rows with a name', STORE('  f(): i32 { const rs = this.#coins.rows(); return (rs["indexOf"] as (r: Row<Coin>) => i32)(rs[0]); }')],
  // A Row that goes where the plain record is expected: frozen in JavaScript, a copy natively.
  ['TSN154', 'a row pushed into an array of records', STORE('  #list: Coin[] = [];\n  f(): void { const r = this.#coins.get(1); if (r) this.#list.push(r); }')],
  ['TSN154', 'a row put in a Map of records', STORE('  #m: Map<i32, Coin> = new Map();\n  f(): void { const r = this.#coins.get(1); if (r) this.#m.set(1, r); }')],
  ['TSN154', 'a row in a record literal', STORE('  f(): f64 { const r = this.#coins.get(1); if (!r) return 0; const p: P = { c: r }; return p.c.price; }', 'type P = { c: Coin };\n')],
  ['TSN154', 'a row in an annotated local', STORE('  f(): f64 { const r = this.#coins.get(1); if (!r) return 0; const c: Coin = r; return c.price; }')],
  ['TSN154', 'a row assigned to a field of the record type', STORE('  #c: Coin = { id: 0, name: "", price: 0 };\n  f(): void { const r = this.#coins.get(1); if (r) this.#c = r; }')],
  ['TSN154', 'a row returned as the record by a private method', STORE('  #f(): Coin | undefined { return this.#coins.get(1); }')],
  ['TSN154', 'a row returned as the record by a function of the file that is not exported', STORE('  all(): Rows<Coin> { return this.#coins.rows(); }', '') + 'function first(m: M): Coin { return m.all()[0]; }\nexport function g(m: M): f64 { return first(m).price; }\n'],
  ['TSN154', 'rows mapped to themselves', STORE('  f(): i32 { return this.#coins.rows().map((r) => r).length; }')],
  ['TSN154', 'a row passed to a function that writes the record', STORE('  f(): void { const r = this.#coins.get(1); if (r) bump(r); }', 'function bump(c: Coin): void { c.price += 1; }\n')],
  ['TSN154', 'a row passed to a function that keeps the record', STORE('  #keep: Coin[] = [];\n  f(): void { const r = this.#coins.get(1); if (r) this.#put(r); }\n  #put(c: Coin): void { this.#keep.push(c); }')],
  ['TSN154', 'Rows in an annotated local of records', STORE('  f(): f64 { const xs: readonly Coin[] = this.#coins.rows(); return xs.length; }')],
  ['TSN154', 'a row asserted to the record and pushed', STORE('  #list: Coin[] = [];\n  f(): void { const r = this.#coins.get(1); if (r) this.#list.push(r as Coin); }')],
  ['TSN154', 'a row asserted to the record in a local and written', STORE('  f(): void { const r = this.#coins.get(1); if (r) { const c = r as Coin; c.price = 2; } }')],
  ['TSN154', 'a row asserted with <Coin> and through `!` and parentheses', STORE('  #list: Coin[] = [];\n  f(): void { this.#list.push(<Coin>((this.#coins.get(1))!)); }')],
  ['TSN154', 'a row asserted inside a conditional', STORE('  #list: Coin[] = [];\n  f(d: Coin, b: boolean): void { const r = this.#coins.get(1); if (r) this.#list.push(b ? (r as Coin) : d); }')],
  ['TSN154', 'a row asserted inside ??', STORE('  #list: Coin[] = [];\n  f(d: Coin): void { this.#list.push((this.#coins.get(1) as Coin | undefined) ?? d); }')],
  ['TSN154', 'a row or a default pushed into an array of records', STORE('  #list: Coin[] = [];\n  f(d: Coin): void { this.#list.push(this.#coins.get(1) ?? d); }')],
  ['TSN154', 'Rows asserted to an array of records', STORE('  f(): void { const xs = this.#coins.rows() as readonly Coin[] as Coin[]; xs.length = 0; }')],
  ['TSN154', 'an asserted row returned as the record by a private method', STORE('  #f(): Coin { return this.#coins.get(1)! as Coin; }')],
  ['TSN154', 'a record passed on by a helper', STORE('  f(): f64 { const r = this.#coins.get(1); return r ? price(r) : 0; }', 'function price(c: Coin): f64 { return inner(c); }\nfunction inner(c: Coin): f64 { return c.price; }\n')],
  ['TSN152', 'a new Table over lines too short for its replacement', `${IMPORT}${COIN}export class M extends Store {\n  #coins = new T<\nCoin\n>('id');\n}`.replace('Store, Table,', 'Store, Table as T,')],
  // The console takes a flat record (numbers, booleans and strings), as for a plain record.
  ['TSN050', 'console.log of a row with a nullable field', `${IMPORT}type C = { id: i32; name: string | null };\nexport class M extends Store { #t = new Table<C>('id'); f(id: i32): void { const r = this.#t.get(id); if (r !== undefined) console.log(r); } }`],
  ['TSN050', 'console.warn of a row with an optional field', `${IMPORT}type C = { id: i32; note?: string };\nexport class M extends Store { #t = new Table<C>('id'); f(): void { for (const r of this.#t.rows()) console.warn(r); } }`],
  ['TSN050', 'console.error of Rows', STORE('  f(): void { console.error(this.#coins.rows()); }')],
  // Async: a row never reaches native async code (it runs on another thread). JavaScript may hold rows across awaits
  // (tests/fixtures/portfolio.xtr.ts, in Hermes below).
  ['TSN010', 'an async method of a store', STORE('  async later(id: i32): Promise<f64> { const r = this.#coins.get(id); await new Promise<void>((res) => setTimeout(res, 1)); return r ? r.price : 0; }')],
  ['TSN063', 'an async export that takes the store', STORE('  get(id: i32): Row<Coin> | undefined { return this.#coins.get(id); }', '') + 'export async function later(m: M): Promise<f64> { const r = m.get(1); await new Promise<void>((res) => setTimeout(res, 1)); return r ? r.price : 0; }\n'],
  ['TSN010', 'a store method that starts an async function with its rows', STORE('  f(): void { const r = this.#coins.get(1)!; wait(r, this.#coins.rows()); }', 'async function wait(r: Row<Coin>, rs: Rows<Coin>): Promise<f64> { await new Promise<void>((res) => setTimeout(res, 1)); return r.price + rs.length; }\n')],
  // Imports.
  ['TSN100', 'importing subscribe next to Table', "import { Store, Table, subscribe } from 'xtrjs/store';\nexport function f(): f64 { return 1; }"],
];

for (const [code, what, src] of REJECTIONS) {
  test(`table: ${what} is ${code}`, () => {
    const ds = diagnosticsOf(src);
    assert.ok(ds.some((d) => d.code === code), `expected ${code}, got ${show(ds)}`);
  });
}

test('table: the messages say what to do', () => {
  const m = (src: string, code: string) => diagnosticsOf(src).find((d) => d.code === code)?.message ?? '';
  assert.match(m(`${IMPORT}type C = { id: i32; name: string | null };\nexport class M extends Store { #t = new Table<C>('id'); f(id: i32): void { const r = this.#t.get(id); if (r !== undefined) console.log(r); } }`, 'TSN050'), /^Row<C> cannot be passed to console in native code: its field "name" can be null \(string \| null\).*`console\.log\(r\.id, r\.name \?\? ''\)`$/);
  assert.match(m(STORE('  f(): void { console.error(this.#coins.rows()); }'), 'TSN050'), /^Rows<Coin> cannot be passed to console in native code: a Rows is a list of rows; log each row: `for \(const r of rows\) console\.log\(r\)`$/);
  assert.match(m(STORE('  f(id: i32): boolean { return this.#coins.patch(id, { id: 2 }); }'), 'TSN152'), /"id" is the key of the table/);
  assert.match(m(STORE('  f(): boolean { return this.#coins.has("x"); }'), 'TSN152'), /the key of this table is an i32 \("id"\)/);
  assert.match(m(`${IMPORT}type C = { id: i32; at: Date };\nexport class M extends Store { #t = new Table<C>('id'); }`, 'TSN153'), /the field "at" of the row type "C" is Date/);
  assert.match(m(STORE('  f(): i32 { const rs = this.#coins.rows(); return rs.indexOf(rs[0]); }'), 'TSN154'), /Rows has length, an index, for…of, filter, sort, slice, map and reduce/);
  assert.match(m(STORE('  f(): Rows<Coin> { const rs = this.#coins.rows(); rs.sort((a, b) => a.price - b.price); return rs; }'), 'TSN154'), /gives a new Rows/);
  assert.match(m(STORE('  get(id: i32): Row<Coin> | undefined { return this.#coins.get(id); }', '') + 'export async function later(m: M): Promise<f64> { await new Promise<void>((res) => setTimeout(res, 1)); return 1; }\n', 'TSN063'), /an async function runs on another thread/);
  assert.match(m(STORE('  f(): void { const r = this.#coins.get(1)!; wait(r); }', 'async function wait(r: Row<Coin>): Promise<f64> { await new Promise<void>((res) => setTimeout(res, 1)); return r.price; }\n'), 'TSN010'), /call it with `await wait/);
});

test('table: one mistake gives one error', () => {
  const one = (src: string, code: string) => {
    const ds = diagnosticsOf(src);
    assert.deepEqual(ds.map((d) => d.code), [code], show(ds));
  };
  one(STORE('  #last: Row<Coin> | undefined = undefined;'), 'TSN154');
  one(STORE('  get t(): Table<Coin> { return this.#coins; }'), 'TSN152');
  one(STORE('  f(): boolean { const rs = this.#coins.rows(); return rs.includes(rs[0]); }'), 'TSN154');
  one(STORE('  #f(t: Table<Coin>): i32 { return t.size; }\n  g(): i32 { return this.#f(this.#coins); }'), 'TSN152');
  one(STORE('  g(): i32 { return count(this.#coins); }', 'function count(t: Table<Coin>): i32 { return t.size; }\n'), 'TSN152');
});

// A store with a table that no member uses yet: its Rust compiles, and the module builds the twin with the row shape.
const HOLDER = `${IMPORT}type Coin = { id: i32; name: string; price: f64; vol?: i32 };
export class Holder extends Store {
  #coins = new Table<Coin>('id');
  #tags: Table<Tag, 'name'> = new Table('name');
  #n: i32 = 0;
  bump(): void { this.#n++; }
  get n(): i32 { return this.#n; }
}
type Tag = { name: string; hits: i32 };
`;

test('table: a store that holds a table compiles to Rust', () => {
  const r = validateSrc(HOLDER);
  assert.deepEqual(r.diagnostics.map((d) => `${d.code} ${d.line} ${d.message}`), []);
  assert.match(r.emitted!.code, /TsnTable<i32, Coin>/);
  assert.match(r.emitted!.code, /TsnTable<TsnStr, Tag>/);
  const check = cargoCheck(r.emitted!.code);
  assert.ok(check.ok, check.stderr);
});

test('table: the module builds each table with its shape, without moving lines or columns', () => {
  for (const dev of [true, false]) {
    const out = transformSource('/app/holder.xtr.ts', HOLDER, { dev })!;
    const lines = HOLDER.split('\n');
    const got = out.split('\n');
    // Same lines, same columns: only `Table<Coin>` and `Table` became the site's name, padded with spaces.
    assert.equal(got[3], `  #coins = __xT(0)${' '.repeat(14)};`);
    assert.equal(got[4], `  #tags: Table<Tag, 'name'> = __xT(1)${' '.repeat(10)};`);
    // Without `dev`, the wrapper also blanks the `export` of the class (with spaces).
    // The line that opens the store ends with its accessor (tests/store-shape.test.ts).
    for (const k of [0, 1, 2, 5, 6, 7, 8, 9]) assert.equal(got[k].replace(/ static \[Symbol\.for\('xtr\.io'\)\]\(.*$/, ''), dev ? lines[k] : lines[k].replace(/^export /, '       '), `line ${k + 1}`);
    assert.match(out, /import \{ __storeTable as __xtrST \} from 'xtrjs\/store';/);
    assert.match(out, /const __xtrTables: any\[\] = \[__xtrST\(\["id","name","price","vol"\], "id", \["id","vol"\]\), __xtrST\(\["name","hits"\], "name", \["hits"\]\)\];/);
  }
});

test('table: in the module, `new Holder()` builds its tables (plain `new Table` throws without the compiler)', () => {
  const STORE_CORE = createRequire(import.meta.url)('../packages/xtrjs/store/index.cjs');
  const run = (code: string) => {
    const js = ts.transpileModule(code, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
    const module = { exports: {} as Record<string, unknown> };
    new Function('require', 'module', 'exports', js)((m: string) => (m === 'xtrjs/store' ? STORE_CORE : undefined), module, module.exports);
    return module.exports;
  };
  const Holder = run(transformSource('/app/holder.xtr.ts', HOLDER, { dev: true })!).Holder as new () => { bump(): void; n: number };
  const h = new Holder();
  h.bump();
  assert.equal(h.n, 1);
  assert.throws(() => run(HOLDER).Holder && new (run(HOLDER).Holder as new () => unknown)(), /needs the xtrjs compiler/);
});

test('table: type arguments over several lines keep their line breaks', () => {
  const src = `${IMPORT}type Coin = { id: i32; price: f64 };\nexport class H extends Store {\n  #coins = new Table<\n    Coin\n  >('id');\n}\n`;
  const out = transformSource('/app/h.xtr.ts', src, { dev: true })!.split('\n');
  assert.deepEqual(out.slice(3, 6), ['  #coins = __xT(0)   ', '        ', '         ;']);
});

test('table: eleven tables, a one-letter import and a comment with `>` keep every column, and a later JSON.parse on the line still works', () => {
  const fields = Array.from({ length: 11 }, (_, k) => `  #t${k} = new T<Coin>('id');`).join('\n');
  const src = `import { Store, Table as T } from 'xtrjs/store';\ntype Coin = { id: i32; price: f64 };\ntype P = { a: f64 };\nexport class H extends Store {\n${fields}\n  #u: T<Coin> = new T('id'); #p: P = JSON.parse('{"a":1}') as P;\n  #v = new T<Coin /* > */>('id');\n  get a(): f64 { return this.#p.a; }\n}\n`;
  for (const dev of [true, false]) {
    const out = transformSource('/app/h.xtr.ts', src, { dev })!;
    const lines = src.split('\n');
    const got = out.split('\n');
    for (let k = 4; k <= 16; k++) assert.equal(got[k].length, lines[k].length, `line ${k + 1}: ${got[k]}`);
    assert.equal(got[14], `  #t10 = __xT(10)${' '.repeat(9)};`);
    assert.match(got[15], /^  #u: T<Coin> = __xT\(11\) {3}; #p: P = __xtrP0 {3}\('\{"a":1\}'\) as P;$/);
    assert.equal(got[16], `  #v = __xT(12)${' '.repeat(17)};`);
    assert.equal(transformSource('/app/h.xtr.ts', src, { dev })!.includes('__xtrTables: any[] = ['), true);
  }
});

test('table: in Debug, a member that returns a row as the plain record gives a copy, not the frozen row', async () => {
  const { __storeClass, __storeFunction, __storeTable, Store } = createRequire(import.meta.url)('../packages/xtrjs/store/index.cjs');
  const Coins = __storeTable(['id', 'price'], 'id', ['id']);
  class M extends Store {
    #coins = new Coins();
    put(id: number, price: number) { this.#coins.set({ id, price }); }
    row(id: number) { return this.#coins.get(id); }
    plain(id: number) { return this.#coins.get(id); }
  }
  __storeClass(M, { 'm:put': [1, 1, 1], 'm:row': [1, 0, 0], 'm:plain': [1, 0, 0, 1] });
  const m = new M() as any;
  m.put(1, 2);
  assert.ok(Object.isFrozen(m.row(1)));
  const c = m.plain(1);
  assert.ok(!Object.isFrozen(c));
  assert.deepEqual(Object.keys(c), ['id', 'price']);
  c.price = 3;
  assert.equal(m.row(1).price, 2);
  assert.equal(m.plain(2), undefined);
  const plainOf = __storeFunction(function plainOf(s: any) { return s.row(1); }, [0], [0], 1);
  assert.ok(!Object.isFrozen(plainOf(m)));
  assert.ok(Object.isFrozen(__storeFunction(function rowOf(s: any) { return s.row(1); }, [0], [0])(m)));
});

test('table: the members and exported functions that return a row as the plain record are marked for the copy', async () => {
  const { rowCopies } = await import('../packages/xtrjs/src/compiler/store.ts');
  const r = validateSrc(STORE('  coin(id: i32): Coin | undefined { return this.#coins.get(id); }\n  casted(): Coin { return (this.#coins.get(1)! as Coin); }\n  row(id: i32): Row<Coin> | undefined { return this.#coins.get(id); }\n  get first(): Coin { return this.#coins.rows()[0]; }', '') + 'export function best(m: M): Coin | undefined { return m.coin(1); }\nexport function raw(m: M): Coin | undefined { return m.row(1); }\n');
  const sf = r.program.getSourceFiles().find((f) => f.fileName.endsWith('f.xtr.ts'))!;
  const c = rowCopies(r.program.getTypeChecker(), sf);
  assert.deepEqual([...c.members.get('M')!].sort(), ['get:first', 'm:casted', 'm:coin']);
  assert.deepEqual([...c.fns].sort(), ['raw']);
});

test('table: the names of store/index.d.cts that the compiler recognizes are still there', () => {
  // store.ts (`refKind`, `typeKind`) finds the table types by these declarations: if one changes, change it too.
  const d = readFileSync(new URL('../packages/xtrjs/store/index.d.cts', import.meta.url), 'utf8');
  assert.match(d, /export declare class Table<T extends object, K extends KeyField<T> = never>/, 'class Table');
  assert.match(d, /export type Row<T> = \{ readonly \[K in keyof T\]: T\[K\] \};/, 'Row: a mapped type');
  assert.match(d, /interface RowsMethods<T>/, 'RowsMethods');
  assert.match(d, /export type Rows<T> = RowsMethods<T> & ReadonlyArray<Row<T>>;/, 'Rows: RowsMethods & ReadonlyArray');
  assert.match(d, /export declare function __storeTable\(fields: string\[\], key: string, ints: string\[\]\)/, '__storeTable(fields, key, ints)');
});

// ---- tests/fixtures/market.xtr.ts: the operations and queries in Rust against the twin ----

const MARKET_FILE = fileURLToPath(new URL('./fixtures/market.xtr.ts', import.meta.url));
const VERSIONS = ['260318099.0.5', '260318099.0.9'];

/** The Rust of `fn <name>(` up to the next function of the program. */
function rustOf(code: string, name: string): string {
  const at = code.search(new RegExp(`fn (tsn_k_\\w+__m_)?${name}\\b`));
  assert.ok(at >= 0, `no fn ${name}`);
  const next = code.slice(at + 3).search(/\n\s*(pub )?fn /);
  return code.slice(at, next < 0 ? undefined : at + 3 + next);
}

test('table: sort(cmp).slice(0, n) of rows() is a top-n over keys only with a comparator that is a key order', () => {
  const src = (cmp: string) => validateSrc(STORE(`  t(n: i32): Rows<Coin> { return this.#coins.rows().sort(${cmp}).slice(0, n); }`)).emitted!.code;
  const keyed = ['(a, b) => a.price - b.price', '(a, b) => b.id - a.id', '(a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)', '(a, b) => (a.name > b.name ? 1 : a.name < b.name ? -1 : 0) || b.price - a.price'];
  // A number difference that can be NaN before the last term: `||` hides the NaN, the keys show it (then the full sort).
  keyed.push('(a, b) => a.price - b.price || a.id - b.id', '(a, b) => b.price - a.price || (b.name < a.name ? -1 : b.name > a.name ? 1 : 0) || a.id - b.id');
  for (const cmp of keyed) {
    assert.match(src(cmp), /tsn_top_keys\(/, cmp);
  }
  // Not a key order (or not one the compiler recognizes): the full sort with the comparator, as the twin does.
  for (const cmp of ['(a, b) => (a.name < b.name ? -1 : 1)', '(a, b) => (a.price < b.price ? -1 : a.price > b.price ? 1 : 0)', '(a, b) => a.price - a.price', '(a, b) => Math.random() - 0.5', '(a: Row<Coin>, b: Row<Coin>) => a.price - b.price', '(a, b) => a.price * 2 - b.price * 2']) {
    assert.doesNotMatch(src(cmp), /tsn_top_keys\(|tsn_key_order\(/, cmp);
  }
});

test('table: a whole sort of rows with a key order sorts keys once per row; any other comparator, the merge sort', () => {
  const src = (body: string) => validateSrc(STORE(`  t(): Rows<Coin> { return ${body}; }\n  all(): Rows<Coin> { return this.#coins.rows(); }`)).emitted!.code;
  for (const body of ['this.#coins.rows().sort((a, b) => b.price - a.price || a.id - b.id)', 'this.all().sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))', 'this.#coins.rows().filter((c) => c.price > 1).sort((a, b) => a.id - b.id)']) {
    const code = rustOf(src(body), 't');
    assert.match(code, /tsn_key_order\(/, body);
    // The fallback: the merge sort with the comparator itself.
    assert.match(code, /tsn_sort_list\(/, body);
  }
  for (const body of ['this.#coins.rows().sort((a, b) => a.price * 2 - b.price * 2)', 'this.all().sort((a, b) => (a.price < b.price ? -1 : 1))']) {
    assert.doesNotMatch(rustOf(src(body), 't'), /tsn_key_order\(/, body);
  }
});

test('table: a row passed to a helper that only reads the record is borrowed, not copied', () => {
  const helpers = 'function price(c: Coin): f64 { return c.price + c.id; }\nfunction into(c: Coin, out: f64[]): void { out.push(c.price); }\n';
  const code = compiles(STORE('  f(): f64 { const r = this.#coins.get(1); return r ? price(r) + this.#p(r) : 0; }\n  #p(c: Coin): f64 { return c.price * 2; }\n  g(): f64 { const out: f64[] = []; for (const r of this.#coins.rows()) into(r, out); const r = this.#coins.get(2); if (r) into(r, out); return out.length; }', helpers));
  // The copy was `(*(row)).clone()`; now `&*row`.
  for (const f of ['f', 'g']) assert.doesNotMatch(rustOf(code, f), /\(\*\(/, f);
  // A record of numbers only is Copy: passed by value, as before.
  const P = `${IMPORT}type P = { id: i32; x: f64 };\nfunction x2(p: P): f64 { return p.x * 2; }\nexport class M extends Store { #t = new Table<P>('id'); f(): f64 { const r = this.#t.get(1); return r ? x2(r) : 0; } }`;
  compiles(P);
});

test('table: the fixture compiles to Rust; top walks the table without rows(), a loop that writes iterates a snapshot', () => {
  const code = compiles(readFileSync(MARKET_FILE, 'utf8'));
  // Fused: the filter, sort and slice of top walk the table, and keep at most n rows.
  const top = rustOf(code, 'top');
  assert.doesNotMatch(top, /\.rows\(\)/);
  assert.match(top, /tsn_top_keys\(/);
  // total only reads: it walks the table too.
  assert.doesNotMatch(rustOf(code, 'total'), /\.rows\(\)/);
  // ranked's comparator can throw: the full sort, as the twin does (the same calls, the same error).
  assert.doesNotMatch(rustOf(code, 'ranked'), /tsn_top_keys\(/);
  // halveAll and dropCheap write the table in the body: they iterate a snapshot.
  assert.match(rustOf(code, 'halveAll'), /\.rows\(\)/);
  assert.match(rustOf(code, 'dropCheap'), /\.rows\(\)/);
});

const MARKET_SCENARIO = `
// The twin warns (once, in Debug) when a comparator gives NaN; Release does not.
const warns = [];
var console = { warn: (x) => warns.push(String(x)) };
function scenario(m) {
  const out = [], notes = [], s = new m.Market();
  const json = (x) => JSON.stringify(x === undefined ? 'undefined' : x);
  const caught = (f) => { try { return json(f()); } catch (e) { return e.name + ': ' + e.message; } };
  store.subscribe(s, (x) => x.top(2), (v) => notes.push('top ' + json(v)));
  store.subscribe(s, (x) => x.size, (v, p) => notes.push('size ' + p + '>' + v));
  s.load(JSON.stringify([{ id: 1, name: 'a', price: 5 }, { id: 2, name: 'b', price: 20 }, { id: 3, name: 'c', price: 12 }, { id: 1, name: 'a2', price: 7 }]));
  out.push(json(s.all()), s.size, s.has(2), s.has(9), json(s.coin(1)), json(s.coin(9)));
  out.push(s.setPrice(3, 30), s.setPrice(9, 1));
  s.add(4, 'd', 1);
  s.add(2, 'b2', 2);
  out.push(json(s.all()));
  s.applyTick(new Int32Array([1, 4, 8]), new Float64Array([6, 3, 100]));
  out.push(json(s.top(2)), json(s.top(10)), json(s.top(0)), json(s.top(-1)), json(s.top(-10)));
  s.toggleCheap();
  out.push(json(s.top(3)));
  s.toggleCheap();
  out.push(s.bump(1), json(s.coin(1)), caught(() => s.bump(99)));
  out.push(json(s.some([4, 9, 1, 4])), json(s.some([])), s.total(), json(s.names()), s.cheapest());
  // A member that returns the plain record gives a new object that JavaScript may change.
  const p = s.plain(1);
  out.push('plain frozen ' + Object.isFrozen(p), json(p));
  p.price = -5;
  out.push(s.coin(1).price, json(s.plain(9)));
  // So does an exported function that declares the record and returns a row.
  const q = m.coinOf(s, 1);
  out.push('coinOf frozen ' + Object.isFrozen(q), json(q), json(m.coinOf(s, 9)));
  q.name = 'changed';
  out.push(s.coin(1).name);
  out.push(json(s.ranked(2)));
  s.add(5, 'e', -1);
  out.push(caught(() => s.ranked(2)), json(s.top(1)));
  // A NaN makes the comparator of top inconsistent: the result is still that of the full sort.
  s.add(6, 'nan', NaN);
  s.add(8, 'h', 4);
  out.push(json(s.top(2)), json(s.top(4)), json(s.top(-2)), json(s.top(9)));
  // (Prices 1, NaN, 2: a top-2 that keeps a sorted buffer gives 1, NaN; the full sort, 2, 1.)
  const t = new m.Market();
  t.add(1, 'p', 1);
  t.add(2, 'q', NaN);
  t.add(3, 'r', 2);
  out.push('nan top ' + json(t.top(2).map((r) => r.id)));
  s.remove(6);
  s.remove(8);
  s.remove(5);
  out.push(s.remove(5));
  s.halveAll();
  out.push(json(s.all()));
  out.push(s.dropCheap(), json(s.all()));
  s.load(JSON.stringify([{ id: 1, name: 'x', price: 1 }, { id: 2, name: 'y', price: 2 }, { id: 3, name: 'z', price: 3 }]));
  out.push(json(s.keep()), s.size, json(s.all()), s.cheapest());
  s.add(7, 'g', 70);
  s.clear();
  out.push(s.size, json(s.all()));
  out.push(caught(() => store.subscribe(s, (x) => x.clear(), () => {})));
  return [out, notes];
}
print(JSON.stringify({ J: scenario(J.market), N: scenario(N.market), warns }));
done();
`;

for (const v of VERSIONS) {
  const skip = hermes(v) === undefined && `no Hermes ${v} on the host (see tests/hermes.ts)`;
  test(`table in Hermes ${v}: the fixture gives the same results, errors and notices in Debug (the twin) and Release (Rust)`, { skip }, () => {
    const out = runScript(runner([MARKET_FILE], v), linked([MARKET_FILE]) + MARKET_SCENARIO).trim().split('\n');
    const r = JSON.parse(out.pop()!) as { J: [unknown[], string[]]; N: [unknown[], string[]]; warns: string[] };
    assert.deepEqual(out, []);
    assert.deepEqual(r.N, r.J);
    const [res, notes] = r.J;
    // A few anchors, so that both being wrong the same way does not pass.
    assert.equal(res[0], JSON.stringify([{ id: 1, name: 'a2', price: 7 }, { id: 2, name: 'b', price: 20 }, { id: 3, name: 'c', price: 12 }]));
    assert.ok(res.some((x) => typeof x === 'string' && x.startsWith('TypeError: ')), JSON.stringify(res));
    assert.ok(res.includes('RangeError: negative price'), JSON.stringify(res));
    assert.ok(notes.length > 0);
    assert.ok(res.includes('plain frozen false') && res.includes('coinOf frozen false'), JSON.stringify(res));
    assert.equal(r.warns.length, 1, JSON.stringify(r.warns));
    assert.ok(res.includes('nan top [3,1]'), JSON.stringify(res));
  });
}

// ---- tests/fixtures/portfolio.xtr.ts: rows on the console, pruning with replaceAll(rows), pick over an Int32Array,
// rows passed to helpers and destructured, and rows held by JavaScript across awaits while the table changes ----

const PORTFOLIO_FILE = fileURLToPath(new URL('./fixtures/portfolio.xtr.ts', import.meta.url));

const PORTFOLIO_SCENARIO = `
let sink = [];
var console = {
  log: function () { sink.push(Array.prototype.map.call(arguments, (a) => (typeof a === 'object' ? 'frozen ' + Object.isFrozen(a) + ' ' : '') + JSON.stringify(a)).join(' | ')); },
  warn: function () {},
};
async function scenario(m) {
  const out = [], notes = [], logs = [];
  sink = logs;
  const s = new m.Portfolio();
  const json = (x) => JSON.stringify(x === undefined ? 'undefined' : x);
  store.subscribe(s, (x) => x.all(), (v) => notes.push('all ' + json(v)));
  store.subscribe(s, (x) => x.coin(2), (v) => notes.push('coin2 ' + json(v)));
  s.add(1, 'a', 5); s.add(2, 'b', 20); s.add(3, 'c', 12); s.add(4, 'd', 1);
  s.log(2); s.log(9);
  out.push(s.value(2, 3), s.value(4, 2), s.value(9, 1), s.sum(), s.label(3), s.label(9));
  s.prune(5);
  out.push(json(s.all()));
  s.prune(-1);
  out.push(json(s.all()));
  s.add(5, 'e', 3);
  s.sortByPrice();
  out.push(json(s.all()));
  out.push(json(s.picked(new Int32Array([3, 9, 1, 3]))), json(s.picked(new Int32Array(0))));
  s.onlyThese(new Int32Array([3, 5, 3, 7]));
  out.push(json(s.all()));
  s.add(6, 'f', 8);
  s.keepFirst(2);
  out.push(json(s.all()));
  s.keepFirst(-1);
  out.push(json(s.all()));
  // Rows held across awaits while other actions patch, remove and clear the table: they keep what they read.
  s.add(1, 'a', 5); s.add(2, 'b', 20); s.add(7, 'g', 70);
  const r = s.coin(2), rs = s.all(), top = rs.sort((a, b) => b.price - a.price).slice(0, 2);
  await null;
  s.setPrice(2, 21);
  await Promise.resolve();
  out.push(json(r), json(rs), json(top), json(s.coin(2)), Object.isFrozen(r), Object.isFrozen(rs));
  s.remove(2);
  await new Promise((res) => res());
  out.push(json(r), rs.length, json(rs.filter((x) => x.id !== 1)), s.value(2, 1), json(s.all()));
  s.clear();
  await null;
  out.push(json(r), json(rs.map((x) => x.price)), s.sum(), json(s.all()));
  s.add(2, 'again', r.price + rs.length);
  s.log(2);
  out.push(json(s.coin(2)), s.label(2), s.value(2, 2));
  return [out, notes, logs];
}
(async () => {
  const j = await scenario(J.portfolio);
  const n = await scenario(N.portfolio);
  print(JSON.stringify({ J: j, N: n }));
  done();
})();
`;

for (const v of VERSIONS) {
  const skip = hermes(v) === undefined && `no Hermes ${v} on the host (see tests/hermes.ts)`;
  test(`table in Hermes ${v}: the portfolio gives the same results, notices and console arguments in Debug and Release`, { skip }, () => {
    const out = runScript(runner([PORTFOLIO_FILE], v), linked([PORTFOLIO_FILE]) + PORTFOLIO_SCENARIO).trim().split('\n');
    const r = JSON.parse(out.pop()!) as { J: [unknown[], string[], string[]]; N: [unknown[], string[], string[]] };
    assert.deepEqual(out, []);
    assert.deepEqual(r.N, r.J);
    const [res, notes, logs] = r.J;
    // Anchors: the console receives the row frozen, as in Debug; replaceAll(rows) prunes; pick takes an Int32Array.
    assert.deepEqual(logs, ['frozen true {"id":2,"name":"b","price":20} | 20', 'frozen true {"id":2,"name":"again","price":24} | 24']);
    assert.equal(res[6], JSON.stringify([{ id: 1, name: 'a', price: 5 }, { id: 2, name: 'b', price: 20 }, { id: 3, name: 'c', price: 12 }]));
    assert.equal(res[9], JSON.stringify([{ id: 3, name: 'c', price: 12 }, { id: 1, name: 'a', price: 5 }, { id: 3, name: 'c', price: 12 }]));
    // The rows held across the awaits kept what they read; the table went on.
    assert.deepEqual(res.slice(25, 28), [JSON.stringify({ id: 2, name: 'b', price: 20 }), '[12,5,20,70]', 0]);
    assert.ok(notes.length > 0);
  });
}
