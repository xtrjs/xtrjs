// Errors (throw, try/catch/finally, instanceof): each function in tests/fixtures/errors.ts runs in Node and in Rust
// with the same inputs and the output is compared: the value, or the class and message of the uncaught error (the
// Hermes message when V8 words it differently: see hermesMessage).
import '../packages/xtrjs/types/runtime.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import * as f from './fixtures/errors.ts';
import { hermesMessage } from './hermes.ts';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadProgram } from '../packages/xtrjs/src/compiler/frontend.ts';
import { checkSubset } from '../packages/xtrjs/src/compiler/subset.ts';
import { emitRust } from '../packages/xtrjs/src/compiler/emit.ts';
import { emit, emitFile, rsF64, runRust } from './support.ts';

const filePath = fileURLToPath(new URL('./fixtures/errors.ts', import.meta.url));

const bitsHex = (x: number) => new DataView(new Float64Array([x]).buffer).getBigUint64(0, true).toString(16).padStart(16, '0');
const hexUtf8 = (s: string) => Buffer.from(s, 'utf8').toString('hex');

/** The same that `TsnShow` prints in Rust: `ok <value>` or `throw <class> <message in UTF-8 hex, or - if it has none>`. */
function js(fn: () => unknown, ty: 'f64' | 'i32' | 'void'): string {
  try {
    const v = fn();
    return ty === 'f64' ? `ok ${bitsHex(v as number)}` : ty === 'void' ? 'ok' : `ok ${v}`;
  } catch (e) {
    if (!(e instanceof Error)) return `throw non-error ${String(e)}`;
    return `throw ${e.name} ${Object.hasOwn(e, 'message') ? hexUtf8(hermesMessage(e.message)) : '-'}`;
  }
}

const SHOW = `
trait TsnShow { fn show(self) -> String; }
impl TsnShow for f64 { fn show(self) -> String { format!("ok {:016x}", self.to_bits()) } }
impl TsnShow for i32 { fn show(self) -> String { format!("ok {}", self) } }
impl TsnShow for () { fn show(self) -> String { "ok".to_string() } }
impl<T: TsnShow> TsnShow for Result<T, TsnErr> {
    fn show(self) -> String {
        match self {
            Ok(v) => v.show(),
            Err(e) => format!("throw {} {}", e.name(), e.message_utf8().map(|m| m.bytes().map(|b| format!("{:02x}", b)).collect::<String>()).unwrap_or("-".to_string())),
        }
    }
}
`;

type CaseE = { rs: string; js: string };

function compareCases(code: string, cases: CaseE[]): string[] {
  const out = runRust(code + SHOW, cases.map((c) => `println!("{}", ${c.rs});`).join('\n')).trim().split('\n');
  return cases.flatMap((c, i) => (out[i] === c.js ? [] : [`${c.rs}: js=«${c.js}» rust=«${out[i]}»`]));
}

/** Diagnostics as the compiler gives them: TypeScript, the subset rules and then emission. */
function diagnosticsOf(src: string) {
  const dir = mkdtempSync(join(tmpdir(), 'tsn-'));
  const file = join(dir, 'prog.ts');
  writeFileSync(file, src);
  const { program, diagnostics } = loadProgram([file]);
  const sub = checkSubset(program);
  return [...diagnostics, ...sub, ...(sub.length ? [] : emitRust(program).diagnostics)];
}

const arr = (xs: number[]) => `&[${xs.map(rsF64).join(', ')}]`;

