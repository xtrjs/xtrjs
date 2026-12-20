// Records: plain object types declared with `type Name = { … }`, as Rust structs.
import '../packages/xtrjs/types/runtime.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as r from './fixtures/records.ts';
import { loadProgram } from '../packages/xtrjs/src/compiler/frontend.ts';
import { checkSubset } from '../packages/xtrjs/src/compiler/subset.ts';
import { emitRust } from '../packages/xtrjs/src/compiler/emit.ts';
import { compareWithRust, emit, emitFile, rsF64, type Case } from './support.ts';

const filePath = fileURLToPath(new URL('./fixtures/records.ts', import.meta.url));

test('a record is a #[repr(C)] Copy struct; parameters by value, mut locals', () => {
  const { code, diagnostics } = emitFile(filePath);
  assert.deepEqual(diagnostics, []);
  assert.match(code, /#\[repr\(C\)\]\s*#\[derive\(Clone, Copy, Debug, PartialEq\)\]\s*pub struct Vec2 \{ pub x: f64, pub y: f64 \}/);
  assert.match(code, /pub struct Hit \{ pub index: i32, pub t: f64, pub inside: bool \}/);
  assert.match(code, /pub fn add\(mut a: Vec2, mut b: Vec2\) -> Vec2/);
  assert.match(code, /let mut p: Vec2 = Vec2 \{ x: /);
});

test('records give the same in Node and in Rust', () => {
  const { code } = emitFile(filePath);
  const v = (a: number, b: number) => `Vec2 { x: ${rsF64(a)}, y: ${rsF64(b)} }`;
  const cases: Case[] = [];
  const hit = (rs: string, h: r.Hit) => {
    cases.push({ rs: `${rs}.index`, js: h.index, ty: 'i32' }, { rs: `${rs}.t`, js: h.t, ty: 'f64' }, { rs: `${rs}.inside`, js: h.inside, ty: 'bool' });
  };
  for (const [a, b] of [[0, 0], [-0, 3], [1e308, 1e308], [NaN, 1], [2.5, -7]]) {
    const s = r.add({ x: a, y: b }, { x: b, y: a });
    cases.push({ rs: `add(${v(a, b)}, ${v(b, a)}).x`, js: s.x, ty: 'f64' }, { rs: `add(${v(a, b)}, ${v(b, a)}).y`, js: s.y, ty: 'f64' });
    for (const n of [0, 1, 7]) hit(`walk(${v(a, b)}, ${n})`, r.walk({ x: a, y: b }, n));
    // halve is recursive: natively it checks the stack and returns a Result (recursion.ts).
    const h = r.halve({ x: a, y: b }, 40);
    cases.push({ rs: `halve(${v(a, b)}, 40).unwrap().x`, js: h.x, ty: 'f64' }, { rs: `halve(${v(a, b)}, 40).unwrap().y`, js: h.y, ty: 'f64' });
    cases.push({ rs: `make(${rsF64(a)}, ${rsF64(b)})`, js: r.make(a, b), ty: 'f64' });
  }
  const xs = [3, -1, 0.5, 0.25, 8, 0.2];
  const ys = [4, 1, 0.5, -0.25, 8, 0.1];
  for (const q of [{ x: 0, y: 0 }, { x: 0.3, y: 0.1 }, { x: 100, y: 100 }]) {
    hit(`closest(&[${xs.map(rsF64).join(', ')}], &[${ys.map(rsF64).join(', ')}], ${v(q.x, q.y)})`, r.closest(Float64Array.from(xs), Float64Array.from(ys), q));
  }
  hit(`closest(&[], &[], ${v(0, 0)})`, r.closest(new Float64Array(0), new Float64Array(0), { x: 0, y: 0 }));
  assert.deepEqual(compareWithRust(code, cases), []);
});

test('the object JS returns has its keys in declaration order (the same one the bridge creates)', () => {
  assert.deepEqual(Object.keys(r.walk({ x: 1, y: 2 }, 2)), ['index', 't', 'inside']);
  assert.deepEqual(Object.keys(r.add({ y: 1, x: 2 } as r.Vec2, { x: 0, y: 0 })), ['x', 'y']);
});

const PRE = 'type P = { x: f64; y: f64 };\n';
const rejections: [string, string, string][] = [
  ['TSN017', 'export function f(p: P): P { return p; }', 'p; }'],
  ['TSN017', 'export function f(p: P): f64 { const q: P = p; return q.x; }', 'p; r'],
  ['TSN017', 'export function f(c: boolean): f64 { const a: P = { x: 1, y: 2 }; const b: P = c ? a : { x: 0, y: 0 }; return b.x; }', 'a :'],
  ['TSN047', 'export function f(): P { return { y: 1, x: 2 }; }', 'y: 1'],
  ['TSN047', 'export function f(): P { return { get x() { return 1; }, y: 2 }; }', 'get x'],
  ['TSN012', 'export function f(): f64 { const q = { x: 1, y: 2 }; return q.x; }', '{ x: 1'],
  ['TSN013', 'type Q = { x: f64; y: f64 };\nexport function f(q: Q): f64 { return g(q); }\nfunction g(p: P): f64 { return p.x; }', 'q); }'],
  ['TSN013', 'export function f(a: P, b: P): boolean { return a === b; }', 'a === b'],
  ['TSN045', 'type O = { m(): f64 };\nexport function f(): f64 { return 0; }', 'm()'],
  ['TSN045', 'type N = { p: P; n: N };\nexport function f(): f64 { return 0; }', 'N = {'],
  ['TSN045', 'type N = { q: Q };\nexport function f(): f64 { return 0; }', 'Q }'],
  ['TSN045', 'type M = f64;\nexport function f(): f64 { return 0; }', 'f64;\ne'],
  ['TSN045', 'interface J { y: f64 }\ninterface I extends J { x: f64 }\nexport function f(): f64 { return 0; }', 'extends'],
  ['TSN045', 'interface I { x: f64 }\ninterface I { y: f64 }\nexport function f(): f64 { return 0; }', 'I { y'],
  // A generic interface is one record per argument list; its copy that contains itself, TSN045 on the
  // generic declaration (generics.ts moves the error to the original position).
  ['TSN045', 'interface I<T> { x: T; children: I<T>[] }\nexport function f(p: I<f64>): f64 { return p.x; }', 'I<T> {'],
  ['TSN045', 'type Vec = { x: f64 };\nexport function f(): f64 { return 0; }', 'Vec'],
];
for (const [codeOf, body, marker] of rejections) {
  const src = PRE + body;
  test(`${codeOf}: «${body.replace(/\n/g, ' ').slice(0, 70)}»`, () => {
    const d = emit(src).diagnostics.find((x) => x.code.startsWith('TSN'));
    assert.ok(d, `expected ${codeOf}: ${JSON.stringify(emit(src).diagnostics)}`);
    assert.equal(d.code, codeOf, d.message);
    const pos = src.indexOf(marker);
    const before = src.slice(0, pos).split('\n');
    assert.deepEqual([d.line, d.col], [before.length, before[before.length - 1].length + 1]);
  });
}

test('an inline object type gives TSN011 in the subset, with the suggestion to declare it', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tsn-'));
  const f = join(dir, 'a.ts');
  writeFileSync(f, 'type P = { x: f64 };\nexport function f(p: P, q: { x: f64 }): f64 { return p.x + q.x; }\n');
  const d = checkSubset(loadProgram([f]).program);
  assert.equal(d.length, 1);
  assert.equal(d[0].code, 'TSN011');
  assert.match(d[0].message, /declare the record at the top level/);
});

test('two files declaring a record with the same name: each gets its own (another name in Rust)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tsn-'));
  writeFileSync(join(dir, 'a.ts'), 'type P = { x: f64 };\nexport function fa(p: P): f64 { return p.x; }\n');
  writeFileSync(join(dir, 'b.ts'), 'type P = { x: f64 };\nexport function fb(p: P): f64 { return p.x; }\n');
  const out = emitRust(loadProgram([join(dir, 'a.ts'), join(dir, 'b.ts')]).program);
  assert.deepEqual(out.diagnostics, []);
  assert.match(out.code, /pub struct tsn_m0_P \{ pub x: f64 \}/);
  assert.match(out.code, /pub struct tsn_m1_P \{ pub x: f64 \}/);
});
