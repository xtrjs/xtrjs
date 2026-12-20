// `a[j]!` with `j < m`, `m` from `a.length - k` or from a guard before the loop (tests/fixtures/indices_guards.ts): where
// the compiler proves it, the read goes unchecked; where not, the checked `!` stays. In both cases Node and the
// generated Rust give the same, except where JavaScript reads `undefined` (out of range): there, XTR's TypeError.
import '../packages/xtrjs/types/runtime.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import * as f from './fixtures/indices_guards.ts';
import { emitFile, rsF64, runRust } from './support.ts';

const filePath = fileURLToPath(new URL('./fixtures/indices_guards.ts', import.meta.url));
const SHOW = `
trait TsnText { fn text(self) -> String; }
impl TsnText for TsnStr { fn text(self) -> String { self.to_lossy() } }
impl<T: TsnText> TsnText for Result<T, TsnErr> {
    fn text(self) -> String { match self { Ok(v) => v.text(), Err(e) => format!("uncaught {}: {}", e.name(), e.message_utf8().unwrap_or_default()) } }
}
`;
const ASSERT_MSG = /^TypeError: XTR: non-null assertion failed: /;

/** The Rust code of the function `name`. */
function body(code: string, name: string): string {
  const i = code.indexOf(`pub fn ${name}(`);
  assert.ok(i >= 0, name);
  const j = code.indexOf('\npub fn ', i + 1);
  return code.slice(i, j < 0 ? undefined : j);
}

const TESTED = ['pTail', 'pTailNoBar', 'pMinusK', 'pList', 'pGuardThrow', 'pGuardReturn', 'pHaversine', 'pParam', 'pOuterBlock', 'pSnapStops', 'pNonIntegerBound', 'pBoundedLength', 'pLessEqualMinusOne'];
const UNTESTED = [
  'nPlusOne', 'nMinusKFree', 'nMReassigned', 'nMChangesAfterGuard', 'nShortenedList', 'nShortenedAfterGuard', 'nReassignedAfterGuard',
  'nBaseReassigned', 'nOtherBranch', 'nReversed', 'nEqualThrows', 'nWithAnd', 'nNeverLeaves', 'nGuardAfter', 'nBoundNaN', 'nEqualsGrows', 'nBoundedGrows',
  'nLessEqualLength', 'nLessEqualMinusOnePlusOne', 'nBoundLessEqual',
];

test('index guards: the fixture compiles without diagnostics', () => {
  const r = emitFile(filePath);
  assert.deepEqual(r.diagnostics.map((d) => `${d.line}:${d.col} ${d.code} ${d.message}`), []);
});

test('index guards: proven ones without a check, the rest with the checked !', () => {
  const { code } = emitFile(filePath);
  const extra = TESTED.filter((n) => /non-null assertion failed/.test(body(code, n)));
  const missingOnes = UNTESTED.filter((n) => !/non-null assertion failed/.test(body(code, n)));
  assert.deepEqual({ extra, missingOnes }, { extra: [], missingOnes: [] });
});

