// Typed JSON (tests/fixtures/json.ts): JSON.stringify and JSON.parse give the same text in Rust as in JavaScript. Where
// Hermes and Node differ (error messages, the nesting limit, `1.` as a number), Hermes wins: it is compared against the
// hermesvm.framework from the React Native cache (tests/hermes.ts) if present, and against its saved texts if not.
import '../packages/xtrjs/types/runtime.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import * as J from './fixtures/json.ts';
import { rsStrLit } from '../packages/xtrjs/src/compiler/strings.ts';
import { emit, emitFile, runRust, rsF64 } from './support.ts';
import { inHermes, hermes, scriptOf } from './hermes.ts';

const filePath = fileURLToPath(new URL('./fixtures/json.ts', import.meta.url));
const VERSIONS = ['260318099.0.5', '260318099.0.9'];

/** A JS string in ASCII: each unit outside 0x20–0x7e (and the backslash) as \uXXXX. Same in Rust, Node and Hermes. */
const esc = (s: string) => Array.from({ length: s.length }, (_, i) => s.charCodeAt(i)).map((c) => (c >= 0x20 && c < 0x7f && c !== 0x5c ? String.fromCharCode(c) : '\\u' + c.toString(16).padStart(4, '0'))).join('');
const ESC_JS = `function esc(s) { return Array.from({ length: s.length }, (_, i) => s.charCodeAt(i)).map((c) => (c >= 0x20 && c < 0x7f && c !== 0x5c ? String.fromCharCode(c) : '\\\\u' + c.toString(16).padStart(4, '0'))).join(''); }`;
const SHOW = `
fn tsn_esc(s: &[u16]) -> String { s.iter().map(|&c| if c >= 0x20 && c < 0x7f && c != 0x5c { (c as u8 as char).to_string() } else { format!("\\\\u{:04x}", c) }).collect() }
trait TsnText { fn text(self) -> String; }
impl TsnText for TsnStr { fn text(self) -> String { tsn_esc(&self) } }
impl TsnText for Result<TsnStr, TsnErr> { fn text(self) -> String { match self { Ok(s) => tsn_esc(&s), Err(e) => format!("throws {}: {}", e.name(), e.message_utf8().unwrap_or_default()) } } }
`;

type Arg = number | string | { i32: number };
type Case = { fn: string; args: Arg[] };
const rsArg = (a: Arg) => (typeof a === 'number' ? rsF64(a) : typeof a === 'string' ? rsStrLit(a) : `${a.i32}_i32`);
const jsArg = (a: Arg) => (typeof a === 'object' ? a.i32 : a);

/** What each case gives in Rust (the fixture's generated code). */
function inRust(code: string, cases: Case[]): string[] {
  const main = cases.map((c) => `println!(">{}", (${c.fn}(${c.args.map(rsArg).join(', ')})).text());`).join('\n');
  return runRust(code + SHOW, main).trim().split('\n').map((l) => l.slice(1));
}
/** What each case gives in Node. */
function inNode(cases: Case[]): string[] {
  return cases.map((c) => esc((J as unknown as Record<string, (...a: unknown[]) => string>)[c.fn](...c.args.map(jsArg))));
}
/** What each case gives in Hermes `v`. */
function inH(cases: Case[], v: string): string[] {
  const calls = cases.map((c) => `print('>' + esc(${c.fn}(${c.args.map((a) => JSON.stringify(jsArg(a))).join(', ')})));`).join('\n');
  return inHermes(`${scriptOf(filePath)}\n${ESC_JS}\n${calls}\n`, { TZ: 'UTC' }, v).trim().split('\n').map((l) => l.slice(1));
}
function differences(cases: Case[], rs: string[], js: string[], owner: string): string[] {
  return cases.flatMap((c, i) => (rs[i] === js[i] ? [] : [`${c.fn}(${c.args.map((a) => JSON.stringify(jsArg(a))).join(', ').slice(0, 80)}): ${owner}=«${js[i]?.slice(0, 400)}» rust=«${rs[i]?.slice(0, 400)}»`]));
}

