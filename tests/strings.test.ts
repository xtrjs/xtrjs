// Strings: each function in tests/fixtures/strings.ts runs in Node and in Rust with the same inputs and the
// result is compared UTF-16 unit by unit (ASCII, accents, emoji, lone surrogates, the Unicode spaces).
import '../packages/xtrjs/types/runtime.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as f from './fixtures/strings.ts';
import { loadProgram } from '../packages/xtrjs/src/compiler/frontend.ts';
import { checkSubset } from '../packages/xtrjs/src/compiler/subset.ts';
import { emitRust } from '../packages/xtrjs/src/compiler/emit.ts';
import { rsStrLit } from '../packages/xtrjs/src/compiler/strings.ts';
import { cargoCheck, emit, emitFile, rsF64, runRust } from './support.ts';

const filePath = fileURLToPath(new URL('./fixtures/strings.ts', import.meta.url));

const hex = (s: string) => Array.from({ length: s.length }, (_, i) => s.charCodeAt(i).toString(16)).join('.');

/** The same as what `TsnShow` prints in Rust. */
function display(v: unknown): string {
  if (typeof v === 'string') return `s:${hex(v)}`;
  if (typeof v === 'number') return `n:${v}`;
  if (typeof v === 'boolean') return `b:${v}`;
  const h = v as f.Hit;
  return `h:${h.at},${h.found}`;
}
function js(fn: () => unknown): string {
  try {
    return display(fn());
  } catch (e) {
    if (!(e instanceof Error)) return `throw ${String(e)}`;
    return `throw ${e.name} ${hex(e.message)}`;
  }
}

const SHOW = `
fn tsn_hex(s: &[u16]) -> String { s.iter().map(|u| format!("{:x}", u)).collect::<Vec<_>>().join(".") }
trait TsnShow { fn show(self) -> String; }
impl TsnShow for TsnStr { fn show(self) -> String { format!("s:{}", tsn_hex(&self)) } }
impl TsnShow for i32 { fn show(self) -> String { format!("n:{}", self) } }
impl TsnShow for Hit { fn show(self) -> String { format!("h:{},{}", self.at, self.found) } }
impl<T: TsnShow> TsnShow for Result<T, TsnErr> {
    fn show(self) -> String {
        match self { Ok(v) => v.show(), Err(e) => format!("throw {} {}", e.name(), e.message().map(|m| tsn_hex(m)).unwrap_or_default()) }
    }
}
`;

type Case = { rs: string; js: string };

function compareCases(code: string, cases: Case[]): string[] {
  const out = runRust(code + SHOW, cases.map((c) => `println!("{}", (${c.rs}).show());`).join('\n')).trim().split('\n');
  return cases.flatMap((c, i) => (out[i] === c.js ? [] : [`${c.rs.slice(0, 160)}: js=«${c.js}» rust=«${out[i]}»`]));
}

const S = rsStrLit;
const TEXTS = [
  '', 'a', 'abc', 'Hello, world', 'ñandú', 'ÀÉÎõü', 'straße', 'ΣΑΣ σας', 'İı', 'ǅ', '😀x😀', '\uD800', 'a\uDC00b', '􏿿',
  ' \t\n ﻿ x y　 ', '᠎ x \u0085', 'ﬁ', 'é', '…', 'aaa', 'abcabc', '$&$$$`$\'$1$<x>',
];

test('strings compile without diagnostics and the crate compiles', () => {
  const { code, diagnostics } = emitFile(filePath);
  assert.deepEqual(diagnostics, []);
  const c = cargoCheck(code);
  assert.ok(c.ok, c.stderr);
});

