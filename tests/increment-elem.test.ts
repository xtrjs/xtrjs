// `a[i]++`, `--a[i]`… on elements of typed arrays and of number Arrays, as a statement and as a value: the same
// as JS (Node), with each element type's conversions on store.
import '../packages/xtrjs/types/runtime.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compareWithRust, emit, rsF64, type Case } from './support.ts';
import { compileAndLoad } from './typed-support.ts';

const SRC = `
export function list(xs: f64[], i: i32): f64[] {
  const a: f64[] = [...xs];
  a[i]++;
  const v: f64 = a[i]++ + 10 * ++a[0];
  const w: f64 = a[(i + 1) | 0]-- - --a[i];
  a.push(v, w);
  return a;
}
export function integers(xs: i32[]): f64[] {
  const a: i32[] = [...xs];
  let k: i32 = 0;
  const v: i32 = a[k++]++;
  const w: i32 = ++a[k];
  a[k]--;
  const out: f64[] = [];
  for (const x of a) out.push(f64(x));
  out.push(f64(v), f64(w), f64(k));
  return out;
}
export function int8(x: i32): f64[] {
  const a: Int8Array = new Int8Array(2);
  a[0] = x;
  a[1] = x;
  const p: i32 = a[0]++;
  const q: i32 = ++a[1];
  return [f64(a[0]), f64(a[1]), f64(p), f64(q)];
}
export function clamped(x: f64): f64[] {
  const a: Uint8ClampedArray = new Uint8ClampedArray(1);
  a[0] = x;
  const q: i32 = ++a[0];
  a[0]++;
  return [f64(a[0]), f64(q)];
}
export function f32(x: f64): f64[] {
  const a: Float32Array = new Float32Array(1);
  a[0] = x;
  const q: f64 = ++a[0];
  const p: f64 = a[0]--;
  return [a[0], q, p];
}
export function u32(x: f64): f64[] {
  const a: Uint32Array = new Uint32Array(1);
  a[0] = x;
  const q: f64 = ++a[0];
  return [a[0], q];
}
export function parameter(a: Float64Array, i: i32): f64 {
  a[i]++;
  return a[i]--;
}
type R = { xs: f64[] };
export function inRecord(r: R): f64 {
  r.xs[0]++;
  return ++r.xs[0];
}
`;

test('a[i]++ and ++a[i] (statement and value) on Array and typed arrays: same as Node', async () => {
  const { code, js } = await compileAndLoad(SRC);
  const vf = (xs: number[]) => `vec![${xs.map(rsF64).join(', ')}]`;
  const cases: Case[] = [];
  for (const [xs, i] of [[[1, 2, 3], 1], [[0.5, NaN, -0], 0], [[Infinity, 1e308, -1], 1]] as [number[], number][]) {
    cases.push({ rs: `list(&${vf(xs)}, ${i})`, js: js.list(xs, i) as number[], ty: 'arr' });
  }
  // Without going past 2^31: there an i32 wraps, like `x++` (documented difference).
  for (const xs of [[1, 2], [2147483646, -2147483647], [-1, 0]]) {
    cases.push({ rs: `integers(&vec![${xs.map((x) => `${x}_i32`).join(', ')}])`, js: js.integers(xs) as number[], ty: 'arr' });
  }
  for (const x of [0, 126, 127, -128, -1]) cases.push({ rs: `int8(${x})`, js: js.int8(x) as number[], ty: 'arr' });
  for (const x of [0, 254, 255, 254.5, -3, NaN]) cases.push({ rs: `clamped(${rsF64(x)})`, js: js.clamped(x) as number[], ty: 'arr' });
  for (const x of [0, 16777216, 0.1, 3.4028234663852886e38, -0]) cases.push({ rs: `f32(${rsF64(x)})`, js: js.f32(x) as number[], ty: 'arr' });
  for (const x of [0, 4294967295, 4294967294]) cases.push({ rs: `u32(${rsF64(x)})`, js: js.u32(x) as number[], ty: 'arr' });
  const a = new Float64Array([1, 2, 3]);
  cases.push({ rs: '{ let mut a = vec![1.0_f64, 2.0, 3.0]; let r = parameter(&mut a, 1).unwrap(); a.push(r); a }', js: [...(() => { const r = js.parameter(a, 1) as number; return [...a, r]; })()], ty: 'arr' });
  const r = { xs: [5, 6] };
  const vr = js.inRecord(r) as number;
  cases.push({ rs: '{ let mut r = R { xs: vec![5.0, 6.0] }; let v = inRecord(&mut r); let mut o = r.xs.clone(); o.push(v); o }', js: [...r.xs, vr], ty: 'arr' });
  assert.deepEqual(compareWithRust(code, cases), []);
});

test('++ on an element that is not a number: TSN013', () => {
  const d = emit('export function f(a: boolean[]): void { a[0]++; }').diagnostics.find((x) => x.code.startsWith('TSN'));
  assert.equal(d?.code, 'TSN013');
});

// With `noUncheckedIndexedAccess` (a transit app, for example) TypeScript requires `a[i]!++`: the `!` changes nothing in JS.
const NON_NULL = `
export function count(xs: Int32Array, n: i32): Int32Array {
  const c = new Int32Array(n);
  for (let i: i32 = 0; i < xs.length; i++) c[xs[i]!]!++;
  for (let i: i32 = 0; i < n; i++) if (c[i]! > 1) (c[i]!)--;
  const k: i32 = (c[0]!++ + ++c[(n - 1) | 0]!) | 0;
  c[0] = (c[0]! + k) | 0;
  return c;
}
export function list(xs: f64[]): f64[] {
  const a: f64[] = [...xs];
  a[0]!++;
  --a[1]!;
  return a;
}
`;

test('a[i]!++ and --a[i]! (with the ! from noUncheckedIndexedAccess): same as without it', async () => {
  const { code, js } = await compileAndLoad(NON_NULL);
  const cases: Case[] = [
    { rs: 'count(&[0_i32, 2, 2, 1, 2], 3).unwrap().to_vec().into_iter().map(|x| x as f64).collect::<Vec<f64>>()', js: [...(js.count(new Int32Array([0, 2, 2, 1, 2]), 3) as Int32Array)], ty: 'arr' },
    { rs: 'list(&vec![1.5_f64, 0.0, 7.0])', js: js.list([1.5, 0, 7]) as number[], ty: 'arr' },
  ];
  assert.deepEqual(compareWithRust(code, cases), []);
});