const STRINGIFY: Case[] = [
  ...[0, 2, -7.5].map((k) => ({ fn: 'numbers', args: [k] })),
  ...[0, -9].map((k) => ({ fn: 'integers', args: [{ i32: k }] })),
  { fn: 'strings', args: [{ i32: 3 }] },
  { fn: 'typedArrays', args: [{ i32: 7 }] },
  ...[0, 1, 3].map((k) => ({ fn: 'records', args: [k] })),
  ...[1, 2].map((k) => ({ fn: 'optionals', args: [k] })),
  ...[0, 2].map((k) => ({ fn: 'unions', args: [k] })),
  { fn: 'collections', args: [4] },
  ...[1e12, -1, 1.5].map((t) => ({ fn: 'dates', args: [t] })),
  ...[1, 2].map((k) => ({ fn: 'classes', args: [k] })),
  ...[1, 3].map((k) => ({ fn: 'namespaces', args: [k, ' x'] })),
  { fn: 'namespaces', args: [12, 'abcdefghijklmnop'] },
  { fn: 'namespaces', args: [0, ''] },
  ...[1, 10, 511].map((n) => ({ fn: 'deep', args: [n] })),
];

test('JSON.stringify: numbers, strings, typed arrays, records, optionals, unions, tuples, Map/Set, Date, classes and indentation, like Node', () => {
  const { code, diagnostics } = emitFile(filePath);
  assert.deepEqual(diagnostics, []);
  assert.deepEqual(differences(STRINGIFY, inRust(code, STRINGIFY), inNode(STRINGIFY), 'node'), []);
});

/** Where Node is not Hermes: the message for a cycle and the 512-level nesting limit. */
const HERMES_ONLY: Case[] = [
  { fn: 'cycle', args: [1] },
  ...[511, 512, 600].map((n) => ({ fn: 'deep', args: [n] })),
];
const HERMES_SAVED = ['TypeError: cyclical structure in JSON object', 'len 10103', 'RangeError: Maximum nesting level in JSON stringifyer exceeded', 'RangeError: Maximum nesting level in JSON stringifyer exceeded'];

test('JSON.stringify: cycles and nesting, like Hermes (Hermes messages)', () => {
  const { code } = emitFile(filePath);
  const rs = inRust(code, HERMES_ONLY);
  assert.deepEqual(rs, HERMES_SAVED);
  for (const v of VERSIONS) {
    if (!hermes(v)) continue;
    assert.deepEqual(differences(HERMES_ONLY, rs, inH(HERMES_ONLY, v), `hermes ${v}`), []);
    assert.deepEqual(differences(STRINGIFY, inRust(code, STRINGIFY), inH(STRINGIFY, v), `hermes ${v}`), []);
  }
});

// ---- JSON.parse ----

const validRoute = J.unions(2).slice(0, J.unions(2).indexOf('}{"kind"') + 1);
const PARSE_VALID: Case[] = [
  { fn: 'readRoute', args: [validRoute] },
  // Different order, extra keys, repeated keys (the last one wins), __proto__, whitespace and escapes.
  { fn: 'readRoute', args: [' {"active":false, "pair":[-0,"\\u00f1"],"mode":"brief","total":1e400,"legs":[{"meters":1,"kind":"walk","kind":"walk"},{"stops":[2147483647,-2147483648],"line":"\\ud83d\\ude00\\ud800","kind":"bus","__proto__":1}],"extra":{"a":[1,2,{}]},"total":-1.5}\n'] },
  { fn: 'readStops', args: [J.records(3).slice(0, J.records(3).indexOf(']{') + 1)] },
  { fn: 'readStops', args: ['[]'] },
  { fn: 'readStops', args: ['[{"id":"a","name":"b","pos":{"y":2,"x":1},"lines":[],"note":null,"zone":7}]'] },
  { fn: 'roundTripNumbers', args: ['[0,-0,1e21,1e-7,5e-324,1.7976931348623157e308,1e309,-1e400,123456789012345678901234567890,0.1,0.30000000000000004,9007199254740993,18446744073709551615,18446744073709551616,1E2,1e+2,1.5E-3]'] },
  { fn: 'roundTripStrings', args: ['["a\\"b\\\\c\\/d\\b\\f\\n\\r\\t","\\u0000\\u001F\\uD800\\uDC00\\udc00x","ñ€😀",""]'] },
  { fn: 'readNumber', args: ['-0'] },
  { fn: 'readNumber', args: ['  42  '] },
  { fn: 'readNumber', args: ['2.5e-3'] },
  { fn: 'readOptional', args: ['null'] },
  { fn: 'readOptional', args: ['{"x":1,"y":2}'] },
  { fn: 'readTuple', args: ['["a",7,true]'] },
  { fn: 'readModes', args: ['["brief","fast","brief"]'] },
  { fn: 'readText', args: ['"\\ud800"'] },
];

