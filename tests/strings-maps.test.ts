// Strings × Map, Set and records: text keys and values, text fields, for … of over a string and
// encodeURI*, compared UTF-16 unit by unit with Node (tests/fixtures/strings_maps.ts).
import '../packages/xtrjs/types/runtime.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import * as S from './fixtures/strings_maps.ts';
import { rsStrLit } from '../packages/xtrjs/src/compiler/strings.ts';
import { emit, emitFile, rsF64, runRust } from './support.ts';

const filePath = fileURLToPath(new URL('./fixtures/strings_maps.ts', import.meta.url));
const hex = (s: string) => Array.from({ length: s.length }, (_, i) => s.charCodeAt(i).toString(16)).join('.');
const SHOW = `
fn tsn_hex(s: &[u16]) -> String { s.iter().map(|u| format!("{:x}", u)).collect::<Vec<_>>().join(".") }
trait TsnText { fn text(self) -> TsnStr; }
impl TsnText for TsnStr { fn text(self) -> TsnStr { self } }
impl TsnText for Result<TsnStr, TsnErr> {
    fn text(self) -> TsnStr {
        self.unwrap_or_else(|e| { let mut v: Vec<u16> = format!("{}: ", e.name()).encode_utf16().collect(); v.extend_from_slice(e.message().map(|m| &m[..]).unwrap_or(&[])); TsnStr::from_vec(v) })
    }
}
`;
type Case = { rs: string; js: string };

function compareCases(code: string, cases: Case[]): string[] {
  // Every line starts with '>': an empty string gives an empty line, which trim() would remove.
  const out = runRust(code + SHOW, cases.map((c) => `println!(">{}", tsn_hex(&(${c.rs}).text()));`).join('\n')).trim().split('\n').map((l) => l.slice(1));
  return cases.flatMap((c, i) => (out[i] === hex(c.js) ? [] : [`${c.rs.slice(0, 160)}: js=«${c.js}» rust=«${String.fromCharCode(...(out[i] ?? '').split('.').filter(Boolean).map((h) => parseInt(h, 16)))}»`]));
}

/** The JS result as text, or `Class: message` if it throws (the same as `text()` does with an Err). */
function js(f: () => string): string {
  try {
    return f();
  } catch (e) {
    return `${(e as Error).name}: ${(e as Error).message}`;
  }
}

const T = rsStrLit;
const vs = (xs: string[]) => `&vec![${xs.map((x) => T(x)).join(', ')}]`;
const vf = (xs: number[]) => `&vec![${xs.map(rsF64).join(', ')}]`;
const LISTS = [[], ['a'], ['a', 'A', 'a', '', 'é', 'é', '😀', '\uD800', '\uD800', '\uDC00', 'b', ''], ['b', 'b', 'c']];

test('Map and Set with text keys and values: the same as Node', () => {
  const { code, diagnostics } = emitFile(filePath);
  assert.deepEqual(diagnostics, []);
  const cases: Case[] = [];
  for (const xs of LISTS) {
    cases.push({ rs: `count(${vs(xs)})`, js: S.count(xs) });
    cases.push({ rs: `set(${vs(xs)})`, js: S.set(xs) });
    cases.push({ rs: `optionals(${vs(xs)})`, js: S.optionals(xs) });
  }
  const ks = [[], [1, -0, 0, NaN, 2, NaN], [3, 3]];
  for (const k of ks) for (const xs of LISTS) cases.push({ rs: `names(${vf(k)}, ${vs(xs)})`, js: S.names(k, xs) });
  for (const n of [0, 1, 3, 5, 12]) cases.push({ rs: `walkStrings(${n})`, js: S.walkStrings(n) });
  for (const n of [0, 1, 20, 300]) cases.push({ rs: `manyKeys(${n})`, js: S.manyKeys(n) });
  assert.deepEqual(compareCases(code, cases), []);
});

