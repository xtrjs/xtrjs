// Imports between *.xtr.ts, part two (modules.ts, namespaces.ts): unions and literal aliases, classes (exported and
// error), re-exports (`export { … } from`, `export * from`, `export { imported }`) and `import * as`. Everything goes
// into the same crate: a call into another file is a Rust call, like one within the same file. See
// docs/language.md#imports-between-files.
import '../packages/xtrjs/types/runtime.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import vm from 'node:vm';
import ts from 'typescript';
import { loadProgram } from '../packages/xtrjs/src/compiler/frontend.ts';
import { emitRust } from '../packages/xtrjs/src/compiler/emit.ts';
import { compileCrate } from '../packages/xtrjs/src/compiler/project.ts';
import { analyze, hashesWithImports, sourceHash, validate } from '../packages/xtrjs/src/compiler/xtr-file.ts';
import { checkSubset } from '../packages/xtrjs/src/compiler/subset.ts';
import { transformSource } from '../packages/xtrjs/src/transform.ts';
import * as shapes from './fixtures/imports/shapes.xtr.ts';
import * as uses from './fixtures/imports/uses.xtr.ts';
import * as barrel from './fixtures/imports/barrel.xtr.ts';
import { compareWithRust, rsF64, type Case } from './support.ts';
import { hermes } from './hermes.ts';

const root = fileURLToPath(new URL('..', import.meta.url));
const dir = fileURLToPath(new URL('./fixtures/imports/', import.meta.url));
const SHAPES = join(dir, 'shapes.xtr.ts');
const EXTRA = join(dir, 'extra.xtr.ts');
const BARREL = join(dir, 'barrel.xtr.ts');
const USES = join(dir, 'uses.xtr.ts');
const ALL = [SHAPES, EXTRA, BARREL, USES];

function emit(files: string[] = ALL) {
  const { program, diagnostics } = loadProgram(files);
  const out = emitRust(program);
  return { program, code: out.code, exports: out.exports, diagnostics: [...diagnostics, ...checkSubset(program), ...out.diagnostics] };
}

const arr = (xs: number[]) => `&[${xs.map(rsF64).join(', ')}]`;

test('unions, literal aliases, constants, classes, re-exports and import * as: the same in Node and in Rust', () => {
  const { code, diagnostics } = emit();
  assert.deepEqual(diagnostics, []);
  const rs = [0.5, 1, 2.25];
  const cases: Case[] = [
    { rs: `total(${arr(rs)})`, js: uses.total(Float64Array.from(rs)), ty: 'f64' },
    { rs: `total(&[])`, js: uses.total(new Float64Array(0)), ty: 'f64' },
    { rs: `perimeters(${rsF64(3)}, ${rsF64(4.5)})`, js: uses.perimeters(3, 4.5), ty: 'f64' },
    { rs: `count(${arr([1.5, -2, 7])})`, js: uses.count(Float64Array.from([1.5, -2, 7])), ty: 'f64' },
    { rs: `safe(${rsF64(2)})`, js: uses.safe(2), ty: 'f64' },
    { rs: `safe(${rsF64(-3.5)})`, js: uses.safe(-3.5), ty: 'f64' },
    { rs: `local(${rsF64(1.25)})`, js: barrel.local(1.25), ty: 'f64' },
  ];
  assert.deepEqual(compareWithRust(code, cases), []);
});

