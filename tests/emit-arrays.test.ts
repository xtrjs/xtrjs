import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { RS_VAL, emit, emitFile, cargoCheck, runRust } from './support.ts';

const ema = fileURLToPath(new URL('../examples/kernels/ema.ts', import.meta.url));
const rsi = fileURLToPath(new URL('../examples/kernels/rsi.ts', import.meta.url));

const codeOf = (src: string, c: string) => emit(src).diagnostics.find((d) => d.code === c);

test('ema.ts and rsi.ts compile without diagnostics and the Rust passes cargo check', () => {
  for (const f of [ema, rsi]) {
    const { code, diagnostics } = emitFile(f);
    assert.deepEqual(diagnostics, [], f);
    const r = cargoCheck(code);
    assert.ok(r.ok, r.stderr);
  }
});

test('ema computes [1, 1.5, 2.75] and returns [] for empty input', () => {
  const { code } = emitFile(ema);
  const out = runRust(code, 'println!("{:?} {:?}", ema(&[1.0, 2.0, 4.0], 3), ema(&[], 3));');
  assert.equal(out.trim(), '[1.0, 1.5, 2.75] []');
});

test('rsi with a period longer than the series returns NaN of the same length, without panic', () => {
  const { code } = emitFile(rsi);
  const out = runRust(code, 'println!("{:?} {:?}", rsi(&[1.0, 2.0], 5), rsi(&[1.0, 2.0], 0));');
  assert.equal(out.trim(), '[NaN, NaN] [NaN, NaN]');
});

test('new Float64Array(n) and new Int32Array(n) create fixed-length arrays of zeros', () => {
  const { code, diagnostics } = emit(`
export function f(n: i32): Float64Array { const a: Float64Array = new Float64Array(n); a[1] = 2.5; return a; }
export function g(n: i32): Int32Array { const a = new Int32Array(n); a[0] = 7; return a; }
export function h(n: i32): Float64Array { return new Float64Array(n); }`);
  assert.deepEqual(diagnostics, []);
  assert.equal(runRust(code + RS_VAL, 'println!("{:?} {:?} {:?}", tsn_val(f(3)), tsn_val(g(2)), tsn_val(h(0)).len());').trim(), '[0.0, 2.5, 0.0] [7, 0] 0');
});

test('new Float64Array with a negative length throws a JS RangeError (a catchable error, not a panic)', () => {
  assert.throws(() => new Float64Array(-1), RangeError);
  const { code, diagnostics } = emit('export function f(n: i32): Float64Array { return new Float64Array(n); }');
  assert.deepEqual(diagnostics, []);
  const out = runRust(code, 'let e = f(-1).unwrap_err(); println!("{} {}", e.name(), e.message().unwrap());');
  assert.equal(out.trim(), 'RangeError A negative value cannot be an index');
});

test('an out-of-range index gives what JavaScript gives (NaN in arithmetic), or TSN135 where there is no equivalent', () => {
  const { code, diagnostics } = emit('export function at(a: Float64Array, i: i32): f64 { return a[i] * 2; }');
  assert.deepEqual(diagnostics, []);
  assert.equal(runRust(code, 'println!("{} {} {}", at(&[1.0], 0), at(&[1.0], 5), at(&[1.0], -1));').trim(), '2 NaN NaN');
  assert.deepEqual(emit('export function at(a: Float64Array, i: i32): f64 { return a[i]; }').diagnostics.map((d) => d.code), ['TSN135']);
});

test('a negative literal index is compile error TSN018', () => {
  const { diagnostics } = emit('export function f(a: Float64Array): f64 { return a[-1]; }');
  assert.equal(diagnostics[0].code, 'TSN018');
});

test('assigning an i32 to a Float64Array element converts it to f64 (exact; formerly TSN013)', () => {
  const { code, diagnostics } = emit('export function f(): Float64Array { const a = new Float64Array(1); a[0] = i32(1); return a; }');
  assert.deepEqual(diagnostics, []);
  assert.match(code, /as f64/);
});

test('copying or aliasing an array (const b = a) gives TSN017', () => {
  assert.ok(codeOf('export function f(a: Float64Array): Float64Array { const b: Float64Array = a; return b; }', 'TSN017'));
});

test('returning an array received as a parameter gives TSN017', () => {
  assert.ok(codeOf('export function f(a: Float64Array): Float64Array { return a; }', 'TSN017'));
});

test('reassigning an array parameter gives TSN015 (writing its elements is allowed)', () => {
  assert.ok(codeOf('export function f(a: Float64Array): void { a = new Float64Array(1); }', 'TSN015'));
  assert.ok(!codeOf('export function f(a: Float64Array): void { a[0] = 1; }', 'TSN015'));
});

test('compound assignment on an f64 element: a[i] += x', () => {
  const { code, diagnostics } = emit(`
export function f(): Float64Array { const a = new Float64Array(2); a[0] = 1; a[1] = 2; a[1] += 3; return a; }`);
  assert.deepEqual(diagnostics, []);
  assert.equal(runRust(code, 'println!("{:?}", f());').trim(), '[1.0, 5.0]');
});

test('compound assignment on an Int32Array element: computed in f64 and stored with ToInt32, as in JS', () => {
  const { code, diagnostics } = emit('export function f(x: f64): Int32Array { const a = new Int32Array(2); a[0] = 2147483647; a[0] += 1; a[1] = x; a[1] *= 3; return a; }');
  assert.deepEqual(diagnostics, []);
  // JS: 2147483647 + 1 = 2147483648 → ToInt32 → -2147483648; 1e10 → ToInt32 → 1410065408, * 3 → ToInt32.
  const js = new Int32Array(2);
  js[0] = 2147483647; js[0] += 1; js[1] = 1e10; js[1] *= 3;
  assert.equal(runRust(code, 'println!("{:?}", f(1e10));').trim(), `[${js[0]}, ${js[1]}]`);
  assert.ok(codeOf('export function f(): Int32Array { const a = new Int32Array(1); a[0] >>>= 1; return a; }', 'TSN027'));
});

test('an array literal gives TSN028', () => {
  const src = 'export function f(): Float64Array { const a: Float64Array = [1, 2]; return a; }';
  const d = codeOf(src, 'TSN028');
  assert.ok(d);
  assert.equal(d.col, src.indexOf('[1') + 1);
  assert.match(d.message, /new Float64Array/);
});

test('push gives TSN029', () => {
  assert.ok(codeOf('export function f(): Float64Array { const a = new Float64Array(1); a.push(1); return a; }', 'TSN029'));
});

test('new Float64Array(buffer, offset, n) gives TSN030; new Float64Array() (empty), of, from and copying another array are allowed', () => {
  assert.deepEqual(emit('export function f(): Float64Array { return new Float64Array(); }').diagnostics, []);
  assert.ok(codeOf('export function f(a: Float64Array): Float64Array { return new Float64Array(a, 0, 1); }', 'TSN030'));
  assert.deepEqual(emit('export function f(a: Float64Array): Float64Array { return Float64Array.from(a); }').diagnostics, []);
  assert.deepEqual(emit('export function f(): Float64Array { return Float64Array.of(1, 2); }').diagnostics, []);
  assert.deepEqual(emit('export function f(a: Float64Array): Float64Array { return new Float64Array(a); }').diagnostics, []);
  // A length that may not be an integer (in JS, ToIndex: truncates or throws RangeError): TSN110.
  assert.ok(codeOf('export function f(x: f64): Float64Array { return new Float64Array(x); }', 'TSN110'));
});
