// Unions, literal types and tuples (tests/fixtures/unions.ts): the generated Rust gives the same as Node, and what would not
// be exact is rejected at compile time (TSN120–TSN124).
import '../packages/xtrjs/types/runtime.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import * as U from './fixtures/unions.ts';
import { rsStrLit } from '../packages/xtrjs/src/compiler/strings.ts';
import { emit, emitFile, runRust } from './support.ts';

const filePath = fileURLToPath(new URL('./fixtures/unions.ts', import.meta.url));
const SHOW = `
fn tsn_txt(s: &[u16]) -> String { String::from_utf16_lossy(s) }
trait TsnText { fn text(self) -> String; }
impl TsnText for TsnStr { fn text(self) -> String { tsn_txt(&self) } }
impl TsnText for Result<TsnStr, TsnErr> { fn text(self) -> String { match self { Ok(s) => tsn_txt(&s), Err(e) => format!("throws {}: {}", e.name(), e.message_utf8().unwrap_or_default()) } } }
impl TsnText for f64 { fn text(self) -> String { format!("{:016x}", self.to_bits()) } }
`;
type Case = { rs: string; js: string | number };
const sample = (v: string | number) => (typeof v === 'number' ? new DataView(new Float64Array([v]).buffer).getBigUint64(0, true).toString(16).padStart(16, '0') : v);

function compareCases(code: string, cases: Case[]): string[] {
  const out = runRust(code + SHOW, cases.map((c) => `println!(">{}", (${c.rs}).text());`).join('\n')).trim().split('\n').map((l) => l.slice(1));
  return cases.flatMap((c, i) => (out[i] === sample(c.js) ? [] : [`${c.rs.slice(0, 120)}: js=«${sample(c.js)}» rust=«${out[i]}»`]));
}
const T = rsStrLit;

test('literals and unions of literals: exhaustive switch, comparisons, Map of literals, optionals, like Node', () => {
  const { code, diagnostics } = emitFile(filePath);
  assert.deepEqual(diagnostics, []);
  const cases: Case[] = [];
  for (const k of [0, 1, 2, 3]) cases.push({ rs: `modes(${k})`, js: U.modes(k) });
  for (const s of [1, -1] as const) cases.push({ rs: `direction(${s}.0, 2.5)`, js: U.direction(s, 2.5) });
  for (const m of ['bus', 'train', 'walk'] as const) cases.push({ rs: `change(${T(m)})`, js: U.change(m) });
  assert.deepEqual(compareCases(code, cases), []);
});

test('discriminated unions of records: TypeScript narrowing (if, switch, early return), fields, mutations, collections, like Node', () => {
  const { code, diagnostics } = emitFile(filePath);
  assert.deepEqual(diagnostics, []);
  const cases: Case[] = [];
  for (const n of [0, 1, 3, 5]) cases.push({ rs: `legs(${n})`, js: U.legs(n) });
  for (const dx of [0, 1.5, -3]) cases.push({ rs: `figures(${dx.toFixed(1)}_f64)`, js: U.figures(dx) });
  for (const k of [0, 2]) cases.push({ rs: `combined(${k})`, js: U.combined(k) });
  for (const k of [0, 1, 2]) cases.push({ rs: `inClasses(${k})`, js: U.inClasses(k) });
  assert.deepEqual(compareCases(code, cases), []);
});

test('tuples: literals, constant index, destructuring, fields, arrays of tuples and Map entries, like Node', async () => {
  const T2 = await import('./fixtures/tuples.ts');
  const { code, diagnostics } = emitFile(fileURLToPath(new URL('./fixtures/tuples.ts', import.meta.url)));
  assert.deepEqual(diagnostics, []);
  const cases: Case[] = [];
  for (const n of [0, 1, 4]) cases.push({ rs: `points(${n})`, js: T2.points(n) });
  for (const n of [0, 1, 5]) cases.push({ rs: `entries(${n})`, js: T2.entries(n) });
  for (const n of [0, 3]) cases.push({ rs: `cells(${n})`, js: T2.cells(n) });
  assert.deepEqual(compareCases(code, cases), []);
});

test('with number (no i32/f64) and the truthiness of literal types, like Node', async () => {
  const N = await import('./fixtures/unions_number.ts');
  const { code, diagnostics } = emitFile(fileURLToPath(new URL('./fixtures/unions_number.ts', import.meta.url)));
  assert.deepEqual(diagnostics, []);
  const cases: Case[] = [];
  for (const n of [0, 1, 3, 4.5]) cases.push({ rs: `withNumber(${n.toFixed(1)}_f64)`, js: N.withNumber(n) });
  for (const k of [0, 1, 2, 3, 4, 5]) cases.push({ rs: `truthiness(${k}.0_f64)`, js: N.truthiness(k) });
  assert.deepEqual(compareCases(code, cases), []);
});

