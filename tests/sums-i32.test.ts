// `a[i - 1]` and `i < n - 1` with i32, without `| 0`: the exact number, as in JS (sumI32 in emit.ts).
import '../packages/xtrjs/types/runtime.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import * as s from './fixtures/sums-i32.ts';
import { compareWithRust, emit, emitFile, type Case } from './support.ts';

const filePath = fileURLToPath(new URL('./fixtures/sums-i32.ts', import.meta.url));

test('i32 sums in indices and comparisons: the same in Node and in Rust', () => {
  const { code, diagnostics } = emitFile(filePath);
  assert.deepEqual(diagnostics, []);
  // The index `i - 1` is an exact integer (i64), without going through f64.
  assert.match(code, /xs\[\(\(\(\(i as i64\) - 1_i64\)\) as usize\)\]/);
  const M = 2147483647;
  const cases: Case[] = [
    { rs: 'previous(&[1.0, 2.5, 3.0], 2)', js: s.previous(new Float64Array([1, 2.5, 3]), 2), ty: 'f64' },
    { rs: 'leg(&vec![1.0, 2.0, 4.0, 8.0], 2, 1)', js: s.leg([1, 2, 4, 8], 2, 1), ty: 'f64' },
    { rs: 'countTo(10)', js: s.countTo(10), ty: 'i32' },
    { rs: 'countTo(-2147483648)', js: s.countTo(-2147483648), ty: 'i32' },
    { rs: `overflows(${M}, 1)`, js: s.overflows(M, 1), ty: 'bool' },
    { rs: `overflows(${M}, 0)`, js: s.overflows(M, 0), ty: 'bool' },
    { rs: `overflows(-2147483648, -1)`, js: s.overflows(-2147483648, -1), ty: 'bool' },
    { rs: 'mix(2.0, 3)', js: s.mix(2, 3), ty: 'bool' },
    { rs: 'mix(2.5, 3)', js: s.mix(2.5, 3), ty: 'bool' },
    { rs: `same(${M}, ${M}, -2)`, js: s.same(M, M, -2), ty: 'bool' },
    { rs: `same(1, 2, 4)`, js: s.same(1, 2, 4), ty: 'bool' },
  ];
  assert.deepEqual(compareWithRust(code, cases), []);
});

// Where an i32 is expected, the sum might not fit in it: TSN021. Outside that place it is a number (f64), as in JS: `j` is
// a number that can be -2^31 - 1, and returning it as i32 is TSN110.
const rejections: [string, string, string][] = [
  ['TSN110', 'export function f(i: i32): i32 { const j = i - 1; return j; }', 'j;'],
  ['TSN021', 'export function f(i: i32): i32 { return i + 1; }', '+'],
];

test('`xs[i * 2]` with i32: the exact index (formerly TSN022), the same in Node and in Rust', async () => {
  const { compileAndLoad } = await import('./typed-support.ts');
  const { code, js } = await compileAndLoad('export function f(xs: f64[], i: i32): f64 { return xs[i * 2] + xs[i * 2 - 1]; }');
  assert.deepEqual(compareWithRust(code, [{ rs: 'f(&vec![1.0, 2.0, 4.0], 1)', js: js.f([1, 2, 4], 1) as number, ty: 'f64' }]), []);
});
for (const [codeOf, body, marker] of rejections) {
  test(`${codeOf}: «${body}»`, () => {
    const all = emit(body).diagnostics;
    const x = all.find((y) => y.code.startsWith('TSN'));
    assert.ok(x, `expected ${codeOf}: ${JSON.stringify(all)}`);
    assert.equal(x.code, codeOf, x.message);
    assert.equal(x.col, body.indexOf(marker) + 1, x.message);
  });
}
