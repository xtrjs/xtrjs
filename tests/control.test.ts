// switch, do … while, for … of and labels, compared with Node.
import '../packages/xtrjs/types/runtime.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import * as c from './fixtures/control.ts';
import { compareWithRust, emit, emitFile, rsF64, type Case } from './support.ts';

const filePath = fileURLToPath(new URL('./fixtures/control.ts', import.meta.url));

test('switch, do … while, for … of and labels give the same as Node', () => {
  const { code, diagnostics } = emitFile(filePath);
  assert.deepEqual(diagnostics, []);
  const cases: Case[] = [];
  for (const x of [-5, -1, 0, 1, 2, 3, 4, 9, 10, 11, 2147483647]) {
    cases.push({ rs: `classify(${x})`, js: c.classify(x), ty: 'i32' });
    cases.push({ rs: `switchNoDefault(${x})`, js: c.switchNoDefault(x), ty: 'i32' });
    cases.push({ rs: `labeledBlock(${x})`, js: c.labeledBlock(x), ty: 'i32' });
  }
  for (const x of [0, -0, 0.5, -0.5, Infinity, -Infinity, NaN, 1]) {
    cases.push({ rs: `switchF64(${rsF64(x)})`, js: c.switchF64(x), ty: 'i32' });
  }
  for (const p of [true, false]) for (const q of [true, false]) cases.push({ rs: `switchBool(${p}, ${q})`, js: c.switchBool(p, q), ty: 'i32' });
  for (const n of [0, 1, 2, 3, 4, 5, 6, 7, 10, 25]) {
    cases.push({ rs: `switchInLoop(${n})`, js: c.switchInLoop(n), ty: 'i32' });
    cases.push({ rs: `doWhile(${n})`, js: c.doWhile(n), ty: 'i32' });
    cases.push({ rs: `ofCall(${n})`, js: c.ofCall(n), ty: 'f64' });
    cases.push({ rs: `labeledLoops(${n})`, js: c.labeledLoops(n), ty: 'i32' });
    cases.push({ rs: `breakFromSwitch(${n})`, js: c.breakFromSwitch(n), ty: 'i32' });
    cases.push({ rs: `whileTrue(${n})`, js: c.whileTrue(n), ty: 'i32' });
  }
  for (const v of [[], [1.5], [0.1, 0.2, 0.3], [-0], [1e308, 1e308, -Infinity]]) {
    cases.push({ rs: `sumOf(&[${v.map(rsF64).join(', ')}])`, js: c.sumOf(new Float64Array(v)), ty: 'f64' });
  }
  for (const v of [[], [7], [1, 2, 3, 4], [2147483647, 1, -1, 5]]) {
    cases.push({ rs: `ofSeesWrites(&mut vec![${v.map((x) => `${x}_i32`).join(', ')}][..])`, js: c.ofSeesWrites(new Int32Array(v)), ty: 'i32' });
  }
  for (const [v, t] of [[[1, 2, 3, 4], 7], [[1, -2, 3, 4], 5], [[5, 5], 10], [[1, 2], 99]] as const) {
    cases.push({ rs: `findPair(&[${v.join(', ')}_i32], ${t})`, js: c.findPair(new Int32Array(v), t), ty: 'i32' });
  }
  assert.deepEqual(compareWithRust(code, cases), []);
});

// [code, source, marker whose column is expected]
const rejections: [string, string, string][] = [
  ['TSN031', 'export function f(x: i32): i32 { switch (x) { case 1: const y: i32 = 2; return y; default: return 0; } }', 'const y'],
  ['TSN032', 'export function f(n: i32): f64 { let a: Float64Array = new Float64Array(n); let s: f64 = 0; for (const v of a) { s += v; a = new Float64Array(1); } return s; }', 'a = new Float64Array(1)'],
  ['TSN099', 'export function f(a: Int32Array): i32 { let v: i32 = 0; for (v of a) {} return v; }', 'v of'],
];

// An i32 against an f64 (or `1.5`) in a switch: `===` between numbers, in f64 (formerly TSN013 and TSN014).
test('switch on an i32 with f64 cases: the same in Node and in Rust', async () => {
  const { compileAndLoad } = await import('./typed-support.ts');
  const { code, js } = await compileAndLoad(`export function f(x: i32, y: f64): i32 { switch (x) { case y: return 1; case 1.5: return 2; default: return 0; } }`);
  const cases: Case[] = [];
  for (const [x, y] of [[1, 1], [1, 1.5], [0, -0], [2, NaN], [3, 3.0000001]]) cases.push({ rs: `f(${x}, ${rsF64(y)})`, js: js.f(x, y) as number, ty: 'i32' });
  assert.deepEqual(compareWithRust(code, cases), []);
});

for (const [codeOf, src, marker] of rejections) {
  test(`${codeOf}: «${src.slice(src.indexOf('{') + 2)}»`, () => {
    const d = emit(src).diagnostics[0];
    assert.ok(d, `expected ${codeOf}`);
    assert.equal(d.code, codeOf, d.message);
    assert.equal(d.col, src.indexOf(marker) + 1, d.message);
  });
}
