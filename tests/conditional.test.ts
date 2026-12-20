// The conditional operator `?:`: same result in JS and in Rust, only one branch is evaluated, and the errors.
import '../packages/xtrjs/types/runtime.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import * as k from './fixtures/conditional.ts';
import { compareWithRust, emit, emitFile, rsF64, type Case } from './support.ts';

const filePath = fileURLToPath(new URL('./fixtures/conditional.ts', import.meta.url));
const REALS = [NaN, Infinity, -Infinity, -0, 0, -0.5, 0.5, 1, 1.0000001, 3, -7, 12, 1e300];

test('?: gives the same in Node and in Rust (f64, i32, boolean, nested, literals, arrays)', () => {
  const { code, diagnostics } = emitFile(filePath);
  assert.deepEqual(diagnostics, []);
  const cases: Case[] = [];
  for (const x of REALS) {
    cases.push({ rs: `clamp01(${rsF64(x)})`, js: k.clamp01(x), ty: 'f64' });
    cases.push({ rs: `negZero(${rsF64(x)})`, js: k.negZero(x), ty: 'f64' });
    cases.push({ rs: `inLocal(${rsF64(x)})`, js: k.inLocal(x), ty: 'f64' });
  }
  for (const c of [true, false]) {
    cases.push({ rs: `pick(${c}, -5, 2147483647)`, js: k.pick(c, -5, 2147483647), ty: 'i32' });
    cases.push({ rs: `not(${c})`, js: k.not(c), ty: 'bool' });
    cases.push({ rs: `literals(${c}, 2147483647)`, js: k.literals(c, 2147483647), ty: 'i32' });
    cases.push({ rs: `tsn_val(chooseArray(${c}, 3)).iter().sum::<f64>()`, js: k.chooseArray(c, 3).reduce((a, b) => a + b, 0), ty: 'f64' });
  }
  for (const i of [-1, 0, 2, 3, 100]) {
    cases.push({ rs: `safeAt(&[1.5, -2.0, 4.0], ${i})`, js: k.safeAt(new Float64Array([1.5, -2, 4]), i), ty: 'f64' });
  }
  assert.deepEqual(compareWithRust(code, cases), []);
});

const rejections: [string, string, string][] = [
  ['TSN017', 'export function f(c: boolean, a: Float64Array): Float64Array { const b: Float64Array = c ? a : new Float64Array(1); return b; }', 'a :'],
  ['TSN017', 'export function f(c: boolean, a: Float64Array, b: Float64Array): Float64Array { return c ? a : b; }', 'a :'],
];
// An i32 and an f64 in the branches: a number (f64); a number as the condition: JS ToBoolean. Previously, TSN013.
test('i32 and f64 branches, and a number as the condition: the same in Node and in Rust', async () => {
  const { compileAndLoad } = await import('./typed-support.ts');
  const { code, js } = await compileAndLoad(`export function f(c: boolean, a: i32, b: f64): f64 { return c ? a : b; }
export function g(a: f64): f64 { return a ? 1 : 2; }`);
  const cases: Case[] = [];
  for (const c of [true, false]) cases.push({ rs: `f(${c}, 7, ${rsF64(-0.5)})`, js: js.f(c, 7, -0.5) as number, ty: 'f64' });
  for (const a of [0, -0, NaN, 1, -2.5]) cases.push({ rs: `g(${rsF64(a)})`, js: js.g(a) as number, ty: 'f64' });
  assert.deepEqual(compareWithRust(code, cases), []);
});

for (const [codeOf, src, marker] of rejections) {
  test(`${codeOf}: «${src.slice(src.indexOf('{') + 2)}»`, () => {
    const d = emit(src).diagnostics[0];
    assert.ok(d, `expected ${codeOf}`);
    assert.equal(d.code, codeOf, d.message);
    assert.equal(d.col, src.indexOf(marker) + 1);
  });
}

test('recursion (direct and mutual) works and gives the same as in Node', () => {
  const src = `export function fib(n: i32): i32 { return n < 2 ? n : (fib((n - 1) | 0) + fib((n - 2) | 0)) | 0; }
export function isEven(n: i32): boolean { return n === 0 ? true : isOdd((n - 1) | 0); }
function isOdd(n: i32): boolean { return n === 0 ? false : isEven((n - 1) | 0); }`;
  const { code, diagnostics } = emit(src);
  assert.deepEqual(diagnostics, []);
  const fib = (n: number): number => (n < 2 ? n : (fib(n - 1) + fib(n - 2)) | 0);
  assert.deepEqual(
    compareWithRust(code, [
      { rs: 'fib(25)', js: fib(25), ty: 'i32' },
      { rs: 'isEven(7)', js: false, ty: 'bool' },
      { rs: 'isEven(10)', js: true, ty: 'bool' },
    ]),
    [],
  );
});
