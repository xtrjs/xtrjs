// Stray `;` (EmptyStatement): JavaScript accepts them anywhere; they do nothing.
import '../packages/xtrjs/types/runtime.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compareWithRust, emit, type Case } from './support.ts';

const src = `
interface C { x: f64; y: f64 };
type P = { a: f64 };;
export function sum(n: f64): f64 {
  ;
  let s = 0;;
  for (let i = 0; i < n; i++) s += i;;
  let k = 0;
  for (; k < n; k++);
  while (k > 100);
  if (n < 0) { ; }
  return s + k;
};
export function center(c: C): f64 { return (c.x + c.y) / 2; };
;
`;

test('stray ; are accepted and do nothing, as in JavaScript', () => {
  const { diagnostics } = emit(src);
  assert.deepEqual(diagnostics, []);
  const sum = (n: number) => {
    let s = 0;
    for (let i = 0; i < n; i++) s += i;
    let k = 0;
    for (; k < n; k++);
    return s + k;
  };
  const cases: Case[] = [];
  for (const n of [0, 1, 3, 4, 10]) cases.push({ rs: `sum(${n}.0)`, js: sum(n), ty: 'f64' });
  cases.push({ rs: 'center(C { x: 1.0, y: 4.0 })', js: 2.5, ty: 'f64' });
  compareWithRust(emit(src).code, cases);
});