test('throw, try/catch/finally and instanceof give the same as Node (value, or class and message of the error)', () => {
  const { code, diagnostics } = emitFile(filePath);
  assert.deepEqual(diagnostics, []);
  const cases: CaseE[] = [];
  const add = (rs: string, fn: () => unknown, ty: 'f64' | 'i32' | 'void') => cases.push({ rs: `(${rs}).show()`, js: js(fn, ty) });
  for (const x of [4, 0, -0, -1, Infinity, -Infinity]) {
    add(`checkedSqrt(${rsF64(x)})`, () => f.checkedSqrt(x), 'f64');
    add(`deep(${rsF64(x)})`, () => f.deep(x), 'f64');
    add(`optionalBinding(${rsF64(x)})`, () => f.optionalBinding(x), 'i32');
    add(`callsVoid(${rsF64(x)})`, () => f.callsVoid(x), 'f64');
    add(`{ let mut o = vec![7.0_f64]; voidThrows(${rsF64(x)}, &mut o) }`, () => f.voidThrows(x, new Float64Array([7])), 'void');
  }
  for (const x of [0.5, 1, 2, 64, 1e6, -3]) add(`inCondition(${rsF64(x)})`, () => f.inCondition(x), 'i32');
  for (let k = -1; k <= 11; k++) {
    add(`kinds(${k})`, () => f.kinds(k), 'i32');
    add(`classify(${k})`, () => f.classify(k), 'i32');
    add(`rethrow(${k})`, () => f.rethrow(k), 'f64');
    // The finally runs before the error leaves: the `out` counter is visible on both sides.
    cases.push({
      rs: `{ let mut o = vec![0.0_f64]; let r = uncaught(${k}, &mut o).show(); format!("{} {}", r, o[0]) }`,
      js: (() => {
        const o = new Float64Array(1);
        return `${js(() => f.uncaught(k, o), 'i32')} ${o[0]}`;
      })(),
    });
  }
  for (let n = 0; n <= 3; n++) {
    for (let mode = 0; mode <= 6; mode++) add(`flow(${n}, ${mode})`, () => f.flow(n, mode), 'f64');
    add(`nestedFinally(${n})`, () => f.nestedFinally(n), 'f64');
  }
  for (let mode = 0; mode <= 3; mode++) {
    add(`finallyOverrides(${mode})`, () => f.finallyOverrides(mode), 'i32');
    add(`finallyBreak(${mode})`, () => f.finallyBreak(mode), 'i32');
  }
  for (const n of [-5, -1, 0, 3]) {
    add(`negLength(${n})`, () => f.negLength(n), 'i32');
    add(`reduceEmpty(${n})`, () => f.reduceEmpty(n), 'i32');
    add(`uncaughtLength(${n})`, () => f.uncaughtLength(n), 'f64');
    add(`catchInLoop(${n})`, () => f.catchInLoop(n), 'i32');
  }
  for (const off of [-1, 0, 1, 2, 3]) add(`setOffset(${off})`, () => f.setOffset(off), 'f64');
  for (const xs of [[], [4, 9, 16], [4, -1, 16], [-1], [1, 4, -2, 9]]) {
    add(`inCallback(${arr(xs)})`, () => f.inCallback(new Float64Array(xs)), 'f64');
    add(`callbackFinally(${arr(xs)})`, () => f.callbackFinally(new Float64Array(xs)), 'f64');
    add(`namedComparator(${arr([...xs, 1])})`, () => f.namedComparator(new Float64Array([...xs, 1])), 'f64');
  }
  for (const xs of [[3, 1, 2], [3, NaN, 2], [NaN], [5, 4, 3, 2, 1, NaN]]) add(`inComparator(${arr(xs)})`, () => f.inComparator(new Float64Array(xs)), 'f64');
  for (const [xs, w] of [[[3, 1, 2], [4, 9]], [[3, 1, 2], [4, -9]], [[1], [-1]], [[2, 1], []]]) {
    add(`nestedInComparator(${arr(xs)}, ${arr(w)})`, () => f.nestedInComparator(new Float64Array(xs), new Float64Array(w)), 'f64');
  }
  for (const k of [0, 1, 2]) for (const x of [4, -4, 1e6]) add(`inSwitch(${k}, ${rsF64(x)})`, () => f.inSwitch(k, x), 'f64');
  assert.deepEqual(compareCases(code, cases), []);
});

