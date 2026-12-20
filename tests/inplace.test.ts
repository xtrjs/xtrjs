// Writable array parameters: the function writes into the caller's array, in JS and in Rust (same memory).
import '../packages/xtrjs/types/runtime.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import * as k from './fixtures/inplace.ts';
import { compareWithRust, emit, emitFile, rsF64, type Case } from './support.ts';

const filePath = fileURLToPath(new URL('./fixtures/inplace.ts', import.meta.url));

test('a parameter is writable if the function writes it or passes it to a writable one (also recursively); the rest, &[T]', () => {
  const { code, diagnostics } = emitFile(filePath);
  assert.deepEqual(diagnostics, []);
  assert.match(code, /fn scale\(mut v: &mut \[f64\], mut k: f64\)/);
  assert.match(code, /fn normalize\(mut v: &mut \[f64\]\)/);
  // ramp is recursive: the half that checks the stack (recursion.ts) has the parameters.
  assert.match(code, /fn tsn_r_ramp\(mut out: &mut \[i32\], mut i: i32, tsn_pl: usize\)/);
  assert.match(code, /fn split\(mut src: &\[f64\], mut lo: &mut \[f64\], mut hi: &mut \[f64\], mut cut: f64\)/);
});

test('what is written in place is the same in Node and in Rust', () => {
  const { code } = emitFile(filePath);
  const cases: Case[] = [];
  const vec = (xs: number[]) => `vec![${xs.map(rsF64).join(', ')}]`;
  for (const xs of [[2, 3, -0, NaN, 1e308], [-0.5], []]) {
    const a = Float64Array.from(xs);
    k.normalize(a);
    a.forEach((v, i) => cases.push({ rs: `{ let mut v = ${vec(xs)}; normalize(&mut v); v[${i}] }`, js: v, ty: 'f64' }));
    const b = Float64Array.from(xs);
    k.scale(b, -3);
    b.forEach((v, i) => cases.push({ rs: `{ let mut v = ${vec(xs)}; scale(&mut v, -3.0); v[${i}] }`, js: v, ty: 'f64' }));
  }
  const r = new Int32Array(50000);
  k.ramp(r, 49990);
  for (const i of [0, 49989, 49990, 49999]) cases.push({ rs: `{ let mut v = vec![0_i32; 50000]; ramp(&mut v, 49990); v[${i}] }`, js: r[i], ty: 'i32' });
  for (const n of [1, 5]) cases.push({ rs: `local(${n})`, js: k.local(n), ty: 'f64' });
  const src = [5, -1, 3, NaN, 0];
  const lo = new Float64Array(5).fill(7);
  const hi = new Float64Array(5).fill(7);
  const n = k.split(Float64Array.from(src), lo, hi, 2);
  cases.push({ rs: `{ let mut lo = vec![7.0; 5]; let mut hi = vec![7.0; 5]; split(&${vec(src)}, &mut lo, &mut hi, 2.0) }`, js: n, ty: 'i32' });
  for (let i = 0; i < 5; i++) {
    cases.push({ rs: `{ let mut lo = vec![7.0; 5]; let mut hi = vec![7.0; 5]; split(&${vec(src)}, &mut lo, &mut hi, 2.0); lo[${i}] }`, js: lo[i], ty: 'f64' });
    cases.push({ rs: `{ let mut lo = vec![7.0; 5]; let mut hi = vec![7.0; 5]; split(&${vec(src)}, &mut lo, &mut hi, 2.0); hi[${i}] }`, js: hi[i], ty: 'f64' });
  }
  assert.deepEqual(compareWithRust(code, cases), []);
});

test('the same array passed to a writable parameter and to another array of the same call gives TSN016', () => {
  const src = `function copy(dst: Float64Array, src: Float64Array): void { dst[0] = src[0]; }
export function f(a: Float64Array): void { copy(a, a); }`;
  const d = emit(src).diagnostics[0];
  assert.equal(d?.code, 'TSN016', d?.message);
  assert.equal(d.line, 2);
  assert.equal(d.col, src.split('\n')[1].indexOf('a);') + 1);
  // Two read-only ones with the same array are fine.
  assert.deepEqual(emit('function g(a: Float64Array, b: Float64Array): f64 { return a[0] + b[0]; }\nexport function f(a: Float64Array): f64 { return g(a, a); }').diagnostics, []);
});
