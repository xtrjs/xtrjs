// Stores (`export class Cart extends Store`, with `Store` from `xtrjs/store`): the compiler accepts the form, checks
// its rules (TSN151) and emits the store in Rust as an ordinary exported class.
import '../packages/xtrjs/types/runtime.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadProgram } from '../packages/xtrjs/src/compiler/frontend.ts';
import { dependencies } from '../packages/xtrjs/src/compiler/modules.ts';
import { fileHash, hashesWithImports, sourceHash, validate } from '../packages/xtrjs/src/compiler/xtr-file.ts';
import { cargoCheck } from './support.ts';

const root = fileURLToPath(new URL('..', import.meta.url));
const FIXTURE = join(root, 'tests/fixtures/store.xtr.ts');
const IMPORT = "import { Store } from 'xtrjs/store';\n";

function diagnosticsOf(src: string) {
  const dir = mkdtempSync(join(tmpdir(), 'xtr-store-'));
  const file = join(dir, 'f.xtr.ts');
  writeFileSync(file, src);
  return validate([file], { jsi: true }).diagnostics;
}

const codes = (src: string) => diagnosticsOf(src).map((d) => `${d.code} ${d.line} ${d.message}`);

test('store: the fixture compiles without diagnostics and publishes its public members and `fill`', () => {
  const r = validate([FIXTURE], { jsi: true });
  assert.deepEqual(r.diagnostics.map((d) => `${d.code} ${d.line} ${d.message}`), []);
  const names = r.emitted!.exports.map((e) => e.name);
  for (const n of ['Cart__constructor', 'Cart__add', 'Cart__get__label', 'Cart__set__label', 'fill']) assert.ok(names.includes(n), `${n} in ${names.join(', ')}`);
  assert.ok(!names.some((n) => n.includes('#')), names.join(', '));
});

test('store: the Rust of the fixture compiles', () => {
  const r = validate([FIXTURE], { jsi: true });
  const check = cargoCheck(r.emitted!.code);
  assert.ok(check.ok, check.stderr);
});

test('store: writing inside an element of a field compiles to Rust (the index check read the borrow before taking it)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'xtr-store-'));
  const file = join(dir, 'f.xtr.ts');
  writeFileSync(file, `${IMPORT}type Row = { a: f64; b: f64 };
export class T extends Store {
  #rows: Row[] = [];
  add(a: f64): void { this.#rows.push({ a, b: 0 }); }
  set0(): void { this.#rows[0].b = 1; }
  bump(i: i32, v: f64): void { this.#rows[i].b += v; }
}`);
  const r = validate([file], { jsi: true });
  assert.deepEqual(r.diagnostics.map((d) => `${d.code} ${d.line} ${d.message}`), []);
  const check = cargoCheck(r.emitted!.code);
  assert.ok(check.ok, check.stderr);
});

test('store: `xtrjs/store` resolves in a folder without node_modules', () => {
  assert.deepEqual(codes(readFileSync(FIXTURE, 'utf8')), []);
});

test('store: `xtrjs/store` is not a dependency: the fingerprint is the file\'s own', () => {
  const { program } = loadProgram([FIXTURE]);
  const text = readFileSync(FIXTURE, 'utf8');
  // Its text and the version of the shape rules (fileHash).
  assert.equal(hashesWithImports(program).get(FIXTURE), fileHash(text, true));
  assert.notEqual(fileHash(text, true), sourceHash(text));
  assert.deepEqual(dependencies(program.getSourceFile(FIXTURE)!), []);
});

test('store: a class of the file named `Store`, and one that extends it, are ordinary classes', () => {
  assert.deepEqual(codes('class Store { x: f64 = 1; }\nclass B extends Store { y: f64 = 2; }\nexport function f(): f64 { const b = new B(); return b.x + b.y; }'), []);
});

test('store: `Store` imported under another name is still the base of a store', () => {
  assert.deepEqual(codes("import { Store as Base } from 'xtrjs/store';\nexport class A extends Base { #x: f64 = 0; get x(): f64 { return this.#x; } }"), []);
});

test('store: a private member and a function of the file that is not exported may receive the store', () => {
  const src = `${IMPORT}function bump(a: A): void { a.add(1); }
export class A extends Store {
  #x: f64 = 0;
  add(v: f64): void { this.#x += v; }
  twice(): void { this.#with(this); bump(this); }
  #with(a: A): void { a.add(1); }
}`;
  assert.deepEqual(codes(src), []);
});

