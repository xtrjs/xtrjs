// Number.*, isNaN/isFinite, Boolean(), Object.is, fround, clz32, variadic min/max and Math.random, compared with Node.
import '../packages/xtrjs/types/runtime.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import * as n from './fixtures/numbers.ts';
import { compareWithRust, emit, emitFile, rsF64, runRust, type Case } from './support.ts';

const filePath = fileURLToPath(new URL('./fixtures/numbers.ts', import.meta.url));

const MIN = -2147483648;
const MAX = 2147483647;
const F32_MAX = 3.4028234663852886e38;
const DOUBLES = [
  0, -0, 1, -1, 0.5, -0.5, 1.5, -2.5, 2 ** 53 - 1, -(2 ** 53 - 1), 2 ** 53, -(2 ** 53), 2 ** 53 + 2, 1e300, -1e300,
  5e-324, -5e-324, 2.2250738585072014e-308, NaN, Infinity, -Infinity, Number.EPSILON, 2 ** 31, -(2 ** 31) - 1, 2 ** 32,
  2 ** 32 - 0.5, -(2 ** 32) - 1, 2 ** 32 + 7, 4294967295.7, 1e20 + 12345, -123456789012.75,
  // Math.fround: f32 limits, ties to even, f32 subnormals and rounding to infinity.
  F32_MAX, F32_MAX * (1 + 2 ** -25), F32_MAX * (1 + 2 ** -24), 1 + 2 ** -24, 1 + 3 * 2 ** -24, 1 + 2 ** -24 + 2 ** -60,
  1.401298464324817e-45, 7.006492321624085e-46, 7.006492321624087e-46, 1.1754942106924411e-38, 0.1, -0.1, Math.PI,
];
const INTEGERS = [MIN, MIN + 1, -65536, -3, -1, 0, 1, 2, 3, 255, 65536, 16777217, MAX - 1, MAX];

test('Number.*, predicates, Boolean, Object.is, fround, clz32 and variadic min/max give the same as Node', () => {
  const { code, diagnostics } = emitFile(filePath);
  assert.deepEqual(diagnostics, []);
  const cases: Case[] = [];
  for (let k = 0; k < 8; k++) cases.push({ rs: `numConst(${k})`, js: n.numConst(k), ty: 'f64' });
  for (const x of DOUBLES) {
    cases.push({ rs: `preds(${rsF64(x)})`, js: n.preds(x), ty: 'i32' });
    cases.push({ rs: `fround(${rsF64(x)})`, js: n.fround(x), ty: 'f64' });
    cases.push({ rs: `clzF64(${rsF64(x)})`, js: n.clzF64(x), ty: 'i32' });
    cases.push({ rs: `max1(${rsF64(x)})`, js: n.max1(x), ty: 'f64' });
    cases.push({ rs: `min1(${rsF64(x)})`, js: n.min1(x), ty: 'f64' });
    for (const b of [true, false]) cases.push({ rs: `toNumber(${b}, -7, ${rsF64(x)})`, js: n.toNumber(b, -7, x), ty: 'f64' });
  }
  const few = [0, -0, 1, -1, NaN, Infinity, -Infinity, 0.5];
  for (const a of few) {
    for (const b of few) {
      cases.push({ rs: `same(${rsF64(a)}, ${rsF64(b)})`, js: n.same(a, b), ty: 'bool' });
      for (const c of few) {
        cases.push({ rs: `max3(${rsF64(a)}, ${rsF64(b)}, ${rsF64(c)})`, js: n.max3(a, b, c), ty: 'f64' });
        cases.push({ rs: `min3(${rsF64(a)}, ${rsF64(b)}, ${rsF64(c)})`, js: n.min3(a, b, c), ty: 'f64' });
      }
    }
  }
  for (const x of INTEGERS) {
    cases.push({ rs: `predsI32(${x})`, js: n.predsI32(x), ty: 'i32' });
    cases.push({ rs: `froundI32(${x})`, js: n.froundI32(x), ty: 'f64' });
    cases.push({ rs: `clz(${x})`, js: n.clz(x), ty: 'i32' });
    cases.push({ rs: `sameI32(${x}, 0)`, js: n.sameI32(x, 0), ty: 'bool' });
    cases.push({ rs: `max4I32(${x}, -1, 0, ${MIN})`, js: n.max4I32(x, -1, 0, MIN), ty: 'i32' });
    cases.push({ rs: `min4I32(${x}, 1, 0, ${MAX})`, js: n.min4I32(x, 1, 0, MAX), ty: 'i32' });
  }
  cases.push({ rs: 'maxNone()', js: n.maxNone(), ty: 'f64' });
  cases.push({ rs: 'minNone()', js: n.minNone(), ty: 'f64' });
  cases.push({ rs: 'boolOf(true)', js: n.boolOf(true), ty: 'bool' });
  cases.push({ rs: 'boolOf(false)', js: n.boolOf(false), ty: 'bool' });
  assert.deepEqual(compareWithRust(code, cases), []);
});

test('Math.random: in [0, 1), uniform and different on each call (the sequence is not the JS one)', () => {
  const { code } = emitFile(filePath);
  const out = runRust(code, 'println!("{}", randomMean(200000)); println!("{}", tsn_random() != tsn_random());').trim().split('\n');
  const mean = Number(out[0]);
  // Standard deviation of the mean of 200000 uniforms: 0.29 / sqrt(200000) ≈ 0.00065; 0.005 is more than 7 sigmas.
  assert.ok(Math.abs(mean - 0.5) < 0.005, `mean ${mean}`);
  assert.equal(out[1], 'true');
  assert.ok(Math.abs(n.randomMean(20000) - 0.5) < 0.02);
});

// [code, source, marker whose column is expected]
const rejections: [string, string, string][] = [
  ['TSN013', 'export function f(b: boolean): boolean { return Number.isNaN(b); }', 'b)'],
  ['TSN013', 'export function f(a: Float64Array): boolean { return Boolean(a); }', 'a)'],
];

// Mixed i32 and f64: the i32 is converted to f64 without loss, like `number` in JS (formerly TSN013).
test('Object.is, Math.max and Math.clz32 with mixed i32 and f64: the same in Node and in Rust', async () => {
  const { compileAndLoad } = await import('./typed-support.ts');
  const { code, js } = await compileAndLoad(`export function is(a: i32, b: f64): boolean { return Object.is(a, b); }
export function max(a: i32, b: f64): f64 { return Math.max(a, b, 1); }
export function clz(x: i32): f64 { return Math.clz32(x); }`);
  const cases: Case[] = [];
  for (const a of [0, 1, -5]) {
    for (const b of [0, -0, 1, NaN, -5, 0.5]) {
      cases.push({ rs: `is(${a}, ${rsF64(b)})`, js: js.is(a, b) as boolean, ty: 'bool' });
      cases.push({ rs: `max(${a}, ${rsF64(b)})`, js: js.max(a, b) as number, ty: 'f64' });
    }
    cases.push({ rs: `clz(${a})`, js: js.clz(a) as number, ty: 'f64' });
  }
  assert.deepEqual(compareWithRust(code, cases), []);
});

for (const [codeOf, src, marker] of rejections) {
  test(`${codeOf}: «${src.slice(src.indexOf('{') + 2)}»`, () => {
    const d = emit(src).diagnostics[0];
    assert.ok(d, `expected ${codeOf}`);
    assert.equal(d.code, codeOf, d.message);
    assert.equal(d.col, src.indexOf(marker) + 1, d.message);
  });
}
