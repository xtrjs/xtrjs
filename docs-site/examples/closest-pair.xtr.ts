// Long work off the JavaScript thread: async exports run on a worker pool and resolve a Promise.
// Tested in tests/docs-examples.test.ts.

// #region part
/** The smallest |a[i] - a[j]| over i in [from, to) and j > i. O(n²) on purpose: it is the long work. */
async function gapPart(a: Float64Array, from: i32, to: i32): Promise<number> {
  let best = Infinity;
  for (let i = from; i < to; i++) {
    for (let j = i + 1; j < a.length; j++) {
      const d = Math.abs(a[i]! - a[j]);
      if (d < best) best = d;
    }
  }
  return best;
}
// #endregion part

// #region exports
/** One worker thread: the JavaScript thread is free at once. */
export async function closestGap(values: Float64Array): Promise<number> {
  return await gapPart(values, 0, values.length);
}

/** Four parts in parallel with Promise.all (2–4 worker threads). Same result. */
export async function closestGapParallel(values: Float64Array): Promise<number> {
  const n: i32 = values.length;
  // Split the pairs, not the indices: the first rows have more pairs.
  const q1: i32 = (n * 0.13) | 0;
  const q2: i32 = (n * 0.29) | 0;
  const q3: i32 = (n * 0.5) | 0;
  const [a, b, c, d] = await Promise.all([
    gapPart(values, 0, q1),
    gapPart(values, q1, q2),
    gapPart(values, q2, q3),
    gapPart(values, q3, n),
  ]);
  return Math.min(a, b, c, d);
}
// #endregion exports
