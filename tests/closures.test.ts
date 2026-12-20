// Closures (local functions and functions as values): each exported function of tests/fixtures/closures.ts runs in Node
// and in Rust with the same inputs and the strings are compared code unit by code unit; and the rejections, with their
// code.
import '../packages/xtrjs/types/runtime.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as f from './fixtures/closures.ts';
import { loadProgram } from '../packages/xtrjs/src/compiler/frontend.ts';
import { checkSubset } from '../packages/xtrjs/src/compiler/subset.ts';
import { emitRust } from '../packages/xtrjs/src/compiler/emit.ts';
import { emitFile, rsF64, rsVec, runRust } from './support.ts';
import { rsStrLit } from '../packages/xtrjs/src/compiler/strings.ts';

const filePath = fileURLToPath(new URL('./fixtures/closures.ts', import.meta.url));

const hex = (s: string) => Array.from({ length: s.length }, (_, i) => s.charCodeAt(i).toString(16)).join('.');

function js(fn: () => string): string {
  try {
    return `s:${hex(fn())}`;
  } catch (e) {
    return e instanceof Error ? `throw ${e.name} ${hex(e.message)}` : `throw ${String(e)}`;
  }
}

const SHOW = `
fn tsn_hex(s: &[u16]) -> String { s.iter().map(|u| format!("{:x}", u)).collect::<Vec<_>>().join(".") }
trait TsnShow { fn show(self) -> String; }
impl TsnShow for TsnStr { fn show(self) -> String { format!("s:{}", tsn_hex(&self)) } }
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

export function diagnosticsOf(src: string) {
  const dir = mkdtempSync(join(tmpdir(), 'tsn-'));
  const file = join(dir, 'prog.ts');
  writeFileSync(file, src);
  const { program, diagnostics } = loadProgram([file]);
  const sub = checkSubset(program);
  return [...diagnostics, ...sub, ...(sub.length ? [] : emitRust(program).diagnostics)];
}

test('closures: the fixture compiles without diagnostics', () => {
  assert.deepEqual(checkSubset(loadProgram([filePath]).program).map((d) => `${d.line} ${d.code} ${d.message}`), []);
  const r = emitFile(filePath);
  assert.deepEqual(r.diagnostics.map((d) => `${d.line} ${d.code} ${d.message}`), []);
});

test('closures: Node and Rust give the same', async () => {
  const { code, diagnostics } = emitFile(filePath);
  assert.deepEqual(diagnostics, []);
  const cases: Case[] = [];
  const arr = (xs: number[]) => `&${rsVec('f64', xs)}[..]`;
  for (const [a, n, s] of [[0, 0, ''], [1.5, 3, 'ab'], [NaN, 7, 'x'], [-0, 12, '😀'], [-2, 1, 'z']] as const) {
    cases.push({ rs: `locales(${rsF64(a)}, ${n}, ${rsStrLit(s)})`, js: js(() => f.locales(a, n, s)) });
    cases.push({ rs: `hoisted(${n})`, js: js(() => f.hoisted(n)) });
    cases.push({ rs: `recursion(${n})`, js: js(() => f.recursion(n)) });
    cases.push({ rs: `nested(${rsF64(a)})`, js: js(() => f.nested(a)) });
    cases.push({ rs: `shadows(${rsF64(a)})`, js: js(() => f.shadows(a)) });
    cases.push({ rs: `callbacks(${arr([a, 1, n, -3])}, ${rsF64(a)})`, js: js(() => f.callbacks(new Float64Array([a, 1, n, -3]), a)) });
    cases.push({ rs: `objects(${n})`, js: js(() => f.objects(n)) });
    cases.push({ rs: `methods(${rsF64(a)})`, js: js(() => f.methods(a)) });
    cases.push({ rs: `errors(${rsF64(a)})`, js: js(() => f.errors(a)) });
    cases.push({ rs: `iterations(${n})`, js: js(() => f.iterations(n)) });
    cases.push({ rs: `values(${rsF64(a)}, ${rsStrLit(s)})`, js: js(() => f.values(a, s)) });
    cases.push({ rs: `state(${rsF64(a)}, ${n})`, js: js(() => f.state(a, n)) });
    cases.push({ rs: `inLoop(${n})`, js: js(() => f.inLoop(n)) });
    cases.push({ rs: `borders(${rsF64(a)})`, js: js(() => f.borders(a)) });
    cases.push({ rs: `generics(${rsF64(a)}, ${rsStrLit(s)})`, js: js(() => f.generics(a, s)) });
    // Natively an async export is a plain function (the bridge runs it on a worker thread).
    cases.push({ rs: `asyncFn(${rsF64(a)})`, js: `s:${hex(await f.asyncFn(a))}` });
    cases.push({ rs: `compoundOrder(${rsF64(a)})`, js: js(() => f.compoundOrder(a)) });
    cases.push({ rs: `sharedOnes(${rsF64(a)})`, js: js(() => f.sharedOnes(a)) });
    cases.push({ rs: `shared2(${rsF64(a)})`, js: js(() => f.shared2(a)) });
    cases.push({ rs: `withNumber(${rsF64(a)})`, js: js(() => f.withNumber(a)) });
    cases.push({ rs: `optionals(${rsF64(a)})`, js: js(() => f.optionals(a)) });
    // A comparator that returns NaN is inconsistent: each engine sorts its own way (documented difference).
    if (!Number.isNaN(a)) cases.push({ rs: `comparators(${rsF64(a)})`, js: js(() => f.comparators(a)) });
  }
  assert.deepEqual(compareCases(code, cases), []);
});

const REJECTIONS: [string, string, string][] = [
  ['TSN115', 'a function value that reassigns an outer instance', `class N { v: f64 = 0; }
