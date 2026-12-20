import '../packages/xtrjs/types/runtime.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import * as ops from '../examples/kernels/i32ops.ts';
import { compareWithRust, emit, emitFile, rsF64, runRust, type Case } from './support.ts';

const filePath = fileURLToPath(new URL('../examples/kernels/i32ops.ts', import.meta.url));

const MIN = -2147483648;
const MAX = 2147483647;
const INTEGERS = [MIN, MIN + 1, -65536, -7, -2, -1, 0, 1, 2, 3, 7, 46341, 65536, MAX - 1, MAX];
const BINARY_OPS = ['add', 'sub', 'chain', 'mul', 'div', 'rem'] as const;
const UNARY = ['neg', 'abs', 'ident'] as const;
const REALS = [NaN, Infinity, -Infinity, -0, 0, -0.5, 0.5, 2.5, -2.5, 3e10, -3e10, MAX + 0.9, MIN - 0.9, MAX + 1, MIN - 1];

const bitsOf = (x: number) => new DataView(new Float64Array([x]).buffer).getBigUint64(0, true);

test('i32ops.ts: Node and Rust give the same in every form with extreme values', () => {
  const { code, diagnostics } = emitFile(filePath);
  assert.deepEqual(diagnostics, []);

  const list = INTEGERS.map((x) => `${x}_i32`).join(', ');
  const reals = REALS.map((x) => `f64::from_bits(0x${bitsOf(x).toString(16)})`).join(', ');
  const main = `
    let e: [i32; ${INTEGERS.length}] = [${list}];
    for &a in e.iter() { for &b in e.iter() {
      println!("{} {} {} {} {} {} {} {}", a, b, ${BINARY_OPS.map((f) => `${f}(a, b)`).join(', ')});
    } }
    for &a in e.iter() { println!("{} ${UNARY.map(() => '{}').join(' ')}", a, ${UNARY.map((f) => `${f}(a)`).join(', ')}); }
    let r: [f64; ${REALS.length}] = [${reals}];
    for &x in r.iter() { println!("{}", trunc(x)); }`;
  const rust = runRust(code, main).trim().split('\n');

  const node: string[] = [];
  const values: number[] = [];
  for (const a of INTEGERS) {
    for (const b of INTEGERS) {
      const rs = BINARY_OPS.map((f) => ops[f](a, b));
      values.push(...rs);
      node.push([a, b, ...rs].join(' '));
    }
  }
  for (const a of INTEGERS) {
    const rs = UNARY.map((f) => ops[f](a));
    values.push(...rs);
    node.push([a, ...rs].join(' '));
  }
  for (const x of REALS) {
    const r = ops.trunc(x);
    values.push(r);
    node.push(String(r));
  }

  // No Node result leaves the i32 range or is -0 (Rust has no -0 in i32).
  for (const v of values) {
    assert.ok(Number.isInteger(v) && v >= MIN && v <= MAX && !Object.is(v, -0), `outside i32: ${v}`);
  }
  assert.equal(rust.length, node.length);
  for (let i = 0; i < node.length; i++) assert.equal(rust[i], node[i], `line ${i}`);
});

test('concrete cases in Node: division by zero, MIN / -1, % with negatives and -0', () => {
  assert.equal(ops.div(5, 0), 0);
  assert.equal(ops.div(-5, 0), 0);
  assert.equal(ops.rem(5, 0), 0);
  assert.equal(ops.div(MIN, -1), MIN);
  assert.equal(ops.rem(MIN, -1), 0);
  assert.ok(Object.is(-1 % 1, -0)); // without `| 0`, JS would give -0
  assert.ok(Object.is(ops.rem(-1, 1), 0));
  assert.equal(ops.rem(-7, 2), -1);
  assert.equal(ops.rem(7, -2), 1);
  assert.equal(ops.div(-7, 2), -3);
  assert.equal(ops.neg(MIN), MIN);
  assert.equal(ops.abs(MIN), MIN);
  assert.equal(ops.add(MAX, 1), MIN);
  assert.equal(ops.mul(65536, 65536), 0);
});

test('i32 division and remainder do not panic when dividing by zero', () => {
  const { code } = emitFile(filePath);
  assert.equal(runRust(code, 'println!("{} {} {} {}", div(5, 0), rem(5, 0), div(i32::MIN, -1), rem(i32::MIN, -1));').trim(), '0 0 -2147483648 0');
});

