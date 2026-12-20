// Spread: in record literals (`{ ...p, x: 1 }`), in calls to a rest parameter (`f(...a)`) and in arrays.
import '../packages/xtrjs/types/runtime.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import * as s from './fixtures/spread.ts';
import * as rs from './fixtures/rest.ts';
import { compareWithRust, emit, emitFile, rsF64, type Case } from './support.ts';
import { inHermes, hermes } from './hermes.ts';

const filePath = fileURLToPath(new URL('./fixtures/spread.ts', import.meta.url));
const fileRest = fileURLToPath(new URL('./fixtures/rest.ts', import.meta.url));
const u16 = (t: string) => `TsnStr::from_slice(&[${t.split('').map((c) => c.charCodeAt(0)).join(', ')}])`;
const codes = (t: string) => t.split('').map((c) => c.charCodeAt(0));
const strArr = (rs: string) => `${rs}.iter().map(|&c| c as f64).collect::<Vec<f64>>()`;

test('spread in records: no diagnostics', () => {
  const { diagnostics } = emitFile(filePath);
  assert.deepEqual(diagnostics, []);
});

test('spread in records: the same in Node and in Rust', () => {
  const { code } = emitFile(filePath);
  const p = (x: number, y: number, n: string) => ({ js: { x, y, n }, rs: `P { x: ${rsF64(x)}, y: ${rsF64(y)}, n: ${u16(n)} }` });
  const v = (x: number, y: number) => ({ js: { x, y }, rs: `V { x: ${rsF64(x)}, y: ${rsF64(y)} }` });
  const a = p(1.5, -0, 'sé');
  const cases: Case[] = [];
  const m = s.moves(a.js, 2);
  cases.push({ rs: `moves(&${a.rs}, 2.0).x`, js: m.x, ty: 'f64' }, { rs: `moves(&${a.rs}, 2.0).y`, js: m.y, ty: 'f64' });
  cases.push({ rs: strArr(`moves(&${a.rs}, 2.0).n`), js: codes(m.n), ty: 'arr' });
  for (const [x, y] of [[1, 2], [3, 4], [NaN, -0]]) {
    cases.push({ rs: `mix(${v(x, y).rs}, ${v(y, x).rs})`, js: s.mix(v(x, y).js, v(y, x).js), ty: 'f64' });
    cases.push({ rs: `order(${v(x, y).rs})`, js: s.order(v(x, y).js), ty: 'f64' });
  }
  const q = s.withId(a.js, 7);
  cases.push({ rs: `withId(&${a.rs}, 7).id`, js: q.id, ty: 'i32' }, { rs: `withId(&${a.rs}, 7).x`, js: q.x, ty: 'f64' });
  cases.push({ rs: `addTo(&R { id: 1, pts: vec![4.0, 5.0], note: Some(0.25) }, 3.0)`, js: s.addTo({ id: 1, pts: [4, 5], note: 0.25 }, 3), ty: 'f64' });
  cases.push({ rs: `addTo(&R { id: 1, pts: vec![4.0], note: None }, 3.0)`, js: s.addTo({ id: 1, pts: [4], note: undefined }, 3), ty: 'f64' });
  cases.push({ rs: `again(2.5)`, js: s.again(2.5), ty: 'f64' });
  cases.push({ rs: `part(Boxed { min: ${v(1, 2).rs}, max: ${v(3, 4).rs} })`, js: s.part({ min: { x: 1, y: 2 }, max: { x: 3, y: 4 } }), ty: 'f64' });
  cases.push({ rs: `constant(K { v: 1.5 })`, js: s.constant({ kind: 'k', v: 1.5 }), ty: 'f64' });
  cases.push({ rs: `width(F { a: 3, b: 0.5 })`, js: s.width({ a: 3, b: 0.5 }), ty: 'f64' });
  cases.push({ rs: 'variant(L::V0(L__v0 { v: 1.5 }))', js: s.variant({ kind: 'a', v: 1.5 }), ty: 'f64' });
  cases.push({ rs: 'variant(L::V1(L__v1 { w: 1.5 }))', js: s.variant({ kind: 'b', w: 1.5 }), ty: 'f64' });
  cases.push({ rs: strArr(`text(&${a.rs})`), js: codes(s.text(a.js)), ty: 'arr' });
  assert.deepEqual(compareWithRust(code, cases), []);
});

