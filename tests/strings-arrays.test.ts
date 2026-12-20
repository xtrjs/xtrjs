// Strings × Array : join, toString and sort() without a comparator on Array<T>, compared UTF-16 unit by unit
// with Node (tests/fixtures/strings_arrays.ts).
import '../packages/xtrjs/types/runtime.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import * as A from './fixtures/strings_arrays.ts';
import { rsStrLit } from '../packages/xtrjs/src/compiler/strings.ts';
import { emit, emitFile, rsF64, runRust } from './support.ts';

const filePath = fileURLToPath(new URL('./fixtures/strings_arrays.ts', import.meta.url));
const hex = (s: string) => Array.from({ length: s.length }, (_, i) => s.charCodeAt(i).toString(16)).join('.');
const SHOW = `
fn tsn_hex(s: &[u16]) -> String { s.iter().map(|u| format!("{:x}", u)).collect::<Vec<_>>().join(".") }
trait TsnText { fn text(self) -> TsnStr; }
impl TsnText for TsnStr { fn text(self) -> TsnStr { self } }
impl TsnText for Result<TsnStr, TsnErr> { fn text(self) -> TsnStr { self.unwrap_or_else(|e| panic!("{}", e.name())) } }
`;
type Case = { rs: string; js: string };

function compareCases(code: string, cases: Case[]): string[] {
  const out = runRust(code + SHOW, cases.map((c) => `println!("{}", tsn_hex(&(${c.rs}).text()));`).join('\n')).trim().split('\n');
  return cases.flatMap((c, i) => (out[i] === hex(c.js) ? [] : [`${c.rs.slice(0, 160)}: js=«${c.js}» rust=«${out[i]}»`]));
}

const vf = (xs: number[]) => `vec![${xs.map(rsF64).join(', ')}]`;
const vi = (xs: number[]) => `vec![${xs.map((x) => `${x}_i32`).join(', ')}]`;
const S = rsStrLit;

const NUMBERS = [[], [1], [10, 9, 1, 100, -1, -10, 0.5, -0, 0, NaN, Infinity, -Infinity, 1e21, 1e-7, 2, 20], [3, 3, 30, 0.3, 1e300, 5e-324]];
const INTEGERS = [[], [7], [10, 9, 1, 100, -1, -10, 0, 2147483647, -2147483648, 21, 3]];
const BOOLS = [[], [true], [true, false, true, false]];

test('join, toString and sort() without a comparator on Array<T>: the same as Node', () => {
  const { code, diagnostics } = emitFile(filePath);
  assert.deepEqual(diagnostics, []);
  const cases: Case[] = [];
  for (const xs of NUMBERS) {
    for (const sep of ['', ', ', '\uD800']) cases.push({ rs: `joinNumbers(&${vf(xs)}, ${S(sep)})`, js: A.joinNumbers(xs, sep) });
    cases.push({ rs: `sortNumbers(&${vf(xs)})`, js: A.sortNumbers(xs) });
  }
  for (const xs of INTEGERS) {
    cases.push({ rs: `joinIntegers(&${vi(xs)})`, js: A.joinIntegers(xs) });
    cases.push({ rs: `sortIntegers(&${vi(xs)})`, js: A.sortIntegers(xs) });
  }
  for (const bs of BOOLS) {
    cases.push({ rs: `joinBooleans(&vec![${bs.join(', ')}])`, js: A.joinBooleans(bs) });
    cases.push({ rs: `sortBools(&vec![${bs.join(', ')}])`, js: A.sortBools(bs) });
  }
  assert.deepEqual(compareCases(code, cases), []);
});

const vs = (xs: string[]) => `&vec![${xs.map((x) => S(x)).join(', ')}]`;
const LISTS = [[], ['a'], ['b', 'a', 'B', '', 'é', 'z', '😀', '\uD800', 'ab', 'A!'], ['x', 'X', 'x', 'b!']];
const TEXTS = ['', 'a', 'a,b,,c,', ',', 'one two  three', 'a😀b😀', '\uD800,\uDC00', 'ñ, ñ'];
const SEPARATORS = ['', ',', ' ', 'b', '😀', '\uD800', 'not there', 'a,b,,c,'];

test('Array<string> and split: the same as Node', () => {
  const { code, diagnostics } = emitFile(filePath);
  assert.deepEqual(diagnostics, []);
  const cases: Case[] = [];
  for (const xs of LISTS) {
    cases.push({ rs: `texts(${vs(xs)})`, js: A.texts(xs) });
    cases.push({ rs: `sortStrings(${vs(xs)})`, js: A.sortStrings(xs) });
    cases.push({ rs: `moreStrings(${vs(xs)})`, js: A.moreStrings(xs) });
  }
  for (const xs of NUMBERS) cases.push({ rs: `numbersInText(&${vf(xs)})`, js: A.numbersInText(xs) });
  for (const s of TEXTS) {
    cases.push({ rs: `words(${S(s)})`, js: A.words(s) });
    for (const sep of SEPARATORS) {
      cases.push({ rs: `chop(${S(s)}, ${S(sep)})`, js: A.chop(s, sep) });
      for (const n of [0, 1, 2, -1, NaN, 4294967297]) cases.push({ rs: `chopUntil(${S(s)}, ${S(sep)}, ${rsF64(n)})`, js: A.chopUntil(s, sep, n) });
    }
  }
  assert.deepEqual(compareCases(code, cases), []);
});

const rejections: [string, string, string][] = [
  ['TSN008', 'export function f(s: string): i32 { return s.split(/,/).length; }', '/,/'],
  ['TSN053', 'export function f(): f64[][] { const a: f64[][] = [[1]]; a.sort(); return a; }', 'a.sort'],
  ['TSN099', 'type R = { n: f64 };\nexport function f(rs: R[]): string { return rs.join(); }', 'rs.join'],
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