// [code, source, marker whose column is expected]
const rejections: [string, string, string][] = [
  ['TSN021', 'export function f(a: i32, b: i32): i32 { return a + b; }', '+'],
  ['TSN021', 'export function f(a: i32): i32 { return a - 1; }', '-'],
  ['TSN110', 'export function f(a: i32, b: i32): i32 { const c = b + 1; return c; }', 'c;'],
  ['TSN022', 'export function f(a: i32, b: i32): i32 { return a * b; }', '*'],
  ['TSN023', 'export function f(a: i32, b: i32): i32 { return a / b; }', '/'],
  ['TSN023', 'export function f(a: i32, b: i32): i32 { return a % b; }', '%'],
  ['TSN023', 'export function f(a: i32, b: i32): i32 { return (a / b + 1) | 0; }', '/'],
  ['TSN024', 'export function f(a: i32): i32 { return -a; }', '-a'],
  ['TSN025', 'export function f(a: i32): i32 { return Math.abs(a); }', 'Math'],
  ['TSN027', 'export function f(a: i32): i32 { let s: i32 = 0; s += a; return s; }', '+='],
  ['TSN027', 'export function f(a: i32): i32 { let s: i32 = 1; s *= a; return s; }', '*='],
];

for (const [codeOf, src, marker] of rejections) {
  test(`${codeOf}: «${src.slice(src.indexOf('{') + 2)}»`, () => {
    const { diagnostics } = emit(src);
    const d = diagnostics[0];
    assert.ok(d, `expected ${codeOf}`);
    assert.equal(d.code, codeOf, d.message);
    assert.equal(d.line, 1);
    assert.equal(d.col, src.indexOf(marker) + 1);
  });
}

// Without an expected i32, arithmetic on i32 is JS's (numbers, f64); under `| 0`, ToInt32 of the exact number.
// They used to be TSN021/TSN022/TSN026/TSN013.
test('i32 arithmetic as number, `| 0` of an f64 and Math.imul of an f64: the same in Node and in Rust', async () => {
  const { compileAndLoad } = await import('./typed-support.ts');
  const { code, js } = await compileAndLoad(`
export function three(): i32 { const x: i32 = 1 + 2; return x; }
export function divSum(a: i32, b: i32, c: i32): i32 { return ((a + b) / c) | 0; }
export function mulZero(a: i32, b: i32): i32 { return (a * b) | 0; }
export function zero(x: f64): i32 { return x | 0; }
export function sumZero(x: f64, y: f64): i32 { return (x + y) | 0; }
export function imul(a: f64, b: i32): i32 { return Math.imul(a, b); }
export function num(a: i32, b: i32): f64 { const c = b + 1; return c * a - a / b; }
`);
  const cases: Case[] = [{ rs: 'three()', js: js.three() as number, ty: 'i32' }];
  const I = [0, 1, -1, 7, MAX, MIN, 65536, 123456789];
  for (const a of I) {
    for (const b of I) {
      cases.push({ rs: `divSum(${a}, ${b}, 3)`, js: js.divSum(a, b, 3) as number, ty: 'i32' });
      cases.push({ rs: `divSum(${a}, ${b}, 0)`, js: js.divSum(a, b, 0) as number, ty: 'i32' });
      cases.push({ rs: `mulZero(${a}, ${b})`, js: js.mulZero(a, b) as number, ty: 'i32' });
      cases.push({ rs: `num(${a}, ${b})`, js: js.num(a, b) as number, ty: 'f64' });
    }
  }
  for (const x of [0, -0, 1.5, -2.5, 3e9, -3e9, 2 ** 53 + 2, NaN, Infinity]) {
    cases.push({ rs: `zero(${rsF64(x)})`, js: js.zero(x) as number, ty: 'i32' });
    cases.push({ rs: `sumZero(${rsF64(x)}, ${rsF64(x)})`, js: js.sumZero(x, x) as number, ty: 'i32' });
    cases.push({ rs: `imul(${rsF64(x)}, 3)`, js: js.imul(x, 3) as number, ty: 'i32' });
  }
  assert.deepEqual(compareWithRust(code, cases), []);
});

test('++ and -- on i32 are still allowed', () => {
  const { diagnostics } = emit('export function f(a: i32): i32 { let x: i32 = a; x++; x--; ++x; return x; }');
  assert.deepEqual(diagnostics, []);
});
