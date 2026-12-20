// `a[j]!` with `j < m`, where `m` comes from `a.length - k` or from a guard before the loop (`if (b.length < m) throw`,
// `if (b.length !== n) return`, chains with `||`). The `p…` functions are reads the compiler must prove (no
// check); the `n…` ones, reads it must not prove (the checked `!` stays). See tests/indices-guards.test.ts.
// All return a text: the result or the error (name and message), to compare with Node.

// ---- 1. `m = a.length - k` ----

/** `(x.length - 1) | 0`: x[j] and x[j + 1]. */
export function pTail(x: Float64Array): string {
  const m = (x.length - 1) | 0;
  let s = 0;
  for (let j: i32 = 0; j < m; j++) s += x[j]! * 2 + x[(j + 1) | 0]!;
  return `${s}`;
}

/** Without `| 0`: `x.length - 2`, x[j] and x[j + 2]. */
export function pTailNoBar(x: Float64Array): string {
  const m = x.length - 2;
  let s = 0;
  for (let j = 0; j < m; j++) s += x[j]! - x[j + 2]!;
  return `${s}`;
}

/** `k` a variable proven ≥ 0 (with and without `| 0`). */
export function pMinusK(x: Float64Array, k: i32): string {
  if (k < 0) return 'k<0';
  const m = (x.length - k) | 0;
  const m2 = x.length - k;
  let s = 0;
  for (let j: i32 = 0; j < m; j++) s += x[j]!;
  for (let j = 0; j < m2; j++) s += x[j]!;
  return `${s}`;
}

/** An Array that nothing shortens. */
export function pList(xs: number[]): string {
  const m = xs.length - 1;
  let s = 0;
  for (let j = 0; j < m; j++) s += xs[j]! * xs[j + 1]!;
  return `${s}`;
}

// ---- 2. guards before the loop ----

/** `if (dx.length < m) throw`. */
export function pGuardThrow(x: Float64Array, dx: Float64Array): string {
  try {
    const m = (x.length - 1) | 0;
    if (dx.length < m) throw new RangeError('dx too short');
    let s = 0;
    for (let j: i32 = 0; j < m; j++) s += x[j]! * dx[j]!;
    return `${s}`;
  } catch (e) {
    return e instanceof Error ? `${e.name}: ${e.message}` : 'other';
  }
}

/** `return`, `!(… >= m)` and `m > b.length` (flipped). */
export function pGuardReturn(x: Float64Array, dx: Float64Array, dy: Float64Array): string {
  const m = (x.length - 1) | 0;
  if (!(dx.length >= m)) return 'dx too short';
  if (m > dy.length) return 'dy too short';
  let s = 0;
  for (let j: i32 = 0; j < m; j++) s += dx[j]! - dy[j]!;
  return `${s}`;
}

/** The shape of haversineAll: `n = out.length` and `!== n` chained with `||`. */
export function pHaversine(lat1: Float64Array, lon1: Float64Array, lat2: Float64Array, out: Float64Array): string {
  try {
    const n = out.length;
    if (lat1.length !== n || lon1.length !== n || lat2.length !== n) throw new RangeError('columns of different lengths');
    for (let i: i32 = 0; i < n; i++) out[i] = lat1[i]! + lon1[i]! * lat2[i]!;
    let s = 0;
    for (let i: i32 = 0; i < n; i++) s += out[i]!;
    return `${s}`;
  } catch (e) {
    return e instanceof Error ? `${e.name}: ${e.message}` : 'other';
  }
}

/** An `i32` parameter as the bound: `if (b.length < n) return` and `if (c.length !== n) return`. */
export function pParam(b: Float64Array, c: number[], n: i32): string {
  if (b.length < n) return 'b too short';
  if (c.length !== n) return 'c notEqual';
  let s = 0;
  for (let i: i32 = 0; i < n; i++) s += b[i]! + c[i]!;
  return `${s}`;
}

