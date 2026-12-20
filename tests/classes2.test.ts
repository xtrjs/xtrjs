// Classes, second batch: each function of tests/fixtures/classes2.ts runs in Node and in Rust with the same
// inputs and the results are compared (f64 bit for bit, strings UTF-16 unit by unit, the error if any); plus the
// rejections, with their code.
import '../packages/xtrjs/types/runtime.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as f from './fixtures/classes2.ts';
import { loadProgram } from '../packages/xtrjs/src/compiler/frontend.ts';
import { checkSubset } from '../packages/xtrjs/src/compiler/subset.ts';
import { emitRust } from '../packages/xtrjs/src/compiler/emit.ts';
import { emit, emitFile, rsF64, runRust } from './support.ts';
import { rsStrLit } from '../packages/xtrjs/src/compiler/strings.ts';

const filePath = fileURLToPath(new URL('./fixtures/classes2.ts', import.meta.url));

const hex = (s: string) => Array.from({ length: s.length }, (_, i) => s.charCodeAt(i).toString(16)).join('.');
const bits = (x: number) => new DataView(new Float64Array([x]).buffer).getBigUint64(0, true).toString(16).padStart(16, '0');

function display(v: unknown): string {
  if (typeof v === 'string') return `s:${hex(v)}`;
  if (typeof v === 'number') return `f:${bits(v)}`;
  if (typeof v === 'boolean') return `b:${v}`;
  if (v === undefined) return 'u';
  return `?${String(v)}`;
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

type Case = { rs: string; js: string };
function compareCases(code: string, cases: Case[]): string[] {
  const out = runRust(code + SHOW, cases.map((c) => `println!("{}", (${c.rs}).show());`).join('\n')).trim().split('\n');
  return cases.flatMap((c, i) => (out[i] === c.js ? [] : [`${c.rs.slice(0, 160)}: js=«${c.js}» rust=«${out[i]}»`]));
}

function diagnosticsOf(src: string) {
  const dir = mkdtempSync(join(tmpdir(), 'tsn-'));
  const file = join(dir, 'prog.ts');
  writeFileSync(file, src);
  const { program, diagnostics } = loadProgram([file]);
  const sub = checkSubset(program);
  return [...diagnostics, ...sub, ...(sub.length ? [] : emitRust(program).diagnostics)];
}

test('classes2: the fixture compiles without diagnostics', () => {
  const r = emitFile(filePath);
  assert.deepEqual(r.diagnostics.map((d) => `${d.line} ${d.code} ${d.message}`), []);
});

test('classes2: Node and Rust give the same', () => {
  const { code, diagnostics } = emitFile(filePath);
  assert.deepEqual(diagnostics, []);
  const cases: Case[] = [];
  for (const x of [0, 1.5, -3, NaN, 1e300]) cases.push({ rs: `increments(${rsF64(x)})`, js: js(() => f.increments(x)) });
  for (const n of [0, 1, 4]) cases.push({ rs: `incrementsInLoops(${n})`, js: js(() => f.incrementsInLoops(n)) });
  for (const n of [0, 1, 5, 12]) cases.push({ rs: `stacks(${n})`, js: js(() => f.stacks(n)) });
  for (const w of [0, 2, -1.5]) cases.push({ rs: `boxes(${rsF64(w)})`, js: js(() => f.boxes(w)) });
  for (const n of [0, 1, 7, 30]) cases.push({ rs: `treeNodes(${n})`, js: js(() => f.treeNodes(n)) });
  for (const n of [0, 1, 4, 9]) cases.push({ rs: `series(${n})`, js: js(() => f.series(n)) });
  for (const xs of [[], ['a'], ['a', 'b', 'a', 'c', 'b', 'a']]) cases.push({ rs: `frequencies(&vec![${xs.map((x) => rsStrLit(x)).join(', ')}])`, js: js(() => f.frequencies(xs)) });
  for (const n of [1, 2, 5]) cases.push({ rs: `cyclicGraph(${n})`, js: js(() => f.cyclicGraph(n)) });
  for (const n of [1, 3, 200000]) cases.push({ rs: `longString(${n})`, js: js(() => f.longString(n)) });
  for (const xs of [[], ['a'], ['a', 'b', 'a']]) cases.push({ rs: `recordList(&vec![${xs.map((x) => rsStrLit(x)).join(', ')}])`, js: js(() => f.recordList(xs)) });
  for (const n of [0, 1, 3, 6]) cases.push({ rs: `queues(${n})`, js: js(() => f.queues(n)) });
  for (const k of [0, 2, -1.25]) cases.push({ rs: `superAssign(${rsF64(k)})`, js: js(() => f.superAssign(k)) });
  assert.deepEqual(compareCases(code, cases), []);
});

test('classes2: cycles through collection fields are broken when the exported call ends', () => {
  const { code } = emitFile(filePath);
  const main = [
    'let _ = cyclicGraph(5); println!("{}", tsn_cycles_alive());',
    '{ let _m = tsn_cycles_mark(); let _ = cyclicGraph(5); let _ = longString(1000); } println!("{}", tsn_cycles_alive());',
  ].join('\n');
  assert.deepEqual(runRust(code, main).trim().split('\n'), ['5', '5']);
});

const REJECTIONS: [string, string, string][] = [
  ['TS2855', 'reading super.x of a field (TypeScript rejects it: undefined in JS)', `class A { x: f64 = 1; }
class B extends A { m(): f64 { return super.x; } }
export function f(): f64 { return new B().m(); }`],
  ['TS2855', 'super.x += … on a field', `class A { x: f64 = 1; }
class B extends A { m(): void { super.x += 1; } }
export function f(): f64 { const b = new B(); b.m(); return b.x; }`],
  ['TSN061', 'super.x = … with an accessor without a setter', `class A { get x(): f64 { return 1; } }
class B extends A { set x(v: f64) { } get x(): f64 { return 2; } m(): void { super.x = 1; } }
export function f(): f64 { const b = new B(); b.m(); return b.x; }`],
  // Module state (TSN064): a mutable static field, a static object, a static block, a top-level `let`.
  ['TSN064', 'mutable static field', `class A { static n: f64 = 0; static inc(): f64 { A.n++; return A.n; } }
export function f(): f64 { return A.inc(); }`],
  ['TSN064', 'static field without readonly or a value', `class A { static n: f64; }
export function f(): f64 { return 1; }`],
  ['TSN064', 'static constant that is an object', `class P { x: f64 = 0; static readonly ORIGIN = new P(); }
export function f(): f64 { return P.ORIGIN.x; }`],
  ['TSN064', 'static constant that is an array', `class P { static readonly XS: f64[] = [1, 2]; }
export function f(): f64 { return 1; }`],
  ['TSN064', 'static block', `class A { static { } }
export function f(): f64 { return 1; }`],
  ['TSN064', 'top-level let', `let n: f64 = 0;
export function f(): f64 { return 1; }`],
  ['TSN019', 'top-level var', `var n: f64 = 0;
export function f(): f64 { return 1; }`],
  ['TSN102', 'top-level const with a call (pending)', `const n: f64 = Math.sqrt(2);
export function f(): f64 { return n; }`],
  ['TSN061', 'numeric static constant that is not a literal (pending)', `class A { static readonly K: f64 = 2 * 3; }
export function f(): f64 { return A.K; }`],
  // Collection fields: borrows that would overlap (TSN065) and parts used as standalone values (TSN017).
  ['TSN065', 'push inside a for … of over a field of records', `type P = { x: f64 };
class A { xs: P[] = [{ x: 1 }]; m(): void { for (const v of this.xs) this.xs.push({ x: v.x }); } }
export function f(): f64 { new A().m(); return 1; }`],
  ['TSN032', 'reassigning the field inside a for … of over it', `class A { xs: f64[] = [1]; m(): void { for (const v of this.xs) this.xs = [v]; } }
export function f(): f64 { new A().m(); return 1; }`],
  ['TSN065', 'forEach that calls a method that changes the field', `class A { xs: f64[] = [1]; add(v: f64): void { this.xs.push(v); } m(): void { this.xs.forEach((v) => this.add(v)); } }
export function f(): f64 { new A().m(); return 1; }`],
  ['TSN065', 'sort with a comparator that reads the field', `class A { xs: f64[] = [2, 1]; m(): void { this.xs.sort((a, b) => a - b + this.xs.length); } }
export function f(): f64 { new A().m(); return 1; }`],
  ['TSN065', 'a function that receives the field and changes it through the instance', `class A { xs: f64[] = [1]; }
function g(a: A, ys: f64[]): f64 { a.xs.push(1); return ys.length; }
export function f(): f64 { const a = new A(); return g(a, a.xs); }`],
  ['TSN017', 'returning a collection field', `class A { xs: f64[] = []; get(): f64[] { return this.xs; } }
export function f(): f64 { return new A().get().length; }`],
  ['TSN017', 'storing a collection field in a variable', `class A { xs: f64[] = []; }
export function f(): f64 { const a = new A(); const ys: f64[][] = [a.xs]; return ys.length; }`],
  ['TSN017', 'storing a record field in another', `type P = { x: f64 };
class A { p: P = { x: 1 }; q: P = { x: 2 }; m(): void { this.q = this.p; } }
export function f(): f64 { const a = new A(); a.m(); return a.q.x; }`],
  ['TS2565', 'using a collection field in the constructor before assigning it (TypeScript)', `class A { xs: f64[]; constructor() { this.xs.push(1); this.xs = []; } }
export function f(): f64 { return new A().xs.length; }`],
  ['TSN065', 'writing an element with a value that replaces the field', `class A { xs: f64[] = [1]; updated(): f64 { this.xs = [5]; return 2; } m(): void { this.xs[0] = this.updated(); } }
export function f(): f64 { const a = new A(); a.m(); return a.xs[0]; }`],
  ['TSN065', 'push with an argument that replaces the field', `class A { xs: f64[] = [1]; updated(): f64 { this.xs = [5]; return 2; } m(): void { this.xs.push(this.updated()); } }
export function f(): f64 { const a = new A(); a.m(); return a.xs.length; }`],
  ['TSN065', 'writing inside an element with a value that changes the field', `class A { fs: f64[][] = [[1]]; put(): f64 { this.fs[0] = [7]; return 2; } m(): void { this.fs[0][0] = this.put(); } }
export function f(): f64 { const a = new A(); a.m(); return a.fs[0][0]; }`],
  ['TSN006', 'a class expression', `const C = class { x: f64 = 1; };
export function f(): f64 { return new C().x; }`],
  ['TSN061', 'an optional collection field', `class A { xs?: f64[]; }
export function f(): f64 { return 1; }`],
  ['TSN061', 'a Map | undefined field', `class A { m: Map<string, f64> | undefined = undefined; }
export function f(): f64 { return 1; }`],
];

for (const [codeOf, what, src] of REJECTIONS) {
  test(`classes2: ${what} is ${codeOf}`, () => {
    const ds = diagnosticsOf(src);
    assert.ok(ds.some((d) => d.code === codeOf), `expected ${codeOf}, got ${JSON.stringify(ds.map((d) => `${d.code} ${d.message}`))}`);
  });
}

test('generics: a generic function or class is no longer TSN011/TSN006 (one copy per type, tests/generics.test.ts)', () => {
  assert.deepEqual(emit('function id<T>(x: T): T { return x; }\nexport function f(a: f64): f64 { return id(a); }').diagnostics, []);
  assert.deepEqual(emit('class Box<T> { v: T; constructor(v: T) { this.v = v; } }\nexport function f(): f64 { return new Box<f64>(1).v; }').diagnostics, []);
});
