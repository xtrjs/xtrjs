// A function or method with a single `return` statement that can throw (a checked `a[i]!`, a call that
// throws) returns `Result<T, TsnErr>`, and Rust returns that Result through memory (a pointer to the stack), not in registers:
// in the small helpers on the hot path (`#stopOf`, `#timeAt` in the trip search of a transit app) it cost 6 %.
// They are marked `#[inline(always)]`: the same result and the same errors, without the round trip through memory.
import '../packages/xtrjs/types/runtime.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import * as f from './fixtures/inline.ts';
import { emitFile, runRust } from './support.ts';

const filePath = fileURLToPath(new URL('./fixtures/inline.ts', import.meta.url));

/** What is on the line before the signature `signature` in the generated code. */
const before = (code: string, signature: string): string => {
  const i = code.indexOf(signature);
  assert.ok(i >= 0, `${signature} is missing`);
  return code.slice(code.lastIndexOf('\n', code.lastIndexOf('\n', i) - 1) + 1, i);
};

test('inline: a single throwing return statement gets #[inline(always)]; the others do not', () => {
  const { code, diagnostics } = emitFile(filePath);
  assert.deepEqual(diagnostics, []);
  assert.match(before(code, 'fn at('), /#\[inline\(always\)\]/);
  assert.match(before(code, 'fn tsn_k_Table__pm_pos('), /#\[inline\(always\)\]/);
  // Two statements, or no Result: as before (LLVM decides).
  assert.doesNotMatch(before(code, 'fn sum('), /inline/);
  assert.doesNotMatch(before(code, 'fn twice('), /inline/);
});

test('inline: the same result as JavaScript within range, and the same XTR TypeError outside it', () => {
  const { code } = emitFile(filePath);
  const inside: [number, number][] = [[0, 0], [1, 2], [2, 1], [0, 3]];
  // `!` is TypeScript-only: out of range JavaScript carries on with undefined; XTR throws its TypeError (assertions).
  const outside: [number, number, string][] = [[3, 0, 'this.#at[k]!'], [-1, 0, 'this.#at[k]!'], [0, 4, 'this.#v[(this.#at[k]! + d) | 0]!'], [2, 3, 'this.#v[(this.#at[k]! + d) | 0]!']];
  const calls = [...inside, ...outside].map(([k, d]) => `println!("{}", test(${k}, ${d}));`).join(' ');
  const rs = runRust(code, calls).trim().split('\n');
  for (const [n, [k, d]] of inside.entries()) assert.equal(rs[n], f.test(k, d), `${k}, ${d}`);
  for (const [n, [k, d, what]] of outside.entries()) {
    assert.equal(rs[inside.length + n], `TypeError: XTR: non-null assertion failed: ${what} is undefined (inline.ts:26)`, `${k}, ${d}`);
  }
});
