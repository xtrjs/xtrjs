// undefined and null: T | undefined, T | null and T | null | undefined (Option<T> / TsnNu<T> in Rust) give the same as JS
// (tests/fixtures/optional.ts), and what would not be exact is rejected at compile time.
import '../packages/xtrjs/types/runtime.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import * as O from './fixtures/optional.ts';
import { cargoCheck, compareWithRust, emit, emitFile, type Case } from './support.ts';

const filePath = fileURLToPath(new URL('./fixtures/optional.ts', import.meta.url));

test('optionals: narrowing, ==/=== with null and undefined, ??, ??=, ?., !, truthiness, equality and returns, as in Node', () => {
  const { code, diagnostics } = emitFile(filePath);
  assert.deepEqual(diagnostics, []);
  const cases: Case[] = [];
  for (const k of [0, 1, 2, 5]) {
    cases.push({ rs: `narrow(${k})`, js: O.narrow(k), ty: 'f64' });
    cases.push({ rs: `loose(${k})`, js: O.loose(k), ty: 'f64' });
    cases.push({ rs: `objects(${k})`, js: O.objects(k), ty: 'f64' });
    cases.push({ rs: `paths(${k})`, js: O.paths(k), ty: 'f64' });
    cases.push({ rs: `optionalIndices(${k})`, js: O.optionalIndices(k), ty: 'f64' });
    cases.push({ rs: `notStarted(${k})`, js: O.notStarted(k), ty: 'f64' });
    cases.push({ rs: `elements(${k})`, js: O.elements(k), ty: 'arr' });
  }
  for (const k of [-3, 0, 1, 7, 12]) cases.push({ rs: `strings(${k})`, js: O.strings(k), ty: 'f64' });
  for (const x of [-5, 0, 3, 60, 150, NaN]) {
    cases.push({ rs: `coalesce(f64::from_bits(${new BigUint64Array(new Float64Array([x]).buffer)[0]}))`, js: O.coalesce(x), ty: 'f64' });
    cases.push({ rs: `returns(f64::from_bits(${new BigUint64Array(new Float64Array([x]).buffer)[0]}))`, js: O.returns(x), ty: 'f64' });
  }
  for (const [a, b] of [[0, 0], [0, 2], [2, 2], [-1, -1], [-1, 4], [1, 1], [200, -1], [NaN, NaN]]) {
    const f = (x: number) => `f64::from_bits(${new BigUint64Array(new Float64Array([x]).buffer)[0]})`;
    cases.push({ rs: `same(${f(a)}, ${f(b)})`, js: O.same(a, b), ty: 'i32' });
  }
  cases.push({ rs: 'nonNull(8.0)', js: O.nonNull(8), ty: 'f64' });
  assert.deepEqual(compareWithRust(code, cases), []);
});

test('optional and default-valued parameters, and optional record fields, as in Node', () => {
  const { code, diagnostics } = emitFile(filePath);
  assert.deepEqual(diagnostics, []);
  const cases: Case[] = [];
  for (const x of [-2, 0, 1.5]) cases.push({ rs: `parameters(${x.toFixed(1)}_f64)`, js: O.parameters(x), ty: 'f64' });
  for (const k of [0, 1, 2, 3, 4, 5]) cases.push({ rs: `fields(${k})`, js: O.fields(k), ty: 'f64' });
  for (const k of [-5, -1, 0, 1, 2, 3, 4, 9]) cases.push({ rs: `typedArrays(${k})`, js: O.typedArrays(k), ty: 'f64' });
  for (const k of [0, 1, 2, 3]) cases.push({ rs: `receivers(${k})`, js: O.receivers(k), ty: 'f64' });
  assert.deepEqual(compareWithRust(code, cases), []);
});

test('x! on an optional without a value is the XTR TypeError (in JS it would be undefined: the documented difference)', () => {
  const { code } = emitFile(filePath);
  assert.deepEqual(compareWithRust(code, [{ rs: 'match nonNull(-1.0) { Err(e) => e.is(TsnErrKind::TypeError), Ok(_) => false }', js: true, ty: 'bool' }]), []);
});

test('the Rust for optionals: Option<T> and TsnNu<T>', () => {
  const { code, diagnostics } = emit(
    'type P = { x: f64 };\nexport function f(a: f64 | undefined, b: P | null, c: i32 | null | undefined): f64 { return (a ?? 0) + (b?.x ?? 0) + (c === undefined ? 1 : 2); }\n',
  );
  assert.deepEqual(diagnostics, []);
  assert.match(code, /pub fn f\(mut a: Option<f64>, mut b: Option<P>, mut c: TsnNu<i32>\) -> f64/);
  const r = cargoCheck(code);
  assert.ok(r.ok, r.stderr);
});

const rejections: [string, string, string][] = [
  // undefined where the type does not allow it, or without a type.
  ['TSN013', 'export function f(): f64 { const x: f64 | null = undefined; return 0; }', 'undefined;'],
  ['TSN012', 'export function f(): f64 { const x = undefined; return 0; }', 'undefined;'],
  // Loose equality with something other than null/undefined.
  ['TSN003', 'export function f(x: f64): boolean { return x == 2; }', '=='],
  // Unions that are not T | undefined / T | null.
  ['TSN120', 'export function f(x: f64 | boolean): f64 { return 0; }', 'f64 | boolean'],
  ['TSN120', 'export function f(x: f64 | undefined | string): f64 { return 0; }', 'f64 | undefined | string'],
  // Changing an object through an optional.
  ['TSN099', 'export function f(x: f64[] | undefined): f64 { const a: f64[] | undefined = []; if (a !== undefined) a.push(1); return 0; }', 'a.push'],
  // A callback that assigns an outer optional (TypeScript would keep the narrowing).
  ['TSN054', 'export function f(a: f64[]): f64 { let x: f64 | undefined = 1; a.forEach((v) => { x = undefined; }); return 0; }', 'x = undefined'],
  // A record literal also writes the optional fields.
  ['TSN047', 'type P = { x: f64; y?: f64 };\nexport function f(): f64 { const p: P = { x: 1 }; return p.x; }', '{ x: 1 }'],
  // More arguments than declared, or fewer than the required ones.
  ['TSN013', 'function g(a: f64, b?: f64): f64 { return a; }\nexport function f(): f64 { return g(); }', 'g()'],
  // An untyped default parameter that is not a literal.
  ['TSN012', 'function g(a = Math.PI): f64 { return a; }\nexport function f(): f64 { return g(); }', 'a = Math.PI'],
  // Comparing optional objects with === (identity in JS).
  ['TSN013', 'type P = { x: f64 };\nexport function f(a: P | undefined, b: P | undefined): boolean { return a === b; }', 'a === b'],
];
for (const [codeOf, body, marker] of rejections) {
  test(`${codeOf}: «${body.replace(/\n/g, ' ').slice(0, 90)}»`, () => {
    const ds = emit(body).diagnostics;
    const d = ds.find((x) => x.code.startsWith('TSN'));
    assert.ok(d, `expected ${codeOf}: ${JSON.stringify(ds)}`);
    assert.equal(d.code, codeOf, d.message);
    const pos = body.indexOf(marker);
    const before = body.slice(0, pos).split('\n');
    assert.deepEqual([d.line, d.col], [before.length, before[before.length - 1].length + 1], d.message);
  });
}