const rejections: [string, string, string][] = [
  ['TSN011', 'export function f(r: Record<string, f64>): f64 { return 0; }', 'Record'],
  ['TSN011', 'export function f(): f64 { const m = new Map<string[], f64>(); return 0; }', 'string[]'],
  ['TSN011', 'export function f(): f64 { const s = new Set<string | undefined>(); return 0; }', 'string |'],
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

test('records with text fields: the same as Node', () => {
  const { code, diagnostics } = emitFile(filePath);
  assert.deepEqual(diagnostics, []);
  const cases: Case[] = [];
  for (const xs of LISTS) cases.push({ rs: `people(${vs(xs)})`, js: S.people(xs) });
  assert.deepEqual(compareCases(code, cases), []);
});

const TEXTS = ['', 'a', 'a b!c', '😀', 'a😀b', '\uD800', '\uDC00\uD800', '😀\uD83D', 'x􏿿y', 'ñé'];

test('for … of over a string: the same as Node', () => {
  const { code, diagnostics } = emitFile(filePath);
  assert.deepEqual(diagnostics, []);
  assert.deepEqual(compareCases(code, TEXTS.map((s) => ({ rs: `points(${T(s)})`, js: S.points(s) }))), []);
});

const URIS = [
  '', 'abc', "AZaz09-_.!~*'()", ';/?:@&=+$,#', ' %<>"`{}|\\^[]', 'ñ é 😀 中', '\u0000\u007f\u0080߿ࠀ￿', '\uD800', 'a\uDC00', '😀\uD83D',
  '􏿿',
];
const ENCODED = [
  '', '%', '%4', '%41', '%4g', '%2F%3B%23%3f', '%C3%B1', '%c3%b1x', '%C3', '%C3%', '%C3%2', '%C3%41', '%E4%B8%AD', '%F0%9F%98%80', '%F0%9F%98', '%80',
  '%C0%80', '%C1%BF', '%E0%80%80', '%ED%A0%80', '%F4%90%80%80', '%F8%80%80%80%80', '%FF', 'a%20b+c', '%25', '%E2%82%AC%2B', '%%41',
];

// The URIError message is Hermes's (lib/VM/JSLib/GlobalObject.cpp), measured on the iOS simulator and on the
// Android emulator: «Malformed encodeURI input» for encodeURI and encodeURIComponent, «Malformed decodeURI input»
// for decodeURI and decodeURIComponent. Node (V8) says «URI malformed» for all four.
const hermesURI = (r: string, what: 'encode' | 'decode') => r.replace('URI malformed', `Malformed ${what}URI input`);

test('encodeURI, encodeURIComponent, decodeURI, decodeURIComponent: the same as Node; the URIError message, the one from Hermes', () => {
  const { code, diagnostics } = emitFile(filePath);
  assert.deepEqual(diagnostics, []);
  const cases: Case[] = [];
  for (const c of [false, true]) {
    for (const s of URIS) cases.push({ rs: `encode(${T(s)}, ${c})`, js: hermesURI(js(() => S.encode(s, c)), 'encode') });
    for (const s of ENCODED) cases.push({ rs: `decode(${T(s)}, ${c})`, js: hermesURI(js(() => S.decode(s, c)), 'decode') });
  }
  for (const s of URIS) cases.push({ rs: `writeback(${T(s)})`, js: hermesURI(S.writeback(s), 'encode') });
  // Every code point of a plane and the edges of each UTF-8 length, round trip.
  let everything = '';
  for (let c = 0; c < 0x800; c++) everything += String.fromCodePoint(c);
  for (const c of [0xfff, 0x1000, 0xd7ff, 0xe000, 0xfffd, 0x10000, 0x10ffff, 0x1f600]) everything += String.fromCodePoint(c);
  for (const c of [false, true]) {
    cases.push({ rs: `encode(${T(everything)}, ${c})`, js: S.encode(everything, c) });
    const e = S.encode(everything, c);
    cases.push({ rs: `decode(${T(e)}, ${c})`, js: S.decode(e, c) });
    cases.push({ rs: `decode(${T(e.toLowerCase())}, ${c})`, js: js(() => S.decode(e.toLowerCase(), c)) });
  }
  assert.deepEqual(compareCases(code, cases), []);
});