test('spread in records: from a record built in XTR (literals, variables, calls and parameters of module functions), no diagnostics', () => {
  const src = PRE + `function updated(x: f64): P { return { x, y: 2 }; }
function moves(p: P, d: f64): P { return { ...p, x: p.x + d }; }
function rec(p: P, n: f64): P { return n === 0 ? { ...p } : rec(moves(p, 1), n - 1); }
export function f(x: f64, c: boolean): f64 {
  let a: P = { x, y: 1 };
  if (c) a = updated(3);
  const b = a;
  const q: P = { ...moves(b, 1), y: 5 };
  const r: P = c ? { ...q } : { ...updated(x) };
  const twice = (p: P): P => ({ ...p, y: p.y * 2 });
  return moves(r, 2).x + twice(updated(1)).y + rec({ x: 0, y: 0 }, 3).x;
}`;
  assert.deepEqual(emit(src).diagnostics, []);
});

test('spread in records: an object coming from JS can have more keys and another order (hence TSN047)', () => {
  // What JS would do with the spread of a parameter: copy all own keys, in their order.
  const f = (p: { x: number; y: number }) => ({ ...p, x: 1 });
  assert.deepEqual(Object.entries(f({ y: 2, x: 0, z: 3 } as { x: number; y: number })), [['y', 2], ['x', 1], ['z', 3]]);
  // The same in Hermes 0.5 and 0.9; also with a union variant (`{ w, kind }`).
  for (const v of ['260318099.0.5', '260318099.0.9']) {
    if (!hermes(v)) continue;
    const js = 'function f(p) { return { ...p, x: 1 }; }\nfunction g(l) { return { ...l, w: 0 }; }\nprint(JSON.stringify(f({ y: 2, x: 0, z: 3 })), JSON.stringify(g({ w: 5, kind: "b" })));\n';
    assert.equal(inHermes(js, {}, v).trim(), '{"y":2,"x":1,"z":3} {"w":0,"kind":"b"}');
  }
});

test('spread in records: the JS object has its keys in declaration order (the bridge\'s order)', () => {
  assert.deepEqual(Object.keys(s.moves({ x: 1, y: 2, n: '' }, 1)), ['x', 'y', 'n']);
  assert.deepEqual(Object.keys(s.withId({ x: 1, y: 2, n: '' }, 1)), ['id', 'x', 'y', 'n']);
});

test('rest and spread in calls: no diagnostics', () => {
  assert.deepEqual(emitFile(fileRest).diagnostics, []);
});

test('rest, spread in calls, in Math and of strings: the same in Node and in Rust', () => {
  const { code } = emitFile(fileRest);
  const v = (xs: number[]) => `&vec![${xs.map(rsF64).join(', ')}]`;
  const cases: Case[] = [];
  for (const a of [[7, 8], [0.5], [-0, 2, NaN]]) {
    cases.push({ rs: `rest(${v(a)}, &[9.0, 1.5])`, js: rs.rest(a, new Float64Array([9, 1.5])), ty: 'f64' });
    cases.push({ rs: `maxima(${v(a)}, &[3, -4], &{ let mut s = TsnSet::new(); s.add(${rsF64(a[0])}); s })`, js: rs.maxima(a, new Int32Array([3, -4]), new Set([a[0]])), ty: 'f64' });
  }
  for (const a of [[0, -0], [-0, 0], [-0], [1, NaN, 2]]) cases.push({ rs: `signs(${v(a)})`, js: rs.signs(a), ty: 'f64' });
  cases.push({ rs: 'order()', js: rs.order(), ty: 'f64' });
  cases.push({ rs: 'exported(1.0, &vec![2.0, 3.0])', js: rs.exported(1, 2, 3), ty: 'f64' });
  cases.push({ rs: 'exported(1.0, &vec![])', js: rs.exported(1), ty: 'f64' });
  for (const t of ['abc', 'a😀b', '😀', '\ud83d!']) {
    cases.push({ rs: strArr(`texts(${u16(t)}).unwrap()`), js: codes(rs.texts(t)), ty: 'arr' });
    cases.push({ rs: `points(${u16(t)})`, js: rs.points(t), ty: 'f64' });
  }
  assert.deepEqual(compareWithRust(code, cases), []);
});

