// State across calls (docs/language.md#exported-classes-state-across-calls): an exported class is a native object in Release. Checks the compiler's
// rules, the module wrapper and, with the real bridge (cpp/xtr_jsi.cpp) in Hermes, that the native module gives
// the same as the file's JavaScript version, that state persists across calls and that the GC frees the memory.
import '../packages/xtrjs/types/runtime.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { compileCrate } from '../packages/xtrjs/src/compiler/project.ts';
import { validate, sourceHash } from '../packages/xtrjs/src/compiler/xtr-file.ts';
import { transformSource } from '../packages/xtrjs/src/transform.ts';
import { hermes, scriptOf } from './hermes.ts';

const root = fileURLToPath(new URL('..', import.meta.url));
const FIXTURE = join(root, 'tests/fixtures/state.ts');
const VERSIONS = ['260318099.0.5', '260318099.0.9'];

function diagnosticsOf(src: string) {
  const dir = mkdtempSync(join(tmpdir(), 'xtr-state-'));
  const file = join(dir, 'f.xtr.ts');
  writeFileSync(file, src);
  return validate([file], { jsi: true }).diagnostics;
}

test('state: the fixture compiles without diagnostics and publishes one export per constructor, method and accessor', () => {
  const r = validate([FIXTURE], { jsi: true });
  assert.deepEqual(r.diagnostics.map((d) => `${d.code} ${d.line} ${d.message}`), []);
  const names = r.emitted!.exports.map((e) => e.name);
  for (const n of ['Graph__constructor', 'Graph__path', 'Graph__get__size', 'Graph__get__name', 'Graph__set__name', 'Graph__unite', 'degree', 'Counter__constructor', 'Counter__sum', 'flatSum']) {
    assert.ok(names.includes(n), `${n} in ${names.join(', ')}`);
  }
  // Private members (#unite) are not published; error classes are not native objects either.
  assert.ok(!names.some((n) => n.includes('#') || n.startsWith('NoPath')));
});

const REJECTIONS: [string, string, string][] = [
  ['TSN090', 'a public field', 'export class A { x: f64 = 1; m(): f64 { return this.x; } }'],
  ['TSN090', 'a TypeScript `private` field (it is a property in JS)', 'export class A { private x: f64 = 1; m(): f64 { return this.x; } }'],
  ['TSN091', 'a generic exported class', `export class Boxed<T> { #v: T; constructor(v: T) { this.#v = v; } get v(): T { return this.#v; } }
export function f(): f64 { return new Boxed<f64>(1).v; }`],
  ['TSN091', 'a generic method of an exported class', `export class A { #x: f64 = 1; id<T>(v: T): T { return v; } }`],
  ['TSN091', '`extends` on an exported class', 'class B { #y: f64 = 1; }\nexport class A extends B { #x: f64 = 1; }'],
  ['TSN091', 'a subclass of an exported class', 'export class A { #x: f64 = 1; }\nclass B extends A { #y: f64 = 2; }\nexport function f(): f64 { return 1; }'],
  ['TSN091', 'a static method', 'export class A { #x: f64 = 1; static create(): f64 { return 1; } }'],
  ['TSN010', 'an async method', 'export class A { #x: f64 = 1; async m(): Promise<f64> { return this.#x; } }'],
  ['TSN091', 'an abstract class', 'export abstract class A { #x: f64 = 1; }'],
  ['TSN063', 'a method that returns an instance', 'export class A { #x: f64 = 1; copy(): A { return new A(); } }'],
  ['TSN063', 'an async export that takes an instance', 'export class A { #x: f64 = 1; get x(): f64 { return this.#x; } }\nexport async function f(a: A): Promise<f64> { return a.x; }'],
  ['TSN063', 'an array of instances in an export', 'export class A { #x: f64 = 1; get x(): f64 { return this.#x; } }\nexport function f(a: A[]): i32 { return a.length; }'],
  ['TSN063', 'an optional instance in an export', 'export class A { #x: f64 = 1; get x(): f64 { return this.#x; } }\nexport function f(a?: A): f64 { return 1; }'],
  ['TSN063', 'an instance of a non-exported class', 'class A { x: f64 = 1; }\nexport function f(a: A): f64 { return a.x; }'],
  ['TSN063', 'a method that takes a non-exported class', 'class B { y: f64 = 1; }\nexport class A { #x: f64 = 1; m(b: B): f64 { return b.y; } }'],
];

for (const [codeOf, what, src] of REJECTIONS) {
  test(`state: ${what} is ${codeOf}`, () => {
    const ds = diagnosticsOf(src);
    assert.ok(ds.some((d) => d.code === codeOf), `expected ${codeOf}, got ${JSON.stringify(ds.map((d) => `${d.code} ${d.message}`))}`);
  });
}

