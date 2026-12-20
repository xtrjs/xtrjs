// Imports between *.xtr.ts and per-file names (modules.ts): a file imports functions and records from another; what it
// does not export is its own (another file can have a helper or a record with the same name). See docs/language.md#imports.
import '../packages/xtrjs/types/runtime.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { loadProgram } from '../packages/xtrjs/src/compiler/frontend.ts';
import { compileCrate } from '../packages/xtrjs/src/compiler/project.ts';
import { emitRust } from '../packages/xtrjs/src/compiler/emit.ts';
import { analyze, hashesWithImports, sourceHash, validate } from '../packages/xtrjs/src/compiler/xtr-file.ts';
import { transformSource } from '../packages/xtrjs/src/transform.ts';
import ts from 'typescript';
import vm from 'node:vm';
import * as paths from './fixtures/modules/paths.xtr.ts';
import * as other from './fixtures/modules/other.xtr.ts';
import { cargoCheck, compareWithRust, rsF64, type Case } from './support.ts';

const dir = fileURLToPath(new URL('./fixtures/modules/', import.meta.url));
const GEO = join(dir, 'geo.xtr.ts');
const ROUTES = join(dir, 'paths.xtr.ts');
const OTHER = join(dir, 'other.xtr.ts');

function emit(files: string[]) {
  const { program, diagnostics } = loadProgram(files);
  const out = emitRust(program);
  return { code: out.code, exports: out.exports, diagnostics: [...diagnostics, ...out.diagnostics] };
}

