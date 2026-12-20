// Borrows of elements and parts (tests/fixtures/borrows.ts): `const r = rows[i]` is the same object, as in Node.
import '../packages/xtrjs/types/runtime.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import * as M from './fixtures/borrows.ts';
import { compareWithRust, emit, emitFile, type Case } from './support.ts';

const filePath = fileURLToPath(new URL('./fixtures/borrows.ts', import.meta.url));

test('borrows: reading and changing through an element or a part, as in Node', () => {
  const { code, diagnostics } = emitFile(filePath);
  assert.deepEqual(diagnostics, []);
  const cases: Case[] = [];
  for (const n of [0, 1, 3, 6]) {
    for (const f of ['reads', 'writes', 'parts', 'copy', 'matrix', 'cls'] as const) cases.push({ rs: `${f}(${n})`, js: M[f](n), ty: 'arr' });
    if (n > 0) cases.push({ rs: `returns(${n})`, js: M.returns(n), ty: 'arr' });
  }
  for (const d of [0, 1.5, -2]) {
    cases.push({ rs: `parameter(${d.toFixed(1)}_f64)`, js: M.parameter(d), ty: 'arr' });
    cases.push({ rs: `disjoint(${d.toFixed(1)}_f64)`, js: M.disjoint(d), ty: 'arr' });
  }
  assert.deepEqual(compareWithRust(code, cases), []);
});

const R = 'type P = { x: f64; y: f64 };\ntype F = { ps: P[]; n: f64 };\n';
const rejections: [string, string, string][] = [
  // The array changes while the borrow lives.
  ['TSN095', `${R}export function f(a: P[]): f64 { if (a.length === 0) return 0; const p = a[0]; a.push({ x: 1, y: 2 }); return p.x; }`, 'a.push'],
  ['TSN095', `${R}export function f(): f64 { const a: P[] = [{ x: 1, y: 2 }]; const p = a[0]; a[1] = { x: 0, y: 0 }; return p.x; }`, 'a[1]'],
  ['TSN095', `${R}export function f(): f64 { const a: P[] = [{ x: 1, y: 2 }]; const p = a[0]; a[0].x = 3; return p.x; }`, 'a[0].x'],
  ['TSN095', `${R}export function f(): f64 { const a: P[] = [{ x: 1, y: 2 }]; const p = a[0]; for (let i: i32 = 0; i < 2; i++) { const y = p.y; a.pop(); } return 0; }`, 'a.pop'],
  // Changed through the borrow: the array is not read meanwhile.
  ['TSN095', `${R}export function f(): f64 { const a: P[] = [{ x: 1, y: 2 }, { x: 3, y: 4 }]; const p = a[0]; p.x = a[1].x; return p.x; }`, 'a[1]'],
  // Stored or returned: two places with the same object.
  ['TSN017', `${R}export function f(a: P[]): P[] { if (a.length === 0) return []; const p = a[0]; return [p]; }`, 'p]'],
  ['TSN017', `${R}export function f(a: P[]): P { if (a.length === 0) throw new Error('empty'); const p = a[0]; return p; }`, 'p;'],
  ['TSN017', `${R}export function f(): P[] { const a: P[] = [{ x: 1, y: 2 }]; const p = a[0]; const b: P[] = []; b.push(p); return b; }`, 'p)'],
  // A parameter whose objects cannot be removed (TSN046), also through a borrow.
  ['TSN046', `${R}export function f(a: F[]): void { if (a.length === 0) return; const r = a[0]; r.ps.pop(); }`, 'r.ps.pop'],
  // An element being iterated (read-only), also through a borrow.
  ['TSN046', `${R}export function f(a: F[]): void { for (const r of a) { const q = r.ps; q.push({ x: 1, y: 1 }); } }`, 'q.push'],
  // An instance field: what runs while the borrow lives does not change it (TSN065).
  ['TSN065', `${R}class T { ps: P[] = []; put(): void { this.ps.push({ x: 1, y: 1 }); } f(): f64 { if (this.ps.length === 0) return 0; const p = this.ps[0]; this.put(); return p.x; } }\nexport function f(): f64 { return new T().f(); }`, 'this.ps[0]'],
  // A let that is reassigned.
  ['TSN017', `${R}export function f(a: P[]): f64 { let p = a[0]; p = a[1]; return p.x; }`, 'a[0]'],
];
for (const [codeOf, body, marker] of rejections) {
  test(`${codeOf}: «${body.replace(/\n/g, ' ').slice(R.length - 1, R.length + 110)}»`, () => {
    const d = emit(body).diagnostics.find((x) => x.code.startsWith('TSN'));
    assert.ok(d, `expected ${codeOf}: ${JSON.stringify(emit(body).diagnostics)}`);
    assert.equal(d.code, codeOf, d.message);
    const pos = body.indexOf(marker);
    const before = body.slice(0, pos).split('\n');
    assert.deepEqual([d.line, d.col], [before.length, before[before.length - 1].length + 1], d.message);
  });
}
