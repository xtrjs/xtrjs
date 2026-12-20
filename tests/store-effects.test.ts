// Stores (effects.ts): which fields each public member reads and writes, as bit masks, and which parameters of an
// exported function are stores. The runtime core (store/index.cjs) uses them to notify only the subscribers concerned.
import '../packages/xtrjs/types/runtime.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ALL, storeEffects, storeParams } from '../packages/xtrjs/src/compiler/effects.ts';
import { analyze, validate } from '../packages/xtrjs/src/compiler/xtr-file.ts';

const root = fileURLToPath(new URL('..', import.meta.url));
const FIXTURE = join(root, 'tests/fixtures/store.xtr.ts');
const IMPORT = "import { Store } from 'xtrjs/store';\n";

/** The emission of `src` (one file, without diagnostics). */
function emitted(src: string) {
  const dir = mkdtempSync(join(tmpdir(), 'xtr-effects-'));
  const file = join(dir, 'f.xtr.ts');
  writeFileSync(file, src);
  const r = validate([file], { jsi: true });
  assert.deepEqual(r.diagnostics.map((d) => `${d.code} ${d.line} ${d.message}`), []);
  return r.emitted!;
}

/** The effects of the store `name` declared in `src`. */
function effectsOf(src: string, name = 'A') {
  return storeEffects(emitted(src).classes.get(name)!);
}

test('effects: the members of the fixture', () => {
  const r = validate([FIXTURE], { jsi: true });
  assert.deepEqual(storeEffects(r.emitted!.classes.get('Cart')!), {
    'get:label': [2, 0, 0], 'set:label': [0, 2, 1], 'get:count': [4, 0, 0],
    'm:add': [5, 5, 1], 'm:addTwo': [5, 5, 1], 'm:addOrFail': [5, 5, 1],
    'm:total': [1, 0, 0], 'm:summary': [1, 0, 0],
    'm:latest': [1, 1, 0], 'm:pad': [1, 1, 0],
  });
});

test('effects: the members of the table fixture: its operations are sure writes, its queries and their rows only reads', () => {
  const r = validate([join(root, 'tests/fixtures/market.xtr.ts')], { jsi: true });
  assert.deepEqual(r.diagnostics.map((d) => `${d.code} ${d.line} ${d.message}`), []);
  // #coins is 1, #onlyCheap 2.
  assert.deepEqual(storeEffects(r.emitted!.classes.get('Market')!), {
    'm:load': [1, 1, 1], 'm:add': [1, 1, 1], 'm:setPrice': [1, 1, 1], 'm:bump': [1, 1, 1], 'm:applyTick': [1, 1, 1],
    'm:remove': [1, 1, 1], 'm:clear': [1, 1, 1], 'm:toggleCheap': [2, 2, 1], 'm:halveAll': [1, 1, 1], 'm:dropCheap': [1, 1, 1],
    'get:size': [1, 0, 0], 'm:has': [1, 0, 0], 'm:coin': [1, 0, 0], 'm:plain': [1, 0, 0], 'm:some': [1, 0, 0], 'm:all': [1, 0, 0],
    'm:top': [3, 0, 0], 'm:ranked': [1, 0, 0], 'm:total': [1, 0, 0], 'm:names': [1, 0, 0], 'm:cheapest': [1, 0, 0], 'm:keep': [1, 1, 1],
  });
});

test('effects: a write to a table is sure even if it changes nothing; reading a row or rows never writes', () => {
  const src = `import { Store, Table, type Row } from 'xtrjs/store';
type C = { id: i32; price: f64 };
export class A extends Store {
  #t = new Table<C>('id');
  #n: i32 = 0;
  p(): boolean { return this.#t.patch(-1, {}); }
  r(): boolean { return this.#t.remove(-1); }
  s(): void { this.#t.replaceAll([]); }
  g(): f64 { const r = this.#t.get(1); const rs = this.#t.rows(); let s: f64 = 0; for (const x of rs) s += x.price; return (r ? r.price : 0) + s + this.#t.pick([1]).length; }
  h(): Row<C> | undefined { return this.#t.rows().filter((x) => x.price > this.#n)[0]; }
}`;
  assert.deepEqual(effectsOf(src), { 'm:p': [1, 1, 1], 'm:r': [1, 1, 1], 'm:s': [1, 1, 1], 'm:g': [1, 0, 0], 'm:h': [3, 0, 0] });
});

