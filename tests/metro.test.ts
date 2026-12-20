import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { join } from 'node:path';
import vm from 'node:vm';
import ts from 'typescript';
import { fileHash, isXtr, sourceHash, transformSource, XtrSubsetError } from '../packages/xtrjs/src/transform.ts';

const root = fileURLToPath(new URL('..', import.meta.url));
const EMA_SRC = readFileSync(join(root, 'examples/kernels/ema.ts'), 'utf8');
const RSI_SRC = readFileSync(join(root, 'examples/kernels/rsi.ts'), 'utf8');
const FILE = '/project/calc/ema.xtr.ts';

/** Runs the generated TS code as a CommonJS module with a given global.__xtr; returns its exports. */
function evaluate(code: string, xtr?: unknown, warnings: string[] = []) {
  const js = ts.transpileModule(code, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const ctx: Record<string, unknown> = { exports: {}, console: { warn: (...x: unknown[]) => warnings.push(x.join(' ')) } };
  ctx.module = { exports: ctx.exports };
  vm.createContext(ctx);
  if (xtr !== undefined) vm.runInContext('globalThis.__xtr = undefined', ctx), ((vm.runInContext('globalThis', ctx) as { __xtr: unknown }).__xtr = xtr);
  vm.runInContext(js, ctx);
  return ctx.exports as Record<string, (...a: unknown[]) => unknown>;
}

test('isXtr recognizes only the .xtr.ts suffix', () => {
  assert.equal(isXtr('/a/b/ema.xtr.ts'), true);
  assert.equal(isXtr('calc/ema.xtr.ts'), true);
  assert.equal(isXtr('/a/b/ema.ts'), false);
  assert.equal(isXtr('/a/b/ema.xtr.tsx'), false);
  assert.equal(isXtr('/a/b/ema.xtr.js'), false);
  assert.equal(isXtr('/a/b/xtr.ts'), false);
});

test('(d) a file without the suffix is left untouched, even if it does not follow the subset', () => {
  const src = 'export const greeting: string = "hola";\n';
  assert.equal(transformSource('/p/App.ts', src, { dev: true }), null);
  assert.equal(transformSource('/p/App.ts', src, { dev: false }), null);
});

test('(a) in development the user code passes through as is and only f64/i32 is appended at the end', () => {
  const out = transformSource(FILE, EMA_SRC, { dev: true });
  assert.ok(out);
  assert.ok(out.startsWith(EMA_SRC), 'the original text goes intact at the start');
  const rest = out.slice(EMA_SRC.length);
  assert.ok(!rest.includes('\n'), 'what is appended fits on one line (it moves nothing)');
  assert.ok(!rest.includes('__xtr'), 'in development there is no wrapper');
});

test('(a) in development the module runs in JS even if global.__xtr is installed', () => {
  const out = transformSource(FILE, EMA_SRC, { dev: true })!;
  const native = () => 'NATIVE';
  const m = evaluate(out, { ema: native, __hashes: { ema: sourceHash(EMA_SRC) } });
  assert.notEqual(m.ema, native);
  const r = m.ema(new Float64Array([1, 2, 3]), 2) as Float64Array;
  assert.equal(Object.prototype.toString.call(r), '[object Float64Array]'); // another realm (vm)
  assert.deepEqual(Array.from(r), [1, 2 * (2 / 3) + 1 * (1 - 2 / 3), 3 * (2 / 3) + (2 * (2 / 3) + 1 * (1 - 2 / 3)) * (1 - 2 / 3)]);
});

test('the appended f64()/i32() reproduce src/runtime.ts (truncates, saturates, NaN → 0, no -0)', () => {
  const src = 'export function conv(x: f64): i32 {\n  return i32(x);\n}\n';
  const m = evaluate(transformSource('/p/c.xtr.ts', src, { dev: true })!);
  const cases: [number, number][] = [[1.9, 1], [-1.9, -1], [NaN, 0], [1e12, 2147483647], [-1e12, -2147483648], [-0.5, 0]];
  for (const [x, expected] of cases) assert.ok(Object.is(m.conv(x), expected), `i32(${x}) = ${m.conv(x)}`);
});

test('(b) in production each export uses global.__xtr.<name> if it exists and its hash matches', () => {
  const src = RSI_SRC + 'export function twice(x: f64): f64 {\n  return x * 2;\n}\n';
  const out = transformSource(FILE, src, { dev: false })!;
  const h = sourceHash(src);
  const rsiN = () => 'rsi native';
  const doubleN = () => 'twice native';
  const m = evaluate(out, { rsi: rsiN, twice: doubleN, __hashes: { rsi: h, twice: h } });
  assert.equal(m.rsi, rsiN, 'the export is the native function itself');
  assert.equal(m.twice, doubleN);
  assert.equal(m.rsiValue, undefined, 'non-exported functions stay unexported');
});

test('(b) in production without global.__xtr each export falls back to the original JS implementation', () => {
  const out = transformSource(FILE, RSI_SRC, { dev: false })!;
  const m = evaluate(out);
  assert.equal(typeof m.rsi, 'function');
  const v = new Float64Array([1, 2, 1, 3, 2, 4]);
  const r = m.rsi(v, 2) as Float64Array;
  // Same output as the original examples/rsi.ts run in Node.
  const orig = evaluate(RSI_SRC + `;function f64(x){return x}`).rsi(v, 2) as Float64Array;
  assert.deepEqual(Array.from(r), Array.from(orig));
});

test('(b) in production it falls back to JS if a specific export is missing from global.__xtr', () => {
  const src = EMA_SRC + 'export function twice(x: f64): f64 {\n  return x * 2;\n}\n';
  const out = transformSource(FILE, src, { dev: false })!;
  const emaN = () => 'ema native';
  const m = evaluate(out, { ema: emaN, __hashes: { ema: sourceHash(src) } });
  assert.equal(m.ema, emaN);
  assert.equal(m.twice(3), 6);
});

test('(b) in production it falls back to JS and warns once if the native code was built from another version of the file', () => {
  const out = transformSource(FILE, EMA_SRC, { dev: false })!;
  const warnings: string[] = [];
  const emaN = () => 'ema native';
  const m = evaluate(out, { ema: emaN, __hashes: { ema: 'other-hash' } }, warnings);
  assert.notEqual(m.ema, emaN);
  assert.deepEqual(Array.from(m.ema(new Float64Array([5]), 3) as Float64Array), [5]);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /ema/);
  assert.match(warnings[0], /Rebuild the app \(Xcode or Gradle\)/);
});