const PRE = 'type P = { x: f64; y: f64 };\ntype Q = { x: f64; y: f64; id: i32 };\ntype O = { x: f64; note?: f64 };\ntype A = { x: f64; xs: f64[] };\nclass C { x: f64 = 1; y: f64 = 2; }\n';
const rejections: [string, string, string][] = [
  // The new key goes last in JS: not the type's order.
  ['TSN047', 'export function f(p: P): Q { return { id: 1, ...p }; }', '{ id: 1'],
  // A source field the target type does not have: JS would copy it.
  ['TSN047', 'export function f(q: Q): P { const p: P = { ...q }; return p; }', '...q'],
  // An optional field that overrides another value: if the object comes from JS without the key, JS keeps the earlier one.
  ['TSN047', 'export function f(a: O, b: O): O { return { ...a, ...b }; }', '...b'],
  // An object inside the source: in JS it would be the same array in both records.
  ['TSN017', 'export function f(): A { const a: A = { x: 1, xs: [] }; return { ...a, x: 2 }; }', '...a, x'],
  // A class instance: JS copies its own fields, not its methods or accessors.
  ['TSN047', 'export function f(): P { const c = new C(); return { ...c }; }', '...c'],
  // A source that may be undefined.
  ['TSN047', 'export function f(p: P | undefined): P { return { ...p, x: 1, y: 2 }; }', '...p'],
  // Spread into fixed parameters: how many it fills depends on the array length.
  ['TSN099', 'function g(a: f64, b: f64): f64 { return a + b; }\nexport function f(xs: f64[]): f64 { return g(...xs); }', '...xs)'],
  ['TSN099', 'function g(a: f64, ...b: f64[]): f64 { return a; }\nexport function f(xs: f64[]): f64 { return g(...xs); }', '...xs)'],
  // A rest with object elements: spreading a variable would share them in JS.
  ['TSN017', 'function g(...b: P[]): f64 { return b.length; }\nexport function f(ps: P[]): f64 { return g(...ps); }', '...ps)'],
  ['TSN011', 'export function f(...b: Float64Array): f64 { return b.length; }', 'Float64Array)'],
  ['TSN118', 'function g(...b: f64[]): f64 { return b.length; }\nexport function f(): f64 { const h = g; return h(1); }', 'g; r'],
  ['TSN099', 'class D { m(...b: f64[]): f64 { return b.length; } }\nexport function f(): f64 { return new D().m(1); }', '...b'],
  ['TSN099', 'export function f(xs: f64[]): f64 { return Math.round(...xs); }', '...xs)'],
  // An object that may come from JS (with more keys or another order): the spread would copy them in JS, not natively.
  ['TSN047', 'export function f(p: P): P { return { ...p, x: 1 }; }', '...p'],
  ['TSN047', 'type L = { kind: "a"; v: f64 } | { kind: "b"; w: f64 };\nexport function f(l: L): L { return l.kind === "a" ? { ...l, v: 1 } : { kind: "b", w: 0 }; }', '...l'],
  ['TSN047', 'function g(p: P): P { return { ...p, x: 1 }; }\nexport function f(p: P): f64 { return g(p).y; }', '...p'],
  ['TSN047', 'export function f(ps: P[]): f64 { const q: P = { ...ps[0]!, x: 1 }; return q.y; }', '...ps'],
  ['TSN047', 'export function f(ps: P[]): f64 { let s = 0; for (const p of ps) { const q: P = { ...p }; s += q.y; } return s; }', '...p }'],
  ['TSN047', 'export function f(m: Map<string, P>): f64 { const q: P = { ...m.get("a")! }; return q.y; }', '...m.get'],
  ['TSN047', 'type W = { p: P };\nexport function f(w: W): f64 { const q: P = { ...w.p }; return q.y; }', '...w.p'],
  ['TSN047', 'function g(p: P): P { return { ...p }; }\nexport function f(): f64 { const h = g; return h({ x: 1, y: 2 }).y; }', '...p }'],
  ['TSN047', 'class D { #p: P = { x: 1, y: 2 }; set(x: f64): void { this.#p = { x, y: 2 }; } get(): P { return { ...this.#p }; } }\nexport function f(): f64 { return new D().get().y; }', '...this'],
  ['TSN047', 'export function f(t: string): f64 { const q: P = { ...(JSON.parse(t) as P) }; return q.y; }', '...(JSON'],
];
for (const [codeOf, body, marker] of rejections) {
  test(`${codeOf}: «${body.slice(0, 110)}»`, () => {
    const src = PRE + body;
    const all = emit(src).diagnostics;
    const x = all.find((y) => y.code.startsWith('TSN'));
    assert.ok(x, `expected ${codeOf}: ${JSON.stringify(all)}`);
    assert.equal(x.code, codeOf, x.message);
    const pos = src.indexOf(marker);
    const before = src.slice(0, pos).split('\n');
    assert.deepEqual([x.line, x.col], [before.length, before[before.length - 1].length + 1], x.message);
  });
}

