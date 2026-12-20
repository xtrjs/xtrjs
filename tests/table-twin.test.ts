// The JavaScript twin of Table<T> (store/index.cjs), which runs in Debug, Jest, Vitest and as the Release fallback: the
// same rules as the Rust runtime (src/compiler/table-runtime.ts). Rows are frozen objects with the declared fields in
// declaration order; reading a row is a snapshot; `Rows` sorts with the same merge sort as Rust (the comparator is asked
// in the same order); a Rows is frozen everywhere and keeps its methods out of the store. Also the types of index.d.cts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { Table, Store, subscribe, __observe, __storeClass, __storeFunction, __storeTable, __storeRows } from '../packages/xtrjs/store/index.cjs';
import { hermes, inHermes } from './hermes.ts';
import { emit, runRust } from './support.ts';
import { TABLE_RUNTIME } from '../packages/xtrjs/src/compiler/table-runtime.ts';

const CORE = fileURLToPath(new URL('../packages/xtrjs/store/index.cjs', import.meta.url));
const VERSIONS = ['260318099.0.5', '260318099.0.9'];

// Coin: id i32, name string, price f64, rank i32, note optional string.
const Coins = __storeTable(['id', 'name', 'price', 'rank', 'note'], 'id', ['id', 'rank']) as any;
const Names = __storeTable(['key', 'n'], 'key', ['n']) as any;
const coin = (id: number, price: number, name = `c${id}`) => ({ id, name, price, rank: 0 });
const ids = (rows: any) => Array.from(rows, (r: any) => r.id);

test('new Table without the compiler or its Babel plugin throws an error that says so', () => {
  assert.throws(() => new (Table as any)('id'), /\[xtr\] new Table\('id'\) needs the xtrjs compiler or its Babel plugin/);
});

test('set, get, has, size, remove, clear: insertion order; replacing keeps the place; a key put back goes last', () => {
  const t = new Coins('id');
  assert.ok(t instanceof Table);
  for (const id of [1, 2, 3]) t.set(coin(id, id));
  assert.deepEqual(ids(t.rows()), [1, 2, 3]);
  assert.equal(t.size, 3);
  assert.equal(t.remove(2), true);
  assert.equal(t.remove(2), false);
  assert.deepEqual(ids(t.rows()), [1, 3]);
  t.set(coin(2, 20));
  t.set(coin(1, 10));
  assert.deepEqual(ids(t.rows()), [1, 3, 2]);
  assert.equal(t.get(1).price, 10);
  assert.equal(t.has(3), true);
  assert.equal(t.has(4), false);
  t.clear();
  assert.equal(t.size, 0);
  assert.deepEqual(ids(t.rows()), []);
});

test('a row is a frozen copy of the declared fields, in declaration order; the object given is never kept', () => {
  const t = new Coins('id');
  const src: any = { note: 'n', price: 2, extra: true, rank: 4, name: 'a', id: 1 };
  t.set(src);
  const r = t.get(1);
  assert.notEqual(r, src);
  assert.ok(Object.isFrozen(r));
  assert.equal(Object.getPrototypeOf(r), Object.prototype);
  assert.deepEqual(Object.keys(r), ['id', 'name', 'price', 'rank', 'note']);
  src.price = 99;
  assert.equal(t.get(1).price, 2);
  assert.throws(() => { (r as any).price = 5; }, TypeError);
});

test('a missing optional field is an own property set to undefined, as a record built by the bridge', () => {
  const t = new Coins('id');
  t.set(coin(1, 1));
  const r = t.get(1);
  assert.ok(Object.prototype.hasOwnProperty.call(r, 'note'));
  assert.equal(r.note, undefined);
  assert.deepEqual(Object.keys(r), ['id', 'name', 'price', 'rank', 'note']);
});