// State may form cycles (it used to be TSN092): cycle collection only frees what no instance held by
// JavaScript can reach anymore (tests/memory.test.ts).
for (const [what, src] of [
  ['state that reaches a hierarchy with cycles', 'class Node { v: f64 = 0; sig: Node | undefined = undefined; }\nexport class A { #head: Node = new Node(); }'],
  ['an exported class that contains itself', 'export class A { #other: A | undefined = undefined; }'],
  ['a function stored in the state that captures the instance', 'export class A { #f: () => f64 = () => 0; #n: f64 = 1; bind(): void { this.#f = () => this.#n; } }'],
]) {
  test(`state: ${what} compiles`, () => {
    assert.deepEqual(diagnosticsOf(src).map((d) => d.code), []);
  });
}

test('state: an exported instance crosses as a parameter of a synchronous export', () => {
  assert.deepEqual(diagnosticsOf('export class A { #x: f64 = 1; get x(): f64 { return this.#x; } }\nexport function f(a: A, b: A): boolean { return a === b; }').map((d) => d.code), []);
});

test('state: the Release wrapper exports a class with the same public members; in Jest the class stays', () => {
  const src = readFileSync(FIXTURE, 'utf8');
  const prod = transformSource('/app/state.xtr.ts', src, { dev: false })!;
  assert.match(prod, /^ {7}class Graph \{/m);
  assert.match(prod, /export \{ __xtr_Graph as Graph \}/);
  assert.match(prod, /\["m", "path", __xtrG\["Graph__path"\], 2\]/);
  assert.doesNotMatch(prod, /Graph__#unite/);
  const dev = transformSource('/app/state.xtr.ts', src, { dev: true })!;
  assert.match(dev, /^export class Graph \{/m);
});

// ---------------------------------------------------------------- the real bridge in Hermes

let lib: string | undefined;
function crate(): string {
  if (lib) return lib;
  const out = mkdtempSync(join(tmpdir(), 'xtr-state-jsi-'));
  const h = sourceHash(readFileSync(FIXTURE, 'utf8'));
  const exports = validate([FIXTURE], { jsi: true }).emitted!.exports;
  const r = compileCrate([FIXTURE], out, { jsi: true, hashes: Object.fromEntries(exports.map((e) => [e.name, h])) });
  assert.deepEqual(r.diagnostics, []);
  const b = spawnSync('cargo', ['build', '--release', '--lib', '--quiet'], { cwd: out, encoding: 'utf8' });
  assert.equal(b.status, 0, b.stderr);
  lib = join(out, 'target/release/libxtr_out.a');
  return lib;
}

function runner(version: string): string {
  const h = hermes(version);
  assert.ok(h);
  const d = join(h.dir, 'destroot');
  const fw = join(d, 'Library/Frameworks/macosx');
  const bin = join(h.dir, 'state_jsi');
  const cpp = join(root, 'packages/xtrjs/cpp');
  const cc = spawnSync('clang++', ['-std=c++20', '-O2', join(root, 'tests/c/state_jsi.cpp'), join(cpp, 'xtr_jsi.cpp'), '-I', join(d, 'include'), '-I', cpp, '-F', fw, '-framework', 'hermesvm', `-Wl,-rpath,${fw}`, crate(), '-o', bin], { encoding: 'utf8' });
  assert.equal(cc.status, 0, cc.stderr);
  return bin;
}

/** The bundle's module (the Release wrapper) as a script: N = its exports. */
function nativeModule(): string {
  const src = readFileSync(FIXTURE, 'utf8');
  const ts_ = transformSource('/app/state.xtr.ts', src, { dev: false })!;
  const js = ts.transpileModule(ts_, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  return `const N = (function () { var exports = {}; var module = { exports }; ${js}\n return exports; })();\n`;
}

/** The file's JavaScript version (the Debug one): J = its classes and functions. */
function moduloJs(): string {
  return `const J = (function () { ${scriptOf(FIXTURE)}\n return { Graph, degree, NoPath, Counter, flatSum, Block }; })();\n`;
}

const SCENARIO = `
function attempt(f) {
  try { return 'ok ' + JSON.stringify(f()); } catch (e) {
    return 'throw ' + (e && e.constructor ? e.constructor.name : typeof e) + (e instanceof J.NoPath || e instanceof N.NoPath ? ' ' + e.from + '-' + e.upTo + ' ' + e.message : e instanceof RangeError ? ' ' + e.message : '');
  }
}
function scenario(m) {
  const out = [];
  const xs = new Float64Array([0, 1, 2, 3, 4, 5, 6, 7, 8]);
  const ys = new Float64Array([0, 0, 1, 1, 2, 2, 3, 3, 9]);
  const edges = new Int32Array([0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 1, 6, 6, 5, 2, 7]);
  const g = new m.Graph(xs, ys, edges, ' center ');
  xs[0] = 99; // the state belongs to the object: changing the argument afterwards does not touch it
  out.push(g instanceof m.Graph, g.constructor === m.Graph, Object.getPrototypeOf(g) === m.Graph.prototype, m.Graph.name, m.Graph.length);
  out.push(m.Graph.prototype.path.length, m.Graph.prototype.optional.length, Object.getOwnPropertyNames(m.Graph.prototype).join(), g.path.name, Object.getOwnPropertyDescriptor(m.Graph.prototype, 'size').get.name, Object.getOwnPropertyDescriptor(m.Graph.prototype, 'name').set.name, attempt(() => new g.neighbors(1)), attempt(() => { const r = g.path; return r(0, 1); }));
  out.push(Object.keys(g).join(), JSON.stringify(g), Object.keys({ ...g }).join(), Object.keys(m.Graph.prototype).join(), m.Graph.VERSION, m.Graph.LABEL);
  out.push(typeof Object.getOwnPropertyDescriptor(m.Graph.prototype, 'size').get, typeof Object.getOwnPropertyDescriptor(m.Graph.prototype, 'size').set);
  out.push(g.size, JSON.stringify(g.name));
  g.name = '  norte  ';
  out.push(JSON.stringify(g.name));
  out.push(attempt(() => Array.from(g.path(0, 5))), attempt(() => g.distance(g.path(0, 5))), attempt(() => g.neighbors(2)));
  g.append(0, 5);
  out.push(attempt(() => Array.from(g.path(0, 5))), g.calls());
  const c = new Float64Array(2);
  g.coordinates(3, c);
  out.push(Array.from(c).join());
  const p0 = { node: 2, cost: 0 };
  const steps = [p0, { node: 4, cost: 0 }];
  g.annotate(steps);
  out.push(steps[0] === p0, JSON.stringify(steps));
  const h = new m.Graph(new Float64Array(4), new Float64Array(4), new Int32Array(0), 'other');
  out.push(g.unite(h, 0, 3), JSON.stringify(h.neighbors(0)), g.same(g), g.same(h), m.degree(g, 2), m.degree(h, 3));
  out.push(attempt(() => new m.Graph(xs, new Float64Array(1), edges, 'x')), attempt(() => g.append(0, 99)), attempt(() => g.path(0, 8)));
  out.push(g.optional(1), g.optional(1, 2), g.optional(1, 2, 3), g.optional(1, undefined, 3));
  out.push(attempt(() => m.Graph.prototype.path.call({}, 0, 1)), attempt(() => g.unite(new m.Counter(), 0, 1)));
  g.extra = 1;
  out.push(Object.keys(g).join());
  class Sub extends m.Graph { twice() { return this.size * 2; } }
  const s = new Sub(new Float64Array(3), new Float64Array(3), new Int32Array([0, 1]), 's');
  out.push(s instanceof m.Graph, s.twice(), JSON.stringify(s.neighbors(1)));
  const k = new m.Counter();
  out.push(k.sum(1), k.sum(2.5), new m.Counter().sum(1));
  return out.join('\\n');
}
const native = scenario(N);
const js = scenario(J);
print(native === js ? 'same' : 'distinct');
print(native);
print('---');
print(js);
print('---');
// That it really is native: each native instance is a live Rust object.
const alive0 = liveHandles();
const k = new N.Counter();
k.sum(1);
print('native', liveHandles() - alive0);
// The GC frees the memory: a thousand unreferenced blocks are freed on the next call after collecting them.
// Hermes 0.9 (Hades) finishes sweeping the old generation on another thread: destructors of what was already garbage may
// run after gc(). Before measuring, collect until the number of live instances stops changing.
let previous = -1;
for (let i = 0; i < 100 && liveHandles() !== previous; i++) { previous = liveHandles(); gc(); N.flatSum(1, 2); }
// Even so, some earlier instance (from the scenario, a few dozen) may be freed during the measurement: so the counts
// allow that slack, and what is checked is that the thousand blocks are alive while referenced and that afterwards
// none remain.
const before = liveHandles();
// In a function: on return, the array and the blocks have no references (not even in the script's registers).
const createdCount = (function () {
  const blocks = [];
  for (let i = 0; i < 1000; i++) blocks.push(new N.Block(1000));
  return liveHandles() - before + blocks.length * 0;
})();
let rounds = 0;
do { gc(); N.flatSum(1, 2); rounds++; } while (liveHandles() - before > 0 && rounds < 100);
const remaining = liveHandles() - before;
print('gc', createdCount >= 950 && createdCount <= 1000 ? 'ok' : createdCount, remaining <= 0 ? 0 : remaining, rounds);
// What is still alive keeps its state.
print('alive', k.sum(2));
// Cost of a method versus a stateless exported function (both native) and in JavaScript.
const R = 300000;
function measures(f) { f(); const t = now(); f(); return ((now() - t) * 1000 / R).toFixed(1); }
const kn = new N.Counter(), kj = new J.Counter();
let acc = 0;
print('ns', measures(() => { for (let i = 0; i < R; i++) acc = N.flatSum(acc, 1); }), measures(() => { for (let i = 0; i < R; i++) kn.sum(1); }), measures(() => { for (let i = 0; i < R; i++) acc = J.flatSum(acc, 1); }), measures(() => { for (let i = 0; i < R; i++) kj.sum(1); }));
const gn = new N.Graph(new Float64Array(64).map((_, i) => i), new Float64Array(64), new Int32Array(Array.from({ length: 126 }, (_, i) => (i % 2 ? (i + 1) / 2 : (i / 2)))), 'n');
const gj = new J.Graph(new Float64Array(64).map((_, i) => i), new Float64Array(64), new Int32Array(Array.from({ length: 126 }, (_, i) => (i % 2 ? (i + 1) / 2 : (i / 2)))), 'n');
const R2 = 20000;
function measures2(f) { f(); const t = now(); f(); return ((now() - t) * 1000 / R2).toFixed(0); }
print('path', measures2(() => { for (let i = 0; i < R2; i++) gn.path(0, 63); }), measures2(() => { for (let i = 0; i < R2; i++) gj.path(0, 63); }));
done();
`;

for (const v of VERSIONS) {
  test(`state (Hermes ${v}): the native module gives the same as JavaScript, keeps state and the GC frees the memory`, { skip: hermes(v) === undefined && `no Hermes ${v} on the host (see tests/hermes.ts)` }, () => {
    const bin = runner(v);
    const dir = mkdtempSync(join(tmpdir(), 'xtr-state-js-'));
    const f = join(dir, 'script.js');
    writeFileSync(f, nativeModule() + moduloJs() + SCENARIO);
    // A reload: the second script runs in a new runtime, with the live instances of the first one already destroyed.
    const f2 = join(dir, 'reload.js');
    writeFileSync(f2, "print('reload', liveHandles() > 0); __xtr.flatSum(1, 2); print('reload', liveHandles()); done();\n");
    const r = spawnSync(bin, [f, f2], { encoding: 'utf8' });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    const [first, reload] = r.stdout.trimEnd().split('\n=== runtime 2\n');
    assert.equal(reload, 'reload true\nreload 0');
    const [sync, js, rest] = first.split('\n---\n');
    const [verdict, ...native] = sync.split('\n');
    assert.equal(native.join('\n'), js);
    assert.equal(verdict, 'same');
    const l = Object.fromEntries(rest.split('\n').map((x) => [x.split(' ')[0], x.split(' ').slice(1)]));
    assert.deepEqual(l.native, ['1']);
    assert.deepEqual(l.gc.slice(0, 2), ['ok', '0']);
    assert.deepEqual(l.alive, ['3']);
    console.log(`Hermes ${v}: collected in ${l.gc[2]} gc() round(s); ns per call (native function, native method, JS function, JS method): ${l.ns.join(', ')}; ns per route in a 64-node graph (native, JS): ${l.path.join(', ')}`);
  });
}

test('state: without the native code, or with another hash, the whole module uses JavaScript (a single warning)', () => {
  const src = readFileSync(FIXTURE, 'utf8');
  const js = ts.transpileModule(transformSource('/app/state.xtr.ts', src, { dev: false })!, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const g = globalThis as Record<string, unknown>;
  const load = () => {
    const exports: Record<string, any> = {};
    new Function('exports', 'module', js)(exports, { exports });
    return exports;
  };
  const warnings: string[] = [];
  const warn = console.warn;
  console.warn = (m: string) => warnings.push(m);
  try {
    delete g.__xtr;
    g.__xtrInstallTried = true;
    let m = load();
    const a = new m.Graph(new Float64Array(2), new Float64Array(2), new Int32Array([0, 1]), 'a');
    assert.deepEqual(a.neighbors(0), [1]);
    assert.equal(m.degree(a, 1), 1);
    assert.equal(warnings.length, 0);
    // Native code from another version of the file: the functions are there, but with another fingerprint.
    const native: Record<string, unknown> = { __hashes: {} };
    for (const e of validate([FIXTURE], { jsi: true }).emitted!.exports) {
      native[e.name] = () => assert.fail('the native code must not be used');
      (native.__hashes as Record<string, string>)[e.name] = 'another';
    }
    g.__xtr = native;
    m = load();
    assert.equal(new m.Counter().sum(2), 2);
    assert.equal(m.flatSum(1, 2), 3);
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], /built from another version of the file/);
  } finally {
    console.warn = warn;
    delete g.__xtr;
    delete g.__xtrInstallTried;
  }
});