test('typed JSON.parse: valid texts of the type give the same values as Node (order, extra keys, repeated keys, escapes, large numbers)', () => {
  const { code, diagnostics } = emitFile(filePath);
  assert.deepEqual(diagnostics, []);
  assert.deepEqual(differences(PARSE_VALID, inRust(code, PARSE_VALID), inNode(PARSE_VALID), 'node'), []);
});

/** Invalid texts (SyntaxError, with the Hermes message) and those only Hermes accepts (`1.`, `-01`, a control char in `\u`). */
const SYNTAX = [
  '', ' ', '{', '}', '[1,]', '01', '00', '"\u0001"', '{"a":1} x', 'tru', 'truex', 'nul', 'nulls', '"\\x"', '-', '--1', '-a', '"abc', '{"a" 1}', '{a:1}', '[1 2]', '[1,2', '1e', '1e+', '1-2', '1.2.3', '+1', '.5',
  '\u00a01', '\u2028 1', '{"a":1,}', '{,}', '[,1]', 'Infinity', 'NaN', '0x10', '\u0000', '"é', 'é', '\ud800', '"\\u12"', '"\\u00zz"', '"\\', '"a\nb"', '{"a"}', '{"a":}', '[1}', '{"a":1]', '"a" "b"', '1 2', '[' .repeat(100000),
  '1.', '-01', '-00', '1.e5', '0.e-1', '"\\u001\u0010"', '1E+2', '-0.0e-0',
];
const SYNTAX_CASES: Case[] = SYNTAX.map((s) => ({ fn: s.startsWith('"') ? 'readText' : 'readNumber', args: [s] }));

test('JSON.parse: syntax errors with the Hermes class and message, and what only Hermes accepts', { skip: VERSIONS.every((v) => !hermes(v)) && 'no Hermes on the host (see tests/hermes.ts)' }, () => {
  const { code } = emitFile(filePath);
  const rs = inRust(code, SYNTAX_CASES);
  for (const v of VERSIONS) {
    if (!hermes(v)) continue;
    assert.deepEqual(differences(SYNTAX_CASES, rs, inH(SYNTAX_CASES, v), `hermes ${v}`), []);
    assert.deepEqual(differences(PARSE_VALID, inRust(code, PARSE_VALID), inH(PARSE_VALID, v), `hermes ${v}`), []);
  }
});