/** The guard in an outer block; the loop inside an `if`. */
export function pOuterBlock(x: Float64Array, dx: Float64Array, twice: boolean): string {
  const m = (x.length - 1) | 0;
  if (dx.length < m) return 'too short';
  let s = 0;
  if (twice) {
    for (let j: i32 = 0; j < m; j++) s += 2 * dx[j]!;
  }
  return `${s}`;
}

/** The snapStops loop (transit app): x, y, dx, dy and len2 with `j < m`, `m = (x.length - 1) | 0`. */
export function pSnapStops(x: Float64Array, y: Float64Array, dx: Float64Array, dy: Float64Array, len2: Float64Array, px: f64, py: f64): string {
  try {
    const m = (x.length - 1) | 0;
    if (y.length < m || dx.length < m || dy.length < m || len2.length < m) throw new RangeError('snapStops: columns shorter than the line');
    let best = Infinity;
    let at: i32 = -1;
    for (let j: i32 = 0; j < m; j++) {
      const ax = x[j]!;
      const ay = y[j]!;
      const vx = dx[j]!;
      const vy = dy[j]!;
      const l2 = len2[j]!;
      let t = l2 > 0 ? ((px - ax) * vx + (py - ay) * vy) / l2 : 0;
      t = t < 0 ? 0 : t > 1 ? 1 : t;
      const ex = ax + t * vx - px;
      const ey = ay + t * vy - py;
      const d = Math.sqrt(ex * ex + ey * ey);
      if (d < best) {
        best = d;
        at = j;
      }
    }
    return `${at} ${best}`;
  } catch (e) {
    return e instanceof Error ? `${e.name}: ${e.message}` : 'other';
  }
}

// ---- what must not be proven ----

/** `m = x.length + 1`: j reaches x.length. */
export function nPlusOne(x: Float64Array): string {
  try {
    const m = (x.length + 1) | 0;
    let s = 0;
    for (let j: i32 = 0; j < m; j++) s += x[j]!;
    return `${s}`;
  } catch (e) {
    return e instanceof Error ? `${e.name}: ${e.message}` : 'other';
  }
}

/** `k` not proven ≥ 0. */
export function nMinusKFree(x: Float64Array, k: i32): string {
  try {
    const m = (x.length - k) | 0;
    let s = 0;
    for (let j: i32 = 0; j < m; j++) s += x[j]!;
    return `${s}`;
  } catch (e) {
    return e instanceof Error ? `${e.name}: ${e.message}` : 'other';
  }
}

/** `m` changes after it is computed. */
export function nMReassigned(x: Float64Array, extra: i32): string {
  try {
    let m = (x.length - 1) | 0;
    m = (m + extra) | 0;
    let s = 0;
    for (let j: i32 = 0; j < m; j++) s += x[j]!;
    return `${s}`;
  } catch (e) {
    return e instanceof Error ? `${e.name}: ${e.message}` : 'other';
  }
}

/** `m` changes between the guard and the loop. */
export function nMChangesAfterGuard(dx: Float64Array, n: i32, extra: i32): string {
  try {
    let m = n;
    if (dx.length < m) return 'too short';
    m = (m + extra) | 0;
    let s = 0;
    for (let j: i32 = 0; j < m; j++) s += dx[j]!;
    return `${s}`;
  } catch (e) {
    return e instanceof Error ? `${e.name}: ${e.message}` : 'other';
  }
}

/** The Array is shortened between `m` and the loop. */
export function nShortenedList(xs: number[]): string {
  try {
    const m = xs.length - 1;
    xs.pop();
    let s = 0;
    for (let j = 0; j < m; j++) s += xs[j]!;
    return `${s}`;
  } catch (e) {
    return e instanceof Error ? `${e.name}: ${e.message}` : 'other';
  }
}

