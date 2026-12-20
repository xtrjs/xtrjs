// Writing inside an element of a collection field (`this.#rows[i].b = v` and the like), in and out of range: the same
// as JavaScript (Hermes's TypeError at the same point of the evaluation), no RefCell panic, and Rust that compiles
// (tests/fixtures/element_write.ts). Forms that cannot match JavaScript are rejected with a diagnostic.
import '../packages/xtrjs/types/runtime.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import * as f from './fixtures/element_write.ts';
import { compareWithRust, emit, emitFile, type Case } from './support.ts';
import { rsStrLit } from '../packages/xtrjs/src/compiler/strings.ts';
import { inHermes, hermes, scriptOf } from './hermes.ts';

const filePath = fileURLToPath(new URL('./fixtures/element_write.ts', import.meta.url));
// V8's messages translated into Hermes's (the app's engine); the last test checks this with real Hermes.
const fromHermes = (s: string): string =>
  s
    .replace(/Cannot read properties of undefined \(reading '(-?\d+)'\)/, 'Cannot convert undefined value to object')
    .replace(/Cannot read properties of undefined \(reading '(.*)'\)/, "Cannot read property '$1' of undefined")
    .replace(/Cannot set properties of undefined \(setting '(.*)'\)/, "Cannot set property '$1' of undefined");
const equalStr = (rs: string, js: string): Case => ({ rs: `(tsn_val(${rs}) == ${rsStrLit(js)})`, js: true, ty: 'bool' });

// (what, the j values): 0..32 and 42..47 use one index; 21, 33..41, 48 and 49 two. Compound writes of a nested list stay inside it (at
// its length JavaScript appends NaN, native code gives the holes error, as for any field).
const FORMS: [number, number[]][] = [
  ...Array.from({ length: 33 }, (_, w): [number, number[]] => [w, w === 21 ? [0, 1, 3] : [0]]),
  [33, [0, 1]], [34, [0]], [35, [0, 1]], [36, [0, 1]], [37, [0, 1]], [38, [0, 1]], [39, [0, 1]], [40, [0, 1]], [41, [0, 1]],
  [42, [0]], [43, [0]], [44, [0]], [45, [0]], [46, [0]], [47, [0]], [48, [0, 1, 2, -1]], [49, [0, 1, 2, -1]],
];
const calls = (): [string, string][] => {
  const r: [string, string][] = [];
  for (const [what, js] of FORMS) {
    for (const n of [0, 1, 2]) for (const i of [0, 1, 2, -1]) for (const j of js) r.push([`testCase(${what}, ${n}, ${i}, ${j})`, fromHermes(f.testCase(what, n, i, j))]);
  }
  return r;
};

test('element-write: the fixture compiles without diagnostics', () => {
  const r = emitFile(filePath);
  assert.deepEqual(r.diagnostics.map((d) => `${d.line}:${d.col} ${d.code} ${d.message}`), []);
});

test('element-write: writes inside an element of a collection field, in and out of range: the same as JavaScript', () => {
  const { code } = emitFile(filePath);
  // The reported case: an empty field, written at 0 (it was E0425, the borrow read before the line that takes it).
  assert.equal(f.testCase(0, 0, 0, 0), "TypeError: Cannot set properties of undefined (setting 'b') |  |  |  |  |  |  |  | 0 | []");
  // As in JavaScript, the value is evaluated before the TypeError of `=`; a compound assignment reads (and fails) first.
  assert.match(f.testCase(23, 1, 2, 0), /^TypeError: .* \[v7\]$/);
  assert.match(f.testCase(24, 1, 2, 0), /^TypeError: .* \| 0 \| \[\]$/);
  // Two levels: out of range at the first, the target fails before the value; at the second, the write after it.
  assert.match(f.testCase(37, 1, 2, 0), /^TypeError: .* \| 0 \| \[\]$/);
  assert.match(f.testCase(37, 1, 0, 2), /^TypeError: .* \[v7\]$/);
  // `this.#grid[i]![k]` with `k` read from a field: out of range, the `!` gives XTR's TypeError (it cannot give Hermes's
  // message, which would evaluate `k` again), also catchable, as in tests/guard.test.ts.
  const line = readFileSync(filePath, 'utf8').split('\n').findIndex((l) => l.includes('this.#grid[i]![')) + 1;
  const xtr = (rs: string, js: string): string => {
    const m = /^testCase\(48, (\d+), (-?\d+),/.exec(rs);
    if (!m || (+m[2] >= 0 && +m[2] < +m[1])) return js;
    return `TypeError: XTR: non-null assertion failed: this.#grid[i]! is undefined (element_write.ts:${line})${js.slice(js.indexOf(' | '))}`;
  };
  const cases: Case[] = calls().map(([rs, js]) => equalStr(rs, xtr(rs, js)));
  assert.deepEqual(compareWithRust(code, cases), []);
});

test('element-write: the translated TypeErrors are the Hermes ones', { skip: !hermes() && 'Hermes is not in the React Native cache' }, () => {
  const ls = calls();
  const output = inHermes(`${scriptOf(filePath)}\n${ls.map(([rs]) => `print(${rs});`).join('\n')}\n`).trim().split('\n');
  assert.deepEqual(output, ls.map(([, js]) => js));
});

// Forms whose JavaScript native code cannot reproduce: a diagnostic, never Rust that does not compile.
const HEAD = `type Row = { a: f64; b: f64; p: { x: f64 }; tags: i32[] };
function mk(a: f64): Row { return { a, b: 0, p: { x: 0 }, tags: [] }; }
export class T {
  #rows: Row[] = [];
  #ll: f64[][] = [];
  add(a: f64): void { this.#rows.push(mk(a)); this.#ll.push([a]); }
`;
const REJECTED: [string, string, string][] = [
  ['TSN065', 'a value that adds to the field', 'grow(): f64 { this.#rows.push(mk(9)); return 1; } m(i: i32): void { this.#rows[i].b = this.grow(); }'],
  ['TSN065', 'a value that removes from the field (proven index)', 'drop(): f64 { this.#rows.pop(); return 1; } m(i: i32): void { if (i >= 0 && i < this.#rows.length) this.#rows[i].b = this.drop(); }'],
  ['TSN065', 'a value that replaces the element', 'put(): f64 { this.#rows[0] = mk(7); return 1; } m(i: i32): void { this.#rows[i].b = this.put(); }'],
  ['TSN065', 'a value that writes another element', 'put(): f64 { this.#rows[0].a = 7; return 1; } m(i: i32): void { this.#rows[i].b = this.put(); }'],
  ['TSN065', 'an index that adds to the field', 'grow(): i32 { this.#rows.push(mk(9)); return 0; } m(): void { this.#rows[this.grow()].b = 1; }'],
  // (The message of `undefined[j] = v` evaluates j again when throwing: a value with effects could have changed it.)
  ['TSN135', 'a value with effects written in a nested list', 'v(): f64 { return 1; } m(i: i32, j: i32): void { this.#ll[i][j] = this.v(); }'],
  ['TSN065', 'a compound value that writes the element', 'put(): f64 { this.#rows[0].b = 7; return 1; } m(i: i32): void { this.#rows[i].b += this.put(); }'],
];
for (const [code, what, m] of REJECTED) {
  test(`element-write: ${what} is ${code}`, () => {
    const ds = emit(`${HEAD}  ${m}\n}\nexport function f(): f64 { const t = new T(); t.add(1); return 1; }\n`).diagnostics;
    assert.ok(ds.some((d) => d.code === code), `expected ${code}, got ${JSON.stringify(ds.map((d) => `${d.code} ${d.message}`))}`);
  });
}
