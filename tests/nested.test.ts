// Nested records and values inside records: a single owner per object, same results as JS.
import '../packages/xtrjs/types/runtime.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import * as N from './fixtures/nested.ts';
import { compareWithRust, emit, emitFile, rsF64, type Case } from './support.ts';

const filePath = fileURLToPath(new URL('./fixtures/nested.ts', import.meta.url));
const vf = (xs: number[]) => `vec![${xs.map(rsF64).join(', ')}]`;

test('nested records, Array/Map/Set inside records: the same in Node and in Rust', () => {
  const { code, diagnostics } = emitFile(filePath);
  assert.deepEqual(diagnostics, []);
  const cases: Case[] = [];
  for (const [xs, ys] of [[[1], [2]], [[3, -1, 0.5], [-0, 8, 2]], [[], []]]) {
    const c = N.boxed(xs, ys);
    cases.push({ rs: `{ let c = boxed(&${vf(xs)}, &${vf(ys)}); vec![c.min.x, c.min.y, c.max.x, c.max.y, area(c)] }`, js: [c.min.x, c.min.y, c.max.x, c.max.y, N.area(c)], ty: 'arr' });
  }
  for (const n of [0, 1, 4]) {
    cases.push({ rs: `summary(&path(${n}))`, js: N.summary(N.path(n)), ty: 'arr' });
    cases.push({ rs: `moves(${n})`, js: N.moves(n), ty: 'arr' });
  }
  assert.deepEqual(compareWithRust(code, cases), []);
});

const P = 'type Point = { x: f64; y: f64 };\ntype Boxed = { min: Point; max: Point };\ntype Route = { pts: Point[]; boxed: Boxed };\n';
const rejections: [string, string, string][] = [
  ['TSN017', `${P}export function f(c: Boxed): f64 { const q: Point[] = [c.min]; return q[0].x; }`, 'c.min]'],
  ['TSN017', `${P}export function f(c: Boxed): Point { const q = c.min; return q; }`, 'q; }'],
  ['TSN017', `${P}export function f(r: Route): Route { return { pts: r.pts, boxed: r.boxed }; }`, 'r.pts,'],
  ['TSN017', `${P}export function f(r: Route): Point[] { return r.pts; }`, 'r.pts;'],
  ['TSN017', `${P}export function f(): Boxed { const p: Point = { x: 0, y: 0 }; return { min: p, max: p }; }`, 'p }; }'],
  ['TSN017', `${P}export function f(): f64 { const d: Boxed = { min: { x: 0, y: 0 }, max: { x: 1, y: 1 } }; d.min = d.max; return 0; }`, 'd.max;'],
  ['TSN017', `${P}export function f(): f64 { const q: Point = { x: 1, y: 1 }; const d: Boxed = { min: q, max: { x: 1, y: 1 } }; return q.x; }`, 'q.x;'],
  ['TSN045', 'type T = { kids: T[] };\nexport function f(): f64 { return 0; }', 'T = {'],
  ['TSN045', 'type A = { b: B };\ntype B = { a: A };\nexport function f(): f64 { return 0; }', 'A = {'],
  ['TSN011', 'export function f(a: Int32Array[]): f64 { return 0; }', 'Int32Array'],
  ['TSN011', 'export function f(): f64 { const m = new Map<i32, Uint8Array>(); return 0; }', 'Uint8Array'],
  ['TSN011', 'export function f(): i32 { const a = [new Float64Array(2)]; return a.length; }', '[new'],
];
for (const [codeOf, body, marker] of rejections) {
  test(`${codeOf}: «${body.slice(P.length).replace(/\n/g, ' ').slice(0, 80)}»`, () => {
    const d = emit(body).diagnostics.find((x) => x.code.startsWith('TSN'));
    assert.ok(d, `expected ${codeOf}: ${JSON.stringify(emit(body).diagnostics)}`);
    assert.equal(d.code, codeOf, d.message);
    const pos = body.indexOf(marker);
    const before = body.slice(0, pos).split('\n');
    assert.deepEqual([d.line, d.col], [before.length, before[before.length - 1].length + 1], d.message);
  });
}