test('(b) the wrapper does not move the lines of the original code', () => {
  const out = transformSource(FILE, EMA_SRC, { dev: false })!;
  const a = EMA_SRC.split('\n');
  const b = out.split('\n');
  for (let i = 0; i < a.length - 1; i++) {
    assert.equal(b[i].length, a[i].length, `line ${i + 1}`);
    assert.equal(b[i].replace(/^ {6}(?= function)/, 'export'), a[i]);
  }
});

test('(c) a subset error is thrown with file, line, column and TSN code', () => {
  const src = 'export function f(x: f64): f64 {\n  const s = /hola/;\n  return x;\n}\n';
  for (const dev of [true, false]) {
    let e: unknown;
    try {
      transformSource('/p/calc/bad.xtr.ts', src, { dev });
    } catch (err) {
      e = err;
    }
    assert.ok(e instanceof XtrSubsetError, `dev=${dev}`);
    assert.match(e.message, /\/p\/calc\/bad\.xtr\.ts:2:13 TSN008/);
    assert.deepEqual(e.loc, { line: 2, column: 12 });
    assert.match(e.codeFrame, /const s = \/hola\//);
    assert.match(e.codeFrame, /\^/);
    assert.match(e.codeFrame, /help: not supported yet — contributions welcome, see \/\S*\/docs\/errors\/TSN008\.md/);
    assert.match(e.message, /\n  help: not supported yet — contributions welcome, see \/\S*\/docs\/errors\/TSN008\.md/);
  }
});

test('(c) tsc type errors and FFI layer errors are reported too', () => {
  assert.throws(() => transformSource('/p/t.xtr.ts', 'export function f(x: f64): i32 {\n  return x;\n}\n', { dev: true }), (e: Error) => {
    assert.ok(e instanceof XtrSubsetError);
    assert.match(e.message, /:2:\d+ (TS\d+|TSN\d+)/);
    return true;
  });
  assert.throws(() => transformSource('/p/t.xtr.ts', 'export function install(x: f64): f64 {\n  return x;\n}\n', { dev: true }), /TSN041/);
});

test('(c) an error in one file does not contaminate another (the TS program is per file)', () => {
  assert.throws(() => transformSource('/p/a.xtr.ts', 'export function f(): f64 {\n  return "x";\n}\n', { dev: true }));
  assert.ok(transformSource('/p/b.xtr.ts', EMA_SRC, { dev: true }));
});

test('sourceHash is stable and detects any change', () => {
  assert.equal(sourceHash(EMA_SRC), sourceHash(EMA_SRC));
  assert.notEqual(sourceHash(EMA_SRC), sourceHash(EMA_SRC + ' '));
  assert.match(sourceHash(EMA_SRC), /^[0-9a-f]{16}$/);
});

test('(c) `export default function` gives TSN044 (the global.__xtr name has to be the export\'s)', () => {
  assert.throws(() => transformSource('/p/d.xtr.ts', 'export default function f(x: f64): f64 {\n  return x;\n}\n', { dev: true }), /d\.xtr\.ts:1:1 TSN044/);
});

test('xtrjs/runtime (runtime.cjs) reproduces the same f64()/i32()', () => {
  const ctx: Record<string, unknown> = { Math, Number };
  vm.createContext(ctx);
  vm.runInContext(readFileSync(join(root, 'packages/xtrjs/types/runtime.cjs'), 'utf8'), ctx);
  const i32 = vm.runInContext('globalThis.i32', ctx) as (x: number) => number;
  const f64 = vm.runInContext('globalThis.f64', ctx) as (x: number) => number;
  const cases: [number, number][] = [[1.9, 1], [-1.9, -1], [NaN, 0], [1e12, 2147483647], [-1e12, -2147483648], [-0.5, 0]];
  for (const [x, expected] of cases) assert.ok(Object.is(i32(x), expected), `i32(${x}) = ${i32(x)}`);
  assert.equal(f64(2.5), 2.5);
});

// ---- stores (`export class X extends Store`): the wiring in both modes ----

const STORE_FILE = join(root, 'tests/fixtures/store.xtr.ts');
const STORE_SRC = readFileSync(STORE_FILE, 'utf8');
const requireStore = createRequire(import.meta.url);
const STORE_CORE = requireStore('../packages/xtrjs/store/index.cjs');

/** Like `evaluate`, with `require('xtrjs/store')` (the real core) and the other `require`s from `modules`. */
function evaluateWithStore(code: string, xtr?: unknown, modules: Record<string, unknown> = {}, warnings: string[] = []) {
  const js = ts.transpileModule(code, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const ctx: Record<string, unknown> = { exports: {}, console: { warn: (...x: unknown[]) => warnings.push(x.join(' ')) } };
  ctx.module = { exports: ctx.exports };
  ctx.require = (s: string) => (s === 'xtrjs/store' ? STORE_CORE : modules[s]);
  vm.createContext(ctx);
  if (xtr !== undefined) (vm.runInContext('globalThis', ctx) as { __xtr: unknown }).__xtr = xtr;
  vm.runInContext(js, ctx);
  return ctx.exports as Record<string, any>;
}

/** The notices of `count` during `act(m, c)`, on a new Cart of the module `m`. */
function countNotices(m: Record<string, any>, act: (m: Record<string, any>, c: any) => void): string[] {
  const out: string[] = [];
  const c = new m.Cart('x');
  STORE_CORE.subscribe(c, (s: any) => s.count, (v: number, p: number) => out.push(`${p}>${v}`));
  act(m, c);
  return out;
}

test('stores, development: the members are wrapped in place and the exported function is replaced by its wrapper (CommonJS)', () => {
  const out = transformSource(STORE_FILE, STORE_SRC, { dev: true })!;
  // The source as it is, but for the accessor at the end of the line that opens the store (tests/store-shape.test.ts).
  assert.ok(out.replace(/ static \[Symbol\.for\('xtr\.io'\)\]\(.*$/m, '').startsWith(STORE_SRC));
  assert.match(out, /\nimport \{ Store as __xtrStore, __storeClass as __xtrSC, __storeFunction as __xtrSF \} from 'xtrjs\/store';\n__xtrSC\(Cart, \{"get:label":\[2,0,0\],.*\}, \[\[\["#prices",\{"array":"f64"\}\],.*\]\);\nfill = __xtrSF\(fill, \[0\], \[1\]\);$/);
  const m = evaluateWithStore(out);
  assert.deepEqual(countNotices(m, (x, c) => x.fill(c, 3)), ['0>3']);
  assert.deepEqual(countNotices(m, (_, c) => c.addTwo(1)), ['0>2']);
  assert.deepEqual([m.fill.name, m.fill.length], ['fill', 2]);
});

test('stores, development: with ES modules the importer sees the wrapper (a live binding)', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'xtr-store-esm-'));
  const file = join(dir, 'store.mts');
  // Node strips the types; `xtrjs/store` is the core itself (the temporary folder has no node_modules).
  const out = transformSource(STORE_FILE, STORE_SRC, { dev: true })!.replaceAll("'xtrjs/store'", JSON.stringify(pathToFileURL(join(root, 'packages/xtrjs/store/index.cjs')).href));
  writeFileSync(file, out);
  const m = await import(pathToFileURL(file).href);
  assert.deepEqual(countNotices(m, (x, c) => x.fill(c, 2)), ['0>2']);
});

test('stores, production: the native class extends Store, and the class chosen is wrapped once, after its members', () => {
  const out = transformSource(STORE_FILE, STORE_SRC, { dev: false })!;
  assert.match(out, /^ {2}class Cart extends __xtrStore \{\n {4}constructor\(label: any\) \{ super\(\); __c\(this, label\); \}\n {2}\}$/m);
  assert.equal(out.match(/__xtrSC\(/g)?.length, 1);
  assert.match(out, /\}\)\(\); export \{ __xtr_Cart as Cart \};\n__xtrSC\(__xtr_Cart, \{"get:label"/);
  assert.match(out, /const __xtr_fill = __xtrSF\(__xtrNative \? __xtrG\["fill"\] : fill, \[0\], \[1\]\);/);
  // A store is not an error class.
  assert.ok(!out.includes('__xtrRegisterErrors'));
  // Without native code: the JavaScript class, wrapped once (its members are the wrappers of the original ones).
  const m = evaluateWithStore(out);
  assert.deepEqual(countNotices(m, (x, c) => { x.fill(c, 2); c.add(1); }), ['0>2', '2>3']);
  assert.throws(() => STORE_CORE.subscribe(new m.Cart('x'), (s: any) => s.add(1), () => {}), /Cart\.add changes the store/);
});

test('stores, production: a native class with fake registry functions; a store error class stays an error class', () => {
  const src = STORE_SRC + 'export class Bad extends Error {\n  constructor(m: string) { super(m); this.name = "Bad"; }\n}\n';
  const out = transformSource('/p/store.xtr.ts', src, { dev: false })!;
  assert.match(out, /__xtrRegisterErrors\(\{ "Bad": Bad \}\);/);
  // The fingerprint of a file with stores covers the version of the shape rules too (xtr-file.ts, fileHash).
  const h = fileHash(src, true);
  assert.notEqual(h, sourceHash(src));
  const n: Record<string, any> = { __hashes: {} };
  // An exported store also has its native save and load (persist-emit.ts): without them the binary is older, and the twin runs.
  for (const k of ['constructor', 'get__label', 'set__label', 'get__count', 'add', 'addTwo', 'addOrFail', 'total', 'summary', 'latest', 'pad', 'persist__save', 'persist__load', 'persist__bytes']) {
    n[`Cart__${k}`] = k === 'constructor' ? (self: any) => { self.n = 0; } : k === 'get__count' ? function (this: any) { return this.n; } : function (this: any) { this.n += 2; };
    n.__hashes[`Cart__${k}`] = h;
  }
  n.fill = (c: any) => { c.n += 10; };
  n.__hashes.fill = h;
  const m = evaluateWithStore(out, n);
  assert.deepEqual(countNotices(m, (x, c) => { c.add(1); x.fill(c, 3); }), ['0>2', '2>12']);
  const c = new m.Cart('x');
  assert.ok(c instanceof STORE_CORE.Store);
  assert.deepEqual([c.add.name, c.add.length, m.Cart.prototype.add === n.Cart__add], ['add', 1, false]);
});

test('stores: an exported function with a rest parameter and a store, in both modes', () => {
  const src = STORE_SRC + 'export function many(c: Cart, ...xs: f64[]): void { for (const x of xs) c.add(x); }\n';
  const dev = evaluateWithStore(transformSource('/p/store.xtr.ts', src, { dev: true })!);
  assert.deepEqual(countNotices(dev, (x, c) => x.many(c, 1, 2, 3)), ['0>3']);
  assert.deepEqual([dev.many.name, dev.many.length], ['many', 1]);
  const prod = evaluateWithStore(transformSource('/p/store.xtr.ts', src, { dev: false })!);
  assert.deepEqual(countNotices(prod, (x, c) => x.many(c, 1, 2)), ['0>2']);
  assert.deepEqual([prod.many.name, prod.many.length], ['many', 1]);
});

test('stores: a file that only takes a store of another file imports the core for its function, and nothing for a class', () => {
  const uses = join(root, 'tests/fixtures/store-uses.xtr.ts');
  const src = readFileSync(uses, 'utf8');
  const dev = transformSource(uses, src, { dev: true })!;
  assert.ok(dev.endsWith("\nimport { Store as __xtrStore, __storeClass as __xtrSC, __storeFunction as __xtrSF } from 'xtrjs/store';\naddAll = __xtrSF(addAll, [0], [1]);"));
  const prod = transformSource(uses, src, { dev: false })!;
  assert.match(prod, /const __xtr_addAll = __xtrSF\(__xtrPick\("addAll", addAll\), \[0\], \[1\]\);/);
  assert.ok(!prod.includes('__xtrSC('));
});
