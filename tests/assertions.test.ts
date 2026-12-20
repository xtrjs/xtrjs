// `x!` with no value and destructuring past the end: never a panic (tests/fixtures/assertions.ts). Where JS gives a
// result without carrying on with undefined, the same one as Node; where JS would throw a TypeError on using undefined as an
// object, Hermes's one; where JS would carry on with undefined, XTR's TypeError with the expression and the line.
import '../packages/xtrjs/types/runtime.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import * as f from './fixtures/assertions.ts';
import { compareWithRust, emitFile, rsF64, rsVec, type Case } from './support.ts';
import { rsStrLit } from '../packages/xtrjs/src/compiler/strings.ts';

const filePath = fileURLToPath(new URL('./fixtures/assertions.ts', import.meta.url));
const source = readFileSync(filePath, 'utf8');
/** The line (1…) of `chunk` in the fixture. */
const line = (chunk: string): number => source.slice(0, source.indexOf(chunk)).split('\n').length;
const xtr = (what: string, chunk: string) => `TypeError: XTR: non-null assertion failed: ${what} is undefined (assertions.ts:${line(chunk)})`;
const fromHermes = (s: string) => s.replace(/Cannot read properties of undefined \(reading '(.*)'\)/, (_, k) => `Cannot read property '${k}' of undefined`);
const equal = (rs: string, js: string): Case => ({ rs: `(${rs} == ${rsStrLit(js)})`, js: true, ty: 'bool' });
const vf = (xs: number[]) => rsVec('f64', xs);

test('x! with no value: the fixture compiles without diagnostics', () => {
  assert.deepEqual(emitFile(filePath).diagnostics.map((d) => `${d.line} ${d.code} ${d.message}`), []);
});

test('x! with no value: the JS result, the Hermes TypeError or the XTR one, never a panic', () => {
  const { code } = emitFile(filePath);
  const cases: Case[] = [];
  for (const i of [0, 1, 2, -1, 1.5, NaN, Infinity]) {
    const inside = Number.isInteger(i) && i >= 0 && i < 2;
    const ri = rsF64(i);
    cases.push(equal(`element(&${vf([3, 4])}, ${ri})`, inside ? f.element([3, 4], i) : xtr('xs[i]!', 'xs[i]!;')));
    cases.push(equal(`typed(&${vf([3, 4])}, ${ri})`, inside ? f.typed(new Float64Array([3, 4]), i) : xtr('a[i]!', 'a[i]! + 1')));
    cases.push(equal(`letter(${rsStrLit('ab')}, ${ri})`, fromHermes(f.letter('ab', i))));
    cases.push(equal(`field(&vec![P { x: 1.0, y: 2.0 }, P { x: 3.0, y: 4.0 }], ${ri})`, fromHermes(f.field([{ x: 1, y: 2 }, { x: 3, y: 4 }], i))));
    cases.push(equal(`row(&vec![vec![1.0], vec![2.0, 3.0]], ${ri}, 1.0)`, fromHermes(f.row([[1], [2, 3]], i, 1))));
    if (Number.isInteger(i)) cases.push(equal(`atPosition(&${vf([3, 4])}, ${i})`, i === 0 || i === 1 || i === -1 ? f.atPosition([3, 4], i) : xtr('xs.at(i)!', 'xs.at(i)!')));
  }
  for (const n of [1, 2]) cases.push(equal(`map(${rsF64(n)})`, n === 1 ? f.map(n) : xtr('m.get(n)!', 'm.get(n)!')));
  for (const x of [0, 9]) cases.push(equal(`search(&${vf([3, 4])}, ${rsF64(x)})`, x === 0 ? f.search([3, 4], x) : xtr('xs.find((y) => y > x)!', 'xs.find((y) => y > x)!')));
  cases.push({ rs: `noCatch(&${vf([3, 4])}, 1.0).unwrap()`, js: f.noCatch([3, 4], 1), ty: 'f64' });
  cases.push({ rs: `match noCatch(&${vf([3, 4])}, 5.0) { Err(e) => e.is(TsnErrKind::TypeError), Ok(_) => false }`, js: true, ty: 'bool' });
  cases.push({ rs: `sum(&${vf([1, 2, 3])})`, js: f.sum(new Float64Array([1, 2, 3])), ty: 'f64' });
  // Destructuring past the end with a type that does not admit undefined: the XTR error; if it admits it, exact.
  const outside = (name: string) => `TypeError: XTR: destructuring past the end: ${name} is undefined (assertions.ts:${line('const [a, b] = xs;')})`;
  cases.push(equal(`destructure(&${vf([1, 2])})`, f.destructure([1, 2])));
  cases.push(equal(`destructure(&${vf([1])})`, outside('b')));
  cases.push(equal(`destructure(&${vf([])})`, outside('a')));
  for (const xs of [[1, 2], [1], []]) cases.push(equal(`destructureOptional(&vec![${xs.map((x) => `Some(${rsF64(x)})`).join(', ')}])`, f.destructureOptional(xs)));
  assert.deepEqual(compareWithRust(code, cases), []);
});

test('x! with a proven index: no new check', () => {
  const { code } = emitFile(filePath);
  const sum = code.slice(code.indexOf('pub fn sum('), code.indexOf('pub fn destructure('));
  assert.doesNotMatch(sum, /non-null|Result|TsnErr/);
});
