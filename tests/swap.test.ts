// Swapping two variables with `[a, b] = [b, a]`: the only destructuring supported.
import '../packages/xtrjs/types/runtime.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import * as s from './fixtures/swap.ts';
import { compareWithRust, emit, emitFile, rsF64, type Case } from './support.ts';

const filePath = fileURLToPath(new URL('./fixtures/swap.ts', import.meta.url));

test('[a, b] = [b, a] is std::mem::swap (arrays without copying, scalars, records)', () => {
  const { code, diagnostics } = emitFile(filePath);
  assert.deepEqual(diagnostics, []);
  assert.match(code, /::std::mem::swap\(&mut prev, &mut cur\)/);
  assert.match(code, /::std::mem::swap\(&mut a, &mut b\)/);
  assert.match(code, /::std::mem::swap\(&mut x, &mut y\)/);
  assert.match(code, /::std::mem::swap\(&mut p, &mut q\)/);
});

test('the swap gives the same in Node and in Rust', () => {
  const { code } = emitFile(filePath);
  const cases: Case[] = [];
  for (const xs of [[1, 2, 3, 4, 5], [-0, NaN, 7], [2.5], []]) {
    for (const passes of [0, 1, 2, 5]) {
      const out = s.smooth(Float64Array.from(xs), passes);
      out.forEach((v, i) => cases.push({ rs: `smooth(&[${xs.map(rsF64).join(', ')}], ${passes})[${i}]`, js: v, ty: 'f64' }));
    }
  }
  for (const n of [0, 1, 2, 7, 50]) cases.push({ rs: `fib(${n}, 1.5, -0.25)`, js: s.fib(n, 1.5, -0.25), ty: 'f64' });
  assert.deepEqual(compareWithRust(code, cases), []);
});

const rejections: [string, string, string][] = [
  ['TSN099', 'export function f(): f64 { let a: f64 = 1; let b: f64 = 2; let c: f64 = 3; [a, b] = [c, a]; return a + b; }', '[a, b] ='],
  ['TSN099', 'export function f(): f64 { let a: f64 = 1; let b: f64 = 2; let c: f64 = 3; [a, b, c] = [b, c, a]; return a + b + c; }', '[a, b, c]'],
  ['TSN099', 'export function f(): f64 { let a: f64 = 1; [a, a] = [a, a]; return a; }', '[a, a] ='],
  ['TSN099', 'export function f(v: Float64Array): f64 { let a: f64 = 1; [v[0], a] = [a, v[0]]; return a; }', '[v[0]'],
  ['TSN099', 'type P = { x: f64 };\nexport function f(p: P): f64 { let x: f64 = 0; ({ x } = p); return x; }', '({ x }'],
  ['TSN099', 'type P = { x: f64 };\nexport function f(p: P): f64 { let x: f64 = 0; ({ x } = p); return x; }', '({ x } ='],
  ['TSN099', 'export function f(a: f64, b: f64): f64 { let c: f64 = 0; [c] = [a]; return c + b; }', '[c] ='],
  ['TSN015', 'export function f(v: Float64Array): f64 { let w: Float64Array = new Float64Array(1); [v, w] = [w, v]; return w[0]; }', 'v, w]'],
  ['TSN013', 'export function f(): f64 { let a: f64 = 1; let b: i32 = 2; [a, b] = [b, a]; return a; }', '[a, b] ='],
];
for (const [codeOf, body, marker] of rejections) {
  test(`${codeOf}: «${body.replace(/\n/g, ' ').slice(0, 90)}»`, () => {
    const all = emit(body).diagnostics;
    const d = all.find((x) => x.code.startsWith('TSN'));
    assert.ok(d, `expected ${codeOf}: ${JSON.stringify(all)}`);
    assert.equal(d.code, codeOf, d.message);
    const pos = body.indexOf(marker);
    const before = body.slice(0, pos).split('\n');
    assert.deepEqual([d.line, d.col], [before.length, before[before.length - 1].length + 1]);
  });
}

test('the message for unsupported destructuring explains the swap', () => {
  const d = emit('export function f(): f64 { let a: f64 = 1; let b: f64 = 2; let c: f64 = 3; [a, b] = [c, a]; return a + b; }').diagnostics[0];
  assert.match(d.message, /\[a, b\] = \[b, a\]/);
});