test('JSON.parse: valid JSON that is not of the declared type throws TypeError (the same in JS: tests/json-js.test.ts)', () => {
  const { code } = emitFile(filePath);
  const cases: [string, string, string][] = [
    ['readRoute', '[]', 'TypeError: JSON.parse: the JSON does not match the type RouteIn: at $ expected an object (RouteIn), got an array of 0 elements'],
    ['readRoute', '{"legs":[],"mode":"brief","pair":[1,"a"],"active":true}', 'TypeError: JSON.parse: the JSON does not match the type RouteIn: at $.total: expected a number, got no value (the key is missing)'],
    ['readRoute', '{"legs":[{"kind":"train"}],"total":1,"mode":"brief","pair":[1,"a"],"active":true}', 'TypeError: JSON.parse: the JSON does not match the type RouteIn: at $.legs[0].kind: expected "walk" or "bus", got the string "train"'],
    ['readRoute', '{"legs":[{"kind":"bus","line":"x","stops":[1,1.5]}],"total":1,"mode":"brief","pair":[1,"a"],"active":true}', 'TypeError: JSON.parse: the JSON does not match the type RouteIn: at $.legs[0].stops[1]: expected an integer (i32), got the number 1.5'],
    ['readRoute', '{"legs":[],"total":1,"mode":"long_","pair":[1,"a"],"active":true}', 'TypeError: JSON.parse: the JSON does not match the type RouteIn: at $.mode: expected "fast" or "brief", got the string "long_"'],
    ['readRoute', '{"legs":[],"total":1,"mode":"brief","pair":[1,"a",2],"active":true}', 'TypeError: JSON.parse: the JSON does not match the type RouteIn: at $.pair: expected an array of 2 elements, got an array of 3 elements'],
    ['readRoute', '{"legs":[],"total":"1","mode":"brief","pair":[1,"a"],"active":1}', 'TypeError: JSON.parse: the JSON does not match the type RouteIn: at $.total: expected a number, got the string "1"'],
    ['readStops', '[{"id":"a","name":"b","pos":{"x":1,"y":2},"lines":[],"zone":null,"note":null}]', 'TypeError: JSON.parse: the JSON does not match the type Array<StopIn>: at $[0].zone: expected a number, got null'],
    ['readStops', '[{"id":"a","name":"b","pos":{"x":1,"y":2},"lines":[]}]', 'TypeError: JSON.parse: the JSON does not match the type Array<StopIn>: at $[0].note: expected a string or null, got no value (the key is missing)'],
    ['readTuple', '["a",-0,true]', 'TypeError: JSON.parse: the JSON does not match the type [string, i32, boolean]: at $[1]: expected an integer (i32), got the number 0'],
    ['readOptional', '7', 'TypeError: JSON.parse: the JSON does not match the type PointIn | null: at $ expected an object (PointIn) or null, got the number 7'],
    // Syntax before type, like JS: the whole text is read first.
    ['readRoute', '[1, 2', 'SyntaxError: JSON Parse error: Unexpected end of input'],
    // Unlimited nesting when reading (Hermes has no call stack here): the type check fails, without overflowing the stack.
    ['roundTripNumbers', '['.repeat(100000) + ']'.repeat(100000), 'TypeError: JSON.parse: the JSON does not match the type Array<f64>: at $[0]: expected a number, got an array of 1 elements'],
  ];
  const rs = inRust(code, cases.map(([fn, s]) => ({ fn, args: [s] })));
  assert.deepEqual(rs, cases.map(([, , m]) => esc(m)));
});

/** Random doubles (random bits, large integers, long decimals that are not the shortest). */
function sample(n: number, seed: number): { xs: number[]; texts: string[] } {
  let s = seed >>> 0;
  const r = () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0), s / 2 ** 32);
  const xs: number[] = [];
  const texts: string[] = [];
  const b = new BigUint64Array(1);
  const f = new Float64Array(b.buffer);
  for (let i = 0; i < n; i++) {
    b[0] = (BigInt(Math.floor(r() * 2 ** 32)) << 32n) | BigInt(Math.floor(r() * 2 ** 32));
    if (Number.isFinite(f[0])) xs.push(f[0]);
    xs.push(Math.floor(r() * 2 ** 53) * (r() < 0.5 ? -1 : 1), r() * 10 ** Math.floor(r() * 40 - 20));
    let d = '';
    for (let k = 0; k < 1 + Math.floor(r() * 30); k++) d += Math.floor(r() * 10);
    texts.push(`${r() < 0.5 ? '-' : ''}${d.replace(/^0+(?=\d)/, '')}${r() < 0.5 ? '.' + Math.floor(r() * 1e9) : ''}${r() < 0.7 ? 'e' + (r() < 0.5 ? '-' : '+') + Math.floor(r() * 330) : ''}`);
  }
  return { xs, texts };
}

