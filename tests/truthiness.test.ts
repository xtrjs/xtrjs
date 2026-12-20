// JavaScript truthiness with its exact result: a number is falsy with 0, -0 and NaN; a string, when empty; an
// optional, undefined or null (and otherwise, by the rules of its type). `a || b` and `a && b` return the operand, with
// short-circuit evaluation. Node and the generated Rust must give the same.
import '../packages/xtrjs/types/runtime.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import * as f from './fixtures/truthiness.ts';
import { compareWithRust, emitFile, rsF64, rsVec, type Case } from './support.ts';
import { rsStrLit } from '../packages/xtrjs/src/compiler/strings.ts';

const filePath = fileURLToPath(new URL('./fixtures/truthiness.ts', import.meta.url));
const NUMS = [0, -0, NaN, 1, -1, 0.5, Infinity, -Infinity];
const STRS = ['', 'a', '0', ' '];
const optF = (x: number | undefined) => (x === undefined ? 'None' : `Some(${rsF64(x)})`);
const optS = (x: string | null | undefined) => (x == null ? 'None' : `Some(${rsStrLit(x)})`);
const equalStr = (rs: string, js: string): Case => ({ rs: `(${rs} == ${rsStrLit(js)})`, js: true, ty: 'bool' });

test('truthiness: the fixture compiles without diagnostics', () => {
  const r = emitFile(filePath);
  assert.deepEqual(r.diagnostics.map((d) => `${d.line}:${d.col} ${d.code} ${d.message}`), []);
});

test('truthiness: the same in Node and in Rust (0, -0, NaN, "", undefined, null)', () => {
  const { code } = emitFile(filePath);
  const cases: Case[] = [];
  for (const a of NUMS) {
    cases.push({ rs: `ifNumber(${rsF64(a)})`, js: f.ifNumber(a), ty: 'f64' });
    for (const b of NUMS) {
      cases.push({ rs: `orNumber(${rsF64(a)}, ${rsF64(b)})`, js: f.orNumber(a, b), ty: 'f64' });
      cases.push({ rs: `andNumber(${rsF64(a)}, ${rsF64(b)})`, js: f.andNumber(a, b), ty: 'f64' });
    }
    for (const o of [undefined, ...NUMS]) {
      cases.push({ rs: `orOptional(${optF(o)}, ${rsF64(a)})`, js: f.orOptional(o, a), ty: 'f64' });
      const y = f.andOptional(o, a);
      cases.push({ rs: `(andOptional(${optF(o)}, ${rsF64(a)}) == None)`, js: y === undefined, ty: 'bool' });
      if (y !== undefined) cases.push({ rs: `andOptional(${optF(o)}, ${rsF64(a)}).unwrap()`, js: y, ty: 'f64' });
      for (const s of STRS) cases.push({ rs: `conditions(${rsF64(a)}, ${rsStrLit(s)}, ${optF(o)})`, js: f.conditions(a, s, o), ty: 'f64' });
    }
    cases.push({ rs: `shortFmt(${rsF64(a)}, &${rsVec('f64', [7, 9])})`, js: f.shortFmt(a, Float64Array.from([7, 9])), ty: 'f64' });
  }
  cases.push({ rs: 'ifOptional(None)', js: f.ifOptional(undefined), ty: 'f64' });
  for (const a of NUMS) cases.push({ rs: `ifOptional(Some(${rsF64(a)}))`, js: f.ifOptional(a), ty: 'f64' });
  for (const x of [0, 1, -1, 2147483647]) cases.push({ rs: `ifInteger(${x})`, js: f.ifInteger(x), ty: 'f64' });
  for (const s of STRS) {
    cases.push({ rs: `notString(${rsStrLit(s)})`, js: f.notString(s), ty: 'bool' });
    for (const t of STRS) {
      cases.push(equalStr(`orString(${rsStrLit(s)}, ${rsStrLit(t)})`, f.orString(s, t)));
      cases.push(equalStr(`andString(${rsStrLit(s)}, ${rsStrLit(t)})`, f.andString(s, t)));
    }
  }
  for (const s of [null, ...STRS]) {
    cases.push(equalStr(`orOptionalString(${optS(s)}, ${rsStrLit('d')})`, f.orOptionalString(s, 'd')));
  }
  for (const s of [undefined, ...STRS]) cases.push({ rs: `ifOptionalString(${optS(s)})`, js: f.ifOptionalString(s), ty: 'f64' });
  for (const s of [undefined, ...STRS, 'abc']) cases.push({ rs: `length(${optS(s)})`, js: f.length(s), ty: 'bool' });
  cases.push({ rs: 'present(None)', js: f.present(undefined), ty: 'f64' }, { rs: 'present(Some(&vec![]))', js: f.present([]), ty: 'f64' }, { rs: 'present(Some(&vec![0.0]))', js: f.present([0]), ty: 'f64' });
  cases.push({ rs: `whileLoop(&[3, 4, 0, 5])`, js: f.whileLoop(Int32Array.from([3, 4, 0, 5])), ty: 'f64' });
  for (const ws of [[], ['a'], ['a', 'b', 'a', 'c', 'a']]) {
    const v = `vec![${ws.map((w) => rsStrLit(w)).join(', ')}]`;
    cases.push({ rs: `count(&${v})`, js: f.count(ws), ty: 'f64' });
    cases.push({ rs: `countI32(&${v})`, js: f.countI32(ws), ty: 'f64' });
  }
  assert.deepEqual(compareWithRust(code, cases), []);
});
