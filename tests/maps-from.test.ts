// new Map(pairs | m | m.entries()) and new Set(s | m.keys() | m.values()) (tests/fixtures/maps_from.ts): as in Node.
import '../packages/xtrjs/types/runtime.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import * as M from './fixtures/maps_from.ts';
import { compareWithRust, emit, emitFile, rsF64, type Case } from './support.ts';

const filePath = fileURLToPath(new URL('./fixtures/maps_from.ts', import.meta.url));
const vf = (xs: number[]) => `vec![${xs.map(rsF64).join(', ')}]`;

test('new Map(pairs), new Map(m), new Set(s) and new Set(m.keys()): order, repeated keys and SameValueZero as in Node', () => {
  const { code, diagnostics } = emitFile(filePath);
  assert.deepEqual(diagnostics, []);
  const cases: Case[] = [];
  for (const [a, b] of [[1, 2], [0, -0], [NaN, 1], [3, 3]]) cases.push({ rs: `evens(${rsF64(a)}, ${rsF64(b)})`, js: M.evens(a, b), ty: 'arr' });
  for (const xs of [[], [1], [3, 1, 3, NaN, -0, 0, 2]]) cases.push({ rs: `sets(&${vf(xs)})`, js: M.sets(xs), ty: 'arr' });
  for (const n of [0, 3]) cases.push({ rs: `objects(${n})`, js: M.objects(n), ty: 'arr' });
  assert.deepEqual(compareWithRust(code, cases), []);
});

const rejections: [string, string, string][] = [
  ['TSN099', 'export function f(a: f64[]): i32 { return new Map<f64, f64>(a.map((x) => [x, x])).size; }', 'a.map'],
  ['TSN099', 'export function f(): i32 { return new Map<f64, f64>([[1, 2, 3]]).size; }', '[1, 2, 3]'],
  ['TSN017', 'type P = { x: f64 };\nexport function f(m: Map<i32, P>): i32 { return new Map(m).size; }', 'm)'],
  ['TSN122', 'export function f(t: [i32, f64?]): i32 { return 0; }', 'f64?'],
  ['TSN017', 'type P = { x: f64; xs: f64[] };\nexport function f(m: Map<i32, P>): i32 { return [...m.entries()].length; }', '...m.entries()'],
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
