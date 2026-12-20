import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadProgram } from '../packages/xtrjs/src/compiler/frontend.ts';
import { checkSubset } from '../packages/xtrjs/src/compiler/subset.ts';

function check(source: string) {
  const dir = mkdtempSync(join(tmpdir(), 'tsn-'));
  const file = join(dir, 'prog.ts');
  writeFileSync(file, source);
  return checkSubset(loadProgram([file]).program);
}

const cases: [string, string, string][] = [
  ['TSN001', 'export function f(x: any): f64 { return 1; }', 'any'],
  ['TSN002', 'export function f(): f64 { return eval; }', 'eval'],
  ['TSN003', 'export function f(a: f64): boolean { return a == 1; }', '=='],
  ['TSN003', 'export function f(a: f64): boolean { return a != 1; }', '!='],
  ['TSN004', 'export function f(a: Float64Array): f64 { delete a[0]; return 1; }', 'delete'],
  ['TSN005', 'export function f(): f64 { return this; }', 'this'],
  ['TSN006', 'const A = class {};', 'class'],
  ['TSN007', 'export function f(): f64 { const g = function h(x: f64): f64 { return x; }; return g(1); }', 'h('],
  ['TSN033', 'export function f(c: new () => f64): f64 { return 1; }', 'new ()'],
  ['TSN118', 'export function f(): f64 { function id<T>(x: T): T { return x; } return 1; }', 'T>'],
  ['TSN008', 'export function f(): f64 { const s = /a/; return 1; }', '/a/'],
  ['TSN010', 'export function f(a: Float64Array): f64 { return a.map(async (x) => x).length; }', 'async'],
  ['TSN010', 'export function f(): Promise<f64> { return f(); }', 'Promise'],
  ['TSN011', 'export function f(x: bigint): f64 { return 1; }', 'bigint'],
  ['TSN011', 'export function f(x: Array<bigint>): f64 { return 1; }', 'Array<bigint>'],
  ['TSN011', 'export function f(): i32 { const a: Set<bigint> = new Set(); return 0; }', 'Set<bigint>'],
  ['TSN019', 'export function f(): f64 { var x: f64 = 1; return x; }', 'var'],
  ['TSN020', 'export function f(): f64 { const tsn_x: f64 = 1; return tsn_x; }', 'tsn_x'],
  ['TSN020', 'export function f(__i: f64): f64 { return __i; }', '__i'],
  ['TSN020', 'export function f64(x: f64): f64 { return x; }', 'f64'],
  ['TSN020', 'export function f(): f64 { const NaN: f64 = 1; return NaN; }', 'NaN'],
];

for (const [code, src, marker] of cases) {
  test(`${code}: ${marker} in «${src.slice(0, 40)}…»`, () => {
    const d = check(src).find((x) => x.code === code);
    assert.ok(d, `expected ${code}`);
    assert.equal(d.line, 1);
    assert.equal(d.col, src.indexOf(marker) + 1);
  });
}

test('Array<bigint> gives TSN011 with a message listing Array<T>, Map and Set', () => {
  const d = check('export function f(x: Array<bigint>): f64 { return 1; }').find((x) => x.code === 'TSN011');
  assert.ok(d);
  assert.match(d.message, /Float64Array.*Array<T>, Map<K, V>, Set<T>/);
});

test('a valid program with Float64Array and Int32Array gives no subset diagnostics', () => {
  const src = `export function f(values: Float64Array, idx: Int32Array): Float64Array {
  const out: Float64Array = new Float64Array(values.length);
  for (let i: i32 = 0; i < idx.length; i++) out[i] = values[idx[i]];
  return out;
}
`;
  assert.deepEqual(check(src), []);
});

test('local functions and functions as values (closures) give no subset diagnostics', () => {
  const src = `function apply(f: (x: f64) => f64, x: f64): f64 {
  return f(x);
}
export function f(a: f64): f64 {
  let n: f64 = 0;
  function sum(x: f64): void {
    n += x;
  }
  const twice = (x: f64): f64 => x * 2;
  sum(a);
  return apply(twice, n) + apply((x) => x + 1, a) + ((x: f64): f64 => x)(1);
}
`;
  assert.deepEqual(check(src), []);
});

test('an arrow or a function as a call argument (the callback of map, sort…) gives no subset diagnostics', () => {
  const src = `export function f(a: Float64Array): Float64Array {
  a.sort(function (x: f64, y: f64): f64 { return x - y; });
  return a.map((v) => v * 2);
}
`;
  assert.deepEqual(check(src), []);
});
