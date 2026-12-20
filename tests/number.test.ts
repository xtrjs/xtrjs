// `number` without choosing i32 or f64 (JavaScript compatibility block): `number` is f64, always the JavaScript
// result; internally the compiler uses integers only where it proves they give the same bits (bounded loop
// counters), so index loops lose no speed. Node and the generated Rust must give the same bits.
import '../packages/xtrjs/types/runtime.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import * as f from './fixtures/number.ts';
import { compareWithRust, emit, emitFile, rsF64, rsVec, type Case } from './support.ts';
import { rsStrLit } from '../packages/xtrjs/src/compiler/strings.ts';

const filePath = fileURLToPath(new URL('./fixtures/number.ts', import.meta.url));
const NUMS = [0, -0, 1, -1, 1.5, -2.5, 3, 7, 1e300, -1e-300, 2 ** 31, -(2 ** 31) - 1, 2 ** 53 + 2, NaN, Infinity, -Infinity];

function body(code: string, fn: string): string {
  const i = code.indexOf(`fn ${fn}(`);
  assert.ok(i >= 0, `fn ${fn} not found`);
  const end = code.indexOf('\n}\n', i);
  return code.slice(i, end);
}

test('number: the fixture compiles without diagnostics', () => {
  const r = emitFile(filePath);
  assert.deepEqual(r.diagnostics.map((d) => `${d.line}:${d.col} ${d.code} ${d.message}`), []);
});

test('number: counters bounded by .length are integers internally (no tsn_fidx); the rest, f64', () => {
  const { code } = emitFile(filePath);
  for (const fn of ['sum', 'sumList', 'reverse', 'steps', 'nested', 'hash']) {
    const c = body(code, fn);
    assert.doesNotMatch(c, /tsn_fidx/, fn);
    assert.match(c, /: i64 = /, fn);
  }
  // `i < n` with n any number (it could be 1e300) and `i += 2`: f64 (2^53 + 2 rounds in f64). `c++` is a
  // counter: i64 saturated at 2^53, the same as f64 does.
  assert.match(body(code, 'counter'), /let mut i: f64 = /);
  // A counter that only goes up (`c++`) does not saturate on every step: it is read bounded (`c.min(2^53)`), which gives the same and leaves
  // the loop without dependencies; with `++` and `--` mixed, every step saturates.
  assert.match(body(code, 'counter'), /c \+= 1_i64/);
  assert.match(body(code, 'counter'), /c\.min\(9007199254740992_i64\)/);
  assert.match(body(code, 'mixed'), /c = \(c \+ 1_i64\)\.min\(9007199254740992_i64\)/);
});

