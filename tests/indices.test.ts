// `a[i]` with an index that is not an element's (negative, ≥ length, non-integer, NaN, -0, ±Infinity): Node and the
// generated Rust give the same, without panics; what native code cannot reproduce is TSN135 at compile time, or (on
// write) a catchable RangeError. See packages/xtrjs/src/compiler/indices.ts.
import '../packages/xtrjs/types/runtime.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import * as f from './fixtures/indices.ts';
import { compareWithRust, emit, emitFile, rsF64, rsVec, type Case } from './support.ts';
import { rsStrLit } from '../packages/xtrjs/src/compiler/strings.ts';
import { inHermes, hermes, scriptOf } from './hermes.ts';

const filePath = fileURLToPath(new URL('./fixtures/indices.ts', import.meta.url));
const IDX = [0, 1, 2, 3, 4, -1, 2.5, NaN, -0, Infinity, -Infinity, 1e300, 2 ** 32];
const F = [1.5, 0, -2];
const I = [1, 0, -2];
const equalStr = (rs: string, js: string): Case => ({ rs: `(${rs} == ${rsStrLit(js)})`, js: true, ty: 'bool' });
// The TypeError messages are Hermes's (the app's engine), not V8's: they are translated (and, if Hermes is
// in the React Native cache, the last test checks this with real Hermes).
const fromHermes = (s: string, computed = false): string =>
  s
    .replace(/Cannot read properties of undefined \(reading '(.*)'\)/, (_, k) => (computed ? 'Cannot convert undefined value to object' : `Cannot read property '${k}' of undefined`))
    .replace(/Cannot set properties of undefined \(setting '(.*)'\)/, "Cannot set property '$1' of undefined");
const vf = (xs: number[]) => `&${rsVec('f64', xs)}`;
const list = (xs: number[]) => `&vec![${xs.map(rsF64).join(', ')}]`;
const strs = (xs: string[]) => `&vec![${xs.map((x) => rsStrLit(x)).join(', ')}]`;
const ps = (xs: f.P[]) => `vec![${xs.map((p) => `P { x: ${rsF64(p.x)}, y: ${rsF64(p.y)} }`).join(', ')}]`;

test('indices: the fixture compiles without diagnostics', () => {
  const r = emitFile(filePath);
  assert.deepEqual(r.diagnostics.map((d) => `${d.line}:${d.col} ${d.code} ${d.message}`), []);
});