test('strings: Node and Rust give the same UTF-16 units (ASCII, accents, emoji, lone surrogates, Unicode spaces)', () => {
  const { code, diagnostics } = emitFile(filePath);
  assert.deepEqual(diagnostics, []);
  const cases: Case[] = [];
  const add = (rs: string, fn: () => unknown) => cases.push({ rs, js: js(fn) });
  for (const s of TEXTS) {
    add(`echo(${S(s)})`, () => f.echo(s));
    add(`len(${S(s)})`, () => f.len(s));
    add(`spaces(${S(s)})`, () => f.spaces(s));
    add(`cases(${S(s)})`, () => f.cases(s));
    add(`parse(${S(s)})`, () => f.parse(s));
    add(`sw(${S(s)})`, () => f.sw(s));
    add(`aliasAppend(${S(s)})`, () => f.aliasAppend(s));
    add(`viaHelper(${S(s)})`, () => f.viaHelper(s));
    add(`uncaught(${S(s)})`, () => f.uncaught(s));
    for (const i of [-3, -1, 0, 1, 2, 5, 100]) {
      add(`units(${S(s)}, ${i})`, () => f.units(s, i));
      add(`cut(${S(s)}, ${i}, ${2 - i})`, () => f.cut(s, i, 2 - i));
      add(`pads(${S(s)}, ${i + 4}, ${S('ab😀')})`, () => f.pads(s, i + 4, 'ab😀'));
      add(`pads(${S(s)}, ${i + 4}, ${S('')})`, () => f.pads(s, i + 4, ''));
      add(`rep(${S(s)}, ${i})`, () => f.rep(s, i));
      add(`build(${i}, ${S(s)})`, () => f.build(i, s));
    }
    for (const p of ['', 'a', 'b', 'abc', '😀', '\uD800', '\uDC00', ' ']) {
      for (const k of [-1, 0, 1, 3, 99]) add(`search(${S(s)}, ${S(p)}, ${k})`, () => f.search(s, p, k));
      add(`replaces(${S(s)}, ${S(p)}, ${S('<$&|$`|$\'|$$|$1|$<n>>')})`, () => f.replaces(s, p, "<$&|$`|$'|$$|$1|$<n>>"));
      add(`compare(${S(s)}, ${S(p)})`, () => f.compare(s, p));
      add(`hit(${S(s)}, ${S(p)})`, () => f.hit(s, p));
      for (const x of [0, -0, 1.5, -2, 1e21, NaN]) add(`messages(${S(s + p)}, ${rsF64(x)})`, () => f.messages(s + p, x));
    }
    for (const [x, k, c] of [[0, 0, true], [-0, -1, false], [1.5, 7, true], [1e21, -2147483648, false], [5e-324, 2147483647, true], [NaN, 3, false], [-Infinity, 0, true]] as [number, number, boolean][]) {
      add(`concat3(${S(s)}, ${S('|')}, ${rsF64(x)}, ${k}, ${c})`, () => f.concat3(s, '|', x, k, c));
      add(`numFirst(${rsF64(x)}, ${k}, ${S(s)})`, () => f.numFirst(x, k, s));
      add(`template(${S(s)}, ${rsF64(x)}, ${k}, ${c})`, () => f.template(s, x, k, c));
    }
  }
  // Code unit by code unit (not UTF-8 nor code points): U+FF61 < U+1F600 in code points, but not in UTF-16.
  for (const [a, b] of [['｡', '😀'], ['😀', '｡'], ['', '\ud800'], ['a', 'ab'], ['B', 'a']]) add(`compare(${S(a)}, ${S(b)})`, () => f.compare(a, b));
  for (const [a, b, c] of [[65, 66, 67], [-1, 65536 + 66, 0x1f600], [0xd800, 0.5, 0xdc00]]) add(`chars(${a}, ${rsF64(b)}, ${c})`, () => f.chars(a, b, c));
  for (const x of [0, 65, 0x10ffff, 0x110000, -1, 1.5, NaN, Infinity, 0x1f600]) add(`codePoint(${rsF64(x)})`, () => f.codePoint(x));
  for (const [x, k, c] of [[0, 0, true], [-0, -5, false], [123.456, 2147483647, true], [1e-7, -2147483648, false], [NaN, 1, true], [Infinity, 2, false]] as [number, number, boolean][]) {
    add(`toStrings(${rsF64(x)}, ${k}, ${c})`, () => f.toStrings(x, k, c));
  }
  for (const k of [0, 1, -1, 255, -255, 2147483647, -2147483648]) for (const r of [2, 8, 10, 16, 36, 1, 37, 0]) add(`radix(${k}, ${r})`, () => f.radix(k, r));
  for (const x of [0, -0, 0.5, 1.5, 2.5, -2.5, 1.005, 1.45, 123.456, -1e-7, 1e21, 1e-10, 9.995, 99.5, NaN, Infinity, 5e-324, 1.7976931348623157e308]) {
    for (const d of [-1, 0, 1, 2, 5, 20, 99, 100, 101]) add(`digits(${rsF64(x)}, ${d})`, () => f.digits(x, d));
  }
  add(`joinNums(&[${[1.5, -0, NaN, 1e21, 0.1].map(rsF64).join(', ')}], &[1, -2, 3])`, () => f.joinNums(new Float64Array([1.5, -0, NaN, 1e21, 0.1]), new Int32Array([1, -2, 3])));
  add('joinNums(&[], &[])', () => f.joinNums(new Float64Array(0), new Int32Array(0)));
  add('reduceStr(&[3, -1, 2147483647])', () => f.reduceStr(new Int32Array([3, -1, 2147483647])));
  for (const s of ['', 'abc', 'Hola']) add(`normalized(${S(s)})`, () => f.normalized(s));
  for (const fm of ['NFC', 'nfc', '', 'NFKD']) add(`badForm(${S('abc')}, ${S(fm)})`, () => f.badForm('abc', fm));
  const diffs = compareCases(code, cases);
  assert.deepEqual(diffs.slice(0, 20), [], `${diffs.length} of ${cases.length} cases differ`);
});

