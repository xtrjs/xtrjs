// Bitwise operators on i32: & | ^ ~ << >> >>> and their compound forms, compared with Node.
import '../packages/xtrjs/types/runtime.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import * as b from './fixtures/bitwise.ts';
import { compareWithRust, emit, emitFile, rsF64, type Case } from './support.ts';
import { compileAndLoad } from './typed-support.ts';

const filePath = fileURLToPath(new URL('./fixtures/bitwise.ts', import.meta.url));

const MIN = -2147483648;
const MAX = 2147483647;
const INTEGERS = [MIN, MIN + 1, -65536, -255, -7, -1, 0, 1, 2, 3, 7, 31, 32, 33, 63, 255, 65536, MAX - 1, MAX];

test('& | ^ ~ << >> >>> give the same as Node (negative shift counts and counts ≥ 32 included)', () => {
  const { code, diagnostics } = emitFile(filePath);
  assert.deepEqual(diagnostics, []);
  const cases: Case[] = [];
  for (const x of INTEGERS) {
    cases.push({ rs: `not(${x})`, js: b.not(x), ty: 'i32' });
    for (const y of INTEGERS) {
      for (const f of ['and', 'or', 'xor', 'shl', 'shr', 'ushrBits', 'compound', 'arrayCompound', 'fieldCompound'] as const) {
        cases.push({ rs: `${f}(${x}, ${y})`, js: b[f](x, y), ty: 'i32' });
      }
      cases.push({ rs: `ushr(${x}, ${y})`, js: b.ushr(x, y), ty: 'f64' });
      if (y !== 0) cases.push({ rs: `mixed(${x}, ${y})`, js: b.mixed(x, y), ty: 'i32' });
    }
  }
  for (const [x, y] of [[1, 0], [MIN, -1], [-7, 0]]) cases.push({ rs: `mixed(${x}, ${y})`, js: b.mixed(x, y), ty: 'i32' });
  for (const [p, q] of [[true, true], [true, false], [false, true], [false, false]] as const) {
    cases.push({ rs: `logicalAssign(${p}, ${q})`, js: b.logicalAssign(p, q), ty: 'i32' });
  }
  for (const x of [-0, NaN, 1.5, -Infinity]) cases.push({ rs: `unaryPlus(3, ${rsF64(x)})`, js: b.unaryPlus(3, x), ty: 'f64' });
  const v = [1, 2, 3, 250, -1, MIN, MAX];
  cases.push({ rs: `fnv1a(&vec![${v.join(', ')}])`, js: b.fnv1a(new Int32Array(v)), ty: 'f64' });
  assert.deepEqual(compareWithRust(code, cases), []);
});

test('>>> as f64 is the unsigned value; as i32 you have to write `| 0`', () => {
  assert.equal(b.ushr(-1, 0), 4294967295);
  assert.equal(b.ushrBits(-1, 0), -1);
  const d = emit('export function f(a: i32): i32 { return a >>> 1; }').diagnostics[0];
  assert.equal(d?.code, 'TSN013');
  assert.match(d.message, /\(a >>> b\) \| 0/);
});

// [code, source, marker whose column is expected]
const rejections: [string, string, string][] = [
  ['TSN027', 'export function f(a: i32): i32 { let x: i32 = a; x >>>= 1; return x; }', '>>>='],
  ['TSN013', 'export function f(a: boolean): f64 { return +a; }', '+a'],
];

for (const [codeOf, src, marker] of rejections) {
  test(`${codeOf}: «${src.slice(src.indexOf('{') + 2)}»`, () => {
    const d = emit(src).diagnostics[0];
    assert.ok(d, `expected ${codeOf}`);
    assert.equal(d.code, codeOf, d.message);
    assert.equal(d.col, src.indexOf(marker) + 1, d.message);
  });
}

// A number (f64) as an operand: JS ToInt32 (modulo 2^32; NaN and infinities, 0), exact. It used to be TSN026.
test('bitwise operators on an f64 (number): JS ToInt32, the same in Node and in Rust', async () => {
  const { code, js } = await compileAndLoad(`
export function y(x: f64): i32 { return x & 1; }
export function shift(x: f64): i32 { return 1 << x; }
export function no(x: f64): i32 { return ~x; }
export function o(a: f64): f64 { let x: f64 = a; x |= 1; return x; }
export function mask(a: i32): i32 { return a & 0xffffffff; }
export function zero(x: f64, y: f64): i32 { return (x + y) | 0; }
export function f32(a: Float32Array, k: i32): f64 { a[0] |= k; a[1] >>>= 1; return a[0] + a[1]; }
`);
  const cases: Case[] = [];
  const X = [0, -0, 1.5, -1.5, 3e9, -3e9, 2 ** 32 + 5, 2 ** 53, 1e300, NaN, Infinity, -Infinity, MAX, MIN];
  for (const x of X) {
    for (const f of ['y', 'shift', 'no']) cases.push({ rs: `${f}(${rsF64(x)})`, js: js[f](x) as number, ty: 'i32' });
    cases.push({ rs: `o(${rsF64(x)})`, js: js.o(x) as number, ty: 'f64' });
    cases.push({ rs: `zero(${rsF64(x)}, ${rsF64(0.75)})`, js: js.zero(x, 0.75) as number, ty: 'i32' });
    cases.push({ rs: `f32(&mut vec![${rsF64(x)} as f32, ${rsF64(x)} as f32], 6)`, js: js.f32(Float32Array.from([x, x]), 6) as number, ty: 'f64' });
  }
  for (const a of [0, -1, MIN, MAX, 12345]) cases.push({ rs: `mask(${a})`, js: js.mask(a) as number, ty: 'i32' });
  assert.deepEqual(compareWithRust(code, cases), []);
});