test('store: an exported function, a private member and an exported class that is not a store may take an instance of an exported class', () => {
  const src = `${IMPORT}export class G { #n: f64 = 0; inc(): void { this.#n++; } }
export class H { #n: f64 = 0; put(g: G): void { g.inc(); } }
export class A extends Store {
  #g: G = new G();
  #x: f64 = 0;
  reset(): void { this.#with(new G()); }
  #with(g: G): void { this.#g = g; }
}
export function both(a: A, g: G): void { a.reset(); g.inc(); }`;
  assert.deepEqual(codes(src), []);
});

const A = 'export class A extends Store { #x: f64 = 0; add(v: f64): void { this.#x += v; } }\n';
const G = 'export class G { #n: f64 = 0; inc(): void { this.#n++; } }\n';

const REJECTIONS: [string, string, string][] = [
  ['TSN151', 'a class that extends Store without `export`', `${IMPORT}class A extends Store { #x: f64 = 0; }\nexport function f(): f64 { return 1; }`],
  ['TSN151', 'a class that extends a store', `${IMPORT}${A}class B extends A { #y: f64 = 0; }`],
  ['TSN151', 'a constructor that does something before `super()`', `${IMPORT}export class A extends Store { #x: f64; constructor(x: f64) { const y = x + 1; super(); this.#x = y; } }`],
  ['TSN151', '`super()` twice', `${IMPORT}export class A extends Store { #x: f64 = 0; constructor(b: boolean) { super(); if (b) super(); } }`],
  ['TSN151', '`new` of a store in a function', `${IMPORT}export class A extends Store { #x: f64 = 0; constructor() { super(); } add(v: f64): void { this.#x += v; } }\nexport function f(): void { const a = new A(); a.add(1); }`],
  ['TSN151', '`new` of a store in its own method', `${IMPORT}export class A extends Store { #x: f64 = 0; copy(): void { const b = new A(); } }`],
  ['TSN151', 'a store in a field', `${IMPORT}${A}class H { #a: A; constructor(a: A) { this.#a = a; } }\nexport function f(a: A): void { const h = new H(a); }`],
  ['TSN151', 'an array of stores', `${IMPORT}${A}function g(xs: A[]): i32 { return xs.length; }\nexport function f(a: A): i32 { return g([a]); }`],
  ['TSN151', 'a map of stores', `${IMPORT}${A}function g(m: Map<string, A>): i32 { return m.size; }\nexport function f(): i32 { return g(new Map()); }`],
  ['TSN151', 'a store in a record', `${IMPORT}${A}type R = { a: A; n: f64 };\nfunction g(r: R): f64 { return r.n; }\nexport function f(a: A): f64 { return g({ a, n: 1 }); }`],
  ['TSN151', 'an optional store', `${IMPORT}${A}function g(a?: A): f64 { return 1; }\nexport function f(): f64 { return g(); }`],
  ['TSN151', 'an array of stores inferred in a local', `${IMPORT}${A}export function f(a: A): i32 { const xs = [a]; return xs.length; }`],
  ['TSN151', 'a store as a parameter of a method of an exported class', `${IMPORT}${A}export class B { #n: f64 = 0; put(a: A): void { a.add(this.#n); } }`],
  ['TSN151', 'a store as a parameter of the constructor of an exported class', `${IMPORT}${A}export class B { #n: f64 = 0; constructor(a: A) { a.add(1); } }`],
  ['TSN151', 'a store as a parameter of a setter of an exported class', `${IMPORT}${A}export class B { #n: f64 = 0; set a(a: A) { a.add(this.#n); } }`],
  ['TSN151', 'a store as a parameter of a method of another store', `${IMPORT}${A}export class B extends Store { #n: f64 = 0; put(a: A): void { a.add(this.#n); } }`],
  ['TSN151', 'a store as a parameter of a method of the same store', `${IMPORT}export class A extends Store { #x: f64 = 0; add(v: f64): void { this.#x += v; } merge(o: A): void { o.add(this.#x); } }`],
  ['TSN151', 'a store as a parameter of the constructor of the same store', `${IMPORT}export class A extends Store { #x: f64 = 0; constructor(o: A) { super(); o.add(1); } add(v: f64): void { this.#x += v; } }`],
  ['TSN151', 'an instance of an exported class as a parameter of a method of a store', `${IMPORT}${G}export class A extends Store { #x: f64 = 0; touch(g: G): void { g.inc(); } }`],
  ['TSN151', 'an instance of an exported class as a parameter of the constructor of a store', `${IMPORT}${G}export class A extends Store { #g: G; constructor(g: G) { super(); this.#g = g; } }`],
  ['TSN151', 'an instance of an exported class as a parameter of a setter of a store', `${IMPORT}${G}export class A extends Store { #g: G = new G(); set g(g: G) { this.#g = g; } }`],
  ['TSN151', 'an array of instances of an exported class as a parameter of a method of a store', `${IMPORT}${G}export class A extends Store { #x: f64 = 0; touch(gs: G[]): void { for (const g of gs) g.inc(); } }`],
  ['TSN151', 'an optional instance of an exported class as a parameter of a method of a store', `${IMPORT}${G}export class A extends Store { #x: f64 = 0; touch(g?: G): void { if (g) g.inc(); } }`],
  ['TSN151', 'a map of instances of an exported class as a parameter of a method of a store', `${IMPORT}${G}export class A extends Store { #x: f64 = 0; touch(m: Map<string, G>): void { this.#x = m.size; } }`],
  // A record cannot hold a class instance at all (TSN045), in a store or elsewhere.
  ['TSN045', 'a record with an instance of an exported class as a parameter of a method of a store', `${IMPORT}${G}type R = { g: G; n: f64 };\nexport class A extends Store { #x: f64 = 0; touch(r: R): void { this.#x = r.n; } }`],
  ['TSN151', 'an optional store as a parameter of a method of another store', `${IMPORT}${A}export class B extends Store { #n: f64 = 0; put(a?: A): void { if (a) a.add(this.#n); } }`],
  ['TSN151', 'a map of stores as a parameter of a method of another store', `${IMPORT}${A}export class B extends Store { #n: f64 = 0; put(m: Map<string, A>): void { this.#n = m.size; } }`],
  ['TSN151', 'a record with a store as a parameter of a method of another store', `${IMPORT}${A}type R = { a: A; n: f64 };\nexport class B extends Store { #n: f64 = 0; put(r: R): void { this.#n = r.n; } }`],
  ['TSN100', 'importing `subscribe` from xtrjs/store', "import { Store, subscribe } from 'xtrjs/store';\nexport function f(): f64 { return 1; }"],
  ['TSN100', '`import * as` of xtrjs/store', "import * as s from 'xtrjs/store';\nexport function f(): f64 { return 1; }"],
  ['TSN100', 're-exporting Store', "export { Store } from 'xtrjs/store';\nexport function f(): f64 { return 1; }"],
  ['TSN091', 'a generic store', `${IMPORT}export class A<T> extends Store { #v: T; constructor(v: T) { super(); this.#v = v; } }`],
  ['TSN090', 'a public field in a store', `${IMPORT}export class A extends Store { x: f64 = 0; }`],
  ['TSN010', 'an async method in a store', `${IMPORT}export class A extends Store { #x: f64 = 0; async m(): Promise<f64> { return this.#x; } }`],
  ['TSN063', 'a store method that returns an instance', `${IMPORT}export class A extends Store { #x: f64 = 0; me(): A { return this; } }`],
];