test('effects: a local alias of a field stands for the field: a write through it is sure', () => {
  assert.deepEqual(effectsOf(`${IMPORT}export class A extends Store { #prices: f64[] = []; m(): void { const p = this.#prices; p.push(1); } }`), { 'm:m': [1, 1, 1] });
});

test('effects: passing `this` to a function reads and writes everything', () => {
  const src = `${IMPORT}function g(a: A): void { a.m(); }
export class A extends Store { #x: f64 = 0; m(): void { this.#x = 1; } out(): void { g(this); } }`;
  assert.deepEqual(effectsOf(src)['m:out'], [ALL, ALL, 0]);
});

test('effects: members that call each other end, with the union of both', () => {
  const src = `${IMPORT}export class A extends Store {
  #x: f64 = 0;
  #y: f64 = 0;
  a(n: i32): void { this.#x++; if (n > 0) this.b((n - 1) | 0); }
  b(n: i32): void { this.#y = 1; if (n > 0) this.a((n - 1) | 0); }
}`;
  assert.deepEqual(effectsOf(src), { 'm:a': [1, 3, 1], 'm:b': [1, 3, 1] });
});

test('effects: from the field of index 30 on, the fields share the last bit', () => {
  const fields = Array.from({ length: 33 }, (_, i) => `#f${i}: f64 = 0;`).join(' ');
  const gets = [0, 29, 30, 31, 32].map((i) => `get f${i}(): f64 { return this.#f${i}; }`).join(' ');
  const e = effectsOf(`${IMPORT}export class A extends Store { ${fields} ${gets} }`);
  assert.deepEqual(e, { 'get:f0': [1, 0, 0], 'get:f29': [1 << 29, 0, 0], 'get:f30': [1 << 30, 0, 0], 'get:f31': [1 << 30, 0, 0], 'get:f32': [1 << 30, 0, 0] });
});

test('effects: sure writes on the contents of a field, also inside a loop, a condition or a callback', () => {
  const src = `${IMPORT}type P = { x: f64; tags: string[] };
export class A extends Store {
  #xs: f64[] = [];
  #m: Map<string, f64> = new Map();
  #p: P = { x: 0, tags: [] };
  #d: Date = new Date(0);
  i(k: i32): void { if (k > 0) this.#xs[k] = 1; }
  j(): void { for (let k: i32 = 0; k < 3; k++) this.#m.set('a', k); }
  k(): void { this.#p.x += 1; }
  l(): void { this.#p.tags.push('t'); }
  n(): void { this.#d.setTime(5); }
  o(): void { [1, 2].forEach((v) => { this.#xs.push(v); }); }
  q(): void { this.#xs.length = 0; }
}`;
  assert.deepEqual(effectsOf(src), {
    'm:i': [1, 1, 1], 'm:j': [2, 2, 1], 'm:k': [4, 4, 1], 'm:l': [4, 4, 1], 'm:n': [8, 8, 1], 'm:o': [1, 1, 1], 'm:q': [1, 1, 1],
  });
});

