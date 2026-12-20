import '../packages/xtrjs/types/runtime.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { emit, runRust } from './support.ts';

test('the user\'s self and self_ stay distinct in Rust', () => {
  const { code, diagnostics } = emit(
    'export function f(): f64 { const self: f64 = 3; const self_: f64 = 9; return self * 10 + self_; }',
  );
  assert.deepEqual(diagnostics, []);
  assert.equal(runRust(code, 'println!("{}", f());').trim(), '39');
});

test('a user variable named first_0 does not clash with the for loop', () => {
  const { code, diagnostics } = emit(`
export function f(): f64 {
  let first_0: f64 = 5;
  let s: f64 = 0;
  for (let i: i32 = 0; i < 3; i++) { s += first_0; }
  return s;
}`);
  assert.deepEqual(diagnostics, []);
  assert.equal(runRust(code, 'println!("{}", f());').trim(), '15');
});

test('out[out.length - 1] = x and out[last(out)] += x compile and work (an index from a call is not tested: the function may throw)', () => {
  const { code, diagnostics } = emit(`
function last(a: Float64Array): i32 { return (a.length - 1) | 0; }
export function f(): Float64Array {
  const out: Float64Array = new Float64Array(3);
  out[0] = 1;
  out[1] = 2;
  out[2] = 3;
  out[(out.length - 1) | 0] = 9;
  out[last(out)] += 1;
  out[0] += f64(last(out));
  return out;
}`);
  assert.deepEqual(diagnostics, []);
  assert.equal(runRust(code, 'println!("{:?}", f().unwrap());').trim(), '[3.0, 2.0, 10.0]');
});

test('compiling a sum of 200 terms takes under 1 s (not exponential)', () => {
  const src = `export function f(x: f64): f64 { return ${Array(200).fill('x').join(' + ')}; }`;
  const t = performance.now();
  const { diagnostics } = emit(src);
  assert.deepEqual(diagnostics, []);
  assert.ok(performance.now() - t < 1000, `took ${(performance.now() - t).toFixed(0)} ms`);
});

test('the i32() shim returns 0 (not -0) for -0.5, like Rust', () => {
  assert.ok(Object.is((globalThis as any).i32(-0.5), 0));
});