function apply(f: () => void): void { f(); }
export function f(): f64 { let n = new N(); apply(() => { n = new N(); }); return n.v; }`],
  ['TSN115', 'a function value that reads an optional that changes', `function apply(f: () => f64): f64 { return f(); }
export function f(): f64 { let n: f64 | undefined = 1; const g = (): f64 => n ?? 0; const h: () => f64 = g; n = 2; return apply(h); }`],
  ['TSN034', 'a comparator that writes a variable shared with a function value', `function apply(f: () => f64): f64 { return f(); }
export function f(xs: f64[]): f64 { let n = 0; const g = (): f64 => n; xs.sort((a, b) => { n++; return a - b; }); return apply(g); }`],
  ['TSN115', 'a function value that holds an outer array', `function apply(f: () => f64): f64 { return f(); }
export function f(): f64 { const xs: f64[] = [1]; return apply(() => xs[0] ?? 0); }`],
  ['TSN115', 'a for variable that changes inside the body', `type A = { f: () => f64 };
export function f(): f64 { const fs: A[] = []; for (let i: i32 = 0; i < 3; i++) { fs.push({ f: () => f64(i) }); i++; } return fs[0].f(); }`],
  ['TSN116', 'an exported function that takes a function', 'export function f(cb: (x: f64) => f64): f64 { return cb(1); }'],
  ['TSN116', 'an exported function that returns a function', 'export function f(): (x: f64) => f64 { return (x) => x; }'],
  ['TSN116', 'a record with a function in an exported function', `type R = { f: () => f64 };
export function f(r: R): f64 { return r.f(); }`],
  ['TSN116', 'a method of an exported class that takes a function', 'export class K { #n: f64 = 0; apply(f: (x: f64) => f64): f64 { return f(this.#n); } }'],
  ['TSN116', 'an async function that takes a function', `async function g(cb: () => f64): Promise<f64> { return cb(); }
export async function f(): Promise<f64> { return await g(() => 1); }`],
  ['TSN117', 'a local function called before the variable it uses is declared', `export function f(): f64 { const r = g(); let n = 2; function g(): f64 { return n; } return r; }`],
  ['TSN118', 'a function value that can throw', `function apply(f: () => f64): f64 { return f(); }
export function f(): f64 { return apply(() => { throw new Error('x'); }); }`],
  ['TSN118', 'a local function that reassigns an outer array', `export function f(): f64 { let xs: f64[] = []; function g(): void { xs = [1]; } g(); return xs.length; }`],
  ['TSN013', 'comparing functions', `function a(): f64 { return 1; }
export function f(): boolean { const g = a; const h = a; return g === h; }`],
  ['TSN118', 'a generic local function', `export function f(): f64 { function id<T>(x: T): T { return x; } return id(1); }`],
  ['TSN118', 'functions as array elements', `export function f(): f64 { const fs: (() => f64)[] = []; return f64(fs.length); }`],
  ['TSN118', 'the captured variable name shadowed where it is called', `export function f(): f64 { const n = 1; function g(): f64 { return n; } { const n = 5; return g() + n; } }`],
  ['TSN007', 'a named function expression', `function apply(f: () => f64): f64 { return f(); }
export function f(): f64 { return apply(function g(): f64 { return 1; }); }`],
  ['TS7023', 'a recursive arrow without a return type', `export function f(): f64 { const g = (n: f64) => (n > 0 ? g(n - 1) : 0); return g(3); }`],
  ['TSN034', 'a comparator that calls a local function that writes outside', `export function f(xs: f64[]): f64 { let n = 0; const c = (a: f64, b: f64): f64 => { n++; return a - b; }; xs.sort(c); return n; }`],
];

for (const [codeOf, what, src] of REJECTIONS) {
  test(`closures: ${what} is ${codeOf}`, () => {
    const ds = diagnosticsOf(src);
    assert.ok(ds.some((d) => d.code === codeOf), `expected ${codeOf}, got ${JSON.stringify(ds.map((d) => `${d.code} ${d.message}`))}`);
  });
}

test('closures: only variables shared with a function value go in a cell', () => {
  const src = `function apply(f: () => f64): f64 { return f(); }
export function f(xs: f64[]): f64 {
  let loose: f64 = 0;
  xs.forEach((v) => { loose += v; });
  const fixed = loose;
  let shared: f64 = 0;
  const raise = (): f64 => { shared += fixed; return shared; };
  return apply(raise) + apply(() => fixed) + loose;
}`;
  const dir = mkdtempSync(join(tmpdir(), 'tsn-'));
  const file = join(dir, 'prog.ts');
  writeFileSync(file, src);
  const r = emitRust(loadProgram([file]).program);
  assert.deepEqual(r.diagnostics, []);
  assert.match(r.code, /let shared = ::std::rc::Rc::new\(::std::cell::Cell::new\(0_f64\)\);/);
  assert.match(r.code, /let mut loose: f64 = 0_f64;/);
  assert.match(r.code, /let fixed: f64 = loose;/);
});