test('parseFloat, Number(s) and parseInt: the same as Node (exact bits), also with Unicode spaces, 0x/0o/0b and long numbers', () => {
  const { code } = emit('export function f(x: f64): f64 { return x; }');
  const ss = ['', ' ', '0', '-0', '+0', '1', '-1', '1.5', '.5', '-.5', '5.', '1e5', '1E-5', '1e', '1e+', '1.e3', 'e5', '.', '-', '+', 'Infinity', '-Infinity', '+Infinity',
    'infinity', 'Infinityx', 'NaN', '0x10', '0X1f', '-0x10', '+0x10', '0x', '0o17', '0b101', '0b2', '0o8', '0xg', ' 12 ', '\t\n\v\f\r 12 ﻿  　     ',
    '᠎1', '\u00851', '12abc', 'abc', '1_000', '1,5', '00012', '0.0000001', '123456789012345678901234567890', '9007199254740993', '9007199254740995', '0x20000000000001',
    '0x1fffffffffffff8', '1e400', '-1e400', '1e-400', '2.2250738585072011e-308', '4.9406564584124654e-324', '2.4703282292062327e-324', '2.4703282292062328e-324', '١٢', '12\ud800',
    '3.14159265358979323846264338327950288', '1' + '0'.repeat(400), '0.' + '0'.repeat(330) + '1', '0x' + 'f'.repeat(300), 'z', 'Z9', '7fffffff', '-7fffffff', '0X', '0x0x1', '  -0x1A', '  +12px'];
  let seed = 7;
  const rnd = () => ((seed = (Math.imul(seed, 1103515245) + 12345) | 0) >>> 0) / 2 ** 32;
  for (let i = 0; i < 500; i++) {
    const x = (rnd() - 0.5) * 10 ** Math.floor(rnd() * 40 - 20);
    ss.push(String(x), x.toExponential(3), x.toFixed(4));
  }
  // Above 2^53, in radixes that are not a power of 2 native gives what Hermes gives (next test), not V8:
  // they are compared with Node only below it.
  const radices = [2, 8, 16, 1, 37, -1];
  const hermes = [0, 10, 7, 36];
  const bits = (x: number) => (Number.isNaN(x) ? 'nan' : new DataView(new Float64Array([x]).buffer).getBigUint64(0, true).toString(16));
  const expected: string[] = [];
  for (const s of ss) {
    expected.push(bits(parseFloat(s)), bits(Number(s)));
    for (const r of radices) expected.push(bits(parseInt(s, r)));
    for (const r of hermes) if (!(Math.abs(parseInt(s, r)) >= 2 ** 53)) expected.push(bits(parseInt(s, r)));
  }
  const enc = (s: string) => `&[${Array.from({ length: s.length }, (_, i) => `${s.charCodeAt(i)}_u16`).join(',')}][..]`;
  const main = `let ss: Vec<&[u16]> = vec![${ss.map(enc).join(',')}];
let b = |x: f64| if x.is_nan() { "nan".to_string() } else { format!("{:x}", x.to_bits()) };
for s in ss { println!("{}", b(tsn_parse_float(s))); println!("{}", b(tsn_to_number(s)));
  for r in [${radices.join(',')}] { println!("{}", b(tsn_parse_int(s, r))); }
  for r in [${hermes.join(',')}] { let v = tsn_parse_int(s, r); if !(v.abs() >= 9007199254740992.0) { println!("{}", b(v)); } } }`;
  const out = runRust(code, main).trim().split('\n');
  const diffs = expected.flatMap((v, i) => (out[i] === v ? [] : [`#${i}: js=${v} rust=${out[i]}`]));
  assert.deepEqual(diffs.slice(0, 20), [], `${diffs.length} of ${expected.length}`);
});