test('number: the same in Node and in Rust', () => {
  const { code } = emitFile(filePath);
  const cases: Case[] = [];
  const vf = (xs: number[]) => rsVec('f64', xs);
  const lists = [[], [1], [1, 2.5, -3, 0.1], [5, 4, 3, 2, 1, -0, NaN], NUMS];
  for (const xs of lists) {
    cases.push({ rs: `sum(&${vf(xs)})`, js: f.sum(Float64Array.from(xs)), ty: 'f64' });
    cases.push({ rs: `sumList(&${vf(xs)})`, js: f.sumList(xs), ty: 'f64' });
    cases.push({ rs: `mean(&${vf(xs)})`, js: f.mean(xs), ty: 'f64' });
    cases.push({ rs: `reverse(&${vf(xs)})`, js: f.reverse(Float64Array.from(xs)), ty: 'arr' });
    cases.push({ rs: `steps(&${vf(xs)})`, js: f.steps(Float64Array.from(xs)), ty: 'f64' });
    cases.push({ rs: `nested(&${vf(xs)})`, js: f.nested(xs), ty: 'f64' });
    cases.push({ rs: `count(&${vf(xs)})`, js: f.count(xs), ty: 'f64' });
    cases.push({ rs: `accumulate(&${vf(xs)})`, js: f.accumulate(xs), ty: 'f64' });
    if (xs.length) cases.push({ rs: `last(&${vf(xs)})`, js: f.last(xs), ty: 'f64' });
    if (xs.length) cases.push({ rs: `generics(&${vf(xs)}, &[3, -4])`, js: f.generics(xs, Int32Array.from([3, -4])), ty: 'f64' });
    for (const i of [0, 1, 1.5, -1, -0, 3, 1e10, NaN]) cases.push({ rs: `reads(&${vf(xs)}, ${rsF64(i)})`, js: f.reads(xs, i), ty: 'f64' });
  }
  cases.push({ rs: `count(&${vf([0, -0, 0, NaN, NaN, 1])})`, js: f.count([0, -0, 0, NaN, NaN, 1]), ty: 'f64' });
  for (const n of [0, 1, 2, 7, 7.5, -3, NaN]) cases.push({ rs: `counter(${rsF64(n)})`, js: f.counter(n), ty: 'f64' });
  for (const a of NUMS) {
    cases.push({ rs: `negative(${rsF64(a)})`, js: f.negative(a), ty: 'f64' });
    cases.push({ rs: `bits(${rsF64(a)})`, js: f.bits(a), ty: 'f64' });
    cases.push({ rs: `compound(${rsF64(a)})`, js: f.compound(a), ty: 'f64' });
    cases.push({ rs: `compoundArr(${rsF64(a)})`, js: f.compoundArr(a), ty: 'f64' });
    cases.push({ rs: `zero(${rsF64(a)})`, js: f.zero(a), ty: 'f64' });
    for (const b of [0, -0, 2, -3, 0.5, NaN, Infinity]) {
      cases.push({ rs: `arithmetic(${rsF64(a)}, ${rsF64(b)})`, js: f.arithmetic(a, b), ty: 'f64' });
      cases.push({ rs: `rest(${rsF64(a)}, ${rsF64(b)})`, js: f.rest(a, b), ty: 'f64' });
      cases.push({ rs: `divide(${rsF64(a)}, ${rsF64(b)})`, js: f.divide(a, b), ty: 'f64' });
    }
  }
  for (const [x, y] of [[0, -0], [2147483647, 2147483647], [-2147483648, 1], [-7, 3], [0, 0]]) {
    cases.push({ rs: `integers(&[${x}, ${y}])`, js: f.integers(Int32Array.from([x, y])), ty: 'f64' });
  }
  for (const s of ['', 'a', 'hello, world', 'ünïcödé 😀'.repeat(20)]) {
    cases.push({ rs: `hash(${rsStrLit(s)})`, js: f.hash(s), ty: 'f64' });
    cases.push({ rs: `(lastLetter(${rsStrLit(s)}) == ${rsStrLit(f.lastLetter(s))})`, js: true, ty: 'bool' });
  }
  const pts = [[0, 0], [3, 4], [3, 4.5], [-1, NaN]];
  const rsPts = (ps: number[][]) => `vec![${ps.map(([x, y]) => `Point { x: ${rsF64(x)}, y: ${rsF64(y)} }`).join(', ')}]`;
  for (const n of [0, 1, 3, 4]) {
    const ps = pts.slice(0, n);
    cases.push({ rs: `distance(&${rsPts(ps)})`, js: f.distance(ps.map(([x, y]) => ({ x, y }))), ty: 'f64' });
  }
  for (const xs of [[], [1], [1, 2, 3, 4, 5]]) {
    cases.push({ rs: `near2to53(&${vf(xs)})`, js: f.near2to53(Float64Array.from(xs)), ty: 'f64' });
    cases.push({ rs: `nearMinus2to53(&${vf(xs)})`, js: f.nearMinus2to53(Float64Array.from(xs)), ty: 'f64' });
    cases.push({ rs: `laps(&${vf(xs)})`, js: f.laps(Float64Array.from(xs)), ty: 'f64' });
    cases.push({ rs: `mixed(&${vf(xs)})`, js: f.mixed(Float64Array.from(xs)), ty: 'f64' });
  }
  cases.push({ rs: `twoValues(Point { x: ${rsF64(1.5)}, y: ${rsF64(-2)} })`, js: f.twoValues({ x: 1.5, y: -2 }), ty: 'f64' });
  assert.deepEqual(compareWithRust(code, cases), []);
});

test('number: at the boundary it is f64 (parameters, results, fields, elements and keys)', () => {
  const { code } = emitFile(filePath);
  assert.match(code, /pub struct Point \{ pub x: f64, pub y: f64 \}/);
  assert.match(code, /fn sumList\(mut a: &\[f64\]\) -> f64/);
  assert.match(code, /TsnMap<f64, f64>/);
});

test('number: an integer the compiler cannot prove where one is needed (TSN110)', () => {
  const d = emit('export function f(s: string, i: number): string { return s.charAt(i); }').diagnostics;
  assert.ok(d.some((x) => x.code === 'TSN110'), JSON.stringify(d));
});

test('number: an f64 index that is not a proven counter is checked (tsn_fidx_opt: out of range, the JS undefined)', () => {
  const { code, diagnostics } = emit('export function f(a: number[], i: number): number { return a[i] + 1; }');
  assert.deepEqual(diagnostics, []);
  assert.match(code, /tsn_fidx_opt\(/);
});

test('number: a counter the body changes, or with no bound, stays f64', () => {
  for (const src of [
    'export function f(a: number[]): number { let s = 0; for (let i = 0; i < a.length; i++) { s += a[i]; i += 0.5; } return s; }',
    'export function f(a: number[]): number { let s = 0; for (let i = 0; i < a.length; i--) s += 1; return s; }',
    'export function f(a: number[]): number { let s = 0; for (let i = 0.5; i < a.length; i++) s += i; return s; }',
    'export function f(a: number[], k: number): number { let s = 0; for (let i = 0; i < a.length; i += k) s += 1; return s; }',
  ]) {
    const { code, diagnostics } = emit(src);
    assert.deepEqual(diagnostics, [], src);
    // Not a single unsaturated integer step: f64, or (with steps of 1) a counter saturated at ±2^53.
    assert.doesNotMatch(body(code, 'f'), /i [+-]= \d+_i64/, src);
  }
});
