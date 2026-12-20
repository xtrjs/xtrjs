// Classes: each function in tests/fixtures/classes.ts runs in Node and in Rust with the same inputs and the
// results are compared (f64 bit by bit, strings UTF-16 unit by unit, the error if there is one).
import '../packages/xtrjs/types/runtime.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import * as f from './fixtures/classes.ts';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { rsStrLit } from '../packages/xtrjs/src/compiler/strings.ts';
import { loadProgram } from '../packages/xtrjs/src/compiler/frontend.ts';
import { checkSubset } from '../packages/xtrjs/src/compiler/subset.ts';
import { emitRust } from '../packages/xtrjs/src/compiler/emit.ts';
import { emitFile, rsF64, runRust } from './support.ts';

const filePath = fileURLToPath(new URL('./fixtures/classes.ts', import.meta.url));

const hex = (s: string) => Array.from({ length: s.length }, (_, i) => s.charCodeAt(i).toString(16)).join('.');
const bits = (x: number) => new DataView(new Float64Array([x]).buffer).getBigUint64(0, true).toString(16).padStart(16, '0');

/** The same that `TsnShow` prints in Rust. */
export function display(v: unknown): string {
  if (typeof v === 'string') return `s:${hex(v)}`;
  if (typeof v === 'number') return `f:${bits(v)}`;
  if (typeof v === 'boolean') return `b:${v}`;
  if (v === undefined) return 'u';
  return `?${String(v)}`;
}
export function js(fn: () => unknown): string {
  try {
    return display(fn());
  } catch (e) {
    if (!(e instanceof Error)) return `throw ${String(e)}`;
    return `throw ${e.name} ${hex(e.message)}`;
  }
}

export const SHOW = `
fn tsn_hex(s: &[u16]) -> String { s.iter().map(|u| format!("{:x}", u)).collect::<Vec<_>>().join(".") }
trait TsnShow { fn show(self) -> String; }
impl TsnShow for TsnStr { fn show(self) -> String { format!("s:{}", tsn_hex(&self)) } }
impl TsnShow for f64 { fn show(self) -> String { format!("f:{:016x}", self.to_bits()) } }
impl TsnShow for i32 { fn show(self) -> String { format!("f:{:016x}", (self as f64).to_bits()) } }
impl TsnShow for bool { fn show(self) -> String { format!("b:{}", self) } }
impl TsnShow for () { fn show(self) -> String { "u".to_string() } }
impl<T: TsnShow> TsnShow for Result<T, TsnErr> {
    fn show(self) -> String {
        match self { Ok(v) => v.show(), Err(e) => format!("throw {} {}", e.name(), e.message().map(|m| tsn_hex(m)).unwrap_or_default()) }
    }
}
`;

export type CaseC = { rs: string; js: string };

export function compareCases(code: string, cases: CaseC[]): string[] {
  const out = runRust(code + SHOW, cases.map((c) => `println!("{}", (${c.rs}).show());`).join('\n')).trim().split('\n');
  return cases.flatMap((c, i) => (out[i] === c.js ? [] : [`${c.rs.slice(0, 160)}: js=«${c.js}» rust=«${out[i]}»`]));
}

const S = rsStrLit;
const vecI32 = (xs: number[]) => `vec![${xs.map((x) => `${x}_i32`).join(', ')}]`;

test('the fixture classes compile without diagnostics', () => {
  const r = emitFile(filePath);
  assert.deepEqual(r.diagnostics.map((d) => `${d.code} ${d.message}`), []);
});

test('classes: Node and Rust give the same', async () => {
  const { code, diagnostics } = emitFile(filePath);
  assert.deepEqual(diagnostics, []);
  const cases: CaseC[] = [];
  for (const [a, b] of [[3, 4], [0, 0], [-1.5, 2], [1e300, 1e300], [NaN, 1]]) cases.push({ rs: `vectors(${rsF64(a)}, ${rsF64(b)})`, js: js(() => f.vectors(a, b)) });
  for (const t of [0, 1, 5, 40]) cases.push({ rs: `alias(${t})`, js: js(() => f.alias(t)) });
  for (const n of [0, 1, 10, 60]) cases.push({ rs: `list(${n})`, js: js(() => f.list(n)) });
  for (const n of [0, 3, 7]) cases.push({ rs: `cycle(${n})`, js: js(() => f.cycle(n)) });
  for (const k of [1, 2.5, 0]) cases.push({ rs: `figures(${rsF64(k)})`, js: js(() => f.figures(k)) });
  for (const xs of [[], [5], [5, 3, 8, 1, 4, 7, 9, 2, 6], [1, 2, 3, 4, 5]]) cases.push({ rs: `tree(&${vecI32(xs)})`, js: js(() => f.tree(xs)) });
  for (const [n, m] of [[0, 1], [1, 0], [6, 5], [10, 100]]) cases.push({ rs: `inventory(${n}, ${rsF64(m)})`, js: js(() => f.inventory(n, m)) });
  for (const n of [0, 300000]) cases.push({ rs: `long_(${n})`, js: js(() => f.long_(n)) });
  for (const k of [1, -1, 0]) cases.push({ rs: `optionals(${rsF64(k)})`, js: js(() => f.optionals(k)) });
  for (const n of [0, 3, 9]) cases.push({ rs: `parallel(${n})`, js: display(await f.parallel(n)) });
  for (const v of [20, -500, 0, NaN]) cases.push({ rs: `temperatures(${rsF64(v)})`, js: js(() => f.temperatures(v)) });
  assert.deepEqual(compareCases(code, cases), []);
});