test('patch: a new frozen row in the same place, with the same field order; a row read before keeps its values', () => {
  const t = new Coins('id');
  for (const id of [1, 2]) t.set(coin(id, id));
  const before = t.get(1), all = t.rows();
  assert.equal(t.patch(1, { price: 5, note: 'x' }), true);
  const after = t.get(1);
  assert.notEqual(after, before);
  assert.ok(Object.isFrozen(after));
  assert.deepEqual(Object.keys(after), ['id', 'name', 'price', 'rank', 'note']);
  assert.deepEqual([after.price, after.note, after.name], [5, 'x', 'c1']);
  assert.equal(before.price, 1);
  assert.equal(all[0].price, 1);
  assert.deepEqual(ids(t.rows()), [1, 2]);
  // A field set to undefined explicitly is written; the key never changes.
  assert.equal(t.patch(1, { note: undefined, id: 9 } as any), true);
  assert.equal(t.get(1).note, undefined);
  assert.equal(t.get(1).id, 1);
  assert.equal(t.has(9), false);
  // remove and clear do not change what was read either.
  t.remove(1);
  t.clear();
  assert.equal(after.price, 5);
  assert.equal(all.length, 2);
});

test('review point 1: missing ids, an id repeated in pick, an id repeated in replaceAll (first place, last value)', () => {
  const t = new Coins('id');
  for (const id of [1, 2, 3]) t.set(coin(id, id));
  assert.equal(t.get(9), undefined);
  assert.equal(t.has(9), false);
  assert.equal(t.patch(9, { price: 1 }), false);
  assert.equal(t.remove(9), false);
  assert.equal(t.size, 3);
  const picked = t.pick([3, 9, 1, 3]);
  assert.deepEqual(ids(picked), [3, 1, 3]);
  assert.equal(picked[0], picked[2]);
  t.replaceAll([coin(5, 1), coin(6, 2), coin(5, 3), coin(7, 4), coin(6, 5)]);
  assert.deepEqual(ids(t.rows()), [5, 6, 7]);
  assert.deepEqual(t.rows().map((r: any) => r.price), [3, 5, 4]);
  t.replaceAll([]);
  assert.equal(t.size, 0);
});

test('review point 5: odd keys (empty, __proto__, emoji, -0, negative i32)', () => {
  const s = new Names('key');
  for (const k of ['', '__proto__', '👍🏽', 'constructor', '0']) s.set({ key: k, n: k.length });
  assert.equal(s.size, 5);
  assert.deepEqual(Array.from(s.rows(), (r: any) => r.key), ['', '__proto__', '👍🏽', 'constructor', '0']);
  assert.equal(s.get('__proto__').n, 9);
  assert.equal(s.get('👍🏽').n, 4);
  assert.equal(s.get('').n, 0);
  assert.equal(s.has('toString'), false);
  assert.equal(s.get('toString'), undefined);
  assert.equal(s.remove('__proto__'), true);
  assert.equal(s.has('__proto__'), false);
  assert.equal(({} as any).n, undefined); // nothing leaked into Object.prototype
  // -0 in an i32 key or field is 0, as in Rust; an f64 field keeps -0, as the bridge gives it.
  const t = new Coins('id');
  t.set({ id: -0, name: 'z', price: -0, rank: -0 });
  assert.ok(Object.is(t.get(0).id, 0));
  assert.ok(Object.is(t.get(-0).rank, 0));
  assert.ok(Object.is(t.get(0).price, -0));
  t.patch(-0, { rank: -0, price: 1 });
  assert.ok(Object.is(t.get(0).rank, 0));
  for (const id of [-1, -2147483648, 2147483647]) t.set(coin(id, id));
  assert.deepEqual(ids(t.rows()), [0, -1, -2147483648, 2147483647]);
  assert.equal(t.get(-2147483648).price, -2147483648);
  assert.equal(t.remove(-0), true);
  assert.equal(t.has(0), false);
});

