// Crossings between classes and strings (shared strings, Map/Set of text, interfaces as records) and the
// leftovers (flat/with/toSpliced, Map/Set in Promise.all): compared UTF-16 unit by unit with Node.
import '../packages/xtrjs/types/runtime.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import * as C from './fixtures/crossings_classes.ts';
import { rsStrLit } from '../packages/xtrjs/src/compiler/strings.ts';
import { emit, emitFile, runRust } from './support.ts';

const filePath = fileURLToPath(new URL('./fixtures/crossings_classes.ts', import.meta.url));
const hex = (s: string) => Array.from({ length: s.length }, (_, i) => s.charCodeAt(i).toString(16)).join('.');
const SHOW = `
fn tsn_hex(s: &[u16]) -> String { s.iter().map(|u| format!("{:x}", u)).collect::<Vec<_>>().join(".") }
trait TsnText { fn text(self) -> TsnStr; }
impl TsnText for TsnStr { fn text(self) -> TsnStr { self } }
impl TsnText for Result<TsnStr, TsnErr> { fn text(self) -> TsnStr { self.unwrap() } }
`;
type Case = { rs: string; js: string };

function compareCases(code: string, cases: Case[]): string[] {
  const out = runRust(code + SHOW, cases.map((c) => `println!(">{}", tsn_hex(&(${c.rs}).text()));`).join('\n')).trim().split('\n').map((l) => l.slice(1));
  return cases.flatMap((c, i) => (out[i] === hex(c.js) ? [] : [`${c.rs.slice(0, 160)}: js=«${c.js}» rust=«${String.fromCharCode(...(out[i] ?? '').split('.').filter(Boolean).map((h) => parseInt(h, 16)))}»`]));
}

const T = rsStrLit;
const vs = (xs: string[]) => `&vec![${xs.map((x) => T(x)).join(', ')}]`;
const LISTS = [[], ['a'], ['a', 'b', 'a', '', 'é', '😀', '\uD800', 'x', 'a'], ['x', 'x', 'zz']];

test('instances in Map<string, C> (also new Map(pairs), new Map(m), forEach), text fields, with/toSpliced/flat sharing instances, errors with text fields: like Node', () => {
  const { code, diagnostics } = emitFile(filePath);
  assert.deepEqual(diagnostics, []);
  const cases: Case[] = [];
  for (const xs of LISTS) {
    cases.push({ rs: `counts(${vs(xs)})`, js: C.counts(xs) });
    cases.push({ rs: `copies(${vs(xs)})`, js: C.copies(xs) });
    cases.push({ rs: `errors(${vs(xs)})`, js: C.errors(xs) });
  }
  for (const k of ['a', '', 'another', '😀']) cases.push({ rs: `sharedMaps(${T(k)})`, js: C.sharedMaps(k) });
  assert.deepEqual(compareCases(code, cases), []);
});

const rejections: [string, string, string][] = [
  // A Map of instances (Rc) cannot go to another thread: TSN063 on the argument, not a Rust compile error.
  ['TSN063', 'class A { x: f64 = 1; }\nasync function g(m: Map<string, A>): Promise<f64> { return 1; }\nexport async function f(): Promise<f64> { const m = new Map<string, A>(); const [a, b] = await Promise.all([g(m), g(m)]); return a + b; }', 'm), g'],
  ['TSN063', 'class A { x: f64 = 1; }\nasync function g(): Promise<Map<string, A>> { return new Map<string, A>(); }\nexport async function f(): Promise<f64> { const [a, b] = await Promise.all([g(), g()]); return a.size + b.size; }', 'g(), g'],
  // An interface (a record) does not hold instances: records have a single owner, instances are references.
  ['TSN045', 'class A { x: f64 = 1; }\ninterface R { name: string; a: A }\nexport function f(r: R): f64 { return 1; }', 'A }'],
  ['TSN045', 'class A { x: f64 = 1; }\ntype R = { m: Map<string, A> };\nexport function f(r: R): f64 { return 1; }', 'Map<string, A>'],
];
for (const [codeOf, body, marker] of rejections) {
  test(`${codeOf}: «${body.replace(/\n/g, ' ').slice(0, 90)}»`, () => {
    const d = emit(body).diagnostics.find((x) => x.code.startsWith('TSN'));
    assert.ok(d, `expected ${codeOf}: ${JSON.stringify(emit(body).diagnostics)}`);
    assert.equal(d.code, codeOf, d.message);
    const pos = body.indexOf(marker);
    const before = body.slice(0, pos).split('\n');
    assert.deepEqual([d.line, d.col], [before.length, before[before.length - 1].length + 1], d.message);
  });
}

test('TSN011: an instance as a Map key or a Set element (JavaScript compares by identity)', () => {
  for (const src of ['class A { x: f64 = 1; }\nexport function f(): i32 { const s = new Set<A>(); return s.size; }', 'class A { x: f64 = 1; }\nexport function f(): i32 { const m = new Map<A, f64>(); return m.size; }']) {
    assert.deepEqual(emit(src).diagnostics.map((d) => d.code), ['TSN011']);
  }
});