void S;

/** The diagnostic codes of `src` (TypeScript, the subset rules and emission). */
export function diagnosticsOf(src: string) {
  const dir = mkdtempSync(join(tmpdir(), 'tsn-'));
  const file = join(dir, 'prog.ts');
  writeFileSync(file, src);
  const { program, diagnostics } = loadProgram([file]);
  const sub = checkSubset(program);
  return [...diagnostics, ...sub, ...(sub.length ? [] : emitRust(program).diagnostics)];
}
function codes(src: string): string[] {
  return diagnosticsOf(src).map((d) => d.code);
}

const REJECTIONS: [string, string, string][] = [
  ['TSN060', 'reading a field before assigning it', `class A { x: f64; y: f64; constructor() { this.y = 1; const z: f64 = this.y; this.x = z; } m(): f64 { return this.x; } }
class B { x: f64; constructor() { this.x = this.x + 1; } }
export function f(): f64 { return new B().x + new A().m(); }`],
  ['TSN060', 'calling a method before assigning all the fields', `class A { x: f64; y: f64; constructor() { this.x = 1; this.y = this.twice(); } twice(): f64 { return this.y * 2; } }
export function f(): f64 { return new A().y; }`],
  ['TSN060', 'this escapes the constructor when a subclass declares fields', `class A { x: f64 = 1; constructor() { registers(this); } }
class B extends A { y: f64 = 2; }
function registers(a: A): void { }
export function f(): f64 { return new B().y; }`],
  ['TSN061', 'x!: T', `class A { x!: f64; }
export function f(): f64 { return new A().x; }`],
  ['TSN064', 'mutable static field', `class A { static n: f64 = 0; }
export function f(): f64 { return 1; }`],
  ['TSN061', 'optional field of array type', `class A { xs?: f64[]; }
export function f(): f64 { return 1; }`],
  ['TSN064', 'static block', `class A { static { } }
export function f(): f64 { return 1; }`],
  ['TSN061', 'parameter properties', `class A { constructor(public x: f64) {} }
export function f(): f64 { return new A(1).x; }`],
  ['TSN061', 'assigning an accessor without a setter', `class A { get v(): f64 { return 1; } }
export function f(): f64 { const a = new A(); a.v = 2; return a.v; }`],
  ['TSN063', 'an instance in the signature of an export', `class A { x: f64 = 1; }
export function f(a: A): f64 { return a.x; }`],
  ['TSN063', 'returning an instance from an export', `class A { x: f64 = 1; }
export function f(): A { return new A(); }`],
  ['TSN050', 'console.log of an instance', `class A { x: f64 = 1; }
export function f(): f64 { console.log(new A()); return 1; }`],
  ['TSN006', 'class expression', `const A = class { x: f64 = 1; };
export function f(): f64 { return 1; }`],
  ['TSN006', 'class inside a function', `export function f(): f64 { class A { x: f64 = 1; } return new A().x; }`],
  ['TSN013', 'overriding with other types', `class A { m(x: f64): f64 { return x; } }
class B extends A { m(x: i32): f64 { return 1; } }
export function f(): f64 { return new B().m(1); }`],
  ['TSN045', 'an instance inside a record', `class A { x: f64 = 1; }
type R = { a: A };
export function f(): f64 { return 1; }`],
  ['TSN062', 'a method in an error class', `class E extends Error { m(): f64 { return 1; } }
export function f(): f64 { throw new E(); }`],
  ['TSN062', 'console in the constructor of an error class', `class E extends Error { constructor(s: string) { super(s); console.log(s); } }
export function f(): f64 { throw new E('x'); }`],
  ['TSN062', 'a function of the file in the constructor of an error class', `function g(): string { return 'a'; }
class E extends Error { constructor() { super(g()); } }
export function f(): f64 { throw new E(); }`],
  ['TSN062', 'this as a value in an error class', `class E extends Error { constructor() { super(); const k = this; } }
export function f(): f64 { throw new E(); }`],
  ['TSN062', 'a message field in an error class', `class E extends Error { message: string = 'x'; }
export function f(): f64 { throw new E(); }`],
  ['TSN062', 'an array parameter in an error class', `class E extends Error { constructor(xs: f64[]) { super(); } }
export function f(): f64 { throw new E([]); }`],
  ['TSN049', 'an instance of an error class outside a throw', `class E extends Error { }
export function f(): f64 { const e = new E('x'); return 1; }`],
];

for (const [codeOf, what, src] of REJECTIONS) {
  test(`classes: ${what} is ${codeOf}`, () => {
    const cs = codes(src);
    assert.ok(cs.includes(codeOf), `expected ${codeOf}, got ${JSON.stringify(diagnosticsOf(src).map((d) => `${d.code} ${d.message}`))}`);
  });
}

test('cycles: without a mark, a cycle of instances stays alive; the mark of each exported call (ffi.rs) breaks it on finishing', () => {
  const { code } = emitFile(filePath);
  const main = [
    'let _ = cycle(3); println!("{}", tsn_cycles_alive());',
    '{ let _m = tsn_cycles_mark(); let _ = cycle(3); let _ = list(50); } println!("{}", tsn_cycles_alive());',
    '{ let _m = tsn_cycles_mark(); let _ = long_(100000); } println!("{}", tsn_cycles_alive());',
  ].join('\n');
  assert.deepEqual(runRust(code, main).trim().split('\n'), ['2', '2', '2']);
});