test('parseInt above 2^53 in radixes other than 2, 4, 8, 16 and 32: the same as Hermes (accumulates in doubles digit by digit)', () => {
  // Hermes (lib/VM/JSLib/GlobalObject.cpp → parseIntWithRadix): result = result * radix + d for each digit; the
  // spec allows approximating except in radix 10, which Hermes rounds the same way until its commit d4914febb4 (later than
  // the one in React Native 0.88/0.89). The first six are values measured in Hermes (iOS simulator).
  const { code } = emit('export function f(x: f64): f64 { return x; }');
  const hermes = (s: string, radix: number) => {
    let r = 0;
    for (const c of s.toLowerCase()) r = r * radix + parseInt(c, 36);
    return r;
  };
  const cases: [string, number][] = [['tqy1dr17u6avrxq5g', 36], ['cbzjpu1nd5dwhym', 36], ['c021gfk59l8iac0cg', 23], ['b237f45h0g9b1', 23], ['94772577199834674', 10], ['675368722232283957', 10]];
  const measured = [2.3675812187540032e26, 7.57361441981792e22, 7.3615380461633864e22, 243104565004200580, 94772577199834690, 675368722232284000];
  cases.forEach(([s, r], i) => assert.equal(hermes(s, r), measured[i]));
  let seed = 99;
  const rnd = () => ((seed = (Math.imul(seed, 1103515245) + 12345) | 0) >>> 0) / 2 ** 32;
  const dig = '0123456789abcdefghijklmnopqrstuvwxyz';
  for (const r of [36, 23, 10, 7, 3, 12, 35]) {
    for (let i = 0; i < 400; i++) {
      let s = '';
      const len = 10 + Math.floor(rnd() * 40);
      for (let j = 0; j < len; j++) s += dig[Math.floor(rnd() * r)];
      cases.push([s, r]);
    }
  }
  const bits = (x: number) => new DataView(new Float64Array([x]).buffer).getBigUint64(0, true).toString(16);
  const expected = cases.map(([s, r]) => bits(hermes(s, r)));
  const enc = (s: string) => `&[${Array.from({ length: s.length }, (_, i) => `${s.charCodeAt(i)}_u16`).join(',')}][..]`;
  const main = `let cs: Vec<(&[u16], i32)> = vec![${cases.map(([s, r]) => `(${enc(s)}, ${r})`).join(',')}];
for (s, r) in cs { println!("{:x}", tsn_parse_int(s, r).to_bits()); }`;
  const out = runRust(code, main).trim().split('\n');
  const diffs = expected.flatMap((v, i) => (out[i] === v ? [] : [`${cases[i][0]} (${cases[i][1]}): hermes=${v} rust=${out[i]}`]));
  assert.deepEqual(diffs.slice(0, 20), [], `${diffs.length} of ${expected.length}`);
});