/** The Array is shortened between the guard and the loop. */
export function nShortenedAfterGuard(x: Float64Array, ys: number[]): string {
  try {
    const m = (x.length - 1) | 0;
    if (ys.length < m) return 'too short';
    ys.pop();
    let s = 0;
    for (let j: i32 = 0; j < m; j++) s += ys[j]!;
    return `${s}`;
  } catch (e) {
    return e instanceof Error ? `${e.name}: ${e.message}` : 'other';
  }
}

/** The typed array is reassigned between the guard and the loop. */
export function nReassignedAfterGuard(x: Float64Array, dx: Float64Array, shortFmt: boolean): string {
  try {
    const m = (x.length - 1) | 0;
    let d = new Float64Array(dx);
    if (d.length < m) return 'too short';
    if (shortFmt) d = new Float64Array(0);
    let s = 0;
    for (let j: i32 = 0; j < m; j++) s += d[j]!;
    return `${s}`;
  } catch (e) {
    return e instanceof Error ? `${e.name}: ${e.message}` : 'other';
  }
}

/** The array of `m` is reassigned: `m ≤ x.length` no longer holds for the new x. */
export function nBaseReassigned(x: Float64Array, other: Float64Array): string {
  try {
    let a = new Float64Array(x);
    const m = (a.length - 1) | 0;
    a = new Float64Array(other);
    let s = 0;
    for (let j: i32 = 0; j < m; j++) s += a[j]!;
    return `${s}`;
  } catch (e) {
    return e instanceof Error ? `${e.name}: ${e.message}` : 'other';
  }
}

/** The guard in another branch: it does not cover the loop. */
export function nOtherBranch(x: Float64Array, dx: Float64Array, visit: boolean): string {
  try {
    const m = (x.length - 1) | 0;
    if (visit) {
      if (dx.length < m) return 'too short';
    }
    let s = 0;
    for (let j: i32 = 0; j < m; j++) s += dx[j]!;
    return `${s}`;
  } catch (e) {
    return e instanceof Error ? `${e.name}: ${e.message}` : 'other';
  }
}

/** The comparison reversed: afterwards, dx.length ≤ m. */
export function nReversed(x: Float64Array, dx: Float64Array): string {
  try {
    const m = (x.length - 1) | 0;
    if (dx.length > m) return 'length';
    let s = 0;
    for (let j: i32 = 0; j < m; j++) s += dx[j]!;
    return `${s}`;
  } catch (e) {
    return e instanceof Error ? `${e.name}: ${e.message}` : 'other';
  }
}

/** `=== m` throws: afterwards only `!==` is known. */
export function nEqualThrows(x: Float64Array, dx: Float64Array): string {
  try {
    const m = (x.length - 1) | 0;
    if (dx.length === m) throw new RangeError('equal');
    let s = 0;
    for (let j: i32 = 0; j < m; j++) s += dx[j]!;
    return `${s}`;
  } catch (e) {
    return e instanceof Error ? `${e.name}: ${e.message}` : 'other';
  }
}

/** `&&` in the guard: if `strict` is false it checks nothing. */
export function nWithAnd(x: Float64Array, dx: Float64Array, strict: boolean): string {
  try {
    const m = (x.length - 1) | 0;
    if (dx.length < m && strict) throw new RangeError('too short');
    let s = 0;
    for (let j: i32 = 0; j < m; j++) s += dx[j]!;
    return `${s}`;
  } catch (e) {
    return e instanceof Error ? `${e.name}: ${e.message}` : 'other';
  }
}

/** The guard does not exit the block. */
export function nNeverLeaves(x: Float64Array, dx: Float64Array): string {
  try {
    const m = (x.length - 1) | 0;
    let s = 0;
    if (dx.length < m) s = -1;
    for (let j: i32 = 0; j < m; j++) s += dx[j]!;
    return `${s}`;
  } catch (e) {
    return e instanceof Error ? `${e.name}: ${e.message}` : 'other';
  }
}