test('effects: writing inside an element of a field is a sure write of the field, with any index and operator', () => {
  const src = `${IMPORT}type R = { price: f64; note?: string; on: boolean; label: string };
type H = { rs: R[] };
export class A extends Store {
  #rs: R[] = [];
  #nn: f64[][] = [];
  #h: H = { rs: [] };
  #n: f64 = 0;
  lit(): void { this.#rs[0].price = 1; }
  idx(i: i32): void { this.#rs[i].price = this.#n; }
  checked(i: i32): void { this.#rs[i]!.price = 1; }
  proven(i: i32): void { if (i >= 0 && i < this.#rs.length) this.#rs[i].price = 1; }
  add(i: i32): void { this.#rs[i].price += 1; }
  inc(i: i32): void { this.#rs[i].price++; }
  fill(i: i32): void { this.#rs[i].note ??= 'a'; }
  or(i: i32): void { this.#rs[i].on ||= true; }
  str(i: i32): void { this.#rs[i].label += 'a'; }
  same(): void { this.#rs[0].price = this.#rs[1].price; }
  nested(i: i32, j: i32): void { this.#nn[i][j] += 1; }
  holder(i: i32): void { this.#h.rs[i].price = 1; }
}`;
  assert.deepEqual(effectsOf(src), {
    'm:lit': [1, 1, 1], 'm:idx': [9, 1, 1], 'm:checked': [1, 1, 1], 'm:proven': [1, 1, 1], 'm:add': [1, 1, 1], 'm:inc': [1, 1, 1],
    'm:fill': [1, 1, 1], 'm:or': [1, 1, 1], 'm:str': [1, 1, 1], 'm:same': [1, 1, 1], 'm:nested': [2, 2, 1], 'm:holder': [4, 4, 1],
  });
});

test('effects: reads of scalars, lengths, sizes and known queries', () => {
  const src = `${IMPORT}type P = { x: f64; tags: string[] };
export class A extends Store {
  #xs: f64[] = [];
  #m: Map<string, f64> = new Map();
  #p: P = { x: 0, tags: [] };
  #d: Date = new Date(0);
  #n: i32 = 0;
  a(): f64 { return this.#xs[0] + this.#xs.length + this.#m.size; }
  b(): boolean { return this.#m.has('a') && this.#xs.includes(2); }
  c(): f64 { return this.#p.x + this.#p.tags.length; }
  d(): f64 { return this.#d.getTime(); }
  e(): f64 { return this.#xs.slice(1).length + this.#xs.indexOf(3); }
  f(): string { return this.#p.tags.join(','); }
  g(): i32 { return this.#n; }
}`;
  assert.deepEqual(effectsOf(src), {
    'm:a': [3, 0, 0], 'm:b': [3, 0, 0], 'm:c': [4, 0, 0], 'm:d': [8, 0, 0], 'm:e': [1, 0, 0], 'm:f': [4, 0, 0], 'm:g': [16, 0, 0],
  });
});

test('effects: what the analysis does not recognise reads and writes, without being sure', () => {
  const src = `${IMPORT}type R = { name: string; done: boolean };
function count(xs: R[]): i32 { return xs.length; }
function one(r: R): i32 { return r.name.length; }
export class A extends Store {
  #rs: R[] = [];
  #m: Map<string, R> = new Map();
  b(): i32 { return count(this.#rs); }
  c(): i32 { let n: i32 = 0; for (const r of this.#rs) n = (n + one(r)) | 0; return n; }
  d(): i32 { let n: i32 = 0; this.#m.forEach((r) => { n = (n + one(r)) | 0; }); return n; }
  e(): i32 { return this.#rs.reduce((n, r) => (n + one(r)) | 0, 0); }
}`;
  assert.deepEqual(effectsOf(src), { 'm:b': [1, 1, 0], 'm:c': [1, 1, 0], 'm:d': [2, 2, 0], 'm:e': [1, 1, 0] });
});

/** Fields of the alias tables: bits #rs 1, #m 2, #s 4, #p 8, #nums 16, #lm 32, #nn 64. */
const ALIAS_HEAD = `${IMPORT}type R = { id: i32; price: f64; tags: string[] };
export class A extends Store {
  #rs: R[] = [];
  #m: Map<string, R> = new Map();
  #s: Set<string> = new Set();
  #p: R = { id: 0, price: 0, tags: [] };
  #nums: f64[] = [];
  #lm: Map<string, f64[]> = new Map();
  #nn: f64[][] = [];
`;

