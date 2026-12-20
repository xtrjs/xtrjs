// Generics (monomorphization, generics.ts): each function of tests/fixtures/generics.ts runs in Node and in Rust with
// the same inputs and the results are compared (strings UTF-16 unit by unit); plus the rejections, with their code and
// their position in the original file.
import '../packages/xtrjs/types/runtime.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as f from './fixtures/generics.ts';
import { loadProgram } from '../packages/xtrjs/src/compiler/frontend.ts';
import { checkSubset } from '../packages/xtrjs/src/compiler/subset.ts';
import { emitRust } from '../packages/xtrjs/src/compiler/emit.ts';
import { emitFile, rsF64, runRust } from './support.ts';
import { rsStrLit } from '../packages/xtrjs/src/compiler/strings.ts';

const filePath = fileURLToPath(new URL('./fixtures/generics.ts', import.meta.url));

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

function diagnosticsOf(src: string) {
  const dir = mkdtempSync(join(tmpdir(), 'tsn-'));
  const file = join(dir, 'prog.ts');
  writeFileSync(file, src);
  const { program, diagnostics } = loadProgram([file]);
  const sub = checkSubset(program);
  return [...diagnostics, ...sub, ...(sub.length ? [] : emitRust(program).diagnostics)];
}

test('generics: the fixture compiles without diagnostics', () => {
  const r = emitFile(filePath);
  assert.deepEqual(r.diagnostics.map((d) => `${d.line} ${d.code} ${d.message}`), []);
});

test('generics: Node and Rust give the same', () => {
  const { code, diagnostics } = emitFile(filePath);
  assert.deepEqual(diagnostics, []);
  const cases: Case[] = [];
  for (const [a, n, s] of [[0, 0, ''], [1.5, 3, 'ab'], [NaN, -7, 'x'], [-0, 2147483647, '😀']] as const) {
    cases.push({ rs: `functions(${rsF64(a)}, ${n}, ${rsStrLit(s)})`, js: js(() => f.functions(a, n, s)) });
    cases.push({ rs: `callbacks(${rsF64(a)}, ${rsStrLit(s)})`, js: js(() => f.callbacks(a, s)) });
    cases.push({ rs: `classes(${rsF64(a)}, ${n}, ${rsStrLit(s)})`, js: js(() => f.classes(a, n, s)) });
    cases.push({ rs: `structs(${rsF64(a)}, ${n}, ${rsStrLit(s)})`, js: js(() => f.structs(a, n, s)) });
  }
  for (const ws of [[], ['a'], ['a', 'b', 'a', 'c', 'a']]) cases.push({ rs: `index(&vec![${ws.map((w) => rsStrLit(w)).join(', ')}])`, js: js(() => f.index(ws)) });
  assert.deepEqual(compareCases(code, cases), []);
});

const REJECTIONS: [string, string, string][] = [
  ['TSN082', 'a generic exported function', 'export function id<T>(x: T): T { return x; }'],
  ['TSN082', 'type arguments that cannot be known (nothing provides them)', `function z<T>(): T[] { return []; }
export function f(): f64 { const xs = z(); return f64(xs.length); }`],
  ['TSN083', 'a static member in a generic class', `class B<T> { static k(): f64 { return 1; } }
export function f(): f64 { return 1; }`],
  ['TSN083', 'a generic function as a callback by its name', `function id<T>(x: T): T { return x; }
export function f(xs: f64[]): f64 { return xs.map(id)[0]; }`],
  ['TSN083', 'an overridden generic method', `class A { m<T>(x: T): T { return x; } }
class B extends A { m<T>(x: T): T { return x; } }
export function f(): f64 { return new B().m<f64>(1); }`],
  ['TSN083', 'an abstract generic method', `abstract class A { abstract m<T>(x: T): T; }
export function f(): f64 { return 1; }`],
  ['TSN083', 'instanceof of a generic class whose arguments do not follow from the value\'s type', `class A {}
class B<T> extends A { v: T; constructor(v: T) { super(); this.v = v; } }
export function f(): f64 { const a: A = new B<f64>(1); return a instanceof B ? 1 : 0; }`],
  ['TSN083', 'polymorphic recursion (infinitely many copies)', `function r<T>(x: T, n: i32): i32 { return n > 0 ? r([x], (n - 1) | 0) : 0; }
export function f(): i32 { return r(1.5, 3); }`],
  ['TSN083', 'a generic error class', `class E<T> extends Error { }
export function f(): f64 { return 1; }`],
];

for (const [codeOf, what, src] of REJECTIONS) {
  test(`generics: ${what} is ${codeOf}`, () => {
    const ds = diagnosticsOf(src);
    assert.ok(ds.some((d) => d.code === codeOf), `expected ${codeOf}, got ${JSON.stringify(ds.map((d) => `${d.code} ${d.message}`))}`);
  });
}

test('generics: the error of a copy is reported at the generic declaration, with the copy and the TypeScript names', () => {
  const ds = diagnosticsOf(`type Boxed<T> = { v: T };
function integer<T extends f64>(x: T): i32 {
  const k: i32 = x;
  return k;
}
export function f(c: Boxed<i32>, y: f64): i32 { return (integer(c.v) + integer(y)) | 0; }`);
  assert.equal(ds.length, 1);
  assert.equal(ds[0].code, 'TSN110');
  assert.deepEqual([ds[0].line, ds[0].col], [3, 18]);
  assert.match(ds[0].message, /\(in integer<f64>\)$/);
});

// Formerly TSN082 (i32 from one argument and f64 from another; `new Box(a * 2)`) and TSN013 (the i32 copy of a sum): now
// the common number is f64, as in JS, and the result is exact.
test('generics: i32 and f64 together give f64; a new with a number; an i32 copy that sums: the same in Node and in Rust', async () => {
  const { compileAndLoad } = await import('./typed-support.ts');
  const { compareWithRust } = await import('./support.ts');
  const { code, js } = await compileAndLoad(`function p<T>(a: T, b: T): T { return a; }
export function mix(a: i32, b: f64): f64 { return f64(p(a, b)) + p(b, a); }
class Box<T> { v: T; constructor(v: T) { this.v = v; } }
export function boxed(a: f64): f64 { const b = new Box(a * 2); const k = b.v; return k + 1; }
function sum<T extends f64>(xs: T[]): f64 { let s = 0; for (const x of xs) s += x; return s; }
export function sumIntegers(xs: i32[]): f64 { return sum(xs); }`);
  const cases = [];
  for (const [a, b] of [[0, -0], [7, 0.5], [-1, NaN]]) cases.push({ rs: `mix(${a}, ${rsF64(b)})`, js: js.mix(a, b) as number, ty: 'f64' as const });
  for (const a of [0, -0.25, 1e308]) cases.push({ rs: `boxed(${rsF64(a)})`, js: js.boxed(a) as number, ty: 'f64' as const });
  const M = 2147483647;
  cases.push({ rs: `sumIntegers(&vec![${M}, ${M}, ${M}])`, js: js.sumIntegers([M, M, M]) as number, ty: 'f64' as const });
  assert.deepEqual(compareWithRust(code, cases), []);
});

test('generics: without generic declarations the program is not rewritten; with them, each copy is a Rust function', () => {
  const { code } = emitFile(filePath);
  assert.match(code, /fn id__f64\(mut x: f64\) -> f64/);
  assert.match(code, /fn id__i32\(mut x: i32\) -> i32/);
  assert.match(code, /pub struct Stack__f64 /);
  assert.match(code, /pub struct Boxed__i32 /);
  assert.match(code, /pub struct Pair__f64_str \{/);
});