test('Rows: length, index, for…of, filter, sort, slice, map and reduce; sort and filter never change their receiver', () => {
  const t = new Coins('id');
  [[1, 5], [2, 3], [3, 5], [4, 1], [5, 3]].forEach(([id, p]) => t.set(coin(id, p)));
  const all = t.rows();
  assert.equal(all.length, 5);
  assert.equal(all[0].id, 1);
  assert.equal(all[5], undefined);
  const seen: number[] = [];
  for (const r of all) seen.push(r.id);
  assert.deepEqual(seen, [1, 2, 3, 4, 5]);
  const calls: unknown[] = [];
  const cheap = all.filter((r: any, i: number, ...rest: unknown[]) => (calls.push([r.id, i, rest.length]), r.price < 5));
  assert.deepEqual(calls, [[1, 0, 0], [2, 1, 0], [3, 2, 0], [4, 3, 0], [5, 4, 0]]);
  assert.deepEqual(ids(cheap), [2, 4, 5]);
  // Ties keep the input order (stable), descending by price.
  const sorted = all.sort((a: any, b: any) => b.price - a.price);
  assert.deepEqual(ids(sorted), [1, 3, 2, 5, 4]);
  assert.notEqual(sorted, all);
  assert.deepEqual(ids(all), [1, 2, 3, 4, 5]);
  assert.deepEqual(ids(all.slice(1, 3)), [2, 3]);
  assert.deepEqual(ids(all.slice(-2)), [4, 5]);
  assert.deepEqual(ids(all.slice()), [1, 2, 3, 4, 5]);
  // Methods chain on what they return; sort(...).slice(0, n) is the full sort cut.
  const top = all.filter((r: any) => r.price > 1).sort((a: any, b: any) => b.price - a.price).slice(0, 3);
  assert.deepEqual(ids(top), [1, 3, 2]);
  assert.deepEqual(ids(top.sort((a: any, b: any) => a.id - b.id)), [1, 2, 3]);
  const names = all.map((r: any, i: number) => `${r.name}:${i}`);
  assert.deepEqual(names, ['c1:0', 'c2:1', 'c3:2', 'c4:3', 'c5:4']);
  assert.equal(Object.getPrototypeOf(names), Array.prototype);
  assert.equal(all.reduce((acc: number, r: any, i: number) => acc + r.price * i, 0), 3 + 10 + 3 + 12);
  assert.ok(Array.isArray(all));
  // Every row is frozen, and so is every row a method gives.
  assert.ok([...all, ...sorted, ...cheap].every((r) => Object.isFrozen(r)));
});

test('sort with an error in the comparator: the error comes out and the receiver is unchanged', () => {
  const t = new Coins('id');
  for (const id of [3, 1, 2]) t.set(coin(id, id));
  const all = t.rows();
  assert.throws(() => all.sort(() => { throw new RangeError('cmp'); }), RangeError);
  assert.deepEqual(ids(all), [3, 1, 2]);
});

test('sort: a comparator that returns NaN counts as a tie and warns once per process', () => {
  const t = new Coins('id');
  for (const id of [1, 2, 3, 4]) t.set(coin(id, id === 3 ? NaN : id));
  const warn = console.warn, got: string[] = [];
  console.warn = (m: unknown) => { got.push(String(m)); };
  try {
    const a = t.rows().sort((x: any, y: any) => y.price - x.price);
    const b = t.rows().sort((x: any, y: any) => x.price - y.price);
    assert.equal(a.length, 4);
    assert.equal(b.length, 4);
  } finally {
    console.warn = warn;
  }
  assert.equal(got.length, 1);
  assert.match(got[0], /\[xtr\] a sort comparator returned NaN/);
});