const rejections: [string, string, string][] = [
  ['TSN120', 'export function f(x: string | f64): f64 { return 0; }', 'string | f64'],
  ['TSN120', "type T = { kind: 'a'; x: f64 } | string;\nexport function f(t: T): f64 { return 0; }", 'string;'],
  ['TSN120', "type M = 'a' | 1;\nexport function f(m: M): f64 { return 0; }", "'a' | 1"],
  ['TSN121', 'type A = { x: f64 };\ntype B = { y: f64 };\ntype T = A | B;\nexport function f(t: T): f64 { return 0; }', 'A | B;'],
  ["TSN121", "type T = { kind: 'a'; x: f64 } | { kind: 'a'; y: f64 };\nexport function f(t: T): f64 { return 0; }", "{ kind: 'a'; x"],
  ['TSN121', "type T = { kind: 'a'; x: f64 } | { kind: 'b'; y: f64 };\nexport function f(k: 'a' | 'b'): f64 { const t: T = { kind: k, x: 1 }; return 0; }", '{ kind: k'],
  ['TSN122', 'export function f(t: [f64, f64], i: i32): f64 { return t[i]; }', 'i]'],
  ['TSN122', 'export function f(t: [f64, f64]): f64 { t[0] = 1; return t[0]; }', 't[0] ='],
  ['TSN122', 'type R = { p: [f64, f64] };\nexport function f(r: R): f64 { r.p[1] += 1; return 0; }', 'r.p[1]'],
  ['TSN122', 'export function f(t: [f64, ...f64[]]): f64 { return 0; }', '...f64[]'],
  ['TSN122', 'export function f(t: []): f64 { return 0; }', '[]'],
  ['TSN122', 'export function f(t: [f64, f64]): f64 { const [a, b, c] = t; return a; }', 'c]'],
  ['TSN123', "type P = { kind: 'p'; x: f64 };\nexport function f(p: P): f64 { p.kind = 'p'; return p.x; }", 'p.kind'],
  ['TSN124', "type T = { kind: 'a'; x: f64 } | { kind: 'b'; y: f64 };\nexport function f(ts: T[]): f64 { ts.push({ kind: 'a', x: 1 }); return 0; }", 'ts: T[]'],
  ['TSN124', "type P = { mode: 'a' | 'b'; x: f64 };\nexport function f(p: P): f64 { p.x = 2; return 0; }", 'p: P'],
  ['TSN120', "type Z = 'a\\0b' | 'c';\nexport function f(z: Z): string { return z; }", "'a\\0b'"],
  ['TSN123', 'type Z = { v: 0; x: f64 };\nexport function f(): f64 { const z: Z = { v: -0, x: 1 }; return 1 / z.v; }', '-0, x'],
  ['TSN123', 'type Z = { v: 0; x: f64 };\nexport function f(k: 0): f64 { const z: Z = { v: k, x: 1 }; return 1 / z.v; }', 'k, x'],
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

// ---- at the boundary, with the real bridge (xtr_jsi.cpp) in Hermes ----
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { compileCrate } from '../packages/xtrjs/src/compiler/project.ts';
import { hermes, scriptOf } from './hermes.ts';

const root = fileURLToPath(new URL('..', import.meta.url));
const FFI = join(root, 'tests/fixtures/ffi_unions.ts');

const SCENARIO = `
const consoleLog = [];
globalThis.console = { log: (...a) => consoleLog.push(JSON.stringify(a.map((x) => (x !== null && typeof x === 'object' ? [Array.isArray(x) ? 'array' : 'object', Object.keys(x), Object.values(x)] : [typeof x, x])))) };
function attempt(f) {
  try {
    return 'ok ' + JSON.stringify(f());
  } catch (e) {
    return 'throws ' + e.constructor.name;
  }
}
function scenario(m) {
  consoleLog.length = 0;
  const out = [];
  for (const x of ['bus', 'train', 'walk']) out.push(m.speed(x), m.next(x));
  out.push(m.list(['walk', 'bus']), m.direction(1, 2.5), m.direction(-1, 2.5));
  for (const t of [{ kind: 'stop', id: 3, name: 'Sé' }, { kind: 'walk', meters: 12.5 }, { kind: 'none' }]) out.push(m.describe(t), m.maybe(t));
  out.push(m.maybe(undefined), m.maybe());
  for (const k of [0, 1, 2]) out.push(JSON.stringify(m.create(k)), Object.keys(m.create(k)).join());
  out.push(JSON.stringify(m.reverse([m.create(0), m.create(1), m.create(2), { kind: 'walk', meters: 1 }])));
  out.push(m.byKey(new Map([['a', m.create(1)], ['b', { kind: 'none' }]])));
  out.push(m.sum([1.5, 2]), JSON.stringify(m.pair(3)), Array.isArray(m.pair(1)));
  out.push(JSON.stringify(m.stop({ name: 'center', mode: 'walk', pos: [40.2, -7.5] })));
  out.push(JSON.stringify(m.evens(3)), m.fixed({ typ: 'fixed', v: 4 }), JSON.stringify(m.makeFixed(2)), m.zero({ c: 0, x: 1 }), m.direction(-1, 0), JSON.stringify(m.half([3, -0.5], -1)));
  m.registers({ kind: 'stop', id: 9, name: 'x' }, 'train');
  m.registers({ kind: 'none' }, 'bus');
  out.push(consoleLog.join('|'));
  return out.join('\\n');
}
const native = scenario(__xtr);
const js = scenario(globalThis);
// Values outside the types: the bridge rejects them (in JS, TypeScript cannot prevent them at runtime).
const outside = [
  attempt(() => __xtr.speed('car')),
  attempt(() => __xtr.direction(2, 1)),
  attempt(() => __xtr.describe({ kind: 'fly' })),
  attempt(() => __xtr.describe({ kind: 'walk' })),
  attempt(() => __xtr.sum([1, 2, 3])),
  attempt(() => __xtr.sum([1])),
  attempt(() => __xtr.fixed({ typ: 'other', v: 1 })),
  attempt(() => __xtr.list(['bus', 'tram'])),
  attempt(() => __xtr.zero({ c: -0, x: 1 })),
  attempt(() => __xtr.half([1, 2], 2)),
  attempt(() => __xtr.list(['bus\\u0000'])),
].join(';');
print(native === js ? 'same' : 'distinct');
print(native);
print('---');
print(js);
print('===');
print(outside);
globalThis.__wait = 1;
Promise.all([__xtr.asyncFn({ kind: 'walk', meters: 2 }, [1, 0]), globalThis.asyncFn({ kind: 'walk', meters: 2 }, [1, 0]), __xtr.asyncFn({ kind: 'stop', id: 1, name: 'a' }, [0, 0]), globalThis.asyncFn({ kind: 'stop', id: 1, name: 'a' }, [0, 0])])
  .then((r) => { print(JSON.stringify(r)); globalThis.__done = 1; }, (e) => { print('async: ' + e); globalThis.__done = 1; });
`;

const V = '260318099.0.9';
test(`unions, literals and tuples at the boundary (Hermes ${V}): the bridge gives the same as JavaScript, and rejects what is outside the type`, { skip: hermes(V) === undefined && `no Hermes ${V} on the host (see tests/hermes.ts)` }, () => {
  const out = mkdtempSync(join(tmpdir(), 'xtr-unions-jsi-'));
  const r = compileCrate([FFI], out, { jsi: true });
  assert.deepEqual(r.diagnostics, []);
  const b = spawnSync('cargo', ['build', '--release', '--lib', '--quiet'], { cwd: out, encoding: 'utf8' });
  assert.equal(b.status, 0, b.stderr);
  const h = hermes(V)!;
  const d = join(h.dir, 'destroot');
  const fw = join(d, 'Library/Frameworks/macosx');
  const bin = join(h.dir, 'unions_jsi');
  const cpp = join(root, 'packages/xtrjs/cpp');
  const cc = spawnSync('clang++', ['-std=c++20', '-O1', join(root, 'tests/c/dates_jsi.cpp'), join(cpp, 'xtr_jsi.cpp'), '-I', join(d, 'include'), '-I', cpp, '-F', fw, '-framework', 'hermesvm', `-Wl,-rpath,${fw}`, join(out, 'target/release/libxtr_out.a'), '-o', bin], { encoding: 'utf8' });
  assert.equal(cc.status, 0, cc.stderr);
  const dir = mkdtempSync(join(tmpdir(), 'xtr-unions-js-'));
  const f = join(dir, 'script.js');
  writeFileSync(f, scriptOf(FFI) + SCENARIO);
  const x = spawnSync(bin, [f], { encoding: 'utf8' });
  assert.equal(x.status, 0, x.stdout + x.stderr);
  const [before, after] = x.stdout.trimEnd().split('\n===\n');
  const [verdict, ...rest] = before.split('\n');
  const [native, js] = rest.join('\n').split('\n---\n');
  assert.equal(native, js);
  assert.equal(verdict, 'same');
  const [outside, asyncOnes] = after.split('\n');
  assert.equal(outside, Array(11).fill('throws Error').join(';'));
  const [a1, a2, a3, a4] = JSON.parse(asyncOnes);
  assert.deepEqual([a1, a3], [a2, a4]);
});