test('indices: reading out of range gives the same as JavaScript (typed arrays, Array, strings, records)', () => {
  const { code } = emitFile(filePath);
  const cases: Case[] = [];
  const a = Float64Array.from(F);
  const b = Int32Array.from(I);
  for (const i of IDX) {
    const ri = rsF64(i);
    cases.push({ rs: `twice(${vf(F)}, ${ri})`, js: f.twice(a, i), ty: 'f64' });
    cases.push({ rs: `greaterThan(&${rsVec('i32', I)}, ${ri}, -5.0)`, js: f.greaterThan(b, i, -5), ty: 'bool' });
    cases.push({ rs: `equalTo(&${rsVec('i32', I)}, ${ri}, 0.0)`, js: f.equalTo(b, i, 0), ty: 'bool' });
    cases.push({ rs: `differentFrom(${vf(F)}, ${ri}, 0.0)`, js: f.differentFrom(a, i, 0), ty: 'bool' });
    cases.push({ rs: `same(${vf(F)}, ${ri}, 7.0)`, js: f.same(a, i, 7), ty: 'bool' });
    cases.push({ rs: `same(${vf(F)}, ${ri}, ${ri})`, js: f.same(a, i, i), ty: 'bool' });
    cases.push(equalStr(`ifPresent(&${rsVec('u8', [3, 0, 1])}, ${ri})`, f.ifPresent(Uint8Array.from([3, 0, 1]), i)));
    cases.push({ rs: `notFound(&${rsVec('f32', [0.5, 0, 1])}, ${ri})`, js: f.notFound(Float32Array.from([0.5, 0, 1]), i), ty: 'bool' });
    cases.push({ rs: `orZero(${vf(F)}, ${ri})`, js: f.orZero(a, i), ty: 'f64' });
    cases.push({ rs: `bits(&${rsVec('i32', I)}, ${ri})`, js: f.bits(b, i), ty: 'f64' });
    cases.push({ rs: `withMath(${vf(F)}, ${ri})`, js: f.withMath(a, i), ty: 'f64' });
    cases.push({ rs: `isNaNAt(${vf(F)}, ${ri})`, js: f.isNaNAt(a, i), ty: 'bool' });
    cases.push({ rs: `negated(&${rsVec('i16', I)}, ${ri})`, js: f.negated(Int16Array.from(I), i), ty: 'f64' });
    cases.push(equalStr(`text(${vf(F)}, ${ri})`, f.text(a, i)));
    const o = f.optional(a, i);
    cases.push({ rs: `(optional(${vf(F)}, ${ri}) == None)`, js: o === undefined, ty: 'bool' });
    if (o !== undefined) cases.push({ rs: `optional(${vf(F)}, ${ri}).unwrap()`, js: o, ty: 'f64' });
    cases.push(equalStr(`optionalText(${vf(F)}, ${ri})`, f.optionalText(a, i)));
    cases.push(equalStr(`copy(${vf(F)}, &${rsVec('i32', I)}, ${ri})`, f.copy(a, b, i)));
    cases.push({ rs: `local(${vf(F)}, ${ri}, 4.0)`, js: f.local(a, i, 4), ty: 'f64' });
    cases.push(equalStr(`localText(${strs(['a', '', 'b'])}, ${ri})`, f.localText(['a', '', 'b'], i)));
    cases.push(equalStr(`list(${list([3, 1])}, ${ri})`, f.list([3, 1], i)));
    cases.push(equalStr(`flags(&vec![true, false], ${ri})`, f.flags([true, false], i)));
    const l = f.letter('ab', i);
    cases.push({ rs: `(letter(${rsStrLit('ab')}, ${ri}) == None)`, js: l === undefined, ty: 'bool' });
    if (l !== undefined) cases.push({ rs: `(letter(${rsStrLit('ab')}, ${ri}) == Some(${rsStrLit(l)}))`, js: true, ty: 'bool' });
    cases.push(equalStr(`isA(${rsStrLit('ba')}, ${ri})`, f.isA('ba', i)));
    cases.push(equalStr(`lenOf(${rsStrLit("ab")}, ${ri})`, fromHermes(f.lenOf('ab', i))));
    const pts = [{ x: 1, y: 2 }, { x: 3, y: 4 }];
    cases.push(equalStr(`field(&${ps(pts)}, ${ri})`, fromHermes(f.field(pts.map((p) => ({ ...p })), i))));
    cases.push(equalStr(`putField(&mut ${ps(pts)}, ${ri})`, fromHermes(f.putField(pts.map((p) => ({ ...p })), i))));
    for (const j of [0, 1, 5, -1, 0.5]) {
      const m = [[1, 2], [3]];
      cases.push(equalStr(`row(&vec![vec![1.0, 2.0], vec![3.0]], ${ri}, ${rsF64(j)})`, fromHermes(f.row(m, i, j), true)));
    }
    cases.push({ rs: `inRange(${vf(F)}, ${ri})`, js: f.inRange(a, i), ty: 'f64' });
    cases.push({ rs: `compare(${vf(F)}, ${vf(F)}, ${ri}, 1.0)`, js: f.compare(a, a, i, 1), ty: 'bool' });
    cases.push(equalStr(`putIn(&mut vec![vec![1.0], vec![2.0]], ${ri}, 9.0)`, fromHermes(f.putIn([[1], [2]], i, 9))));
  }
  for (const n of [0, 2, 3, 5]) cases.push({ rs: `sumUpTo(${vf(F)}, ${rsF64(n)})`, js: f.sumUpTo(a, n), ty: 'f64' });
  for (const i of [0, 2, 3, -1, 2147483647]) cases.push({ rs: `i32InRange(&${rsVec('i32', I)}, ${i})`, js: f.i32InRange(b, i), ty: 'i32' });
  for (const xs of [[], [2], [1, 5, 3]]) {
    cases.push({ rs: `maximum(${vf(xs)})`, js: f.maximum(Float64Array.from(xs)), ty: 'f64' });
    cases.push({ rs: `reversed(${list(xs)})`, js: f.reversed(xs), ty: 'arr' });
    cases.push({ rs: `neighbors(${vf(xs)})`, js: f.neighbors(Float64Array.from(xs)), ty: 'f64' });
    cases.push({ rs: `parallels(${vf(xs)}, ${vf([1, 2, 3])})`, js: f.parallels(Float64Array.from(xs), Float64Array.from([1, 2, 3])), ty: 'f64' });
    cases.push(equalStr(`last(${strs(xs.map(String))})`, f.last(xs.map(String))));
    cases.push({ rs: `rows(&${ps(xs.map((x) => ({ x, y: x + 1 })))})`, js: f.rows(xs.map((x) => ({ x, y: x + 1 }))), ty: 'f64' });
  }
  for (const s of ['', 'a b', ' x  y ']) cases.push({ rs: `whileLoop(${rsStrLit(s)})`, js: f.whileLoop(s), ty: 'f64' });
  assert.deepEqual(compareWithRust(code, cases), []);
});