/** The effects of each member `m(): … { body }` (one class per case). */
function each(cases: Record<string, string>) {
  const src = ALIAS_HEAD + Object.entries(cases).map(([k, body]) => `  ${k}${body}`).join('\n') + '\n}';
  return effectsOf(src);
}

/** The codes the compiler gives for one member of the alias class. */
function rejected(member: string): string[] {
  const dir = mkdtempSync(join(tmpdir(), 'xtr-effects-'));
  const file = join(dir, 'f.xtr.ts');
  writeFileSync(file, `${ALIAS_HEAD}  ${member}\n}`);
  return validate([file], { jsi: true }).diagnostics.map((d) => d.code);
}

test('effects: names that stand for an element read it when their uses only read scalars', () => {
  const e = each({
    forOf: '(): f64 { let s: f64 = 0; for (const r of this.#rs) s += r.price + r.tags.length; return s; }',
    values: '(): f64 { let s: f64 = 0; for (const r of this.#m.values()) s += r.price; return s; }',
    entries: '(): f64 { let s: f64 = 0; for (const [i, r] of this.#rs.entries()) s += r.price + i; return s; }',
    mapEntries: '(): f64 { let s: f64 = 0; for (const [k, r] of this.#m) s += r.price + k.length; return s; }',
    set: '(): i32 { let n: i32 = 0; for (const x of this.#s) n = (n + x.length) | 0; return n; }',
    pattern: '(): f64 { let s: f64 = 0; for (const { price } of this.#rs) s += price; return s; }',
    nested: '(): i32 { let n: i32 = 0; for (const r of this.#rs) for (const t of r.tags) n = (n + t.length) | 0; return n; }',
    lists: '(): i32 { let n: i32 = 0; for (const xs of this.#nn) n = (n + xs.length) | 0; return n; }',
    map: '(): R[] { return this.#rs.map((r) => ({ id: r.id, price: r.price, tags: [] })); }',
    reduce: '(): f64 { return this.#rs.reduce((acc, r) => acc + r.price, 0); }',
    find: '(): f64 { return this.#rs.find((r) => r.id === 1)?.price ?? 0; }',
    findIndex: '(): i32 { return this.#rs.findIndex((r) => r.id === 1); }',
    someEvery: '(): boolean { return this.#rs.some((r) => r.id === 1) && this.#rs.every((r) => r.price > 0); }',
    forEach: '(): f64 { let s: f64 = 0; this.#m.forEach((v, k) => { s += v.price + k.length; }); return s; }',
    sortCopy: '(): f64[] { return this.#rs.map((r) => r.price).sort((x, y) => x - y); }',
    slice: '(): f64[] { return this.#nums.slice().sort((x, y) => x - y); }',
    whole: '(): i32 { const xs = this.#rs; return xs.length; }',
    part: '(): i32 { const t = this.#p.tags; return t.length; }',
    record: '(): f64 { const p = this.#p; return p.price; }',
    getBang: '(): f64 { return this.#m.get(\'a\')!.price; }',
    getOpt: '(): i32 { return this.#lm.get(\'a\')?.length ?? 0; }',
    spread: '(): f64[] { return [...this.#nums]; }',
    literal: '(): R { return { id: this.#p.id, price: this.#p.price, tags: [] }; }',
    destructure: '(): f64 { const { price } = this.#p; return price; }',
  });
  assert.deepEqual(e, {
    'm:forOf': [1, 0, 0], 'm:values': [2, 0, 0], 'm:entries': [1, 0, 0], 'm:mapEntries': [2, 0, 0], 'm:set': [4, 0, 0], 'm:pattern': [1, 0, 0],
    'm:nested': [1, 0, 0], 'm:lists': [64, 0, 0], 'm:map': [1, 0, 0], 'm:reduce': [1, 0, 0], 'm:find': [1, 0, 0], 'm:findIndex': [1, 0, 0],
    'm:someEvery': [1, 0, 0], 'm:forEach': [2, 0, 0], 'm:sortCopy': [1, 0, 0], 'm:slice': [16, 0, 0], 'm:whole': [1, 0, 0], 'm:part': [8, 0, 0],
    'm:record': [8, 0, 0], 'm:getBang': [2, 0, 0], 'm:getOpt': [32, 0, 0], 'm:spread': [16, 0, 0], 'm:literal': [8, 0, 0], 'm:destructure': [8, 0, 0],
  });
});