test('three files: imports of functions and records, and helpers and records with the same name in different files', () => {
  const { code, diagnostics } = emit([GEO, ROUTES, OTHER]);
  assert.deepEqual(diagnostics, []);
  // Exported ones keep their name; repeated helpers and records carry the file's.
  assert.match(code, /pub fn haversine\(/);
  assert.equal((code.match(/fn tsn_m\d+_rad\(/g) ?? []).length, 3);
  assert.equal((code.match(/pub struct tsn_m\d+_Point /g) ?? []).length, 2);
  assert.match(code, /pub struct Leg /);
  const r = cargoCheck(code);
  assert.ok(r.ok, r.stderr);
});

test('the three files give the same in Node and in Rust', () => {
  const { code } = emit([GEO, ROUTES, OTHER]);
  const point = /pub struct (tsn_m\d+_Point) \{ pub lat/.exec(code)![1];
  const lats = [41.15, 40.28, 38.72, 38.72];
  const lons = [-8.61, -7.5, -9.14, -9.14];
  const arr = (xs: number[]) => `&[${xs.map(rsF64).join(', ')}]`;
  const cases: Case[] = [
    { rs: `length(${arr(lats)}, ${arr(lons)})`, js: paths.length(Float64Array.from(lats), Float64Array.from(lons)), ty: 'f64' },
    { rs: `length(&[], &[])`, js: paths.length(new Float64Array(0), new Float64Array(0)), ty: 'f64' },
    { rs: `rootOrMinus(${rsF64(2)})`, js: paths.rootOrMinus(2), ty: 'f64' },
    { rs: `rootOrMinus(${rsF64(-2)})`, js: paths.rootOrMinus(-2), ty: 'f64' },
    { rs: `radLocal(${rsF64(3)})`, js: paths.radLocal(3), ty: 'f64' },
    { rs: `radio()`, js: paths.radio(), ty: 'f64' },
    { rs: `origin().y`, js: other.origin().y, ty: 'f64' },
    { rs: `norm(${/pub struct (tsn_m\d+_Point) \{ pub x/.exec(code)![1]} { x: 3.0, y: 4.0 })`, js: other.norm({ x: 3, y: 4 }), ty: 'f64' },
    { rs: `diagonal(Boxed { min: ${point} { lat: 41.15, lon: -8.61 }, max: ${point} { lat: 38.72, lon: -9.14 } })`, js: paths.diagonal({ min: { lat: 41.15, lon: -8.61 }, max: { lat: 38.72, lon: -9.14 } }), ty: 'f64' },
    { rs: `{ let mut v = vec![1.5_f64, -0.0, 3.0]; doubleUp(&mut v); v }`, js: (() => { const v = new Float64Array([1.5, -0, 3]); paths.doubleUp(v); return v; })(), ty: 'arr' },
  ];
  paths.legs(Float64Array.from(lats), Float64Array.from(lons)).forEach((t, i) => {
    cases.push({ rs: `legs(${arr(lats)}, ${arr(lons)})[${i}].m`, js: t.m, ty: 'f64' });
    cases.push({ rs: `legs(${arr(lats)}, ${arr(lons)})[${i}].from`, js: t.from, ty: 'i32' });
  });
  assert.deepEqual(compareWithRust(code, cases), []);
});

test('a single file (Babel, Metro, ESLint): its exports, with signatures inferred from what it imports', () => {
  const r = analyze(ROUTES, readFileSync(ROUTES, 'utf8'));
  assert.deepEqual(r.diagnostics, []);
  assert.deepEqual(r.exports.map((f) => f.name), ['length', 'legs', 'diagonal', 'doubleUp', 'rootOrMinus', 'radLocal', 'radio']);
  const doubleUp = r.exports.find((f) => f.name === 'doubleUp')!;
  assert.deepEqual(doubleUp.params, [{ arr: 'f64', mut: true }]);
  assert.equal(r.exports.find((f) => f.name === 'rootOrMinus')!.throws, false);
});

/** Files in a new folder; returns the diagnostics of `validate` (the phases of `xtr build`). */
function validateFiles(fileMap: Record<string, string>): { code: string; file: string; line: number; col: number; message: string }[] {
  const d = mkdtempSync(join(tmpdir(), 'xtr-mod-'));
  for (const [n, t] of Object.entries(fileMap)) writeFileSync(join(d, n), t);
  return validate(Object.keys(fileMap).filter((n) => n.endsWith('.xtr.ts')).map((n) => join(d, n)), { jsi: true }).diagnostics.map((x) => ({ ...x, file: x.file.split('/').pop()! }));
}

const GEO_SRC = 'export type P = { x: f64 };\nexport function g(x: f64): f64 { return x + 1; }\n';
// `import * as`, re-exports and classes: already supported (imports.test.ts).
const rejections: [string, Record<string, string>, string, string, string][] = [
  ['a module that is not *.xtr.ts', { 'util.ts': 'export function u(x: number): number { return x; }\n', 'a.xtr.ts': "import { u } from './util.ts';\nexport function f(x: f64): f64 { return u(x); }\n" }, 'a.xtr.ts', "'./util.ts'", 'TSN100'],
  ['import with no names', { 'geo.xtr.ts': GEO_SRC, 'a.xtr.ts': "import './geo.xtr';\nexport function f(x: f64): f64 { return x; }\n" }, 'a.xtr.ts', "import './geo", 'TSN100'],
  ['cycle', { 'a.xtr.ts': "import { gb } from './b.xtr';\nexport function ga(x: f64): f64 { return x; }\nexport function fa(x: f64): f64 { return gb(x); }\n", 'b.xtr.ts': "import { ga } from './a.xtr';\nexport function gb(x: f64): f64 { return ga(x); }\n" }, 'a.xtr.ts', "'./b.xtr'", 'TSN100'],
  ['a generic record', { 'geo.xtr.ts': 'export type Pair<A, B> = { a: A; b: B };\nexport function g(x: f64): f64 { const p: Pair<f64, i32> = { a: x, b: 1 }; return p.a; }\n', 'a.xtr.ts': "import type { Pair } from './geo.xtr';\nexport function f(x: f64): f64 { const p: Pair<f64, f64> = { a: x, b: x }; return p.a + p.b; }\n" }, 'a.xtr.ts', 'Pair }', 'TSN101'],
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

test('two files exporting a function with the same name: TSN042 (global.__xtr and the C symbols are shared)', () => {
  const ds = validateFiles({ 'a.xtr.ts': 'export function f(x: f64): f64 { return x; }\n', 'b.xtr.ts': 'export function f(x: f64): f64 { return x + 1; }\n' });
  assert.deepEqual(ds.map((d) => d.code), ['TSN042']);
});

test('records with the same name in two files, both at the boundary: each with its own C type', () => {
  const ds = validateFiles({
    'a.xtr.ts': 'type P = { x: f64 };\nexport function fa(p: P): f64 { return p.x; }\n',
    'b.xtr.ts': 'type P = { y: i32 };\nexport function fb(p: P): i32 { return p.y; }\n',
  });
  assert.deepEqual(ds, []);
});

// ---- the bundle wrapper: native only if the file and everything it imports are from the build version ----

/** Loads the wrapper (CommonJS, as Babel leaves it) of several modules with a fake global.__xtr. */
function loadBundle(sources: Record<string, string>, xtr: Record<string, unknown>): { mods: Record<string, Record<string, unknown>>; warnings: string[] } {
  const warnings: string[] = [];
  const ctx: Record<string, unknown> = { console: { warn: (m: string) => warnings.push(m), log() {} } };
  vm.createContext(ctx);
  (vm.runInContext('globalThis', ctx) as Record<string, unknown>).__xtr = xtr;
  const mods: Record<string, Record<string, unknown>> = {};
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

test('wrapper: with a build of the same version, all native; with the import changed, the imported file and its importer use JS', () => {
  const program = loadProgram([GEO, ROUTES, OTHER]).program;
  const hashOf = hashesWithImports(program);
  const exports = emitRust(program).exports;
  const native: Record<string, unknown> = { __hashes: Object.fromEntries(exports.map((f) => [f.name, hashOf.get(f.loc.file)])) };
  for (const f of exports) native[f.name] = () => `native ${f.name}`;
  // paths imports geo: its hash is not that of its text alone.
  assert.notEqual(hashOf.get(ROUTES), sourceHash(readFileSync(ROUTES, 'utf8')));
  assert.equal(hashOf.get(GEO), sourceHash(readFileSync(GEO, 'utf8')));

  const same = loadBundle({ [GEO]: readFileSync(GEO, 'utf8'), [ROUTES]: readFileSync(ROUTES, 'utf8') }, native);
  assert.deepEqual(same.warnings, []);
  assert.equal(same.mods[ROUTES].length, native.length);
  assert.equal(same.mods[GEO].haversine, native.haversine);

  // geo changed after the build: geo uses JS, and so does paths (its native code would call the old geo).
  const changed = loadBundle({ [GEO]: readFileSync(GEO, 'utf8') + '// change\n', [ROUTES]: readFileSync(ROUTES, 'utf8') }, native);
  assert.notEqual(changed.mods[GEO].haversine, native.haversine);
  assert.notEqual(changed.mods[ROUTES].length, native.length);
  assert.equal((changed.mods[ROUTES].radLocal as (x: number) => number)(3), 6);
  assert.ok(changed.warnings.some((a) => a.includes('paths.xtr.ts') && a.includes('or of a file it imports')), changed.warnings.join('\n'));

  // Only paths changed: geo stays native; paths, JS (calling geo's native haversine: the same result).
  const pathsOnly = loadBundle({ [GEO]: readFileSync(GEO, 'utf8'), [ROUTES]: readFileSync(ROUTES, 'utf8') + '// change\n' }, native);
  assert.equal(pathsOnly.mods[GEO].haversine, native.haversine);
  assert.notEqual(pathsOnly.mods[ROUTES].length, native.length);
});

test('wrapper: the file lines do not move (added imports go at the end)', () => {
  const src = readFileSync(ROUTES, 'utf8');
  const code = transformSource(ROUTES, src, { dev: false })!;
  assert.ok(code.startsWith(src.replace(/export function/g, '       function')));
  assert.match(code.slice(src.length), /import \{ __xtrH as __xtrD0 \} from "\.\/geo\.xtr\.ts";/);
});

test('with the C layer and the registry (--jsi): records with the same name in two files each cross with their own struct', () => {
  const out = mkdtempSync(join(tmpdir(), 'xtr-mod-jsi-'));
  const r = compileCrate([GEO, ROUTES, OTHER], out, { jsi: true });
  assert.deepEqual(r.diagnostics, []);
  const h = readFileSync(join(out, 'include/xtr.h'), 'utf8');
  assert.match(h, /typedef struct xtr_tsn_m\d+_Point \{\n  double lat;/);
  assert.match(h, /typedef struct xtr_tsn_m\d+_Point \{\n  double x;/);
  const b = spawnSync('cargo', ['build', '--release', '--lib', '--quiet'], { cwd: out, encoding: 'utf8', env: { ...process.env, CARGO_TARGET_DIR: join(out, 'target') } });
  assert.equal(b.status, 0, b.stderr);
});
