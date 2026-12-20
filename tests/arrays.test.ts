// Array<T>: Vec<T> in Rust, with the same results as JS (tests/fixtures/arrays.ts).
import '../packages/xtrjs/types/runtime.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import * as A from './fixtures/arrays.ts';
import { compareWithRust, emit, emitFile, rsF64, type Case } from './support.ts';

const filePath = fileURLToPath(new URL('./fixtures/arrays.ts', import.meta.url));
const vf = (xs: number[]) => `vec![${xs.map(rsF64).join(', ')}]`;

test('Array<T>: the methods give the same in Node and in Rust', () => {
  const { code, diagnostics } = emitFile(filePath);
  assert.deepEqual(diagnostics, []);
  const cases: Case[] = [];
  const c = A.center([2, 3], [4, 5]);
  cases.push({ rs: `center(&vec![2.0, 3.0], &vec![4.0, 5.0]).x`, js: c.x, ty: 'f64' }, { rs: `center(&vec![2.0, 3.0], &vec![4.0, 5.0]).y`, js: c.y, ty: 'f64' });
  for (const xs of [[], [1], [3, -1, NaN, 0.5, -0, 8], [3, -1, 0.5, -0, 8, 0], [1e300, -1e300, 2.5]]) {
    // stack sorts with (p, q) => p - q: with NaN the comparator is inconsistent and the order is unspecified.
    if (!xs.some(Number.isNaN)) cases.push({ rs: `stack(&${vf(xs)})`, js: A.stack(xs), ty: 'arr' });
    cases.push({ rs: `shorten(&${vf(xs)}, ${Math.min(2, xs.length)})`, js: A.shorten(xs, Math.min(2, xs.length)), ty: 'arr' });
    cases.push({ rs: `accumulate(&${vf(xs)})`, js: A.accumulate(xs), ty: 'arr' });
    cases.push({ rs: `fromTyped(&${vf(xs)})`, js: A.fromTyped(Float64Array.from(xs)), ty: 'arr' });
    cases.push({ rs: `several(&${vf(xs)})`, js: A.several(xs), ty: 'arr' });
  }
  cases.push({ rs: 'empties()', js: A.empties(), ty: 'arr' });
  for (const n of [0, 1, 5, 13]) cases.push({ rs: `integers(${n})`, js: A.integers(n), ty: 'arr' });
  for (const bs of [[], [true], [false, true, false, false]]) cases.push({ rs: `bools(&vec![${bs.join(', ')}])`, js: A.bools(bs), ty: 'i32' });
  for (const n of [1, 4]) {
    const ps = A.points(n);
    cases.push({ rs: `points(${n}).iter().map(|p| p.x).collect::<Vec<f64>>()`, js: ps.map((p) => p.x), ty: 'arr' });
    cases.push({ rs: `points(${n}).iter().map(|p| p.y).collect::<Vec<f64>>()`, js: ps.map((p) => p.y), ty: 'arr' });
    cases.push({ rs: `sumPoints(&points(${n}))`, js: A.sumPoints(ps), ty: 'f64' });
    const m = A.matrix(n);
    cases.push({ rs: `matrix(${n}).unwrap().concat()`, js: m.flat(), ty: 'arr' });
    cases.push({ rs: `trace(&matrix(${n}).unwrap())`, js: A.trace(m), ty: 'f64' });
  }
  assert.deepEqual(compareWithRust(code, cases), []);
});

const rejections: [string, string, string][] = [
  ['TSN017', 'export function f(a: f64[]): f64[] { return a; }', 'a; }'],
  ['TSN017', 'export function f(): f64 { const a: f64[] = [1]; const b = a; b.push(2); return a[0] ?? 0; }', 'a[0]'],
  ['TSN017', 'type P = { x: f64 };\nexport function f(ps: P[]): P[] { return ps.slice(); }', 'ps.slice'],
  ['TSN017', 'type P = { x: f64 };\nexport function f(ps: P[]): f64 { if (ps.length === 0) return 0; const q = ps[0]; const b: P[] = [q]; return b[0].x; }', 'q]'],
  ['TSN017', 'type P = { x: f64 };\nexport function f(): P[] { const p: P = { x: 1 }; return [p, p]; }', 'p]'],
  ['TSN017', 'type P = { x: f64 };\nexport function f(ps: P[]): P[] { return ps.filter((p) => p.x > 0); }', 'ps.filter'],
  ['TSN017', 'type P = { x: f64 };\nexport function f(ps: P[]): P[] { return ps.map((p) => p); }', 'p);'],
  ['TSN046', 'type P = { x: f64 };\nexport function f(n: i32): f64 { const ps: P[] = [{ x: 1 }]; for (const p of ps) p.x = 2; return ps[0].x; }', 'p.x ='],
  ['TSN051', 'export function f(): f64 { const a: f64[] = [1, 2]; a.forEach((v) => { a.pop(); }); return a[0]; }', 'a.pop'],
  ['TSN051', 'type P = { x: f64 };\nexport function f(): f64 { const ps: P[] = [{ x: 1 }]; for (const p of ps) ps.push({ x: p.x }); return 0; }', 'ps.push'],
  ['TSN052', 'export function f(): f64[] { return new Array<f64>(3); }', 'new Array'],
  ['TSN053', 'type P = { x: f64 };\nexport function f(): P[] { const a: P[] = [{ x: 1 }]; a.sort(); return a; }', 'a.sort'],
  ['TSN013', 'export function f(): f64 { const a: f64[] = [1]; return a.pop() + 1; }', 'a.pop'],
  ['TSN017', 'export function f(): f64 { const a: f64[] = [1]; const m: f64[][] = []; m.push(a); return a[0] ?? 0; }', 'a[0]'],
  ['TSN017', 'export function f(): f64 { const a: f64[] = [1]; const m: f64[][] = []; for (let i: i32 = 0; i < 2; i++) m.push(a); return 0; }', 'a); r'],
  ['TSN013', 'type P = { x: f64 };\nexport function f(ps: P[]): i32 { return ps.indexOf({ x: 1 }); }', 'ps.indexOf'],
  ['TSN028', 'export function f(): f64[] { return [1, , 2]; }', ' , 2'],
  ['TSN011', 'export function f(m: Map<Float64Array, f64>): f64 { return 0; }', 'Float64Array,'],
  // The receiver's error, not «call not supported» (TSN099).
  ['TSN017', 'export function f(a: f64[][]): f64[] { return a.map((v) => v).flat(); }', 'v).flat'],
  ['TSN012', 'type P = { x: f64 };\nexport function f(xs: f64[]): P[] { return xs.map((x) => [{ x: x }]).flat(); }', '(x) =>'],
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