test('effects: the writing twin of each name that stands for the field or a part of it is a sure write', () => {
  const e = each({
    whole: '(): void { const xs = this.#nums; xs.push(1); }',
    part: '(): void { const t = this.#p.tags; t.push(\'x\'); }',
    record: '(): void { const p = this.#p; p.price = 1; }',
    chain: '(): void { const p = this.#p; const q = p.tags; q.push(\'a\'); }',
    map: '(): void { const m = this.#m; m.delete(\'a\'); }',
    set: '(): void { const s = this.#s; s.add(\'a\'); }',
    getBang: '(): void { this.#lm.get(\'a\')!.push(1); }',
    getOpt: '(): void { this.#lm.get(\'a\')?.push(1); }',
    sort: '(): void { this.#rs.sort((x, y) => x.price - y.price); }',
    index: '(): void { this.#nn[0].push(1); }',
    local: '(): void { const t = this.#p.tags; const g = (): void => { t.push(\'a\'); }; g(); }',
  });
  assert.deepEqual(e, {
    'm:whole': [16, 16, 1], 'm:part': [8, 8, 1], 'm:record': [8, 8, 1], 'm:chain': [8, 8, 1], 'm:map': [2, 2, 1], 'm:set': [4, 4, 1],
    'm:getBang': [32, 32, 1], 'm:getOpt': [32, 32, 1], 'm:sort': [1, 1, 1], 'm:index': [64, 64, 1], 'm:local': [8, 8, 1],
  });
  // The other writing twins do not compile: an element of an array being iterated (or a callback's), or a record taken
  // out of a collection into a name, cannot be changed or kept (the analysis would count them as sure writes).
  assert.deepEqual(
    [
      'a(): void { for (const r of this.#rs) r.price = 0; }',
      'a(): void { for (const r of this.#m.values()) r.price = 0; }',
      'a(): void { for (const [k, r] of this.#m) r.price = 1; }',
      'a(): void { for (const [i, r] of this.#rs.entries()) r.price = i; }',
      'a(): void { for (const xs of this.#nn) xs.push(1); }',
      'a(): void { this.#rs.forEach((r) => { r.tags.push(\'a\'); }); }',
      'a(): void { const r = this.#rs.find((r) => r.id === 1); if (r !== undefined) r.price = 2; }',
      'a(): void { const r = this.#m.get(\'a\'); if (r !== undefined) r.price = 0; }',
      'a(): void { const r = this.#m.get(\'a\')!; r.price = 1; }',
      'a(i: i32): void { const r = this.#rs[i]; r.price = 3; }',
      'a(): R[] { return this.#rs.filter((r) => r.price > 0); }',
    ].map(rejected),
    [['TSN046'], ['TSN046'], ['TSN046'], ['TSN046'], ['TSN046'], ['TSN046'], ['TSN017'], ['TSN017'], ['TSN017'], ['TSN135'], ['TSN017']],
  );
});

test('effects: a name passed on, written, or shadowed stays a doubt', () => {
  const src = `${IMPORT}type R = { price: f64; tags: string[] };
function keep(r: R): void {}
export class A extends Store {
  #rs: R[] = [];
  #nums: f64[] = [];
  on(): void { for (const r of this.#rs) keep(r); }
  cb(): void { this.#rs.forEach((r) => { keep(r); }); }
  shadow(): f64 { let s: f64 = 0; for (const r of this.#rs) { const g = (r: R): f64 => r.price; s += r.price + g(r); } return s; }
}`;
  assert.deepEqual(effectsOf(src), { 'm:on': [1, 1, 0], 'm:cb': [1, 1, 0], 'm:shadow': [1, 1, 0] });
});

