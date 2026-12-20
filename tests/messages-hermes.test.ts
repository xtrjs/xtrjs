// The messages of the errors the native runtime throws in built-ins (`reduce` of an empty array, `toFixed(101)`,
// `toString(1)`, `repeat(-1)`, `new Float64Array(-1)`, out-of-range `set`…) are Hermes's, letter for letter: the
// app runs on Hermes, and V8 (Node) words them differently. The expected texts come from Hermes 0.5 and 0.9 (React Native
// 0.88/0.89), which agree; with Hermes in the host's cache they are checked again with both. The error class is
// also Node's (V8 and Hermes agree on it).
import '../packages/xtrjs/types/runtime.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { emit, runRust } from './support.ts';
import { inHermes, hermes, scriptOf } from './hermes.ts';

const VERSIONS = ['260318099.0.5', '260318099.0.9'];

const SOURCE = `
export function reduceList(n: i32): f64 { const xs: f64[] = []; for (let i = 0; i < n; i++) xs.push(i); return xs.reduce((a, b) => a + b); }
export function reduceRightList(n: i32): f64 { const xs: f64[] = []; for (let i = 0; i < n; i++) xs.push(i); return xs.reduceRight((a, b) => a + b); }
export function reduceTyped(n: i32): f64 { const a = new Float64Array(n); return a.reduce((s, v) => s + v); }
export function reduceRightTyped(n: i32): i32 { const a = new Int16Array(n); return a.reduceRight((s, v) => (s + v) | 0); }
export function fixed(n: i32): string { return (1.5).toFixed(n); }
export function exponential(n: i32): string { return (1.5).toExponential(n); }
export function precision(n: i32): string { return (1.5).toPrecision(n); }
export function base(n: i32): string { const k: i32 = 5; return k.toString(n); }
export function repeats(n: i32): string { return 'ab'.repeat(n); }
export function typedLen(n: i32): i32 { return new Float64Array(n).length; }
export function newLen(n: i32): i32 { return new Array<f64>(n).fill(0).length; }
export function lenChanges(n: i32): i32 { const xs: f64[] = [1, 2]; xs.length = n; return xs.length; }
export function literalCopy(n: i32): i32 { const a = new Float64Array(2); a.set([1, 2, 3], n); return a.length; }
export function typedCopy(n: i32): i32 { const a = new Float64Array(2); const b = new Float64Array(3); a.set(b, n); return a.length; }
`;

// [function, argument, Hermes's `name: message`]
const CASES: [string, number, string][] = [
  ['reduceList', 0, 'TypeError: Array.prototype.reduce() requires an initial value with empty array'],
  ['reduceRightList', 0, 'TypeError: Array.prototype.reduce() requires an initial value with empty array'],
  ['reduceTyped', 0, 'TypeError: reduce needs to provide an initial value for an empty TypedArray'],
  ['reduceRightTyped', 0, 'TypeError: reduce needs to provide an initial value for an empty TypedArray'],
  ['fixed', 101, 'RangeError: toFixed argument must be between 0 and 100'],
  ['fixed', -1, 'RangeError: toFixed argument must be between 0 and 100'],
  ['exponential', 101, 'RangeError: toExponential argument must be between 0 and 100'],
  ['exponential', -1, 'RangeError: toExponential argument must be between 0 and 100'],
  ['precision', 0, 'RangeError: toPrecision argument must be between 1 and 100'],
  ['precision', 101, 'RangeError: toPrecision argument must be between 1 and 100'],
  ['base', 1, 'RangeError: Invalid radix value'],
  ['base', 37, 'RangeError: Invalid radix value'],
  ['repeats', -1, 'RangeError: String.prototype.repeat count must be finite and non-negative'],
  ['repeats', 2 ** 30, 'RangeError: String.prototype.repeat result exceeds limit'],
  ['typedLen', -1, 'RangeError: A negative value cannot be an index'],
  ['newLen', -1, 'RangeError: invalid array length'],
  ['lenChanges', -1, 'RangeError: Invalid array length'],
  ['literalCopy', 0, 'RangeError: The sum of the length of the given object and the offset cannot be greater than the length of this TypedArray'],
  ['literalCopy', -1, 'RangeError: Offset must not be negative if supplied'],
  ['typedCopy', 0, 'RangeError: The sum of the length of the given TypedArray and the offset cannot be greater than the length of this TypedArray'],
  ['typedCopy', -1, 'RangeError: Offset must not be negative if supplied'],
];

const key = (f: string, n: number) => `${f}(${n})`;

/** The `name: message` (or `ok`) of each case, one per line, by `f(n)`. */
function byCase(output: string): Record<string, string> {
  return Object.fromEntries(output.trim().split('\n').map((l) => [l.slice(0, l.indexOf(' ')), l.slice(l.indexOf(' ') + 1)]));
}

test('errors from native built-ins carry the exact Hermes message (and the Node class)', () => {
  const { code, diagnostics } = emit(SOURCE);
  assert.deepEqual(diagnostics, []);
  const main = CASES.map(([f, n]) => `match ${f}(${n}) { Ok(_) => println!("${key(f, n)} ok"), Err(e) => println!("${key(f, n)} {}: {}", e.name(), e.message().unwrap()) }`).join('\n');
  const native = byCase(runRust(code, main));
  for (const [f, n, m] of CASES) assert.equal(native[key(f, n)], m, key(f, n));
  // The class is the same in V8.
  const js = scriptOf(write(SOURCE));
  const node = new Function(`${js}; return { ${[...new Set(CASES.map(([f]) => f))].join(', ')} };`)() as Record<string, (n: number) => unknown>;
  for (const [f, n, m] of CASES) assert.throws(() => node[f]!(n), (e: Error) => e.name === m.slice(0, m.indexOf(':')), key(f, n));
});

for (const v of VERSIONS) {
  test(`the expected messages are those of Hermes ${v}`, { skip: hermes(v) === undefined && `no Hermes ${v} on the host (see tests/hermes.ts)` }, () => {
    const calls = CASES.map(([f, n]) => `try { ${f}(${n}); print(${JSON.stringify(key(f, n))} + ' ok'); } catch (e) { print(${JSON.stringify(key(f, n))} + ' ' + e.name + ': ' + e.message); }`);
    const r = byCase(inHermes(`${scriptOf(write(SOURCE))}\n${calls.join('\n')}\n`, {}, v));
    for (const [f, n, m] of CASES) assert.equal(r[key(f, n)], m, `${v} ${key(f, n)}`);
  });
}

function write(source: string): string {
  const f = join(mkdtempSync(join(tmpdir(), 'xtr-messages-')), 'prog.ts');
  writeFileSync(f, source);
  return f;
}
