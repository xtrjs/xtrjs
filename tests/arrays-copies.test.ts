// flat/flatMap/copyWithin and toReversed/toSpliced/with on Array (tests/fixtures/arrays_copies.ts): as in Node.
import '../packages/xtrjs/types/runtime.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import * as M from './fixtures/arrays_copies.ts';
import { compareWithRust, emit, emitFile, rsF64, type Case } from './support.ts';

const filePath = fileURLToPath(new URL('./fixtures/arrays_copies.ts', import.meta.url));
const vf = (xs: number[]) => `vec![${xs.map(rsF64).join(', ')}]`;

test('Array: flat, flatMap, copyWithin, toReversed, toSpliced and with as in Node', () => {
  const { code, diagnostics } = emitFile(filePath);
  assert.deepEqual(diagnostics, []);
  const cases: Case[] = [];
  const xss = [[], [1], [1, 2, 3, 4, 5], [NaN, -0, 0.5, 1e21, -7]];
  const idx = [0, 1, -1, 2, -3, 7, -9, 100];
  for (const xs of xss) {
    for (const [t, s, e] of [[0, 3, 4], [1, 0, 3], [-2, 0, 99], [3, -2, -1], [9, 0, 2], [0, 4, 1]]) {
      cases.push({ rs: `copy(&${vf(xs)}, ${t}, ${s}, ${e})`, js: M.copy(xs, t, s, e), ty: 'arr' });
    }
    for (const i of idx) for (const d of [0, 1, 2, -1, 50]) cases.push({ rs: `copies(&${vf(xs)}, ${i}, ${d})`, js: M.copies(xs, i, d), ty: 'arr' });
  }
  for (const n of [0, 1, 3, 5]) cases.push({ rs: `flatten(${n})`, js: M.flatten(n), ty: 'arr' });
  assert.deepEqual(compareWithRust(code, cases), []);
});

const rejections: [string, string, string][] = [
  ['TSN099', 'export function f(a: f64[]): f64[] { return a.toSorted((x, y) => x - y); }', 'a.toSorted'],
  ['TSN099', 'export function f(a: Float64Array): Float64Array { return a.toReversed(); }', 'a.toReversed'],
  ['TSN099', 'export function f(a: Float64Array): Float64Array { return a.with(0, 1); }', 'a.with'],
  ['TSN099', 'export function f(a: f64[][], d: i32): i32 { return a.flat(d).length; }', 'd)'],
  ['TSN099', 'export function f(a: f64[][]): i32 { return a.flat(Infinity).length; }', 'Infinity'],
  ['TSN017', 'type P = { x: f64 };\nexport function f(a: P[][]): i32 { return a.flat().length; }', 'a.flat'],
  ['TSN017', 'export function f(a: f64[][][]): i32 { return a.flat().length; }', 'a.flat'],
  ['TSN017', 'type P = { x: f64 };\nexport function f(a: P[]): i32 { return a.toReversed().length; }', 'a.toReversed'],
  ['TSN017', 'type P = { x: f64 };\nexport function f(): void { const b: P[] = [{ x: 1 }]; b.copyWithin(0, 1); }', 'b.copyWithin'],
  ['TSN017', 'type P = { x: f64 };\nexport function f(a: P[]): i32 { return a.with(0, { x: 1 }).length; }', 'a.with'],
  ['TSN017', 'export function f(a: f64[]): void { const b: f64[] = []; const c = b.copyWithin(0, 1); }', 'b.copyWithin'],
];
for (const [codeOf, body, marker] of rejections) {
  test(`${codeOf}: «${body.replace(/\n/g, ' ').slice(0, 90)}»`, () => {
    const d = emit(body).diagnostics.find((x) => x.code.startsWith('TSN'));
    assert.ok(d, `expected ${codeOf}: ${JSON.stringify(emit(body).diagnostics)}`);
    assert.equal(d.code, codeOf, d.message);
    const pos = body.indexOf(marker);
    const before = body.slice(0, pos).split('\n');
    assert.deepEqual([d.line, d.col], [before.length, before[before.length - 1].length + 1], d.message);
  });
}
