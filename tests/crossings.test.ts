// Crossings between strings in Map, Set and records and the pending items (get_mut, new Map(pairs), flat/with/toSpliced,
// typed arrays inside other objects): compared UTF-16 unit by unit with Node (tests/fixtures/crossings.ts).
import '../packages/xtrjs/types/runtime.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import * as C from './fixtures/crossings.ts';
import { rsStrLit } from '../packages/xtrjs/src/compiler/strings.ts';
import { emit, emitFile, runRust } from './support.ts';

const filePath = fileURLToPath(new URL('./fixtures/crossings.ts', import.meta.url));
const hex = (s: string) => Array.from({ length: s.length }, (_, i) => s.charCodeAt(i).toString(16)).join('.');
const SHOW = `
fn tsn_hex(s: &[u16]) -> String { s.iter().map(|u| format!("{:x}", u)).collect::<Vec<_>>().join(".") }
trait TsnText { fn text(self) -> TsnStr; }
impl TsnText for TsnStr { fn text(self) -> TsnStr { self } }
impl TsnText for Result<TsnStr, TsnErr> { fn text(self) -> TsnStr { self.unwrap() } }
`;
type Case = { rs: string; js: string };

function compareCases(code: string, cases: Case[]): string[] {
  // Each line starts with '>': an empty string gives an empty line, which trim() would remove.
  const out = runRust(code + SHOW, cases.map((c) => `println!(">{}", tsn_hex(&(${c.rs}).text()));`).join('\n')).trim().split('\n').map((l) => l.slice(1));
  return cases.flatMap((c, i) => (out[i] === hex(c.js) ? [] : [`${c.rs.slice(0, 160)}: js=«${c.js}» rust=«${String.fromCharCode(...(out[i] ?? '').split('.').filter(Boolean).map((h) => parseInt(h, 16)))}»`]));
}

const T = rsStrLit;
const vs = (xs: string[]) => `&vec![${xs.map((x) => T(x)).join(', ')}]`;
const LISTS = [[], ['a'], ['ab', 'a', 'b', 'ab', '', 'é', '😀', '\uD800', 'ac', 'ab', ''], ['zz', 'zz', 'zz']];

test('m.get(k)!/?. with string keys, new Map(string pairs), flat/flatMap/with/toSpliced with strings and string records: like Node', () => {
  const { code, diagnostics } = emitFile(filePath);
  assert.deepEqual(diagnostics, []);
  const cases: Case[] = [];
  for (const xs of LISTS) {
    cases.push({ rs: `groupStrings(${vs(xs)})`, js: C.groupStrings(xs) });
    cases.push({ rs: `cards(${vs(xs)})`, js: C.cards(xs) });
    cases.push({ rs: `lists(${vs(xs)})`, js: C.lists(xs) });
  }
  for (const [a, b] of [['a', 'b'], ['', ''], ['x', 'x'], ['\uD800', '😀']]) cases.push({ rs: `stringMap(${T(a)}, ${T(b)})`, js: C.stringMap(a, b) });
  assert.deepEqual(compareCases(code, cases), []);
});

const rejections: [string, string, string][] = [
  // A typed array inside a record with string fields: TSN011 on the field, not a string error.
  ['TSN011', 'export function f(m: Map<string, Uint8Array>): i32 { return m.size; }', 'Uint8Array'],
  // with/toSpliced with records (even if their fields are strings) would put the same objects into another array.
  ['TSN017', 'type F = { name: string };\nexport function f(a: F[]): i32 { return a.with(0, { name: "x" }).length; }', 'a.with'],
  ['TSN017', 'type F = { name: string };\nexport function f(a: F[]): i32 { return a.toSpliced(0, 1).length; }', 'a.toSpliced'],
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