test('numbers: JSON.stringify and JSON.parse give the same texts and doubles as JS on a random sample', () => {
  const { code } = emitFile(filePath);
  const { xs, texts } = sample(1500, 12345);
  const vec = `{ let v: Vec<f64> = vec![${xs.map(rsF64).join(', ')}]; v }`;
  const main = [`println!(">{}", writeNumbers(&${vec}).text());`, `println!(">{}", roundTripNumbers(${rsStrLit('[' + texts.join(',') + ']')}).text());`, `println!(">{}", roundTripNumbers(${rsStrLit(JSON.stringify(xs))}).text());`].join('\n');
  const [a, b, c] = runRust(code + SHOW, main).trim().split('\n').map((l) => l.slice(1));
  assert.equal(a, esc(JSON.stringify(xs)));
  assert.equal(b, esc(JSON.stringify(JSON.parse('[' + texts.join(',') + ']'))));
  assert.equal(c, esc(JSON.stringify(xs)));
});

const rejections: [string, string, string][] = [
  ['TSN125', 'export function f(x: f64 | undefined): string { return JSON.stringify(x); }', 'x)'],
  ['TSN125', 'export function f(): string { return JSON.stringify(undefined); }', 'undefined)'],
  ['TSN125', "export function f(): string { const nf = new Intl.NumberFormat('en'); return JSON.stringify(nf); }", 'nf)'],
  ['TSN126', 'export function f(s: string): f64 { const x = JSON.parse(s); return 1; }', 'JSON.parse(s)'],
  ['TSN126', 'export function f(s: string): f64 { const m = JSON.parse(s) as Map<string, f64>; return m.size; }', 'Map<'],
  ['TSN126', 'export function f(s: string): f64 { const d = JSON.parse(s) as Date; return d.getTime(); }', 'Date;'],
  ['TSN126', 'export function f(s: string): f64 { const a = JSON.parse(s) as Float64Array; return a.length; }', 'Float64Array;'],
  ['TSN126', 'class C { x = 1; }\nexport function f(s: string): f64 { const c = JSON.parse(s) as C; return c.x; }', 'C;'],
  ['TSN126', 'type R = { d: Date };\nexport function f(s: string): f64 { const r = JSON.parse(s) as R; return 1; }', 'R;'],
  ['TSN127', 'export function f(x: f64[]): string { return JSON.stringify(x, ["a"]); }', '["a"]'],
  ['TSN127', 'export function f(s: string): f64[] { return JSON.parse(s, (k, v) => v); }', '(k, v)'],
  ['TSN127', 'function g(): f64 { return 2; }\nexport function f(x: f64[]): string { return JSON.stringify(x, null, g()); }', 'g())'],
  ['TSN128', 'class A { x: f64; y = 1; constructor() { this.x = 2; } }\nexport function f(): string { return JSON.stringify(new A()); }', 'new A()'],
  ['TSN128', 'class A { x: f64; y: f64; constructor() { this.y = 1; this.x = 2; } }\nexport function f(): string { return JSON.stringify(new A()); }', 'new A()'],
  ['TSN128', 'class A { x?: f64; y: f64; constructor() { this.y = 1; } }\nexport function f(): string { return JSON.stringify(new A()); }', 'new A()'],
  ['TSN128', 'class A { x: f64; constructor(c: boolean) { if (c) { this.x = 1; } else { this.x = 2; } } }\nexport function f(): string { return JSON.stringify(new A(true)); }', 'new A('],
  ['TSN128', 'class A { x: f64; y: f64; constructor() { this.x = 1; this.m(); this.y = 2; } m(): void {} }\nexport function f(): string { return JSON.stringify(new A()); }', 'new A()'],
  ['TSN128', 'class A { x = 1; toJSON(): string { return "a"; } }\nexport function f(): string { return JSON.stringify(new A()); }', 'new A()'],
  ['TSN128', 'class A { x = 1; }\nclass B extends A { y: f64; constructor() { super(); this.y = 2; } }\nclass C extends B { z: f64; w = 0; constructor() { super(); this.z = 1; } }\nexport function f(): string { const a: A = new A(); return JSON.stringify(a); }', 'a)'],
  ['TSN126', 'type P = { x: f64 };\ntype Q = { y: string };\nfunction read<T>(s: string): T {\n  return JSON.parse(s) as T;\n}\nexport function a(s: string): f64 { return read<P>(s).x; }\nexport function b(s: string): string { return read<Q>(s).y; }', 'JSON.parse(s)'],
];

