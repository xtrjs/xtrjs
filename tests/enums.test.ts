// Enums: the JavaScript is what Babel produces with the React Native preset (the Debug path and the Release fallback),
// and also tsc's; both, in Node (and in Hermes if present), give the same as the Rust.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import ts from 'typescript';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { compareWithRust, emit, emitFile, rsF64, type Case } from './support.ts';
import { loadProgram } from '../packages/xtrjs/src/compiler/frontend.ts';
import { emitRust } from '../packages/xtrjs/src/compiler/emit.ts';

function fixtureTemporal(src: string): string {
  const f = join(mkdtempSync(join(tmpdir(), 'tsn-enum-')), 'prog.ts');
  writeFileSync(f, src);
  return f;
}
import { inHermes, hermes } from './hermes.ts';

const root = fileURLToPath(new URL('..', import.meta.url));
const filePath = join(root, 'tests/fixtures/enums.ts');
const RN = join(root, 'examples/rn-bench');
const hasRN = existsSync(join(RN, 'node_modules/@babel/core/package.json'));
const req = createRequire(join(RN, 'package.json'));
const RUNTIME = 'var f64 = (x) => x; var i32 = (x) => Number.isNaN(x) ? 0 : Math.max(-2147483648, Math.min(2147483647, Math.trunc(x))) + 0;\n';

/** The fixture as Babel compiles it with the React Native preset (CommonJS). */
function fromBabel(): string {
  const babel = req('@babel/core');
  return babel.transformSync(readFileSync(filePath, 'utf8'), { filename: '/app/enums.xtr.ts', babelrc: false, configFile: false, presets: [req.resolve('@react-native/babel-preset')] }).code as string;
}

