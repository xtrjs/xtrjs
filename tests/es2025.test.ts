// ES2024–ES2025 (tests/fixtures/es2025.ts): the Set set-methods, Map.groupBy and isWellFormed/toWellFormed,
// compared with Node and with the Hermes of React Native 0.88/0.89 (tests/hermes.ts); what Hermes lacks
// (Math.f16round, Float16Array, getFloat16/setFloat16) and Object.groupBy are rejected with TSN099.
import '../packages/xtrjs/types/runtime.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import * as F from './fixtures/es2025.ts';
import * as U from './fixtures/es2025-imports/uses.xtr.ts';
import { loadProgram } from '../packages/xtrjs/src/compiler/frontend.ts';
import { emitRust } from '../packages/xtrjs/src/compiler/emit.ts';
import { checkSubset } from '../packages/xtrjs/src/compiler/subset.ts';
import { rsStrLit } from '../packages/xtrjs/src/compiler/strings.ts';
import { emitFile, runRust, rsF64 } from './support.ts';
import { analyze } from '../packages/xtrjs/src/compiler/xtr-file.ts';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { inHermes, hermes, scriptOf } from './hermes.ts';

const filePath = fileURLToPath(new URL('./fixtures/es2025.ts', import.meta.url));
const VERSIONS = ['260318099.0.5', '260318099.0.9'];

/** A text in ASCII: every unit outside 0x20–0x7e (and the backslash) as \uXXXX. Same in Rust, Node and Hermes. */
const esc = (s: string) => Array.from({ length: s.length }, (_, i) => s.charCodeAt(i)).map((c) => (c >= 0x20 && c < 0x7f && c !== 0x5c ? String.fromCharCode(c) : '\\u' + c.toString(16).padStart(4, '0'))).join('');
const ESC_JS = `function esc(s) { return Array.from({ length: s.length }, (_, i) => s.charCodeAt(i)).map((c) => (c >= 0x20 && c < 0x7f && c !== 0x5c ? String.fromCharCode(c) : '\\\\u' + c.toString(16).padStart(4, '0'))).join(''); }`;
const SHOW = `
fn tsn_esc(s: &[u16]) -> String { s.iter().map(|&c| if c >= 0x20 && c < 0x7f && c != 0x5c { (c as u8 as char).to_string() } else { format!("\\\\u{:04x}", c) }).collect() }
trait TsnText { fn text(self) -> String; }
impl TsnText for TsnStr { fn text(self) -> String { tsn_esc(&self) } }
impl TsnText for Result<TsnStr, TsnErr> { fn text(self) -> String { match self { Ok(s) => tsn_esc(&s), Err(e) => format!("throws {}: {}", e.name(), e.message_utf8().unwrap_or_default()) } } }
`;
/** What TypeScript, the subset and Rust generation (the Babel/Metro and build phases) report on a file. */
const diagnosticsOf = (src: string) => analyze(join(tmpdir(), 'es2025-rejections.xtr.ts'), src).diagnostics;

type Arg = number | string | number[] | { i32: number };
type Case = { fn: string; args: Arg[] };
const rsArg = (a: Arg) => (Array.isArray(a) ? `&vec![${a.map(rsF64).join(', ')}]` : typeof a === 'number' ? rsF64(a) : typeof a === 'string' ? rsStrLit(a) : `${a.i32}_i32`);
/** For Hermes: the argument as a JS literal (-0 included, which JSON.stringify writes as 0). */
const jsLit = (a: Arg): string => (Array.isArray(a) ? `[${a.map(jsLit).join(', ')}]` : typeof a === 'number' ? (Object.is(a, -0) ? '-0' : Number.isNaN(a) ? 'NaN' : String(a)) : typeof a === 'string' ? JSON.stringify(a) : String(a.i32));
const jsArg = (a: Arg) => (typeof a === 'object' && !Array.isArray(a) ? a.i32 : a);

function inRust(code: string, cases: Case[]): string[] {
  const main = cases.map((c) => `println!(">{}", (${c.fn}(${c.args.map(rsArg).join(', ')})).text());`).join('\n');
  return runRust(code + SHOW, main).trim().split('\n').map((l) => l.slice(1));
}
function inNode(cases: Case[]): string[] {
  return cases.map((c) => esc((F as unknown as Record<string, (...a: unknown[]) => string>)[c.fn](...c.args.map(jsArg))));
}
function inH(cases: Case[], v: string): string[] {
  const calls = cases.map((c) => `print('>' + esc(${c.fn}(${c.args.map(jsLit).join(', ')})));`).join('\n');
  return inHermes(`${scriptOf(filePath)}\n${ESC_JS}\n${calls}\n`, {}, v).trim().split('\n').map((l) => l.slice(1));
}
function differences(cases: Case[], rs: string[], js: string[], owner: string): string[] {
  return cases.flatMap((c, i) => (rs[i] === js[i] ? [] : [`${c.fn}(${c.args.map((a) => jsLit(a)).join(', ').slice(0, 80)}): ${owner}=«${js[i]?.slice(0, 400)}» rust=«${rs[i]?.slice(0, 400)}»`]));
}