/** The guard comes after the loop. */
export function nGuardAfter(x: Float64Array, dx: Float64Array): string {
  try {
    const m = (x.length - 1) | 0;
    let s = 0;
    for (let j: i32 = 0; j < m; j++) s += dx[j]!;
    if (dx.length < m) return `${s} shortFmt`;
    return `${s}`;
  } catch (e) {
    return e instanceof Error ? `${e.name}: ${e.message}` : 'other';
  }
}

/** A bound that may be NaN: `dx.length < NaN` is false, and so is `j >= NaN`. */
export function nBoundNaN(dx: Float64Array, n: number): string {
  try {
    if (dx.length < n) return 'too short';
    let s = 0;
    for (let j: i32 = 0; j < 100; j++) {
      if (j >= n) break;
      s += dx[j]!;
    }
    return `${s}`;
  } catch (e) {
    return e instanceof Error ? `${e.name}: ${e.message}` : 'other';
  }
}

/** A non-integer bound, with the index comparison true (not NaN): j ≤ n < dx.length. */
export function pNonIntegerBound(dx: Float64Array, n: number): string {
  try {
    if (dx.length <= n) return 'too short';
    let s = 0;
    for (let j = 0; j <= n; j++) s += dx[j]!;
    return `${s}`;
  } catch (e) {
    return e instanceof Error ? `${e.name}: ${e.message}` : 'other';
  }
}

/** Equal lengths and then one grows: `i < b.length` no longer bounds `a`. */
export function nEqualsGrows(a: number[], b: number[]): string {
  try {
    if (a.length !== b.length) return 'mismatches';
    b.push(1);
    let s = 0;
    for (let i = 0; i < b.length; i++) s += a[i]!;
    return `${s}`;
  } catch (e) {
    return e instanceof Error ? `${e.name}: ${e.message}` : 'other';
  }
}

/** The bound is a length that grows after the guard (`dx.length >= xs.length`, then `xs.push`). */
export function nBoundedGrows(xs: number[], dx: Float64Array): string {
  try {
    if (dx.length < xs.length) return 'too short';
    xs.push(0);
    let s = 0;
    for (let j = 0; j < xs.length; j++) s += dx[j]!;
    return `${s}`;
  } catch (e) {
    return e instanceof Error ? `${e.name}: ${e.message}` : 'other';
  }
}

/** The same without growing: `dx.length >= xs.length` bounds `j < xs.length`. */
export function pBoundedLength(xs: number[], dx: Float64Array): string {
  if (dx.length < xs.length) return 'too short';
  let s = 0;
  for (let j = 0; j < xs.length; j++) s += dx[j]! * xs[j]!;
  return `${s}`;
}

// ---- `<=` in the index condition ----

/** `i <= a.length`: i reaches a.length. */
export function nLessEqualLength(a: Float64Array): string {
  try {
    let s = 0;
    for (let i = 0; i <= a.length; i++) s += a[i]!;
    return `${s}`;
  } catch (e) {
    return e instanceof Error ? `${e.name}: ${e.message}` : 'other';
  }
}

/** `i <= a.length - 1`: a[i] yes, a[i + 1] no. */
export function pLessEqualMinusOne(a: Float64Array): string {
  let s = 0;
  for (let i = 0; i <= a.length - 1; i++) s += a[i]!;
  return `${s}`;
}
export function nLessEqualMinusOnePlusOne(a: Float64Array): string {
  try {
    let s = 0;
    for (let i = 0; i <= a.length - 1; i++) s += a[i + 1]!;
    return `${s}`;
  } catch (e) {
    return e instanceof Error ? `${e.name}: ${e.message}` : 'other';
  }
}

/** A non-strict bound (`dx.length >= n`) with `j <= n`: j reaches dx.length. */
export function nBoundLessEqual(dx: Float64Array, n: i32): string {
  try {
    if (dx.length < n) return 'too short';
    let s = 0;
    for (let j: i32 = 0; j <= n; j++) s += dx[j]!;
    return `${s}`;
  } catch (e) {
    return e instanceof Error ? `${e.name}: ${e.message}` : 'other';
  }
}
