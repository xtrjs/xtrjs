// Initial arrays without holes and composite keys (tests/fixtures/initials.ts), compared with Node.
import '../packages/xtrjs/types/runtime.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import * as M from './fixtures/initials.ts';
import { compareWithRust, emit, emitFile, type Case } from './support.ts';

const filePath = fileURLToPath(new URL('./fixtures/initials.ts', import.meta.url));

test('new Array(n).fill(v), Array.from({ length }) and composite Map keys: as in Node', () => {
  const { code, diagnostics } = emitFile(filePath);
  assert.deepEqual(diagnostics, []);
  const cases: Case[] = [];
  for (const n of [0, 1, 4, 7]) for (const f of ['paddings', 'matrices', 'keys'] as const) cases.push({ rs: `${f}(${n})`, js: M[f](n), ty: 'arr' });
  assert.deepEqual(compareWithRust(code, cases), []);
});

const rejections: [string, string, string][] = [
  // The type comes from the value: an i32 does not take 0.5 (JS would store it).
  ['TSN014', 'export function f(n: i32): f64 { const g = new Array(3).fill(n); g[0] = 0.5; return 0; }', '0.5'],
  // The same object in every position.
  ['TSN017', 'type P = { x: f64 };\nexport function f(n: i32): f64 { const p: P = { x: 1 }; const g = new Array(n).fill(p); return 0; }', 'fill(p)'],
  // Holes.
  ['TSN052', 'export function f(n: i32): f64 { const g = new Array<f64>(n); return 0; }', 'new Array'],
];
for (const [codeOf, body, marker] of rejections) {
  test(`${codeOf}: «${body.replace(/\n/g, ' ').slice(0, 110)}»`, () => {
    const d = emit(body).diagnostics.find((x) => x.code.startsWith('TSN'));
    assert.ok(d, `expected ${codeOf}: ${JSON.stringify(emit(body).diagnostics)}`);
    assert.equal(d.code, codeOf, d.message);
    assert.ok(body.split('\n')[d.line - 1].slice(d.col - 1).startsWith(marker.replace('fill(p)', 'p')), `${d.line}:${d.col} ${d.message}`);
  });
}