test('index guards: the same results as Node (and the XTR TypeError where JS reads undefined)', () => {
  const { code } = emitFile(filePath);
  type Case = { rs: string; js: string; tested: boolean };
  const cases: Case[] = [];
  const v = (xs: number[]) => `&vec![${xs.map(rsF64).join(', ')}]`;
  const vm = (xs: number[]) => `&mut vec![${xs.map(rsF64).join(', ')}]`;
  const F = (xs: number[]) => Float64Array.from(xs);
  const col = (n: number, k = 1) => Array.from({ length: n }, (_, i) => (i + 1) * k + 0.25 * i * i);
  const add = (tested: boolean, rs: string, js: string) => cases.push({ rs, js, tested });
  const L = [0, 1, 2, 3, 6];
  for (const n of L) {
    const x = col(n);
    add(true, `pTail(${v(x)})`, f.pTail(F(x)));
    add(true, `pTailNoBar(${v(x)})`, f.pTailNoBar(F(x)));
    add(true, `pList(${v(x)})`, f.pList(x.slice()));
    add(false, `nLessEqualLength(${v(x)})`, f.nLessEqualLength(F(x)));
    add(true, `pLessEqualMinusOne(${v(x)})`, f.pLessEqualMinusOne(F(x)));
    add(false, `nLessEqualMinusOnePlusOne(${v(x)})`, f.nLessEqualMinusOnePlusOne(F(x)));
    for (const k of [0, 1, n, n + 1]) add(false, `nBoundLessEqual(${v(x)}, ${k})`, f.nBoundLessEqual(F(x), k));
    for (const k of [-1, 0, 1, 2, 9]) add(true, `pMinusK(${v(x)}, ${k})`, f.pMinusK(F(x), k));
    add(false, `nPlusOne(${v(x)})`, f.nPlusOne(F(x)));
    for (const k of [-2, -1, 0, 1]) add(false, `nMinusKFree(${v(x)}, ${k})`, f.nMinusKFree(F(x), k));
    for (const e of [-1, 0, 1]) add(false, `nMReassigned(${v(x)}, ${e})`, f.nMReassigned(F(x), e));
    add(false, `nShortenedList(${vm(x)})`, f.nShortenedList(x.slice()));
    add(false, `nBaseReassigned(${v(x)}, ${v(col(1))})`, f.nBaseReassigned(F(x), F(col(1))));
    for (const d of [0, 1, 2, 3, 5, 7]) {
      const dx = col(d, 3);
      const dy = col(d, -2);
      add(true, `pGuardThrow(${v(x)}, ${v(dx)})`, f.pGuardThrow(F(x), F(dx)));
      add(true, `pGuardReturn(${v(x)}, ${v(dx)}, ${v(dy)})`, f.pGuardReturn(F(x), F(dx), F(dy)));
      add(true, `pGuardReturn(${v(x)}, ${v(dx)}, ${v(col(Math.max(0, d - 2)))})`, f.pGuardReturn(F(x), F(dx), F(col(Math.max(0, d - 2)))));
      for (const b of [true, false]) add(true, `pOuterBlock(${v(x)}, ${v(dx)}, ${b})`, f.pOuterBlock(F(x), F(dx), b));
      add(true, `pSnapStops(${v(x)}, ${v(x)}, ${v(dx)}, ${v(dy)}, ${v(dx)}, 1.5, -0.5)`, f.pSnapStops(F(x), F(x), F(dx), F(dy), F(dx), 1.5, -0.5));
      add(true, `pSnapStops(${v(x)}, ${v(col(Math.max(0, n - 2)))}, ${v(dx)}, ${v(dy)}, ${v(dx)}, 1.5, -0.5)`, f.pSnapStops(F(x), F(col(Math.max(0, n - 2))), F(dx), F(dy), F(dx), 1.5, -0.5));
      add(false, `nShortenedAfterGuard(${v(x)}, ${vm(dx)})`, f.nShortenedAfterGuard(F(x), dx.slice()));
      for (const b of [true, false]) {
        add(false, `nReassignedAfterGuard(${v(x)}, ${v(dx)}, ${b})`, f.nReassignedAfterGuard(F(x), F(dx), b));
        add(false, `nOtherBranch(${v(x)}, ${v(dx)}, ${b})`, f.nOtherBranch(F(x), F(dx), b));
        add(false, `nWithAnd(${v(x)}, ${v(dx)}, ${b})`, f.nWithAnd(F(x), F(dx), b));
      }
      add(false, `nReversed(${v(x)}, ${v(dx)})`, f.nReversed(F(x), F(dx)));
      add(false, `nEqualThrows(${v(x)}, ${v(dx)})`, f.nEqualThrows(F(x), F(dx)));
      add(false, `nNeverLeaves(${v(x)}, ${v(dx)})`, f.nNeverLeaves(F(x), F(dx)));
      add(false, `nGuardAfter(${v(x)}, ${v(dx)})`, f.nGuardAfter(F(x), F(dx)));
      add(false, `nEqualsGrows(${vm(x)}, ${vm(dx)})`, f.nEqualsGrows(x.slice(), dx.slice()));
      add(false, `nEqualsGrows(${vm(x)}, ${vm(x)})`, f.nEqualsGrows(x.slice(), x.slice()));
      add(false, `nBoundedGrows(${vm(x)}, ${v(dx)})`, f.nBoundedGrows(x.slice(), F(dx)));
      add(true, `pBoundedLength(${v(x)}, ${v(dx)})`, f.pBoundedLength(x.slice(), F(dx)));
      for (const m of [-1, 0, 2, 4]) for (const e of [0, 3]) add(false, `nMChangesAfterGuard(${v(dx)}, ${m}, ${e})`, f.nMChangesAfterGuard(F(dx), m, e));
      for (const m of [0, 2, 9]) {
        const c = col(m === 9 ? d : m);
        add(true, `pParam(${v(dx)}, ${v(c)}, ${m})`, f.pParam(F(dx), c, m));
      }
      for (const m of [NaN, -1, 0, 1.5, 2, 4.5, Infinity]) {
        add(false, `nBoundNaN(${v(dx)}, ${rsF64(m)})`, f.nBoundNaN(F(dx), m));
        add(true, `pNonIntegerBound(${v(dx)}, ${rsF64(m)})`, f.pNonIntegerBound(F(dx), m));
      }
    }
    for (const d of [n, n + 1, Math.max(0, n - 1)]) {
      const [a, b, c] = [col(d), col(n, 2), col(n, -1)];
      add(true, `pHaversine(${v(a)}, ${v(b)}, ${v(c)}, &mut vec![0.0; ${n}])`, f.pHaversine(F(a), F(b), F(c), new Float64Array(n)));
      add(true, `pHaversine(${v(b)}, ${v(a)}, ${v(c)}, &mut vec![0.0; ${n}])`, f.pHaversine(F(b), F(a), F(c), new Float64Array(n)));
    }
  }
  const out = runRust(code + SHOW, cases.map((c) => `println!(">{}", (${c.rs}).text());`).join('\n')).trim().split('\n').map((l) => l.slice(1));
  assert.equal(out.length, cases.length);
  const diffs: string[] = [];
  let thrown = 0;
  cases.forEach((c, i) => {
    const rs = out[i]!;
    // With finite data, `NaN` in the JS result is an out-of-range read (undefined): natively, the TypeError.
    const outside = c.js.includes('NaN') && !c.tested;
    if (c.tested && c.js.includes('NaN')) diffs.push(`${c.rs}: a proven function reads out of range in JS (${c.js})`);
    if (outside) thrown++;
    if (outside ? !ASSERT_MSG.test(rs) : rs !== c.js) diffs.push(`${c.rs}: js=${c.js} rust=${rs}`);
  });
  assert.deepEqual(diffs, []);
  assert.ok(thrown > 20, `few out-of-range reads in the unproven ones (${thrown})`);
});
