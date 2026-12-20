// Records derived from another: `type B = Pick<A, 'x' | 'y'>`, `Omit<A, 'z'>`, `Partial<A>`, `Readonly<A>`.
import '../packages/xtrjs/types/runtime.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import * as d from './fixtures/derivedOnes.ts';
import { compareWithRust, emit, emitFile, rsF64, type Case } from './support.ts';

const filePath = fileURLToPath(new URL('./fixtures/derivedOnes.ts', import.meta.url));

test('Pick, Omit, Partial and Readonly: records with the base fields, in their order', () => {
  const { code, diagnostics } = emitFile(filePath);
  assert.deepEqual(diagnostics, []);
  assert.match(code, /pub struct Pos \{ pub lat: f64, pub lon: f64 \}/);
  assert.match(code, /pub struct Unnamed \{ pub id: i32, pub lat: f64, pub lon: f64 \}/);
  assert.match(code, /pub struct Change \{ pub name: Option<TsnStr>, pub lat: Option<f64> \}/);
  assert.match(code, /pub struct All \{ pub id: Option<i32>, pub name: Option<TsnStr>, pub lat: Option<f64>, pub lon: Option<f64>, pub active: Option<bool> \}/);
});

test('derived records: the same in Node and in Rust', () => {
  const { code } = emitFile(filePath);
  const p = { id: 7, name: 'Alcañiz', lat: 40.28, lon: -7.5, active: undefined };
  const rsP = `Stop { id: 7, name: TsnStr::from_slice(&[${[...'Alcañiz'].map((c) => c.charCodeAt(0)).join(', ')}]), lat: ${rsF64(40.28)}, lon: ${rsF64(-7.5)}, active: None }`;
  const cases: Case[] = [
    { rs: `position(&${rsP}).lat`, js: d.position(p).lat, ty: 'f64' },
    { rs: `apply(&${rsP}, &Change { name: None, lat: Some(${rsF64(1.5)}) }).lat`, js: d.apply(p, { name: undefined, lat: 1.5 }).lat, ty: 'f64' },
    { rs: `apply(&${rsP}, &Change { name: None, lat: None }).lat`, js: d.apply(p, { name: undefined, lat: undefined }).lat, ty: 'f64' },
    { rs: `mix(Unnamed { id: 3, lat: 1.0, lon: 2.0 }, Fixed { lat: ${rsF64(0.5)}, lon: 9.0 })`, js: d.mix({ id: 3, lat: 1, lon: 2 }, { lat: 0.5, lon: 9 }), ty: 'f64' },
    { rs: 'count(&All { id: Some(1), name: None, lat: Some(2.0), lon: None, active: Some(false) })', js: d.count({ id: 1, name: undefined, lat: 2, lon: undefined, active: false }), ty: 'i32' },
  ];
  assert.deepEqual(compareWithRust(code, cases), []);
});

const rejections: [string, string, string][] = [
  ['TSN011', "type A = { x: f64; y: f64 };\nexport function f(p: Pick<A, 'x'>): f64 { return p.x; }", 'Pick<A'],
  ['TSN045', 'type A = { x: f64; y: f64 };\ntype B = Required<A>;\nexport function f(p: B): f64 { return p.x; }', 'Required<A>'],
  ['TSN045', "type A = { x: f64; y: f64 };\ntype K = 'x';\ntype B = Pick<A, K>;\nexport function f(p: B): f64 { return p.x; }", 'K>'],
  ['TSN013', "type A = { x: f64; y: f64 };\ntype B = Pick<A, 'x'>;\ntype C = Pick<A, 'x'>;\nfunction g(b: B): f64 { return b.x; }\nexport function f(c: C): f64 { return g(c); }", 'c);'],
];
for (const [codeOf, body, marker] of rejections) {
  test(`${codeOf}: «${body.replace(/\n/g, ' ').slice(0, 100)}»`, () => {
    const all = emit(body).diagnostics;
    const x = all.find((y) => y.code.startsWith('TSN'));
    assert.ok(x, `expected ${codeOf}: ${JSON.stringify(all)}`);
    assert.equal(x.code, codeOf, x.message);
    const pos = body.indexOf(marker);
    const before = body.slice(0, pos).split('\n');
    assert.deepEqual([x.line, x.col], [before.length, before[before.length - 1].length + 1], x.message);
  });
}