const SETS: [number[], number[]][] = [
  [[], []], [[1], []], [[], [2]], [[1, 2, 3], [2, 3, 4]], [[5, 1, 3, NaN, 0], [3, NaN, 9, 5, 7, 8]],
  [[3, 5], [5, 1, 3, 2]], [[1, 2], [3, 4]], [[4, 3, 2, 1], [1, 2, 3, 4]], [[1, 2, 3, 4, 5, 6], [6, 1]], [[2, 2, 1], [1, 1]],
];
const CASES: Case[] = [
  ...SETS.map(([a, b]) => ({ fn: 'operations', args: [a, b] })),
  ...[0, 1, 5, 11, 30].map((n) => ({ fn: 'chained', args: [{ i32: n }] })),
  { fn: 'strings', args: ['a,b,c', 'c,d,a'] },
  { fn: 'strings', args: ['x', 'x,y'] },
  { fn: 'strings', args: ['ñ,😀,\ud800', '\ud800,😀'] },
  ...[[], [1], [1, 2, 3, 4, 5], [3.5, -0, 0, -1.5, NaN, 2, NaN, -0.5, 7], [0, -0]].map((xs) => ({ fn: 'groups', args: [xs] })),
  ...[0, 1, 9].map((n) => ({ fn: 'typedGroups', args: [{ i32: n }] })),
  ...['', 'abc', 'ñ😀', '\ud800', '\udc00', 'a\ud800b', 'a\udc00\ud800b', '😀\ud83d', '\ude00😀', '\ud800𐀀'].map((s) => ({ fn: 'wellFormed', args: [s] })),
];

test('Set (union…isDisjointFrom), Map.groupBy, isWellFormed/toWellFormed: like Node', () => {
  const { code, diagnostics } = emitFile(filePath);
  assert.deepEqual(diagnostics, []);
  assert.deepEqual(differences(CASES, inRust(code, CASES), inNode(CASES), 'node'), []);
});

/**
 * Where Hermes is not Node: `new Set(array)` stores -0 as is (`add`, a typed array and `new Map` store it as 0), and
 * the operations copy the elements as stored, without the spec step that turns -0 into
 * +0. Since what runs in Debug is Hermes, native code does the same. The stored values are Hermes's.
 */
const HERMES_ONLY: Case[] = [
  { fn: 'negativeZero', args: [[-0, 1], [0, 2]] },
  { fn: 'negativeZero', args: [[0, -0, 1], [-0, 5, 6]] },
  { fn: 'negativeZero', args: [[-0, 1, 5], [0, 1]] },
  { fn: 'negativeZero', args: [[3], [-0]] },
];
const HERMES_SAVED = [
  '[-0,1] [-0,1] [0,1] [0,1] T [-0,1,2] [0,2,1] [-0] [0] [1] [2] [1,2] [2,1] FFF FFF [-0,1] [-0,1] [] [] TTF',
  '[0,1] [0,1] [0,1] [0,1] T [0,1,5,6] [-0,5,6,1] [0] [0] [1] [5,6] [1,5,6] [5,6,1] FFF FFF [0,1] [0,1] [] [] TTF',
  '[-0,1,5] [-0,1,5] [0,1,5] [0,1,5] T [-0,1,5] [0,1,5] [0,1] [0,1] [5] [] [5] [5] FTF TFF [-0,1,5] [-0,1,5] [] [] TTF',
  '[3,0] [3] [3] [3] T [3,-0] [-0,3] [] [] [3] [-0] [3,-0] [-0,3] FFT FFT [3] [3] [] [] TTF',
];

test('Set: -0 stored by new Set(array), like Hermes', () => {
  const { code } = emitFile(filePath);
  assert.deepEqual(inRust(code, HERMES_ONLY), HERMES_SAVED);
});