test('what would not give the JavaScript result is rejected at compile time (TSN125–TSN128)', () => {
  for (const [code, src, mark] of rejections) {
    const { diagnostics } = emit(src);
    const d = diagnostics.find((x) => x.code === code);
    assert.ok(d, `${code} expected in:\n${src}\ngot: ${JSON.stringify(diagnostics)}`);
    const line = src.split('\n')[d!.line - 1];
    assert.ok(line.slice(d!.col - 1).startsWith(mark), `${code} at «${line.slice(d!.col - 1, d!.col + 30)}», expected at «${mark}»`);
  }
});

// Formerly TSN129 (retired on 2026-12-13): a record read by JSON.parse can also be converted with JSON.stringify; the
// round trip gives the same text in JS and in native code (tests/json-js.test.ts).
test('a record read with JSON.parse can be converted back with JSON.stringify', () => {
  const src = "type P = { x: f64; y?: f64 };\ntype C = { ps: P[] };\nexport function f(s: string): string { const p = JSON.parse(s) as P; const c: C = { ps: [p] }; c.ps[0].x = -c.ps[0].x; return JSON.stringify(c) + JSON.stringify(JSON.parse(s) as P); }";
  const { diagnostics } = emit(src);
  assert.deepEqual(diagnostics, []);
});

const CLASSES_SRC = `
class A {
  a = 1;
  b?: f64 = undefined;
  #p: f64;
  x: f64;
  y: string;
  constructor(k: f64) {
    const t = k * 2;
    this.#p = t;
    this.x = t + this.a;
    this.y = 'v' + this.x;
  }
}
class B extends A {
  z = true;
  constructor() {
    super(3);
  }
}
export function f(): string {
  const xs: A[] = [new A(1), new B()];
  return JSON.stringify(xs) + JSON.stringify(new B(), null, 1);
}
`;
const CLASSES_JSON = '[{"a":1,"x":3,"y":"v3"},{"a":1,"x":7,"y":"v7","z":true}]{\n "a": 1,\n "x": 7,\n "y": "v7",\n "z": true\n}';

test('classes that do convert: in-order assignments after other statements, optionals with an initializer, #private fields', () => {
  const { code, diagnostics } = emit(CLASSES_SRC);
  assert.deepEqual(diagnostics, []);
  const expected = CLASSES_JSON;
  assert.equal(runRust(code, 'println!("{}", f().unwrap());').trimEnd(), expected);
});

// The reason for TSN128: the React Native Babel preset strips fields without an initializer, and the key order changes
// with how the code is compiled. With the TSN128 rules, both orders match (the fixture's one, in Rust too).
const RN = fileURLToPath(new URL('../examples/rn-bench/', import.meta.url));
const hasBabel = existsSync(join(RN, 'node_modules/@react-native/babel-preset/package.json'));
test('classes: the React Native Babel preset gives the same JSON as Node and Rust', { skip: !hasBabel && 'no examples/rn-bench/node_modules' }, () => {
  const req = createRequire(join(RN, 'package.json'));
  const babel = req('@babel/core');
  const babelJs = (src: string) => {
    const r = babel.transformSync(src, { filename: 'x.xtr.ts', babelrc: false, configFile: false, presets: [req.resolve('@react-native/babel-preset')] });
    const module = { exports: {} as Record<string, (...a: unknown[]) => string> };
    new Function('module', 'exports', 'require', r.code)(module, module.exports, req);
    return module.exports;
  };
  const fromBabel = babelJs(readFileSync(filePath, 'utf8'));
  for (const k of [1, 2]) assert.equal(fromBabel.classes(k), J.classes(k));
  // `#p` is a non-enumerable own property with Babel: JSON.stringify does not write it, as in native code.
  assert.equal(babelJs(CLASSES_SRC.replace(/: f64/g, ': number')).f(), CLASSES_JSON);
  // Without the rule: the key without an initializer comes later in Babel (and earlier with class fields, as in Node).
  const another = 'export class A { x: number; y = 1; constructor() { this.x = 2; } }\nexport function f() { return JSON.stringify(new A()); }';
  assert.equal(babelJs(another).f(), '{"y":1,"x":2}');
  const withFields = new Function(`${ts.transpile(another.replace(/^export /gm, ''), { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None, useDefineForClassFields: true })}; return f();`)();
  assert.equal(withFields, '{"x":2,"y":1}');
});

