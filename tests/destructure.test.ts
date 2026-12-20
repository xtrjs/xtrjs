// Destructuring: `const { a, b: c = d } = rec`, `const [x, , y = d] = arr`, in parameters and in for … of.
import '../packages/xtrjs/types/runtime.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import * as d from './fixtures/destructure.ts';
import { compareWithRust, emit, emitFile, rsF64, type Case } from './support.ts';

const filePath = fileURLToPath(new URL('./fixtures/destructure.ts', import.meta.url));
const u16 = (s: string) => `TsnStr::from_slice(&[${[...s].map((c) => c.charCodeAt(0)).join(', ')}])`;
const stop = (id: number, name: string, lat: number, lon: number, zone?: number) => ({
  js: { id, name, lat, lon, zone },
  rs: `Stop { id: ${id}, name: ${u16(name)}, lat: ${rsF64(lat)}, lon: ${rsF64(lon)}, zone: ${zone === undefined ? 'None' : `Some(${zone})`} }`,
});

test('destructuring: no diagnostics; each name is a copy of the field or the element', () => {
  const { code, diagnostics } = emitFile(filePath);
  assert.deepEqual(diagnostics, []);
  assert.match(code, /let lat: f64 = tsn_d\d+\.lat;\n\s+let lo: f64 = tsn_d\d+\.lon;/);
  assert.match(code, /let mut name: TsnStr = tsn_p0\.name\.clone\(\);/);
});

test('destructuring: the same in Node and in Rust', () => {
  const { code } = emitFile(filePath);
  const a = stop(3, 'Sé', 40.5, -7.25, 4);
  const b = stop(9, 'Rua', 1.5, 2, undefined);
  const cases: Case[] = [
    { rs: `sum(&${a.rs})`, js: d.sum(a.js), ty: 'f64' },
    { rs: `zone(&${a.rs})`, js: d.zone(a.js), ty: 'i32' },
    { rs: `zone(&${b.rs})`, js: d.zone(b.js), ty: 'i32' },
    { rs: `label(&${a.rs}).iter().map(|&c| c as f64).collect::<Vec<f64>>()`, js: Array.from(d.label(a.js), (c) => c.charCodeAt(0)), ty: 'arr' },
    { rs: `firstOnes(&vec![1.0, 2.0, ${rsF64(0.1)}])`, js: d.firstOnes([1, 2, 0.1]), ty: 'f64' },
    { rs: 'withDefault(&vec![5])', js: d.withDefault([5]), ty: 'i32' },
    { rs: 'withDefault(&vec![5, 1])', js: d.withDefault([5, 1]), ty: 'i32' },
    { rs: 'typedArrays(&[2.0, 3.0])', js: d.typedArrays(new Float64Array([2, 3])), ty: 'f64' },
    { rs: `walk(&vec![${a.rs}, ${b.rs}])`, js: d.walk([a.js, b.js]), ty: 'f64' },
    { rs: 'evens(&vec![vec![1.0, 2.0], vec![5.0, 0.5]])', js: d.evens([[1, 2], [5, 0.5]]), ty: 'f64' },
  ];
  assert.deepEqual(compareWithRust(code, cases), []);
});

const P = 'type P = { x: f64; xs: f64[]; q?: f64 };\n';
const rejections: [string, string, string][] = [
  ['TSN017', `${P}export function f(p: P): f64 { const { xs } = p; return xs[0]; }`, 'xs }'],
  ['TSN099', `${P}export function f(p: P): f64 { const { x, ...r } = p; return x; }`, '...r'],
  ['TSN099', `${P}export function f(a: f64[]): f64 { const [x, ...r] = a; return x; }`, '...r'],
  ['TSN099', `${P}export function f(p: P): f64 { const { x = 1 } = p; return x; }`, '1 }'],
  ['TSN099', `type Q = { p: P };\n${P}export function f(q: Q): f64 { const { p: { x } } = q; return x; }`, '{ x }'],
  ['TSN099', `${P}export function f(a: Float64Array): f64 { for (const [x] of a) return x; return 0; }`, '[x]'],
  ['TSN099', `${P}export function f({ x }: P = { x: 1, xs: [] }): f64 { return x; }`, '{ x }: P ='],
];
for (const [codeOf, body, marker] of rejections) {
  test(`${codeOf}: «${body.replace(/\n/g, ' ').slice(0, 110)}»`, () => {
    const all = emit(body).diagnostics;
    const x = all.find((y) => y.code.startsWith('TSN'));
    assert.ok(x, `expected ${codeOf}: ${JSON.stringify(all)}`);
    assert.equal(x.code, codeOf, x.message);
    const pos = body.indexOf(marker);
    const before = body.slice(0, pos).split('\n');
    assert.deepEqual([x.line, x.col], [before.length, before[before.length - 1].length + 1], x.message);
  });
}

test('TSN017 on an object pattern suggests the form that is the same object (a borrow), and that one compiles', () => {
  const m = emit(`${P}export function f(p: P): f64 { const { xs } = p; return xs[0]; }`).diagnostics.find((y) => y.code === 'TSN017')!.message;
  assert.match(m, /`const xs = p\.xs`/);
  const m2 = emit(`${P}export function f(ps: P[]): f64 { const [a] = ps; return a.x; }`).diagnostics.find((y) => y.code === 'TSN017')!.message;
  assert.match(m2, /`const a = ps\[0\]`/);
  const ok = emit(`${P}export function f(p: P, ps: P[]): f64 { if (ps.length === 0) return 0; const xs = p.xs; const a = ps[0]; xs.push(1); return xs[0] + a.x; }`);
  assert.deepEqual(ok.diagnostics, []);
  assert.match(ok.code, /let xs: &mut Vec<f64> = &mut /);
});