test('effects: the Shop of the bridge tests: a getter over records and a map of copies only read', () => {
  const src = `${IMPORT}type Item = { id: i32; price: f64 };
export class Shop extends Store {
  #items: Item[] = [];
  add(id: i32, price: f64): void { this.#items.push({ id, price }); }
  items(): Item[] { return this.#items.map((r) => ({ id: r.id, price: r.price })); }
  get total(): f64 { let s: f64 = 0; for (const r of this.#items) s += r.price; return s; }
}`;
  assert.deepEqual(effectsOf(src, 'Shop'), { 'm:add': [1, 1, 1], 'm:items': [1, 0, 0], 'get:total': [1, 0, 0] });
});

test('effects: calling a function kept in a field reads and writes everything', () => {
  const src = `${IMPORT}export class A extends Store {
  #n: f64 = 0;
  #f: () => void = () => {};
  set(): void { this.#f = () => { this.#n = 1; }; }
  run(): void { this.#f(); }
  alias(): void { const f = this.#f; f(); }
}`;
  assert.deepEqual(effectsOf(src), { 'm:set': [0, 3, 1], 'm:run': [ALL, ALL, 0], 'm:alias': [ALL, ALL, 0] });
});

test('effects: accessors called from members, and a sure write through a private method', () => {
  const src = `${IMPORT}export class A extends Store {
  #n: f64 = 0;
  #s: string = '';
  get n(): f64 { return this.#n; }
  set n(v: f64) { this.#n = v; }
  bump(): void { this.n += 1; }
  reset(): void { this.n = 0; }
  name(): string { return this.#s + this.n; }
  later(): void { if (this.#n > 0) this.#clear(); }
  #clear(): void { this.#s = ''; }
}`;
  assert.deepEqual(effectsOf(src), {
    'get:n': [1, 0, 0], 'set:n': [0, 1, 1], 'm:bump': [1, 1, 1], 'm:reset': [0, 1, 1], 'm:name': [3, 0, 0], 'm:later': [1, 2, 1],
  });
});

test('effects: an arrow inside a member that calls another member is the member\'s own code', () => {
  const src = `${IMPORT}export class A extends Store { #n: f64 = 0; inc(): void { this.#n++; } run(): void { const f = (): void => this.inc(); f(); } }`;
  assert.deepEqual(effectsOf(src)['m:run'], [1, 1, 1]);
});

test('storeParams: `fill` takes the store in position 0', () => {
  const r = validate([FIXTURE], { jsi: true });
  const fill = r.emitted!.exports.find((f) => f.name === 'fill')!;
  assert.deepEqual(storeParams(fill, r.emitted!.classes), [0]);
  // An optional parameter (TSN151 rejects it today, but the positions still find it).
  assert.deepEqual(storeParams({ ...fill, params: ['i32', { opt: { cls: 'Cart' }, u: true, n: false }] }, r.emitted!.classes), [1]);
  const add = r.emitted!.exports.find((f) => f.name === 'Cart__add')!;
  assert.deepEqual(storeParams({ ...add, params: add.params.slice(1) }, r.emitted!.classes), []);
});

test('analyze: the stores of the file with their effects, and the exported functions that take a store', () => {
  const r = analyze(FIXTURE, readFileSync(FIXTURE, 'utf8'));
  assert.deepEqual(r.diagnostics, []);
  assert.deepEqual(r.stores.map((s) => s.name), ['Cart']);
  assert.deepEqual(r.stores[0].meta['m:add'], [5, 5, 1]);
  assert.deepEqual(r.storeFns, [{ name: 'fill', params: [0], sure: [1] }]);
});