// The comparator of each case gives results from a fixed list (inconsistent on purpose: random signs, zeros and NaN),
// in call order. Rust's tsn_sort_try and the twin ask the same pairs in the same order only if both are the same merge sort.
test('sort asks the comparator in the same order as the Rust runtime, also with an inconsistent comparator', () => {
  const sizes = [0, 1, 2, 3, 5, 8, 13, 33, 100];
  let seed = 7n;
  const next = () => { seed ^= seed >> 12n; seed ^= (seed << 25n) & 0xffffffffffffffffn; seed ^= seed >> 27n; return Number(((seed * 0x2545f4914f6cdd1dn) & 0xffffffffffffffffn) % 5n); };
  const values = Array.from({ length: 1000 }, () => [-1, 0, 1, NaN, 2][next()]);
  const rs = (x: number) => (Number.isNaN(x) ? 'f64::NAN' : `${x}.0`);
  const main = sizes.map((n) => `case(${n});`).join(' ');
  const code = String.raw`
const VALUES: [f64; ${values.length}] = [${values.map(rs).join(', ')}];
fn case(n: usize) {
    let mut v: Vec<usize> = (0..n).collect();
    let mut calls: Vec<String> = Vec::new();
    let mut k = 0;
    let _ = tsn_sort_try::<usize, ()>(&mut v, |a, b| { calls.push(format!("{}-{}", a, b)); let r = VALUES[k % VALUES.len()]; k += 1; Ok(r) });
    println!("{} {}", v.iter().map(|x| x.to_string()).collect::<Vec<_>>().join(","), calls.join(","));
}`;
  const { code: prelude, diagnostics } = emit('export function f(x: i32): i32 { return (x + 1) | 0; }\n');
  assert.deepEqual(diagnostics, []);
  const rust = runRust(`${prelude}\n${TABLE_RUNTIME}\n${code}`, main).split('\n').slice(0, sizes.length);
  const Ints = __storeTable(['id'], 'id', ['id']) as any;
  const warn = console.warn;
  console.warn = () => {};
  try {
    sizes.forEach((n, c) => {
      const t = new Ints('id');
      for (let i = 0; i < n; i++) t.set({ id: i });
      const calls: string[] = [];
      let k = 0;
      const out = t.rows().sort((a: any, b: any) => { calls.push(`${a.id}-${b.id}`); return values[k++ % values.length]; });
      assert.equal(`${ids(out).join(',')} ${calls.join(',')}`.trim(), rust[c].trim(), `n = ${n}`);
    });
  } finally {
    console.warn = warn;
  }
});