test('store: importing anything but Store says that `subscribe` belongs to the app\'s code', () => {
  const [d] = diagnosticsOf("import { subscribe } from 'xtrjs/store';\nexport function f(): f64 { return 1; }");
  assert.equal(d.code, 'TSN100');
  assert.match(d.message, /`subscribe` and the rest are used from the app's code/);
});

test('store: a constructor that does something before `super()` says what it must do', () => {
  const [d] = diagnosticsOf(`${IMPORT}export class A extends Store { #x: f64; constructor(x: f64) { const y = x + 1; super(); this.#x = y; } }`);
  assert.equal(d.code, 'TSN151');
  assert.match(d.message, /the constructor of the store "A" must start with `super\(\)`, without arguments, and call it only there/);
});

test('store: an instance of an exported class as a parameter of a store says who could change it', () => {
  const ds = diagnosticsOf(`${IMPORT}${G}export class A extends Store { #x: f64 = 0; touch(g: G): void { g.inc(); } }`);
  assert.deepEqual(ds.map((d) => `${d.code} ${d.line} ${d.col}`), ['TSN151 3 51']);
  assert.match(ds[0].message, /the method "A\.touch" takes an instance of "G", an exported class: JavaScript or another store could change that instance/);
});

for (const [codeOf, what, src] of REJECTIONS) {
  test(`store: ${what} is ${codeOf}`, () => {
    const ds = diagnosticsOf(src);
    assert.ok(ds.some((d) => d.code === codeOf), `expected ${codeOf}, got ${JSON.stringify(ds.map((d) => `${d.code} ${d.message}`))}`);
  });
}
