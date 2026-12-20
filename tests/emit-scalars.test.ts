import { test } from 'node:test';
import assert from 'node:assert/strict';
import { emit, cargoCheck, runRust } from './support.ts';

test('i32 adds with wrapping_add', () => {
  const { code, diagnostics } = emit('export function add(a: i32, b: i32): i32 { return (a + b) | 0; }');
  assert.deepEqual(diagnostics, []);
  assert.match(code, /wrapping_add/);
});

test('f64(period) + 1 compiles and converts with as f64', () => {
  const { code, diagnostics } = emit('export function g(period: i32): f64 { return f64(period) + 1; }');
  assert.deepEqual(diagnostics, []);
  assert.match(code, /as f64/);
});

test('mixing i32 and f64: the i32 is converted to f64 (exact, like `number` in JS; formerly TSN013)', () => {
  const { code, diagnostics } = emit('export function g(a: i32, b: i32): f64 { return a + f64(b); }');
  assert.deepEqual(diagnostics, []);
  assert.match(code, /\(a as f64\) \+/);
  // Where an i32 is needed, an f64 is not converted implicitly: TSN110.
  assert.equal(emit('export function g(a: f64): i32 { return a; }').diagnostics[0].code, 'TSN110');
});

test('a fractional literal in i32 context gives TSN014', () => {
  const { diagnostics } = emit('export function g(): i32 { const x: i32 = 1.5; return x; }');
  assert.equal(diagnostics[0].code, 'TSN014');
});

test('literals with numeric separators (1_000) in i32 and f64 context: no false TSN014, same value in Rust', () => {
  const src = `export function g(x: boolean): i32 { const a: i32 = 1_000; const b: i32 = -2_147_483_648; const c: i32 = x ? 0x7fff_ffff : 1_0; return Math.max(a, Math.max(b, c)); }
export function h(): f64 { return 111_194.93 + 1_0e1_0 + 0b1_01; }`;
  const { code, diagnostics } = emit(src);
  assert.deepEqual(diagnostics, []);
  assert.match(code, /1000_i32/);
  assert.match(code, /-2147483648_i32/);
  assert.equal(runRust(code, 'println!("{} {} {:?}", g(true), g(false), h());').trim(), `2147483647 1000 ${111_194.93 + 1_0e1_0 + 0b1_01}`);
});

test('missing return type annotation: TSN012', () => {
  const { diagnostics } = emit('export function g(a: f64) { return a; }');
  assert.equal(diagnostics[0].code, 'TSN012');
});

test('Rust reserved identifiers are escaped with r#', () => {
  const { code, diagnostics } = emit('export function type(match: f64): f64 { return match; }');
  assert.deepEqual(diagnostics, []);
  assert.match(code, /fn r#type\(mut r#match: f64\)/);
});

test('Math.min uses the tsn_min helper and Math.max tsn_max', () => {
  const { code } = emit('export function g(a: f64, b: f64): f64 { return Math.max(Math.min(a, b), 0); }');
  assert.match(code, /tsn_max\(tsn_min\(/);
  assert.match(code, /fn tsn_min\(/);
});

test('the Rust emitted for a program with control flow passes cargo check', () => {
  const src = `
export function sum(n: i32): i32 {
  let s: i32 = 0;
  for (let i: i32 = 0; i < n; i++) {
    if (i === 3) continue;
    s = (s + i) | 0;
  }
  return s;
}
export function clamp(x: f64, lo: f64, hi: f64): f64 {
  if (x < lo) { return lo; } else if (x > hi) { return hi; }
  return Math.min(Math.max(x, lo), hi);
}
export function collatz(n: i32): i32 {
  let steps: i32 = 0;
  let x: i32 = n;
  while (x !== 1) {
    if (((x % 2) | 0) === 0) { x = (x / 2) | 0; } else { x = (Math.imul(3, x) + 1) | 0; }
    steps++;
  }
  return steps;
}
export function nan(): f64 { return NaN; }
export function big(): i32 { return (i32(3e10) + 2147483647) | 0; }
`;
  const { code, diagnostics } = emit(src);
  assert.deepEqual(diagnostics, []);
  const r = cargoCheck(code);
  assert.ok(r.ok, r.stderr);
});

test('i32 overflow wraps and i32(f64) saturates', () => {
  const { code, diagnostics } = emit(`
export function over(): i32 { return (2147483647 + 1) | 0; }
export function sat(): i32 { return i32(3e10); }
export function neg(): i32 { return i32(-3e10); }
export function nan(): i32 { return i32(NaN); }
`);
  assert.deepEqual(diagnostics, []);
  const out = runRust(code, 'println!("{} {} {} {}", over(), sat(), neg(), nan());');
  assert.equal(out.trim(), '-2147483648 2147483647 -2147483648 0');
});