test('only a function that can throw without catching returns Result (the rest pay nothing)', () => {
  const { code } = emitFile(filePath);
  const signature = (n: string) => new RegExp(`fn ${n}\\(.*\\) -> (.*) \\{`).exec(code)?.[1];
  assert.equal(signature('checkedSqrt'), 'Result<f64, TsnErr>');
  assert.equal(signature('deep'), 'Result<f64, TsnErr>');
  assert.equal(signature('classify'), 'i32');
  assert.equal(signature('optionalBinding'), 'i32');
  assert.equal(signature('rethrow'), 'f64');
  assert.equal(signature('negLength'), 'i32');
  assert.equal(signature('uncaughtLength'), 'Result<f64, TsnErr>');
  assert.equal(signature('inComparator'), 'f64');
  assert.equal(signature('namedComparator'), 'Result<f64, TsnErr>');
  assert.equal(signature('voidThrows'), 'Result<(), TsnErr>');
  // `new T(a.length)` and `new T(3)` cannot throw: a function that only does that keeps its signature.
  const r = emit('export function f(a: Float64Array): Float64Array { const b: Float64Array = new Float64Array(3); return new Float64Array(a.length); }');
  assert.deepEqual(r.diagnostics, []);
  assert.match(r.code, /pub fn f\(mut a: &\[f64\]\) -> Vec<f64> \{/);
});

test('a sort whose comparator throws does not touch the array (a copy is sorted, as in the spec)', () => {
  const src = `export function f(a: Float64Array): f64 {
  try { a.sort((x, y) => { if (x === 2 || y === 2) throw new Error("two"); return x - y; }); } catch { return a[0] * 100 + a[1] * 10 + a[2]; }
  return -1;
}`;
  const { code, diagnostics } = emit(src);
  assert.deepEqual(diagnostics, []);
  const out = runRust(code, 'let mut v = vec![3.0_f64, 1.0, 2.0]; println!("{}", f(&mut v));').trim();
  const a = new Float64Array([3, 1, 2]);
  let jsRes = -1;
  try {
    a.sort((x, y) => {
      if (x === 2 || y === 2) throw new Error('two');
      return x - y;
    });
  } catch {
    jsRes = a[0] * 100 + a[1] * 10 + a[2];
  }
  assert.equal(out, String(jsRes));
  assert.equal(out, '312');
});

// [code, source, marker whose column is expected]
const rejections: [string, string, string][] = [
  ['TSN009', 'export function f(): f64 { throw 1; }', '1;'],
  ['TSN009', 'export function f(x: f64): f64 { throw x; }', 'x;'],
  ['TSN048', 'export function f(): i32 { try { return 1; } catch (e) { const g = e; return 0; } }', 'e; return 0'],
  ['TSN048', 'export function f(): i32 { try { return 1; } catch (e) { if (e instanceof Error) return e.stack!.length; return 0; } }', 'e.stack'],
  ['TSN048', 'export function f(a: Float64Array): boolean { return a instanceof Float64Array; }', 'a instanceof'],
  ['TSN048', 'export function f(): i32 { try { return 1; } catch (e) { return e instanceof Float64Array ? 1 : 0; } }', 'Float64Array ?'],
  ['TSN049', 'export function f(): i32 { const e = new Error("x"); return 0; }', 'new Error'],
  ['TSN049', 'export function f(): i32 { const e = RangeError("x"); return 0; }', 'RangeError("x")'],
  ['TSN049', 'export function f(): i32 { throw new Error("x", { cause: 1 }); }', '{ cause'],
  ['TSN049', 'export function f(): i32 { throw new AggregateError([]); }', 'new AggregateError'],
  ['TSN013', 'export function f(n: f64): i32 { throw new Error(n > 0); }', 'n > 0'],
];

for (const [codeOf, src, marker] of rejections) {
  test(`${codeOf}: «${src.slice(src.indexOf('{') + 2, src.indexOf('{') + 70)}»`, () => {
    const d = diagnosticsOf(src).find((x) => x.code.startsWith('TSN'));
    assert.ok(d, `expected ${codeOf}`);
    assert.equal(d.code, codeOf, d.message);
    if (!src.includes('\n')) assert.equal(d.col, src.indexOf(marker) + 1, d.message);
  });
}

test('catch (e: unknown), literal and computed messages, e.message and e.name are valid', () => {
  assert.deepEqual(diagnosticsOf('export function f(): i32 { try { throw new Error(\'a\'); } catch (e: unknown) { return e instanceof Error ? 1 : 0; } }'), []);
  assert.deepEqual(diagnosticsOf('export function f(): i32 { throw TypeError(`literal`); }'), []);
  assert.deepEqual(diagnosticsOf('export function f(n: f64): i32 { throw new Error(`n = ${n}` + "a\\0b"); }'), []);
  assert.deepEqual(diagnosticsOf('export function f(): string { try { return "1"; } catch (e) { return (e as Error).name + (e instanceof Error ? e.message : ""); } }'), []);
});
