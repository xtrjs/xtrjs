// Map and Set: TsnMap/TsnSet in Rust, with the same results as JS (tests/fixtures/maps.ts).
import '../packages/xtrjs/types/runtime.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import * as M from './fixtures/maps.ts';
import { compareWithRust, emit, emitFile, rsF64, type Case } from './support.ts';

const filePath = fileURLToPath(new URL('./fixtures/maps.ts', import.meta.url));
const vf = (xs: number[]) => `vec![${xs.map(rsF64).join(', ')}]`;

// new Set(array) in Hermes stores -0 as is (Node, like the spec, stores it as 0; so do a typed array and add):
// native code does what Hermes does (tests/es2025.test.ts compares it with the real Hermes).
const WITH_ZERO: number[][] = [[NaN, -0, 0, NaN, 2, 1, 2, -1.5], [3, 3, 3, -0]];
const HERMES_SETS = new Map<number[], number[]>([
  [WITH_ZERO[0], [NaN, -0, 2, 1, -1.5, 5, 1, 1, NaN, 2, 1, -1.5, 4, NaN, 0, 2, 1, -1.5, 0, 0, 2, 1, -1]],
  [WITH_ZERO[1], [3, -0, 2, 0, 1, 3, 1, 3, 0, 3, 0]],
]);

test('Map and Set: insertion order, SameValueZero and changes during a traversal, as in Node (and -0 in new Set(array), like Hermes)', () => {
  const { code, diagnostics } = emitFile(filePath);
  assert.deepEqual(diagnostics, []);
  const cases: Case[] = [];
  for (const xs of [[], [1], ...WITH_ZERO]) {
    cases.push({ rs: `keys(&${vf(xs)})`, js: M.keys(xs), ty: 'arr' });
    cases.push({ rs: `groups(&${vf(xs)})`, js: M.groups(xs), ty: 'arr' });
    cases.push({ rs: `sets(&${vf(xs)})`, js: HERMES_SETS.get(xs) ?? M.sets(xs), ty: 'arr' });
  }
  for (const n of [0, 1, 3, 6, 40]) {
    cases.push({ rs: `walk(${n})`, js: M.walk(n), ty: 'arr' });
    cases.push({ rs: `clears(${n})`, js: M.clears(n), ty: 'arr' });
    cases.push({ rs: `many(${n})`, js: M.many(n), ty: 'arr' });
  }
  assert.deepEqual(compareWithRust(code, cases), []);
});

const rejections: [string, string, string][] = [
  ['TSN011', 'type P = { x: f64 };\nexport function f(): f64 { const m = new Map<P, f64>(); return 0; }', 'P, f64'],
  ['TSN013', 'export function f(): f64 { const m = new Map<i32, f64>(); return m.get(1) + 1; }', 'm.get'],
  ['TSN017', 'export function f(): f64 { const m = new Map<i32, f64[]>(); m.set(1, []); const a: f64[][] = [m.get(1)!]; return a[0][0]; }', 'm.get(1)!'],
  ['TSN017', 'export function f(): f64 { const m = new Map<i32, f64[]>(); const a = m.get(1) ?? []; return a[0]; }', 'm.get(1) ??'],
  ['TSN017', 'export function f(): i32 { const m = new Map<i32, f64>(); const n = m.set(1, 2); return n.size; }', 'm.set'],
  ['TSN051', 'export function f(): f64 { const m = new Map<i32, f64[]>(); m.forEach((v, k) => { m.delete(k); }); return 0; }', 'm.delete'],
  ['TSN051', 'export function f(): f64 { let s = new Set<i32>(); s.forEach((v) => { s = new Set<i32>(); }); return 0; }', 's = new Set<i32>(); })'],
  ['TSN012', 'export function f(): f64 { const m = new Map(); return 0; }', 'new Map'],
  ['TSN099', 'export function f(): f64 { const m = new Map<i32, f64>(); const e = m.entries(); return 0; }', 'm.entries'],
];
for (const [codeOf, body, marker] of rejections) {
  test(`${codeOf}: «${body.replace(/\n/g, ' ').slice(0, 80)}»`, () => {
    const d = emit(body).diagnostics.find((x) => x.code.startsWith('TSN'));
    assert.ok(d, `expected ${codeOf}: ${JSON.stringify(emit(body).diagnostics)}`);
    assert.equal(d.code, codeOf, d.message);
    const pos = body.indexOf(marker);
    const before = body.slice(0, pos).split('\n');
    assert.deepEqual([d.line, d.col], [before.length, before[before.length - 1].length + 1], d.message);
  });
}