test('a function from another file (also through import * as or a re-export) is a direct Rust call, like one within the same file', () => {
  const { code } = emit();
  const body = (f: string) => code.slice(code.indexOf(`pub fn ${f}(`), code.indexOf('\n}\n', code.indexOf(`pub fn ${f}(`)));
  // `fm.area(f)` and `surface(…)` (area through the barrel, renamed): both are `area(…)`.
  assert.equal((body('total').match(/\barea\(/g) ?? []).length, 2, body('total'));
  assert.match(body('perimeters'), /\bmeasurement\(/);
  // The imported union is the same Rust enum (just one for the app).
  assert.equal((code.match(/pub enum Shape\b/g) ?? []).length, 1);
  // Imported classes are not emitted again.
  assert.equal((code.match(/pub struct Counter\b/g) ?? []).length, 1);
});

test('a single file (Babel, Metro, ESLint): its exports, with what it imports through a barrel or import * as', () => {
  for (const [f, names] of [[USES, ['total', 'perimeters', 'count', 'safe', 'usesCounter', 'throwsFromOther']], [BARREL, ['local']]] as const) {
    const r = analyze(f, readFileSync(f, 'utf8'));
    assert.deepEqual(r.diagnostics, [], f);
    assert.deepEqual(r.exports.map((x) => x.name), names);
  }
});

/** Files in a new folder; returns the diagnostics of `validate` (the phases of `xtr build`). */
function validateFiles(fileMap: Record<string, string>) {
  const d = mkdtempSync(join(tmpdir(), 'xtr-imp-'));
  for (const [n, t] of Object.entries(fileMap)) writeFileSync(join(d, n), t);
  return validate(Object.keys(fileMap).filter((n) => n.endsWith('.xtr.ts')).map((n) => join(d, n)), { jsi: true }).diagnostics.map((x) => ({ ...x, file: x.file.split('/').pop()! }));
}

const GEO = 'export type P = { x: f64 };\nexport function g(x: f64): f64 { return x + 1; }\n';
const rejections: [string, Record<string, string>, string, string, string][] = [
  ['export { f } of something declared in the file', { 'a.xtr.ts': 'function f(x: f64): f64 { return x; }\nexport { f };\n' }, 'a.xtr.ts', 'f };', 'TSN044'],
  ['re-export of a type without `type`', { 'geo.xtr.ts': GEO, 'a.xtr.ts': "export { g, P } from './geo.xtr';\n" }, 'a.xtr.ts', 'P }', 'TSN044'],
  ['export { T } of an imported type without `type`', { 'geo.xtr.ts': GEO, 'a.xtr.ts': "import type { P } from './geo.xtr';\nexport { P };\nexport function f(p: P): f64 { return p.x; }\n" }, 'a.xtr.ts', 'P };', 'TSN044'],
  ['export * as', { 'geo.xtr.ts': GEO, 'a.xtr.ts': "export * as geo from './geo.xtr';\n" }, 'a.xtr.ts', '* as geo', 'TSN101'],
  ['re-export of a module that is not *.xtr.ts', { 'util.ts': 'export function u(x: number): number { return x; }\n', 'a.xtr.ts': "export { u } from './util.ts';\n" }, 'a.xtr.ts', "'./util.ts'", 'TSN100'],
  ['import type from a .ts', { 'types.ts': 'export type P = { x: number };\n', 'a.xtr.ts': "import type { P } from './types.ts';\nexport function f(p: P): f64 { return p.x; }\n" }, 'a.xtr.ts', "'./types.ts'", 'TSN100'],
  ['default import (TypeScript: a *.xtr.ts has no export default)', { 'geo.xtr.ts': GEO, 'a.xtr.ts': "import geo from './geo.xtr';\nexport function f(x: f64): f64 { return x; }\n" }, 'a.xtr.ts', 'geo from', 'TS1192'],
  ['the import * as namespace as a value', { 'geo.xtr.ts': GEO, 'a.xtr.ts': "import * as geo from './geo.xtr';\nexport function f(x: f64): f64 { const m = geo; return m.g(x); }\n" }, 'a.xtr.ts', 'geo; return', 'TSN101'],
  ['a generic through import * as (at its use)', { 'g.xtr.ts': 'export function id<T>(x: T): T { return x; }\nexport function h(x: f64): f64 { return id<f64>(x); }\n', 'a.xtr.ts': "import * as g from './g.xtr';\nexport function f(x: f64): f64 { return g.h(x) + g.id<f64>(x); }\n" }, 'a.xtr.ts', 'g.id<', 'TSN101'],
  ['a generic through a barrel (at the re-export)', { 'g.xtr.ts': 'export type Pair<A> = { a: A; b: A };\nexport function h(x: f64): f64 { const p: Pair<f64> = { a: x, b: x }; return p.a; }\n', 'b.xtr.ts': "export { type Pair } from './g.xtr';\n", 'a.xtr.ts': "import type { Pair } from './b.xtr';\nexport function f(x: f64): f64 { const p: Pair<f64> = { a: x, b: 1 }; return p.a + p.b; }\n" }, 'b.xtr.ts', 'type Pair }', 'TSN101'],
  ['a cycle through a re-export', { 'a.xtr.ts': "export * from './b.xtr';\nexport function fa(x: f64): f64 { return x; }\n", 'b.xtr.ts': "import { fa } from './a.xtr';\nexport function fb(x: f64): f64 { return fa(x); }\n" }, 'a.xtr.ts', "'./b.xtr'", 'TSN100'],
];
for (const [name, fileMap, filePath, marker, codeOf] of rejections) {
  test(`${codeOf}: ${name}`, () => {
    const ds = validateFiles(fileMap);
    const d = ds.find((x) => x.code === codeOf);
    assert.ok(d, JSON.stringify(ds));
    assert.equal(d.file, filePath, JSON.stringify(ds));
    const src = fileMap[filePath];
    const before = src.slice(0, src.indexOf(marker)).split('\n');
    assert.deepEqual([d.line, d.col], [before.length, before[before.length - 1].length + 1], d.message);
  });
}

test('import * as: an error inside the function is reported in place and with the name as written (geo.g, not the rewritten one)', () => {
  const src = "import * as geo from './geo.xtr';\nexport function f(x: i32): i32 { return geo.g(x); }\n";
  const ds = validateFiles({ 'geo.xtr.ts': GEO, 'a.xtr.ts': src });
  const d = ds.find((x) => x.file === 'a.xtr.ts');
  assert.ok(d, JSON.stringify(ds));
  assert.equal(d.line, 2);
  assert.ok(d.col >= src.split('\n')[1].indexOf('geo.g') + 1, JSON.stringify(d));
  assert.doesNotMatch(d.message, /geo_g/, d.message);
});

test('a class imported under another name, and an error class thrown in one file and caught in another', () => {
  const ds = validateFiles({
    'k.xtr.ts': 'export class Boxed { #v: f64 = 0; put(x: f64): f64 { this.#v = x; return this.#v; } }\nexport class Bad extends Error { n: f64; constructor(n: f64) { super(`wrong ${n}`); this.name = "Bad"; this.n = n; } }\nexport function throws(n: f64): f64 { if (n > 0) throw new Bad(n); return n; }\n',
    'a.xtr.ts': "import { Boxed as Box, Bad, throws } from './k.xtr';\nexport function f(x: f64): f64 { const b = new Box(); try { return throws(b.put(x)); } catch (e) { if (e instanceof Bad) return e.n * 2; throw e; } }\nexport function g(b: Box): f64 { return b.put(1); }\n",
  });
  assert.deepEqual(ds, []);
});

// ---- the bundle wrapper ----

/** Loads the wrapper (CommonJS, as Babel leaves it) of the modules with a fake global.__xtr. */
function loadBundle(sources: Record<string, string>, xtr: Record<string, unknown>) {
  const warnings: string[] = [];
  const ctx: Record<string, unknown> = { console: { warn: (m: string) => warnings.push(m), log() {} } };
  vm.createContext(ctx);
  (vm.runInContext('globalThis', ctx) as Record<string, unknown>).__xtr = xtr;
  const mods: Record<string, Record<string, any>> = {};
  const load = (file: string): Record<string, unknown> => {
    if (mods[file]) return mods[file];
    const code = transformSource(file, sources[file] ?? readFileSync(file, 'utf8'), { dev: false })!;
    const js = ts.transpileModule(code, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
    const module = { exports: {} as Record<string, unknown> };
    mods[file] = module.exports;
    const req = (spec: string) => load(join(dir, spec.replace(/^\.\//, '').replace(/\.xtr$/, '.xtr.ts')));
    vm.runInContext(`(function (module, exports, require) {${js}\n})`, ctx)(module, module.exports, req);
    return module.exports;
  };
  for (const f of Object.keys(sources)) load(f);
  return { mods, warnings };
}

function fakeNative() {
  const { program, exports } = emit();
  const hashOf = hashesWithImports(program);
  const n: Record<string, any> = { __hashes: Object.fromEntries(exports.map((f) => [f.name, hashOf.get(f.loc.file)])) };
  for (const f of exports) n[f.name] = () => `native ${f.name}`;
  return { n, hashOf };
}

const sources = (changes: Record<string, string> = {}) => Object.fromEntries(ALL.map((f) => [f, readFileSync(f, 'utf8') + (changes[f] ?? '')]));

test('wrapper: re-exports and import * as count in the fingerprint; a barrel gives the function of the file that declares it', () => {
  const { n, hashOf } = fakeNative();
  // The barrel re-exports from shapes and extra: its fingerprint mixes both of theirs.
  assert.notEqual(hashOf.get(BARREL), sourceHash(readFileSync(BARREL, 'utf8')));
  const same = loadBundle(sources(), n);
  assert.deepEqual(same.warnings, []);
  assert.equal(same.mods[BARREL].area, n.area);
  assert.equal(same.mods[BARREL].measure, n.measurement);
  assert.equal(same.mods[BARREL].sum, n.sum);
  assert.equal(same.mods[BARREL].SCALE, 2);
  assert.equal(same.mods[USES].total, n.total);

  // shapes changed after the build: shapes, the barrel (which re-exports it) and uses (which imports it both ways) use JS.
  const changed = loadBundle(sources({ [SHAPES]: '// change\n' }), n);
  assert.notEqual(changed.mods[SHAPES].area, n.area);
  assert.equal(changed.mods[BARREL].area, changed.mods[SHAPES].area);
  assert.notEqual(changed.mods[BARREL].local, n.local);
  assert.notEqual(changed.mods[USES].total, n.total);
  assert.equal(changed.mods[USES].total(Float64Array.from([1, 2])), uses.total(Float64Array.from([1, 2])));
  // extra imports nothing: it stays native.
  assert.equal(changed.mods[EXTRA].sum, n.sum);
});

test('wrapper: if a class\'s module falls back entirely to JavaScript (a native member is missing), whoever imports the class does too, even if the fingerprints match', () => {
  const { n } = fakeNative();
  delete n.Counter__get__steps;
  const { mods, warnings } = loadBundle(sources(), n);
  // shapes: all JavaScript (its JS class); uses would receive JS instances in native code: JavaScript as well.
  assert.notEqual(mods[SHAPES].area, n.area);
  assert.notEqual(mods[USES].usesCounter, n.usesCounter);
  assert.notEqual(mods[USES].total, n.total);
  const c = new mods[SHAPES].Counter();
  assert.equal(mods[USES].usesCounter(c, 2), 20);
  assert.ok(warnings.some((a) => a.includes('uses.xtr.ts') && a.includes('class')), warnings.join('\n'));
  // extra is unrelated: it stays native; the barrel imports no classes (it re-exports functions): native too.
  assert.equal(mods[EXTRA].sum, n.sum);
  assert.equal(mods[BARREL].local, n.local);
});

test('wrapper: the added imports go at the end, one per import or re-export, in order', () => {
  const src = readFileSync(BARREL, 'utf8');
  const code = transformSource(BARREL, src, { dev: false })!;
  const deps = [...code.slice(src.length).matchAll(/import \{ __xtrH as __xtrD(\d) \} from "([^"]+)";/g)].map((m) => m[2]);
  assert.deepEqual(deps, ['./shapes.xtr.ts', './extra.xtr.ts', './shapes.xtr.ts']);
  const u = transformSource(USES, readFileSync(USES, 'utf8'), { dev: false })!;
  assert.match(u, /import \{ __xtrH as __xtrD0 \} from "\.\/shapes\.xtr\.ts";/);
});

// ---- the real bridge in Hermes ----

const VERSION = '260318099.0.9';

test(`Hermes ${VERSION}: an instance of a class from another file, an error from another file and a barrel through the JSI bridge give the same as Node`, { skip: hermes(VERSION) === undefined && `no Hermes ${VERSION} on the host (see tests/hermes.ts)` }, () => {
  const { program, exports } = emit();
  const hashOf = hashesWithImports(program);
  const out = mkdtempSync(join(tmpdir(), 'xtr-imp-jsi-'));
  const r = compileCrate(ALL, out, { jsi: true, hashes: Object.fromEntries(exports.map((f) => [f.name, hashOf.get(f.loc.file) ?? ''])) });
  assert.deepEqual(r.diagnostics, []);
  const b = spawnSync('cargo', ['build', '--release', '--lib', '--quiet'], { cwd: out, encoding: 'utf8' });
  assert.equal(b.status, 0, b.stderr);
  const h = hermes(VERSION)!;
  const d = join(h.dir, 'destroot');
  const fw = join(d, 'Library/Frameworks/macosx');
  const bin = join(out, 'state_jsi');
  const cpp = join(root, 'packages/xtrjs/cpp');
  const cc = spawnSync('clang++', ['-std=c++20', '-O1', join(root, 'tests/c/state_jsi.cpp'), join(cpp, 'xtr_jsi.cpp'), '-I', join(d, 'include'), '-I', cpp, '-F', fw, '-framework', 'hermesvm', `-Wl,-rpath,${fw}`, join(out, 'target/release/libxtr_out.a'), '-o', bin], { encoding: 'utf8' });
  assert.equal(cc.status, 0, cc.stderr);
  const modulo = (f: string) => {
    const js = ts.transpileModule(transformSource(f, readFileSync(f, 'utf8'), { dev: false })!, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
    return `${JSON.stringify(f.split('/').pop()!.replace('.xtr.ts', ''))}: function (module, exports, require) {${js}\n}`;
  };
  const script = `
globalThis.f64 = (x) => x;
const warnings = [];
console = { warn: (m) => warnings.push(m), log: print };
const defs = { ${ALL.map(modulo).join(',\n')} };
const cache = {};
function req(spec) {
  const k = spec.replace(/^\\.\\//, '').replace(/\\.xtr(\\.ts)?$/, '');
  if (cache[k]) return cache[k];
  const module = { exports: {} };
  cache[k] = module.exports;
  defs[k](module, module.exports, req);
  return module.exports;
}
const F = req('./shapes.xtr'), B = req('./barrel.xtr'), U = req('./uses.xtr');
const c = new F.Counter();
c.sum(1.5);
let captured = '';
try { F.verify(-4); } catch (e) { captured = (e instanceof F.OutOfRange) + ' ' + e.name + ' ' + e.message + ' ' + e.value; }
try { U.throwsFromOther(7.5); } catch (e) { captured += ' | ' + (e instanceof F.OutOfRange) + ' ' + e.name + ' ' + e.message + ' ' + e.value; }
const out = [U.usesCounter(c, 2.25), c.total, c.steps, U.count(new Float64Array([1, 2, 3])), U.safe(-2), U.safe(5), U.total(new Float64Array([0.5, 2])), U.perimeters(3, 4), B.area({ kind: 'rect', w: 2, h: 3 }), B.measure({ kind: 'circle', r: 1 }, 'perimeter'), B.local(3), captured, warnings.length];
print(JSON.stringify(out));
done();
`;
  const f = join(out, 'script.js');
  writeFileSync(f, script);
  const x = spawnSync(bin, [f], { encoding: 'utf8' });
  assert.equal(x.status, 0, x.stdout + x.stderr);
  const c = new shapes.Counter();
  c.sum(1.5);
  let captured = '';
  try {
    shapes.verify(-4);
  } catch (e) {
    captured = `${e instanceof shapes.OutOfRange} ${(e as Error).name} ${(e as Error).message} ${(e as shapes.OutOfRange).value}`;
  }
  try {
    uses.throwsFromOther(7.5);
  } catch (e) {
    captured += ` | ${e instanceof shapes.OutOfRange} ${(e as Error).name} ${(e as Error).message} ${(e as shapes.OutOfRange).value}`;
  }
  const expected = [uses.usesCounter(c, 2.25), c.total, c.steps, uses.count(new Float64Array([1, 2, 3])), uses.safe(-2), uses.safe(5), uses.total(new Float64Array([0.5, 2])), uses.perimeters(3, 4), barrel.area({ kind: 'rect', w: 2, h: 3 }), barrel.measure({ kind: 'circle', r: 1 }, 'perimeter'), barrel.local(3), captured, 0];
  assert.equal(x.stdout.trim(), JSON.stringify(expected));
});