test('Number::toString, toFixed, toExponential and toPrecision: the same as Node on 4000 doubles (random, integers, powers of 10, ties)', () => {
  const { code } = emit('export function f(x: f64): f64 { return x; }');
  const xs: number[] = [0, -0, NaN, Infinity, -Infinity, 1, -1, 0.1, 0.5, 1.5, 2.5, 1e21, 1e-7, 1e-6, 123456789012345680000, 5e-324, 1.7976931348623157e308, 1.005, 1.25, 1.45,
    0.125, 9.995, 99.95, 999.5, 0.0005, 2 ** 53, 2 ** 60, -1.5e-10, -2117609472479671.2, 1693567617330700.2];
  let seed = 12345;
  const rnd = () => ((seed = (Math.imul(seed, 1103515245) + 12345) | 0) >>> 0) / 2 ** 32;
  for (let i = 0; i < 1000; i++) {
    const b = new DataView(new ArrayBuffer(8));
    b.setUint32(0, (rnd() * 2 ** 32) >>> 0);
    b.setUint32(4, (rnd() * 2 ** 32) >>> 0);
    const x = b.getFloat64(0);
    if (!Number.isNaN(x)) xs.push(x);
    xs.push(Math.round(rnd() * 1e6) / 1000, (rnd() - 0.5) * 10 ** Math.floor(rnd() * 40 - 20), Math.floor(rnd() * 2000) / 8);
  }
  const expected: string[] = [];
  for (const x of xs) {
    expected.push(String(x));
    for (const d of [0, 2, 5, 20]) expected.push(x.toFixed(d));
    for (const d of [0, 3, 16]) expected.push(x.toExponential(d));
    expected.push(x.toExponential());
    for (const d of [1, 4, 17, 21]) expected.push(x.toPrecision(d));
  }
  const bits = (x: number) => '0x' + new DataView(new Float64Array([x]).buffer).getBigUint64(0, true).toString(16);
  const main = `let xs: Vec<u64> = vec![${xs.map(bits).join(',')}];
for b in xs { let x = f64::from_bits(b);
  println!("{}", tsn_f64_str(x));
  for d in [0, 2, 5, 20] { println!("{}", tsn_to_fixed(x, d).unwrap()); }
  for d in [0, 3, 16] { println!("{}", tsn_to_exponential(x, Some(d)).unwrap()); }
  println!("{}", tsn_to_exponential(x, None).unwrap());
  for d in [1, 4, 17, 21] { println!("{}", tsn_to_precision(x, d).unwrap()); } }`;
  const out = runRust(code, main).trim().split('\n');
  const diffs = expected.flatMap((v, i) => (out[i] === v ? [] : [`x=${xs[Math.floor(i / 13)]} #${i % 13}: js=${v} rust=${out[i]}`]));
  assert.deepEqual(diffs.slice(0, 20), [], `${diffs.length} of ${expected.length}`);
});

function diagnosticsOf(src: string) {
  const dir = mkdtempSync(join(tmpdir(), 'tsn-'));
  const file = join(dir, 'prog.ts');
  writeFileSync(file, src);
  const { program, diagnostics } = loadProgram([file]);
  const sub = checkSubset(program);
  return [...diagnostics, ...sub, ...(sub.length ? [] : emitRust(program).diagnostics)];
}

// [code, source, marker whose column is expected]
const rejections: [string, string, string][] = [
  ['TSN008', 'export function f(s: string): boolean { return /a+/.test(s); }', '/a+/'],
  ['TSN008', 'export function f(s: string): i32 { return s.search("a"); }', 's.search'],
  ['TSN008', 'export function f(): string { return String.raw`x`; }', 'String.raw`x`'],
  ['TSN081', "export function f(a: string, b: string): f64 { return a.localeCompare(b, ['en']); }", "['en']"],
  ['TSN099', 'export function f(s: string): string { return s.substr(1, 2); }', 's.substr'],
  ['TSN099', 'export function f(s: string): string { return s.replace("a", () => "b"); }', '() =>'],
  ['TSN099', 'export function f(x: f64): string { return x.toString(16); }', 'x.toString'],
  ['TSN013', 'export function f(s: string, a: Float64Array): string { return s + a; }', 'a; }'],
  ['TSN013', 'export function f(s: string): string { let t: string = s; t += new Float64Array(1); return t; }', 'new Float64Array(1)'],
];

for (const [codeOf, src, marker] of rejections) {
  test(`${codeOf}: «${src.slice(src.indexOf('{') + 2, src.indexOf('{') + 70)}»`, () => {
    const d = diagnosticsOf(src).find((x) => x.code.startsWith('TSN') || x.code.startsWith('TS'));
    assert.ok(d, `expected ${codeOf}`);
    assert.equal(d.code, codeOf, d.message);
    assert.equal(d.col, src.indexOf(marker) + 1, d.message);
  });
}
