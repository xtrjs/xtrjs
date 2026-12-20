// Chains on a borrowed element of a collection field (tests/fixtures/string_fields.ts): Node and Rust give the
// same, and what runs while the borrow lives cannot touch the field (TSN065, no RefCell panics).
import '../packages/xtrjs/types/runtime.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import * as f from './fixtures/string_fields.ts';
import { emit, emitFile, runRust } from './support.ts';
import { rsStrLit } from '../packages/xtrjs/src/compiler/strings.ts';

const filePath = fileURLToPath(new URL('./fixtures/string_fields.ts', import.meta.url));
const HEX = 'fn tsn_hex(s: &[u16]) -> String { s.iter().map(|u| format!("{:x}", u)).collect::<Vec<_>>().join(".") }';
const hex = (s: string) => Array.from({ length: s.length }, (_, i) => s.charCodeAt(i).toString(16)).join('.');

test('fields-string: Node and Rust give the same', () => {
  const { code, diagnostics } = emitFile(filePath);
  assert.deepEqual(diagnostics, []);
  const entries = [[], ['a'], ['a', 'b', 'a'], ['b', 'a', 'a', 'b', 'c']];
  const main = entries.map((xs) => `println!("{}", tsn_hex(&strings(&vec![${xs.map((x) => rsStrLit(x)).join(', ')}]).unwrap()));`).join('\n');
  const out = runRust(code + HEX, main).trim().split('\n');
  assert.deepEqual(out, entries.map((xs) => hex(f.strings(xs))));
});

const REJECTIONS: [string, string][] = [
  ['forEach on the element that changes the field', `class A { m: Map<string, f64[]> = new Map<string, f64[]>();
  f(k: string): void { this.m.get(k)?.forEach((v) => { this.m.set(k, [v]); }); } }
export function g(): f64 { new A().f('a'); return 1; }`],
  ['push with an argument that reads the field', `class A { m: Map<string, f64[]> = new Map<string, f64[]>();
  f(k: string): void { this.m.get(k)!.push(f64(this.m.size)); } }
export function g(): f64 { new A().f('a'); return 1; }`],
  ['?.push with an argument that reads the field', `class A { m: Map<string, f64[]> = new Map<string, f64[]>();
  f(k: string): void { this.m.get(k)?.push(f64(this.m.size)); } }
export function g(): f64 { new A().f('a'); return 1; }`],
  ['?.map with a callback that calls a method that changes the field', `class A { m: Map<string, f64[]> = new Map<string, f64[]>();
  put(k: string): f64 { this.m.delete(k); return 1; }
  f(k: string): i32 { return this.m.get(k)?.map((v) => v + this.put(k)).length ?? 0; } }
export function g(): i32 { return new A().f('a'); }`],
  ['for … of over the element with a body that changes the field', `class A { m: Map<string, f64[]> = new Map<string, f64[]>();
  f(k: string): void { for (const v of this.m.get(k)!) if (v < 3) this.m.get(k)!.push(v + 10); } }
export function g(): f64 { new A().f('a'); return 1; }`],
  ['a function that receives the element and changes the field through the instance', `class A { m: Map<string, f64[]> = new Map<string, f64[]>(); }
function h(a: A, xs: f64[]): f64 { a.m.clear(); return xs.length; }
export function g(): f64 { const a = new A(); a.m.set('k', [1]); return h(a, a.m.get('k')!); }`],
];

for (const [what, src] of REJECTIONS) {
  test(`fields-string: ${what} is TSN065`, () => {
    const ds = emit(src).diagnostics;
    assert.ok(ds.some((d) => d.code === 'TSN065'), `expected TSN065, got ${JSON.stringify(ds.map((d) => `${d.code} ${d.message}`))}`);
  });
}