/** The fixture as tsc compiles it (CommonJS). */
function fromTsc(): string {
  return ts.transpileModule(readFileSync(filePath, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
}

type M = Record<string, (...a: any[]) => any> & Record<string, any>;
function load(code: string): M {
  const module = { exports: {} as M };
  vm.runInNewContext(RUNTIME + code, { module, exports: module.exports, require: () => ({}) });
  return module.exports;
}

const u16 = (t: string) => `TsnStr::from_slice(&[${t.split('').map((c) => c.charCodeAt(0)).join(', ')}])`;
const codes = (t: string) => t.split('').map((c) => c.charCodeAt(0));
const strArr = (rs: string) => `${rs}.iter().map(|&c| c as f64).collect::<Vec<f64>>()`;

/** The cases: a Rust expression and the JS call that must give the same result. */
function cases(m: M): Case[] {
  const out: Case[] = [];
  for (const d of [0, 1, 10, 11, 5, 0.5, NaN, -0]) {
    out.push({ rs: `step(${rsF64(d)})`, js: m.step(d), ty: 'f64' });
    out.push({ rs: strArr(`name(${rsF64(d)})`), js: codes(m.name(d)), ty: 'arr' });
    out.push({ rs: strArr(`text(${rsF64(d)})`), js: codes(m.text(d)), ty: 'arr' });
    out.push({ rs: `mov(${rsF64(d)}, 1.5)`, js: m.mov(d, 1.5), ty: 'f64' });
  }
  out.push({ rs: 'sum()', js: m.sum(), ty: 'f64' });
  for (const x of [0, 1, 7, -1, 2147483647]) out.push({ rs: `bits(${x})`, js: m.bits(x), ty: 'i32' });
  out.push({ rs: strArr('inverses()'), js: codes(m.inverses()), ty: 'arr' });
  for (const c of ['red', 'green', 'blue', 'other', '']) {
    out.push({ rs: `color(${u16(c)})`, js: m.color(c), ty: 'f64' });
    out.push({ rs: strArr(`toStr(${u16(c)})`), js: codes(m.toStr(c)), ty: 'arr' });
    const x = m.cell(1, c);
    out.push({ rs: `cell(1.0, ${u16(c)}).dir`, js: x.dir, ty: 'f64' }, { rs: `cell(1.0, ${u16(c)}).k`, js: x.k, ty: 'f64' });
  }
  out.push({ rs: 'fracs()', js: m.fracs(), ty: 'f64' });
  out.push({ rs: 'list(&vec![0.0, 11.0, 1.0])', js: m.list([0, 11, 1]), ty: 'f64' });
  return out;
}

test('enums at the boundary: a numeric enum is a number (unchecked, as in JS); a string enum, its literals', () => {
  const r = emit('export enum D { A, B = 5 }\nexport enum S { X = "x", Y = "y" }\nexport function f(d: D, s: S): f64 { return d; }\nexport function g(s: S): f64 {\n  switch (s) {\n    case S.X: return 1;\n    case S.Y: return 2;\n  }\n}');
  assert.deepEqual(r.diagnostics, []);
  const { exports } = emitRust(loadProgram([fixtureTemporal('export enum D { A, B = 5 }\nexport enum S { X = "x", Y = "y" }\nexport function f(d: D, s: S): f64 { return d; }')]).program);
  assert.deepEqual(exports[0].params, ['f64', { lit: 'str', vals: ['x', 'y'] }]);
});

test('enums: no diagnostics; members are literals (no enum object)', () => {
  const { code, diagnostics } = emitFile(filePath);
  assert.deepEqual(diagnostics, []);
  assert.doesNotMatch(code, /\bDir\b/);
  assert.match(code, /pub fn step\(mut d: f64\) -> f64/);
});

test('enums: Babel (React Native preset) and tsc give the same objects and values', { skip: !hasRN }, () => {
  const b = load(fromBabel());
  const t = load(fromTsc());
  for (const e of ['Dir', 'Color', 'Frac', 'Dup', 'Bits']) assert.deepEqual(Object.entries(b[e]), Object.entries(t[e]), e);
  assert.deepEqual(cases(b), cases(t));
});

test('enums: the same in Node (Babel) and in Rust', { skip: !hasRN }, () => {
  const { code } = emitFile(filePath);
  assert.deepEqual(compareWithRust(code, cases(load(fromBabel()))), []);
});

test('enums: the same in Hermes as in Node (the Babel JavaScript)', { skip: !hasRN || !hermes() }, () => {
  const m = load(fromBabel());
  const nodeOut = JSON.stringify(cases(m).map((c) => (c.ty === 'arr' ? Array.from(c.js as ArrayLike<number>) : Object.is(c.js, -0) ? '-0' : Number.isNaN(c.js) ? 'NaN' : c.js)));
  // The same computation of the cases, in Hermes: the Babel module and the `cases` function (untyped) in a script.
  const jsCases = ts.transpile(`${cases.toString()}`, { target: ts.ScriptTarget.ES2022 });
  const script = [
    RUNTIME,
    'var module = { exports: {} }; var exports = module.exports; var require = function () { return {}; };',
    fromBabel(),
    `var rsF64 = function (x) { return ''; }; var u16 = rsF64; var strArr = rsF64; var codes = function (t) { return t.split('').map(function (c) { return c.charCodeAt(0); }); };`,
    jsCases,
    `print(JSON.stringify(cases(module.exports).map(function (c) { return c.ty === 'arr' ? Array.from(c.js) : Object.is(c.js, -0) ? '-0' : Number.isNaN(c.js) ? 'NaN' : c.js; })));`,
  ].join('\n');
  assert.equal(inHermes(script).trim(), nodeOut);
});

const rejections: [string, string, string][] = [
  ['TSN099', 'enum E { A = -0 }\nexport function f(): f64 { return E.A; }', '-0'],
  ['TSN120', 'enum H { A = 1, B = "b" }\nexport function f(): f64 { return H.A; }', 'H {'],
  ['TSN099', 'declare enum D { A }\nexport function f(): f64 { return D.A; }', 'declare'],
  ['TSN099', 'const K = 3;\nenum E { A = K }\nexport function f(): f64 { return E.A; }', 'K }'],
  ['TSN099', 'enum E { A = "abc".length }\nexport function f(): f64 { return E.A; }', '"abc"'],
  ['TSN099', 'enum E { A }\nenum E { B = 1 }\nexport function f(): f64 { return E.A; }', 'E { A'],
  ['TSN099', 'enum E { A, B }\nexport function f(): f64 { const e = E; return e.A; }', 'E; r'],
  ['TSN099', 'enum E { A, B }\nexport function f(e: E): f64 {\n  switch (e) {\n    case E.A: return 1;\n    case E.B: return 2;\n  }\n}', 'switch'],
  ['TSN135', 'enum E { A, B }\nexport function f(x: f64): f64 { const s: string = E[x]; return s.length; }', 'E[x]'],
  ['TSN099', 'export function f(): f64 {\n  enum E { A }\n  return E.A;\n}', 'enum E'],
];
for (const [codeOf, body, marker] of rejections) {
  test(`${codeOf}: «${body.replace(/\n/g, ' ').slice(0, 110)}»`, () => {
    const all = emit(body).diagnostics;
    const x = all.find((y) => y.code.startsWith('TSN'));
    assert.ok(x, `expected ${codeOf}: ${JSON.stringify(all)}`);
    assert.equal(x.code, codeOf, x.message);
    const pos = body.indexOf(marker);
    const before = body.slice(0, pos).split('\n');
    assert.deepEqual([x.line, x.col], [before.length, before[before.length - 1].length + 1], x.message);
  });
}

test('enums: an exported enum is imported from another .xtr.ts (also renamed) and its members are the same constants', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tsn-enum-imp-'));
  writeFileSync(join(dir, 'a.xtr.ts'), 'export enum Dir { Up, Down = 5 }\nexport function f(d: Dir): f64 { return d; }\n');
  writeFileSync(join(dir, 'b.xtr.ts'), "import { Dir as D, f } from './a.xtr.ts';\nexport function g(): f64 { return f(D.Down) + D.Up; }\n");
  const r = emitRust(loadProgram([join(dir, 'a.xtr.ts'), join(dir, 'b.xtr.ts')]).program);
  assert.deepEqual(r.diagnostics, []);
  assert.match(r.code, /f\(5_f64\) \+ 0_f64/);
});

test('enums across files: import * as, re-exports (also renamed, and export *)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tsn-enum-reexp-'));
  writeFileSync(join(dir, 'a.xtr.ts'), "export enum Dir { Up, Down = 5 }\nexport const enum Col { R = 'r', G = 'g' }\nexport function f(d: Dir): f64 { return d; }\n");
  writeFileSync(join(dir, 'r.xtr.ts'), "export { Dir, Col as Color } from './a.xtr.ts';\nexport * from './a.xtr.ts';\n");
  writeFileSync(join(dir, 'b.xtr.ts'), "import * as geo from './a.xtr.ts';\nimport { Dir as D2, Color } from './r.xtr.ts';\nexport function g(): f64 { return geo.f(geo.Dir.Down) + geo.Dir.Up + D2.Down; }\nexport function h(c: Color): string { return c === Color.G ? 'g' : geo.Col.R; }\n");
  const fs = ['a', 'r', 'b'].map((n) => join(dir, `${n}.xtr.ts`));
  const r = emitRust(loadProgram(fs).program);
  assert.deepEqual(r.diagnostics, []);
  assert.match(r.code, /\(f\(5_f64\) \+ 0_f64\) \+ 5_f64/);
  assert.deepEqual(r.exports.find((e) => e.name === 'h')?.params, [{ lit: 'str', vals: ['r', 'g'] }]);
});