test('analyze: a store imported from another file, also renamed, is a store parameter but not a store of the file', () => {
  const dir = mkdtempSync(join(tmpdir(), 'xtr-effects-'));
  const a = join(dir, 'a.xtr.ts');
  const b = join(dir, 'b.xtr.ts');
  writeFileSync(a, `${IMPORT}export class Cart extends Store { #n: f64 = 0; add(v: f64): void { this.#n += v; } }`);
  const src = "import { Cart as C } from './a.xtr.ts';\nimport { Cart } from './a.xtr.ts';\nexport function one(n: i32, c: C): void { c.add(n); }\nexport function two(c: Cart, d: C): void { c.add(1); d.add(2); }\nexport function none(n: f64): f64 { return n; }";
  writeFileSync(b, src);
  const r = analyze(b, src);
  assert.deepEqual(r.diagnostics, []);
  assert.deepEqual(r.stores, []);
  assert.deepEqual(r.storeFns, [{ name: 'one', params: [1], sure: [1] }, { name: 'two', params: [0, 1], sure: [1, 1] }]);
  // A file without stores.
  const plain = analyze(join(dir, 'p.xtr.ts'), 'export function f(n: f64): f64 { return n; }');
  assert.deepEqual([plain.stores, plain.storeFns], [[], []]);
});

test('analyze: an exported function surely changes a store it calls a sure member or setter on, or passes to one that does', () => {
  const dir = mkdtempSync(join(tmpdir(), 'xtr-effects-'));
  const file = join(dir, 'f.xtr.ts');
  const src = `${IMPORT}function call(f: () => void): void { f(); }
export class C extends Store {
  #n: i32 = 0;
  #xs: f64[] = [];
  #s: string = '';
  inc(): void { this.#n++; }
  get n(): i32 { return this.#n; }
  set label(v: string) { this.#s = v; }
  get label(): string { return this.#s; }
  pad(): void { grow(this.#xs); }
}
function grow(xs: f64[]): void { xs.push(0); }
function helper(c: C): void { c.inc(); }
function ping(c: C, k: i32): void { if (k > 0) pong(c, (k - 1) | 0); }
function pong(c: C, k: i32): void { ping(c, k); c.inc(); }
function idle(c: C, k: i32): i32 { return k > 0 ? idle(c, (k - 1) | 0) : c.n; }
export function bump(c: C): i32 { c.inc(); return c.n; }
export function viaHelper(k: i32, c: C): void { if (k > 0) helper(c); }
export function rec(c: C): void { ping(c, 3); }
export function rename(c: C): void { c.label = 'x'; }
export function both(a: C, b: C): i32 { a.inc(); return b.n; }
export function peek(c: C): i32 { return idle(c, 2); }
export function doubt(c: C): void { c.pad(); }
export function later(c: C): void { call(() => { c.inc(); }); }
`;
  writeFileSync(file, src);
  const r = analyze(file, src);
  assert.deepEqual(r.diagnostics, []);
  assert.deepEqual(Object.fromEntries(r.storeFns.map((f) => [f.name, f.sure])), {
    bump: [1], viaHelper: [1], rec: [1], rename: [1], both: [1, 0], peek: [0], doubt: [0], later: [0],
  });
});

/** The effects with the classes of every file (what `analyze` passes). */
function effectsWith(src: string, name = 'A') {
  const e = emitted(src);
  return storeEffects(e.classes.get(name)!, e.classes);
}

test('effects: a closure over `this` kept by an instance in a field runs later: every field, and not sure', () => {
  const src = `${IMPORT}class Child { #f: () => void = () => {}; on(f: () => void): void { this.#f = f; } fire(): void { this.#f(); } }
function fire(c: Child): void { c.fire(); }
export class A extends Store {
  #n: f64 = 0;
  #c: Child = new Child();
  reg(): void { this.#c.on(() => { this.#n++; }); }
  poke(): void { this.#c.fire(); }
  pokeOut(): void { fire(this.#c); }
}`;
  assert.deepEqual(effectsWith(src), { 'm:reg': [ALL, ALL, 0], 'm:poke': [ALL, ALL, 0], 'm:pokeOut': [ALL, ALL, 0] });
});

