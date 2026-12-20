import '../packages/xtrjs/types/runtime.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ema } from '../examples/kernels/ema.ts';
import { rsi } from '../examples/kernels/rsi.ts';
import { buildCrate, runBin } from '../packages/xtrjs/src/compiler/build.ts';

const ex = (n: string) => fileURLToPath(new URL(`../examples/kernels/${n}.ts`, import.meta.url));

function mulberry32(seed: number) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const SPECIALS = [NaN, Infinity, -Infinity, -0, 0];

function series(rng: () => number, n: number, withSpecials: boolean): number[] {
  const out: number[] = [];
  let v = 100;
  for (let i = 0; i < n; i++) {
    v += (rng() - 0.5) * 2;
    out.push(withSpecials && rng() < 0.01 ? SPECIALS[Math.floor(rng() * SPECIALS.length)] : v);
  }
  return out;
}

// JS does not fix the payload of a NaN: two NaNs count as equal; everything else, exact (including -0).
function equal(js: ArrayLike<number>, rust: ArrayLike<number>): string | null {
  if (js.length !== rust.length) return `length ${js.length} vs ${rust.length}`;
  for (let i = 0; i < js.length; i++) {
    if (Number.isNaN(js[i]) && Number.isNaN(rust[i])) continue;
    if (!Object.is(js[i], rust[i])) return `index ${i}: js=${js[i]} rust=${rust[i]}`;
  }
  return null;
}

const PERIODS = [-1, 0, 1, 2, 3, 14, 50, 5000];
const LENGTHS = [0, 1, 2, 3, 14, 15, 16, 100, 1000, 5000];
const FIXED = [[NaN, 1, 2, 3], [0, -0, 0], [Infinity, 1, 2], [-Infinity, Infinity, 1], [-0, -0, -0, -0]];

for (const [name, fn] of [['ema', ema], ['rsi', rsi]] as const) {
  test(`${name}: Node and Rust give the same results on ≥ 150 inputs`, () => {
    const dir = mkdtempSync(join(tmpdir(), `tsn-diff-${name}-`));
    const { bin } = buildCrate(ex(name), dir);
    const rng = mulberry32(name === 'ema' ? 1 : 2);
    const cases: { period: number; values: number[] }[] = [];
    for (const n of LENGTHS) for (const period of PERIODS) cases.push({ period, values: series(rng, n, false) });
    for (let i = 0; i < 70; i++) {
      cases.push({ period: PERIODS[Math.floor(rng() * PERIODS.length)], values: series(rng, Math.floor(rng() * 300), true) });
    }
    for (const values of FIXED) for (const period of PERIODS) cases.push({ period, values });
    assert.ok(cases.length >= 150);

    for (const c of cases) {
      const expected = fn(Float64Array.from(c.values), c.period);
      assert.ok(expected instanceof Float64Array);
      const real = runBin(bin, name, c.period, c.values).values;
      const diff = equal(expected, real);
      assert.equal(diff, null, `${name}(period=${c.period}, n=${c.values.length}): ${diff}`);
    }
  });
}
