// Changing the object of m.get(k)!, m.get(k)?. and a.at(i)! (tests/fixtures/mutate_parts.ts): same results in Node and in Rust.
import '../packages/xtrjs/types/runtime.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import * as M from './fixtures/mutate_parts.ts';
import { compareWithRust, emit, emitFile, rsF64, type Case } from './support.ts';

const filePath = fileURLToPath(new URL('./fixtures/mutate_parts.ts', import.meta.url));
const vf = (xs: number[]) => `vec![${xs.map(rsF64).join(', ')}]`;

test('m.get(k)!.push(x), m.get(k)?.push(x), record fields in a map and a.at(i)!: the same object, as in Node', () => {
  const { code, diagnostics } = emitFile(filePath);
  assert.deepEqual(diagnostics, []);
  const cases: Case[] = [];
  for (const xs of [[], [1], [3, 4, 5, 6, 7, -1, -2, 0], [2, 2, 2]]) {
    cases.push({ rs: `groupBy(&${vf(xs)})`, js: M.groupBy(xs), ty: 'arr' });
    cases.push({ rs: `optional(&${vf(xs)})`, js: M.optional(xs), ty: 'arr' });
  }
  for (const n of [0, 1, 4, 9]) {
    cases.push({ rs: `records(${n})`, js: M.records(n), ty: 'arr' });
    cases.push({ rs: `nested(${n})`, js: M.nested(n), ty: 'arr' });
    cases.push({ rs: `usesAdd(${n})`, js: M.usesAdd(n), ty: 'arr' });
  }
  assert.deepEqual(compareWithRust(code, cases), []);
});

const rejections: [string, string, string][] = [
  ['TSN099', 'export function f(): void { const a: f64[][] = [[1]]; a.find((v) => v.length > 0)!.push(2); }', 'a.find'],
  ['TSN099', 'export function f(x: f64[] | undefined): void { x?.push(1); }', 'x?.push'],
  ['TSN051', 'export function f(): void { const m = new Map<i32, f64[]>(); for (const [k, v] of m) m.get(k)!.push(v.length); }', 'm.get(k)!'],
];
for (const [codeOf, body, marker] of rejections) {
  test(`${codeOf}: «${body.slice(0, 90)}»`, () => {
    const d = emit(body).diagnostics.find((x) => x.code.startsWith('TSN'));
    assert.ok(d, `expected ${codeOf}: ${JSON.stringify(emit(body).diagnostics)}`);
    assert.equal(d.code, codeOf, d.message);
    assert.equal(d.col, body.indexOf(marker) + 1, d.message);
  });
}