// A store over a table, wrapped as the compiler does: members that return a Row or a Rows.
function market() {
  class Market extends (Store as any) {
    #coins = new Coins('id');
    load(n: number) { for (let i = 1; i <= n; i++) this.#coins.set(coin(i, i)); }
    setPrice(id: number, price: number) { return this.#coins.patch(id, { price }); }
    coin(id: number) { return this.#coins.get(id); }
    all() { return this.#coins.rows(); }
    top(n: number) { return (this as any).all().sort((a: any, b: any) => b.price - a.price).slice(0, n); }
    empty() { return this.#coins.rows().filter(() => false); }
  }
  return __storeClass(Market, {
    'm:load': [1, 1, 1], 'm:setPrice': [1, 1, 1], 'm:coin': [1, 0, 0], 'm:all': [1, 0, 0], 'm:top': [1, 0, 0], 'm:empty': [1, 0, 0],
  }) as any;
}

// What leaves the store: a frozen array that keeps the Rows methods.
const ROWS_PROTO = Object.getPrototypeOf(__storeRows([]));
const frozenRows = (v: any) => Array.isArray(v) && Object.getPrototypeOf(v) === ROWS_PROTO && Object.isFrozen(v);

test('a member that returns a Rows gives a frozen Rows that still sorts, filters and slices into new lists', () => {
  const m = new (market())();
  m.load(4);
  const all = m.all();
  assert.ok(frozenRows(all));
  assert.deepEqual(ids(all), [1, 2, 3, 4]);
  // Outside the store it still sorts, filters and slices, into new frozen lists; the result itself never changes.
  const sorted = all.sort((a: any, b: any) => b.price - a.price);
  assert.deepEqual(ids(sorted), [4, 3, 2, 1]);
  assert.ok(frozenRows(sorted) && frozenRows(all.filter((r: any) => r.id > 2)) && frozenRows(all.slice(1)));
  assert.deepEqual(ids(all), [1, 2, 3, 4]);
  assert.throws(() => all.push(all[0]), TypeError);
  assert.throws(() => all.reverse(), TypeError);
  assert.throws(() => all.splice(0, 1), TypeError);
  assert.throws(() => Array.prototype.sort.call(all), TypeError);
  assert.deepEqual(ids(all), [1, 2, 3, 4]);
  // top() calls all() (a wrapped member) and sorts what it returns: inside the store, a Rows.
  const top = m.top(2);
  assert.ok(frozenRows(top));
  assert.deepEqual(ids(top), [4, 3]);
  assert.ok(frozenRows(m.empty()));
  assert.equal(m.empty().length, 0);
  // A Row is already a plain frozen record.
  const r = m.coin(2);
  assert.ok(Object.isFrozen(r) && Object.getPrototypeOf(r) === Object.prototype);
  assert.equal(m.coin(9), undefined);
});

test('selectors over Rows: a frozen Rows, the same object while equal, a notice when a row changes', () => {
  const m = new (market())();
  m.load(3);
  const got: unknown[] = [];
  subscribe(m, (s: any) => s.top(2), (v: any) => got.push(ids(v)));
  const o = __observe(m, (s: any) => s.top(2));
  const first = o.get();
  assert.ok(frozenRows(first));
  m.setPrice(1, 1); // the same price: equal rows, no notice
  assert.equal(o.get(), first);
  m.setPrice(1, 10);
  assert.deepEqual(got, [[1, 3]]);
  assert.ok(frozenRows(o.get()));
  assert.deepEqual(ids(o.get()), [1, 3]);
});

test('an exported function that returns a Rows from a store gives a frozen Rows', () => {
  const m = new (market())();
  m.load(3);
  const topOf = __storeFunction(function topOf(s: any) { return s.top(2); }, [0], [0]);
  assert.ok(frozenRows(topOf(m)));
  const o = __observe(m, (s: any) => topOf(s));
  assert.ok(frozenRows(o.get()));
  assert.deepEqual(ids(o.get()), [3, 2]);
});

test('result comparison: an element identical by reference is equal, and -0 still differs from 0', () => {
  const m = new (market())();
  m.load(2);
  let n = 0;
  subscribe(m, (s: any) => [s.coin(1), s.coin(2)], () => n++);
  m.load(0); // a write that changes nothing
  assert.equal(n, 0);
  class Z extends (Store as any) {
    #z = 0;
    zero() { return [this.#z, { z: this.#z }]; }
    flip() { this.#z = Object.is(this.#z, 0) ? -0 : 0; }
  }
  const W = __storeClass(Z, { 'm:zero': [1, 0, 0], 'm:flip': [1, 1, 1] }) as any;
  const z = new W(), seen: unknown[] = [];
  subscribe(z, (s: any) => s.zero(), (v: any) => seen.push(Object.is(v[0], -0)));
  z.flip();
  z.flip();
  assert.deepEqual(seen, [true, false]);
});

test('__storeRows finishes a plain array in place (the bridge calls it in Release): Rows methods, frozen', () => {
  const a = [{ id: 2 }, { id: 1 }];
  const r = __storeRows(a);
  assert.equal(r, a);
  assert.ok(Array.isArray(r) && Object.isFrozen(r));
  assert.deepEqual(ids(r.sort((x: any, y: any) => x.id - y.id)), [1, 2]);
  assert.deepEqual(ids(r), [2, 1]);
  assert.deepEqual(r.map((x: any) => x.id), [2, 1]);
  assert.equal(Object.getPrototypeOf(r.map((x: any) => x)), Array.prototype);
  assert.equal(JSON.stringify(r), '[{"id":2},{"id":1}]');
});

test('result comparison: a Rows equals an equal Rows; a Rows and a plain array are different (other prototypes)', () => {
  const R = __storeTable(['id'], 'id', ['id']) as any;
  class S extends (Store as any) {
    #t = new R('id'); #plain = false;
    list() { return this.#plain ? this.#t.rows().map((x: any) => x) : this.#t.rows(); }
    put(id: number) { this.#t.set({ id }); }
    flip() { this.#plain = !this.#plain; }
  }
  const C = __storeClass(S, { 'm:list': [1, 0, 0], 'm:put': [1, 1, 1], 'm:flip': [1, 1, 1] }) as any;
  const s = new C();
  s.put(1);
  let n = 0;
  subscribe(s, (x: any) => x.list(), () => n++);
  s.put(1);
  assert.equal(n, 0);
  s.flip();
  assert.equal(n, 1);
  s.flip();
  assert.equal(n, 2);
});

test('a row field named __proto__ is an own property, never the prototype', () => {
  const P = __storeTable(['id', '__proto__'], 'id', ['id']) as any;
  const t = new P('id');
  const evil = { polluted: true };
  t.set(JSON.parse('{"id": 1, "__proto__": {"polluted": true}}'));
  t.patch(1, JSON.parse('{"__proto__": {"polluted": true}}'));
  const r = t.get(1);
  assert.equal(Object.getPrototypeOf(r), Object.prototype);
  assert.deepEqual(Object.keys(r), ['id', '__proto__']);
  assert.deepEqual(Object.getOwnPropertyDescriptor(r, '__proto__')!.value, evil);
  assert.equal((r as any).polluted, undefined);
});

// The same scenario in Node and in both Hermes versions, without Babel: the file runs there as it is.
const SCENARIO = `
function scenario(store) {
  const out = [];
  const T = store.__storeTable(['id', 'name', 'price'], 'id', ['id']);
  const t = new T('id');
  t.replaceAll([{ id: 3, name: 'c', price: 2 }, { id: -0, name: 'z', price: -0 }, { id: 1, name: 'a', price: 2 }, { id: 3, name: 'C', price: 7 }]);
  t.patch(1, { price: 9 });
  out.push(JSON.stringify(t.rows()), Object.keys(t.get(0)).join(), Object.isFrozen(t.get(1)), 1 / t.get(0).id, 1 / t.get(0).price);
  const s = t.rows().sort(function (a, b) { return b.price - a.price; });
  out.push(s.map(function (r) { return r.id; }).join(), t.rows().map(function (r) { return r.id; }).join());
  out.push(t.rows().filter(function (r) { return r.price > 1; }).slice(-1)[0].id, t.pick([1, 5, 1]).length, t.size);
  const Market = function () { store.Store.call(this); this.t = new T('id'); };
  Market.prototype = Object.create(store.Store.prototype);
  Market.prototype.all = function () { return this.t.rows(); };
  Market.prototype.top = function () { return this.all().sort(function (a, b) { return a.price - b.price; }).slice(0, 1); };
  store.__storeClass(Market, { 'm:all': [1, 0, 0], 'm:top': [1, 0, 0] });
  const m = new Market();
  m.t.set({ id: 4, name: 'd', price: 4 });
  m.t.set({ id: 5, name: 'e', price: 1 });
  const r = m.top();
  out.push(Array.isArray(r), Object.isFrozen(r), r[0].id, m.all().sort(function (a, b) { return b.price - a.price; }).map(function (x) { return x.id; }).join());
  let pushed = '';
  try { r.push(r[0]); } catch (e) { pushed = e.name; }
  out.push(pushed, r.length);
  let err = '';
  try { new store.Table('id'); } catch (e) { err = e.message; }
  out.push(err);
  return out;
}
`;

test('the twin gives the same in Node and in both Hermes versions (no Babel)', () => {
  const core = readFileSync(CORE, 'utf8');
  const load = `const store = (function () { var module = { exports: {} }; var exports = module.exports; ${core}\n return module.exports; })();`;
  const node = new Function(`${load}\n${SCENARIO}\nreturn scenario(store);`)() as unknown[];
  assert.equal(node[0], '[{"id":3,"name":"C","price":7},{"id":0,"name":"z","price":0},{"id":1,"name":"a","price":9}]');
  assert.deepEqual(node.slice(1), ['id,name,price', true, Infinity, -Infinity, '1,3,0', '3,0,1', 1, 2, 3, true, true, 5, '4,5', 'TypeError', 1, "[xtr] new Table('id') needs the xtrjs compiler or its Babel plugin (xtrjs/babel or the Metro transformer); xtrjs/runtime alone cannot build a table"]);
  for (const v of VERSIONS) {
    if (hermes(v) === undefined) continue;
    const out = inHermes(`${load}\n${SCENARIO}\nprint(JSON.stringify(scenario(store).map(function (x) { return typeof x === 'number' && !isFinite(x) ? String(x) : x; })));`, {}, v);
    assert.deepEqual(JSON.parse(out), node.map((x) => (typeof x === 'number' && !Number.isFinite(x) ? String(x) : x)), v);
  }
});

test('types: Row is read-only, Rows is a ReadonlyArray, patch and keys are checked', () => {
  const dir = mkdtempSync(join(tmpdir(), 'xtr-table-types-'));
  const file = join(dir, 'app.ts');
  writeFileSync(
    file,
    [
      "import { Table, type Row, type Rows, type RowsMethods } from 'xtrjs/store';",
      'type Coin = { id: number; name: string; price: number; note?: string; active: boolean };',
      "const a = new Table<Coin, 'id'>('id');",
      "const b: Table<Coin, 'id'> = new Table('id');",
      "const c = new Table<Coin>('id');",
      "const d = new Table<{ code: string; n: number }, 'code'>('code');",
      'a.set({ id: 1, name: "x", price: 2, active: true });',
      'a.patch(1, { price: 2, note: undefined });',
      'c.patch(1, { price: 3 });',
      'd.patch("k", { n: 1 });',
      'const keep: boolean = a.remove(1) && a.has(2);',
      'a.clear();',
      'a.replaceAll([{ id: 1, name: "x", price: 2, active: true }]);',
      'const size: number = a.size;',
      'const r: Row<Coin> | undefined = a.get(1);',
      'const picked: Rows<Coin> = a.pick([1, 2]);',
      'const pickedTyped: Rows<Coin> = a.pick(new Int32Array([1, 2]));',
      'a.replaceAll(a.rows().filter((x) => x.price > 1));',
      'function best(rs: RowsMethods<Coin>): Rows<Coin> { return rs.sort((x, y) => y.price - x.price).slice(0, 1); }',
      'best(a.rows());',
      '// @ts-expect-error an Int32Array of keys for a string key',
      'd.pick(new Int32Array([1]));',
      'const top: Rows<Coin> = a.rows().filter((x, i) => x.price < 10 + i).sort((x, y) => y.price - x.price).slice(0, 20);',
      'const names: string[] = a.rows().map((x, i) => x.name + i);',
      'const total: number = a.rows().reduce((acc, x) => acc + x.price, 0);',
      'for (const x of a.rows()) { const p: number = x.price; }',
      'const n: number = top.length; const first: Row<Coin> = top[0];',
      'function list(data: ReadonlyArray<Row<Coin>>): void {}',
      'list(top); list(a.rows());',
      'const asCoin: Coin = first;',
      'a.set(first);',
      '// @ts-expect-error a field that does not exist',
      'a.patch(1, { prize: 2 });',
      '// @ts-expect-error the key in a patch',
      'a.patch(1, { id: 2 });',
      '// @ts-expect-error the key in a patch (annotated field)',
      'b.patch(1, { id: 3 });',
      '// @ts-expect-error a key of the wrong type',
      "a.patch('x', { price: 2 });",
      '// @ts-expect-error a key of the wrong type',
      'd.get(1);',
      '// @ts-expect-error a key field that is neither a number nor a string',
      "new Table<Coin, 'active'>('active');",
      '// @ts-expect-error an optional field is not a key',
      "new Table<Coin>('note');",
      '// @ts-expect-error a field that does not exist',
      "new Table<Coin>('nope');",
      '// @ts-expect-error a Row is read-only',
      'first.price = 3;',
      '// @ts-expect-error a Rows is read-only',
      'top[0] = first;',
      '// @ts-expect-error a Rows is read-only',
      'top.push(first);',
    ].join('\n'),
  );
  const program = ts.createProgram([file], { strict: true, noEmit: true, target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.NodeNext, moduleResolution: ts.ModuleResolutionKind.NodeNext, types: [], paths: { 'xtrjs/store': [fileURLToPath(new URL('../packages/xtrjs/store/index.d.cts', import.meta.url))] } });
  const errors = ts.getPreEmitDiagnostics(program).map((d) => `${d.start === undefined ? '' : d.file!.getLineAndCharacterOfPosition(d.start).line + 1}: ${ts.flattenDiagnosticMessageText(d.messageText, '\n')}`);
  assert.deepEqual(errors, []);
});