test('effects: a function taken out of a field by a mutating method reads and writes everything, and is sure', () => {
  const src = `${IMPORT}type H = { f: () => void };
export class A extends Store {
  #n: f64 = 0;
  #hs: H[] = [];
  run(): void { this.#hs.pop()!.f(); }
  first(): void { const h = this.#hs.shift(); if (h !== undefined) h.f(); }
}`;
  assert.deepEqual(effectsWith(src), { 'm:run': [ALL, ALL, 1], 'm:first': [ALL, ALL, 1] });
});

test('effects: fields that may share an instance read and write each other', () => {
  const src = `${IMPORT}class Child { x: f64 = 0; inc(): void { this.x++; } }
export class A extends Store {
  #a: Child;
  #b: Child;
  #n: f64 = 0;
  constructor() { super(); const c = new Child(); this.#a = c; this.#b = c; }
  bump(): void { this.#a.inc(); }
  get b(): f64 { return this.#b.x; }
  get n(): f64 { return this.#n; }
  reset(): void { this.#a = new Child(); }
}`;
  assert.deepEqual(effectsWith(src), { 'm:bump': [3, 3, 0], 'get:b': [3, 3, 0], 'get:n': [4, 0, 0], 'm:reset': [0, 1, 1] });
});

test('effects: a parameter that holds an instance may be one a field keeps', () => {
  const src = `${IMPORT}export class G { #n: f64 = 0; inc(): void { this.#n++; } get n(): f64 { return this.#n; } }
export class A extends Store {
  #s: string = '';
  #g: G | undefined = undefined;
  link(): void { this.#link(new G()); }
  touch(): void { this.#touch(new G()); }
  #link(g: G): void { this.#g = g; }
  #touch(g: G): void { g.inc(); }
  get s(): string { return this.#s; }
}`;
  assert.deepEqual(effectsWith(src), { 'm:link': [2, 2, 1], 'm:touch': [2, 2, 0], 'get:s': [1, 0, 0] });
});

test('effects: an instance whose class (or a subclass) may keep a function reads and writes everything', () => {
  const src = `${IMPORT}class Base { x: f64 = 0; }
class Sub extends Base { #f: () => void = () => {}; }
export class A extends Store {
  #n: f64 = 0;
  #b: Base = new Base();
  get x(): f64 { return this.#b.x; }
}`;
  assert.deepEqual(effectsWith(src), { 'get:x': [ALL, ALL, 0] });
});

test('effects: writes inside a closure are sure only if it runs during the member', () => {
  const src = `${IMPORT}function call(f: () => void): void { f(); }
export class A extends Store {
  #n: f64 = 0;
  #xs: f64[] = [];
  #f: () => void = () => {};
  viaFn(): void { call(() => { this.#n = 1; }); }
  nested(): void { const g = (): void => { this.#n = 1; }; call(() => { g(); }); }
  each(): void { this.#xs.forEach((v) => { this.#n = v; }); }
  local(): void { const g = (): void => { this.#n = 1; }; g(); g(); }
  later(): void { const g = (): void => { this.#n = 1; }; this.#keep(g); }
  #keep(g: () => void): void { this.#f = g; }
}`;
  const e = effectsWith(src);
  assert.deepEqual([e['m:each'], e['m:local']], [[2, 1, 1], [0, 1, 1]]);
  // The closure is kept in a field (a sure write of #f), but its own write is not sure.
  assert.deepEqual(e['m:later'], [0, 5, 1]);
  // Passed to a function of the file: it may keep it (in an instance) or not call it.
  assert.deepEqual(e['m:viaFn'], [0, 1, 0]);
  // A local function called only from such a closure runs when it does.
  assert.deepEqual(e['m:nested'], [0, 1, 0]);
});