// ---- the argument limit of a spread in a call ----
// Hermes puts each argument on its register stack (MaxNumRegisters = 128 × 1024) and throws RangeError if they do not
// fit: the limit drops with whatever is already on the stack, so natively it throws only where Hermes always fails
// (measured in a script with nothing else on the stack). The forms: [JS expression, n below the limit, its fixed args].
const SHAPES: [string, number][] = [
  ['f(...A)', 0],
  ['f3(1, 2, 3, ...A)', 3],
  ['f(1, ...A, 2)', 2],
  ['Math.max(...A)', 0],
  ['Math.min(1, ...A)', 1],
  ['Math.hypot(...A)', 0],
  ['[].push(...A)', 0],
  ['[].unshift(...A)', 0],
  ['Array.of(...A)', 0],
];
/** The maximum total of arguments (fixed and spread) Hermes accepts, per form: JS function or engine function. */
const MAXIMUM = (i: number) => (i <= 2 ? 130991 : i === 8 ? 130994 : 131003);
const fileLimit = fileURLToPath(new URL('./fixtures/spread_limit.ts', import.meta.url));

function inHermesN(version: string, expr: string, n: number): number {
  const src = `function f(...xs) { return xs.length; }\nfunction f3(a, b, c, ...xs) { return xs.length; }\nvar A = new Array(${n}).fill(1);\n${expr};\nprint("ok");\n`;
  try {
    return inHermes(src, {}, version).trim() === 'ok' ? 0 : 3;
  } catch (e) {
    const m = String(e);
    return m.includes('RangeError: Maximum call stack size exceeded (native stack depth)') ? 2 : m.includes('RangeError: Maximum call stack size exceeded') ? 1 : 3;
  }
}

test('spread in calls: the same RangeError as Hermes (0.5 and 0.9) just below and above its limit', { skip: !hermes('260318099.0.5') || !hermes('260318099.0.9') }, () => {
  const { code, diagnostics } = emitFile(fileLimit);
  assert.deepEqual(diagnostics, []);
  const cases: { shape: number; n: number }[] = [];
  SHAPES.forEach(([, fixedOnes], i) => {
    const max = MAXIMUM(i) - fixedOnes;
    for (const n of [max - 1, max, max + 1, max + 2]) cases.push({ shape: i, n });
    // A JS function: first its frame fails ("Maximum call stack size exceeded") and, higher up, the copy of the
    // arguments ("(native stack depth)").
    if (i <= 2) for (const n of [131004 - fixedOnes, 131005 - fixedOnes]) cases.push({ shape: i, n });
  });
  cases.push({ shape: 0, n: 200000 }, { shape: 3, n: 1000000 });
  const h5 = cases.map((c) => inHermesN('260318099.0.5', SHAPES[c.shape][0], c.n));
  const h9 = cases.map((c) => inHermesN('260318099.0.9', SHAPES[c.shape][0], c.n));
  assert.deepEqual(h5, h9);
  assert.deepEqual(compareWithRust(code, cases.map((c, i) => ({ rs: `limit(${c.shape}, ${c.n})`, js: h9[i], ty: 'f64' }))), []);
});
