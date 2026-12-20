// Shapes that used to be a Rust panic natively (docs/measurements/panics-2026-12-13.md): each gives JavaScript's result,
// or the error XTR documents for it, which a XTR `catch` catches (tests/fixtures/panics.ts).
import '../packages/xtrjs/types/runtime.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import * as f from './fixtures/panics.ts';
import { emit, emitFile, runRust } from './support.ts';

const FIXTURE = fileURLToPath(new URL('./fixtures/panics.ts', import.meta.url));

const SHOW = `
trait TsnShow { fn show(self) -> String; }
impl TsnShow for f64 { fn show(self) -> String { format!("{}", self) } }
impl<T: TsnShow> TsnShow for Result<T, TsnErr> {
    fn show(self) -> String { match self { Ok(v) => v.show(), Err(e) => format!("throw {}", e.name()) } }
}
`;

test('what used to be a panic gives JavaScript\'s result or an error that a catch catches', () => {
  const { code, diagnostics } = emitFile(FIXTURE);
  assert.deepEqual(diagnostics, []);
  // [call, JavaScript's result, native result when XTR documents a difference (holes: a catchable RangeError)]
  const cases: [string, number, number?][] = [];
  for (const i of [0, 1, 2]) {
    cases.push([`writeAfterPop(${i})`, f.writeAfterPop(i), i === 2 ? -1 : undefined]);
    cases.push([`sumAfterPop(${i})`, f.sumAfterPop(i)]);
    cases.push([`writeAfterShrink(${i})`, f.writeAfterShrink(i), i === 0 ? undefined : -1]);
    cases.push([`writeField(${i})`, f.writeField(i), i === 0 ? undefined : -1]);
  }
  for (const i of [-1, 0, 1, 2, 5]) {
    // `++` at length appends NaN in JavaScript (as natively); past it JavaScript leaves holes (natively the RangeError).
    cases.push([`incField(${i})`, f.incField(i), i >= 2 ? -1 : i < 0 ? -1 : undefined]);
    cases.push([`fieldDecl(${i})`, f.fieldDecl(i), i >= 2 ? -1 : i < 0 ? -1 : undefined]);
  }
  for (const c of [false, true]) {
    cases.push([`checkedUnion(${c})`, f.checkedUnion(c)]);
    cases.push([`clearedField(${c})`, f.clearedField(c)]);
    cases.push([`nulledLocal(${c})`, f.nulledLocal(c)]);
  }
  const out = runRust(code + SHOW, cases.map(([c]) => `println!("{}", (${c}).show());`).join('\n')).trim().split('\n');
  const bad = cases.flatMap(([c, js, nat], k) => (out[k] === String(nat ?? js) ? [] : [`${c}: js=${js} expected=${nat ?? js} rust=${out[k]}`]));
  assert.deepEqual(bad, []);
});

test('a field of an element after checking the index, with a right-hand side that removes the element, is TSN135', () => {
  // JavaScript writes into the removed object; natively the element is gone. Before: a panic.
  const { diagnostics } = emit(`type P = { x: f64 };
export function f(i: i32): f64 {
  const xs: P[] = [{ x: 1 }, { x: 2 }];
  if (i >= 0 && i < xs.length) xs[i].x = xs.pop()!.x;
  return xs.length;
}`);
  assert.deepEqual(diagnostics.map((d) => d.code), ['TSN135']);
});

test('a callback that calls a function value that mutates the field being iterated is TSN065', () => {
  // Natively the field is borrowed while `map` runs; before, the push through the function value was a panic
  // ("RefCell already borrowed").
  const { diagnostics } = emit(`class Bag {
  items: f64[] = [1, 2];
  apply(f: (x: f64) => f64): f64 { return this.items.map((x) => f(x)).length; }
  local(): f64 { const g = (): void => { this.items.push(9); }; return this.items.map((x) => { g(); return x; }).length; }
}
export function f(): f64 {
  const b = new Bag();
  return b.apply((x) => { b.items.push(x); return x; }) + b.local();
}`);
  assert.deepEqual(diagnostics.map((d) => d.code), ['TSN065', 'TSN065']);
});

test('a callback that can end without return where a value is expected is TSN013', () => {
  // JavaScript gives undefined (`[undefined, 2, 3]` here); before, natively a panic when it ran.
  const { diagnostics } = emit(`export function f(n: f64): f64 {
  const xs: f64[] = [1, 2, 3];
  return xs.map((x) => { if (x > n) return x; }).length;
}`);
  assert.deepEqual(diagnostics.map((d) => d.code), ['TSN013']);
  // A callback whose end TypeScript knows is unreachable still compiles.
  const ok = emit(`export function g(k: f64): f64 {
  const xs: f64[] = [1, 2, 3];
  let s: f64 = 0;
  for (const v of xs.map((x) => { if (x > k) return 1; else return 2; })) s += v;
  return s;
}`);
  assert.deepEqual(ok.diagnostics, []);
});

test('a narrowing that a call can undo, where JavaScript would read undefined, is TSN136', () => {
  const cls = (body: string) => `type Leg = { kind: 'walk'; meters: f64 } | { kind: 'bus'; line: f64 };
class Holder {
  leg: Leg = { kind: 'walk', meters: 5 };
  n: f64 | undefined = 1;
  reset(): void { this.leg = { kind: 'bus', line: 3 }; this.n = undefined; }
  ${body}
}
export function f(): f64 { return new Holder().m(); }`;
  const codes = (body: string) => emit(cls(body)).diagnostics.map((d) => d.code);
  // JavaScript reads undefined from the other variant (or the cleared number): rejected.
  assert.deepEqual(codes(`m(): f64 { if (this.leg.kind === 'walk') { this.reset(); return this.leg.meters; } return 0; }`), ['TSN136']);
  assert.deepEqual(codes(`m(): f64 { if (this.leg.kind !== 'walk') return 0; this.reset(); return this.leg.meters; }`), ['TSN136']);
  assert.deepEqual(codes(`m(): f64 { let s: f64 = 0; if (this.leg.kind === 'walk') for (let i = 0; i < 2; i++) { s += this.leg.meters; this.reset(); } return s; }`), ['TSN136']);
  assert.deepEqual(codes(`m(): f64 { if (this.n !== undefined) { this.reset(); return this.n; } return 0; }`), ['TSN136']);
  // The fix the message gives, a call before the check, a check inside the loop: accepted.
  assert.deepEqual(codes(`m(): f64 { if (this.leg.kind === 'walk') { const v = this.leg.meters; this.reset(); return v; } return 0; }`), []);
  assert.deepEqual(codes(`m(): f64 { this.reset(); if (this.leg.kind === 'walk') return this.leg.meters; return 0; }`), []);
  assert.deepEqual(codes(`m(): f64 { let s: f64 = 0; for (let i = 0; i < 2; i++) { if (this.leg.kind === 'walk') s += this.leg.meters; this.reset(); } return s; }`), []);
  assert.deepEqual(codes(`m(): f64 { if (this.n !== undefined) { const v = this.n; this.reset(); return v + Math.abs(v); } return 0; }`), []);
});