test('JSON in parameters, instance fields, borrows, optionals, returns, arguments and async, like Node', async () => {
  const U = await import('./fixtures/json_uses.ts');
  const { code, diagnostics } = emitFile(fileURLToPath(new URL('./fixtures/json_uses.ts', import.meta.url)));
  assert.deepEqual(diagnostics, []);
  const s = '[{"x":1,"y":2},{"y":4,"x":3,"z":0}]';
  const boxed = '{"name":"n","ps":[{"x":1,"y":2}]}';
  const main = [
    `println!(">{}", uses(&[1.5, -0.0], &[1.0, 2.0], ${rsStrLit(s)}).text());`,
    `{ let mut a = vec![1.0_f64, 2.0]; println!(">{}", writes(&mut a).text()); }`,
    `println!(">{}", { let c = back(${rsStrLit(boxed)}).unwrap(); format!("{}:{}", c.name.to_lossy(), c.ps.len()) });`,
  ].join('\n');
  const rs = runRust(code + SHOW, main).trim().split('\n').map((l) => l.slice(1));
  const c = U.back(boxed);
  assert.deepEqual(rs, [esc(U.uses(new Float64Array([1.5, -0]), [1, 2], s)), esc(U.writes(new Float64Array([1, 2]))), `${c.name}:${c.ps.length}`]);
  assert.equal(await U.inThread(boxed), '[\n  3\n]');
});

test('JSON inside local functions, function values, functions returning functions and callbacks, like Node and Hermes', async () => {
  const K = await import('./fixtures/json_closures.ts');
  const f = fileURLToPath(new URL('./fixtures/json_closures.ts', import.meta.url));
  const { code, diagnostics } = emitFile(f);
  assert.deepEqual(diagnostics, []);
  const read = '{"id":"q","vals":[0.1,0.2],"ok":false}';
  // [text, k, other]: the first two, same as Node; the third, a SyntaxError (Hermes message); the fourth, another
  // shape (native TypeError; in JS, a different object).
  const cases: [string, number, string][] = [
    [read, 2, '{"vals":[],"ok":true,"id":"y","x":null}'],
    [read, 0, '{"id":"w","vals":[-0,1e21,5e-324],"ok":false}'],
    [read, 1, '{"id":"z",'],
    ['[1]', 1, '{"id":"z","vals":[1,"2"],"ok":true}'],
  ];
  const rs = runRust(code + SHOW, cases.map(([t, k, o]) => `println!(">{}", closures(${rsStrLit(t)}, ${rsF64(k)}, ${rsStrLit(o)}).text());`).join('\n'))
    .trim()
    .split('\n')
    .map((l) => l.slice(1));
  const node = cases.map(([t, k, o]) => esc(K.closures(t, k, o)));
  assert.deepEqual(rs.slice(0, 2), node.slice(0, 2));
  assert.ok(rs[3].includes('TypeError: JSON.parse: the JSON does not match the type Reading: at $ expected an object (Reading), got an array of 1 elements'), rs[3]);
  assert.ok(rs[3].includes('TypeError: JSON.parse: the JSON does not match the type Reading: at $.vals[1]: expected a number, got the string "2"'), rs[3]);
  const C = scriptOf(f);
  for (const v of VERSIONS) {
    if (!hermes(v)) continue;
    const h = inHermes(`${C}\n${ESC_JS}\n${cases.slice(0, 3).map(([t, k, o]) => `print(esc(closures(${JSON.stringify(t)}, ${k}, ${JSON.stringify(o)})));`).join('\n')}`, {}, v).trim().split('\n');
    assert.deepEqual(rs.slice(0, 3), h, `hermes ${v}`);
    assert.ok(h[2].includes('SyntaxError: JSON Parse error: Expect a string key in JSON object'), h[2]);
  }
});
