// Counter `let i = 0` (an f64: a literal without context) against `a.length` (an i32) and as an index: in JS it is all
// `number`. Real case from ExampleApp: `for (let i = 0; i < v.length; i++) v[i] = s.stdDev === 0 ? 0 : (v[i] - s.mean) / s.stdDev;`
import '../packages/xtrjs/types/runtime.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compileAndLoad } from './typed-support.ts';
import { compareWithRust, emit, rsF64, rsVec, type Case } from './support.ts';

const SRC = `type Stats = { mean: f64; stdDev: f64 };
export function normalize(v: Float64Array, s: Stats): Float64Array {
  const w = v.slice();
  for (let i = 0; i < w.length; i++) w[i] = s.stdDev === 0 ? 0 : (w[i] - s.mean) / s.stdDev;
  return w;
}
export function mix(n: i32, x: f64): f64 {
  let c = 0;
  if (n < x) c += 1;
  if (x >= n) c += 2;
  if (n === x) c += 4;
  if (x !== n) c += 8;
  return c + Math.max(0, x) + (x > 0 ? 1 : x) + (0 < x ? x : 0);
}
export function sum(v: Int32Array): f64 {
  let s = 0;
  for (let i = 0; i < v.length; i++) s += f64(v[i]);
  return s;
}
`;

test('an f64 counter (`let i = 0`) is compared with an i32 and works as an index; the literals of `?:` and Math.max take the type of the other side', async () => {
  const { code, js } = await compileAndLoad(SRC);
  const cases: Case[] = [];
  const st = (m: number, d: number) => `Stats { mean: ${rsF64(m)}, stdDev: ${rsF64(d)} }`;
  for (const [m, d] of [[0, 0], [1, 2], [-0.5, 3], [NaN, 1]]) {
    const v = [1, -2.5, 0, 1e300, -0];
    cases.push({ rs: `normalize(&${rsVec('f64', v)}, ${st(m, d)})`, js: js.normalize(Float64Array.from(v), { mean: m, stdDev: d }) as Float64Array, ty: 'arr' });
  }
  for (const n of [-3, 0, 2, 2147483647]) {
    for (const x of [-3, 0, -0, 2, 2.5, NaN, Infinity, 2147483647]) cases.push({ rs: `mix(${n}_i32, ${rsF64(x)})`, js: js.mix(n, x) as number, ty: 'f64' });
  }
  cases.push({ rs: `sum(&[1, -7, 2147483647, 5])`, js: js.sum(Int32Array.from([1, -7, 2147483647, 5])) as number, ty: 'f64' });
  assert.deepEqual(compareWithRust(code, cases), []);
});

test('a non-integer f64 index does not compile to a silent conversion: undefined, as in JS (NaN in arithmetic)', async () => {
  const { code } = await compileAndLoad('export function f(v: Float64Array, i: f64): f64 { return v[i] * 1; }');
  assert.match(code, /tsn_fidx_opt\(/);
  assert.ok(!emit('export function f(v: Float64Array): f64 { return v[-1]; }').diagnostics.some((d) => d.code !== 'TSN018' && d.code.startsWith('TSN')));
});