test('indices: writing out of range as in Hermes, or a catchable RangeError', () => {
  const { code } = emitFile(filePath);
  const cases: Case[] = [];
  // A typed array: inside, it writes; an integer index ≥ length writes nothing (Node and Hermes).
  for (const i of [0, 1, 2, 3, 7, -0, 4294967294]) cases.push(equalStr(`tsn_val(put(3, ${rsF64(i)}, 5.0))`, f.put(3, i, 5)));
  for (const i of [0, 2, 3, 9]) cases.push(equalStr(`tsn_val(putI32(3, ${i}, 100.0))`, f.putI32(3, i, 100)));
  // An Array: inside, it writes; at length, it appends.
  for (const i of [0, 2, 3, -0]) cases.push(equalStr(`tsn_val(putList(3, ${rsF64(i)}, 9.0))`, f.putList(3, i, 9)));
  // What in JavaScript would add a property (or leave holes): a RangeError natively, never a panic.
  const range = (rs: string): Case => ({ rs: `(match ${rs} { Err(e) => e.name() == "RangeError" && e.message_utf8().unwrap_or_default().starts_with("XTR: "), Ok(_) => false })`, js: true, ty: 'bool' });
  for (const i of [0, 2, 3, 9]) cases.push(equalStr(`tsn_val(shift(3, ${rsF64(i)}))`, f.shift(3, i)));
  for (const [n, m] of [[6, 2], [6, 5], [6, 6], [6, 9], [0, 3], [2, 0]]) cases.push(equalStr(`tsn_val(smooths(${n}, ${m}))`, f.smooths(n, m)));
  for (const i of [0, 2, 3]) cases.push(equalStr(`tsn_val(sumList(3, ${rsF64(i)}, 2.0))`, f.sumList(3, i, 2)));
  for (const [i, j] of [[0, 1], [1, 0], [5, 0], [-1, 2], [0.5, 3], [NaN, 0]]) {
    cases.push(equalStr(`putRow(&mut vec![vec![1.0, 2.0], vec![3.0]], ${rsF64(i)}, ${rsF64(j)})`, fromHermes(f.putRow([[1, 2], [3]], i, j))));
  }
  for (const i of [-1, 2.5, NaN, Infinity, -Infinity, 4294967295, 1e300]) cases.push(range(`put(3, ${rsF64(i)}, 5.0)`));
  cases.push(range('putI32(3, -1, 5.0)'));
  for (const i of [4, 5, -1, 0.5, NaN]) cases.push(range(`putList(3, ${rsF64(i)}, 9.0)`));
  for (const i of [4, -1, 0.5]) cases.push(range(`sumList(3, ${rsF64(i)}, 2.0)`));
  for (const i of [2.5, -1]) cases.push(range(`shift(3, ${rsF64(i)})`));
  assert.deepEqual(compareWithRust(code, cases), []);
});

test('indices: TSN135 where the JavaScript undefined has no exact substitute', () => {
  const cases: [string, RegExp][] = [
    ['export function f(a: Float64Array, i: number): number { return a[i]; }', /a\[i\] may be outside the array/],
    ['export function f(a: number[], i: number): number { const v = a[i]; return v; }', /"v" holds a\[i\]/],
    ['export function f(s: string, i: number): string { return s[i]; }', /s\[i\] may be outside the string/],
    ['type P = { x: number }; export function f(ps: P[], i: number): number { const r = ps[i]; return r.x; }', /ps\[i\]/],
    ['export function f(xs: number[], i: number): number[] { const r: number[] = []; r.push(xs[i]); return r; }', /xs\[i\] may be outside the array/],
  ];
  for (const [src, re] of cases) {
    const ds = emit(src).diagnostics.filter((d) => d.code === 'TSN135');
    assert.equal(ds.length, 1, `${src}: ${emit(src).diagnostics.map((d) => d.code + ' ' + d.message).join('; ')}`);
    assert.match(ds[0].message, re);
    assert.match(ds[0].message, /\?\? d/);
  }
});

test('indices: the translated TypeErrors are the Hermes ones', { skip: !hermes() && 'Hermes is not in the React Native cache' }, () => {
  const calls = [`putRow([[1]], 2, 0)`, `putRow([[1]], -1, 1.5)`, `lenOf('ab', 5)`, `field([{ x: 1, y: 2 }], 1.5)`, `putField([{ x: 1, y: 2 }], -1)`, `row([[1]], 3, 0)`, `row([[1]], NaN, 1)`, `putIn([[1]], 3, 9)`];
  const expected = [fromHermes(f.putRow([[1]], 2, 0)), fromHermes(f.putRow([[1]], -1, 1.5)), fromHermes(f.lenOf('ab', 5)), fromHermes(f.field([{ x: 1, y: 2 }], 1.5)), fromHermes(f.putField([{ x: 1, y: 2 }], -1)), fromHermes(f.row([[1]], 3, 0), true), fromHermes(f.row([[1]], NaN, 1), true), fromHermes(f.putIn([[1]], 3, 9))];
  const output = inHermes(`${scriptOf(filePath)}\n${calls.map((l) => `print(${l});`).join('\n')}\n`).trim().split('\n');
  assert.deepEqual(output, expected);
});