test('Set, Map.groupBy, isWellFormed/toWellFormed: like Hermes', { skip: VERSIONS.every((v) => !hermes(v)) && 'no Hermes on the host (see tests/hermes.ts)' }, () => {
  const { code } = emitFile(filePath);
  const rs = inRust(code, [...CASES, ...HERMES_ONLY]);
  for (const v of VERSIONS) {
    if (!hermes(v)) continue;
    assert.deepEqual(differences([...CASES, ...HERMES_ONLY], rs, inH([...CASES, ...HERMES_ONLY], v), `hermes ${v}`), []);
  }
});

test('Set and Map.groupBy over values imported from another *.xtr.ts (named import and import * as): like Node', () => {
  const dir = fileURLToPath(new URL('./fixtures/es2025-imports/', import.meta.url));
  const { program, diagnostics } = loadProgram([join(dir, 'data.xtr.ts'), join(dir, 'uses.xtr.ts')]);
  const out = emitRust(program);
  assert.deepEqual([...diagnostics, ...checkSubset(program), ...out.diagnostics], []);
  const cases: Case[] = [...[0, 1, 13, 30].map((n) => ({ fn: 'sets', args: [{ i32: n }] })), { fn: 'groups', args: [] }];
  const node = cases.map((c) => esc(c.fn === 'groups' ? U.groups() : U.sets(jsArg(c.args[0]) as number)));
  assert.deepEqual(inRust(out.code, cases), node);
});

const rejections: [string, string, string, RegExp][] = [
  ['TSN099', 'export function f(x: f64): f64 { return Math.f16round(x); }', 'Math.f16round', /Hermes/],
  ['TSN099', 'export function f(): f64 { const a = new Float16Array(4); return a[0]; }', 'Float16Array', /Hermes/],
  ['TSN099', 'export function f(a: Float16Array): f64 { return a[0]; }', 'Float16Array', /Hermes/],
  ['TSN099', 'export function f(xs: f64[]): i32 { const g = Object.groupBy(xs, (x) => (x > 0 ? "a" : "b")); return 0; }', 'Object.groupBy', /Map\.groupBy/],
  ['TSN013', 'export function f(): i32 { const s = new Set<i32>(); const m = new Map<i32, f64>(); return s.union(m).size; }', 'm)', /Set/],
  ['TSN013', 'export function f(): i32 { const s = new Set<i32>(); const t = new Set<f64>(); return s.union(t).size; }', 't)', /i32/],
  ['TSN017', 'type P = { x: f64 };\nexport function f(ps: P[]): i32 { const g = Map.groupBy(ps, (p) => p.x > 0); return g.size; }', 'Map.groupBy', /same objects/],
  ['TSN051', 'export function f(xs: f64[]): i32 { const g = Map.groupBy(xs, (x) => { xs.push(1); return x; }); return g.size; }', 'xs.push', /./],
];
for (const [codeOf, body, marker, message] of rejections) {
  test(`${codeOf}: «${body.replace(/\n/g, ' ').slice(0, 90)}»`, () => {
    const ds = diagnosticsOf(body);
    const d = ds.find((x) => x.code.startsWith('TSN'));
    assert.ok(d, `expected ${codeOf}: ${JSON.stringify(ds)}`);
    assert.equal(d.code, codeOf, d.message);
    assert.match(d.message, message);
    const pos = body.indexOf(marker);
    const before = body.slice(0, pos).split('\n');
    assert.deepEqual([d.line, d.col], [before.length, before[before.length - 1].length + 1], d.message);
    assert.deepEqual(ds.filter((x) => x.code.startsWith('TS') && !x.code.startsWith('TSN')), [], 'no TypeScript errors');
  });
}

// The rest of ES2023–ES2025 stays out: the lib only adds what XTR compiles (and Float16, to report TSN099).
const outside: [string, string][] = [
  ['TS2550', 'export function f(): i32 { const p = Promise.withResolvers<i32>(); return 0; }'],
  ['TS2550', 'export function f(s: string): string { return RegExp.escape(s); }'],
  ['TS2693', 'export function f(): i32 { const it = Iterator.from([1]); return 0; }'],
  ['TS2554', 'export function f(): i32 { const b = new ArrayBuffer(8, { maxByteLength: 16 }); return 0; }'],
  ['TSN099', 'export function f(): i32 { const xs: i32[] = [1]; const b = xs.toSorted(); return b[0]; }'],
  ['TS2550', 'export function f(): Promise<i32> { return Promise.try(() => 1); }'],
];
for (const [codeOf, body] of outside) {
  test(`still out (${codeOf}): «${body.slice(0, 90)}»`, () => {
    const ds = diagnosticsOf(body);
    assert.ok(ds.some((d) => d.code === codeOf), JSON.stringify(ds));
  });
}
