// Boundary matrix (MODE=boundary, benchmarks/boundary/bench.ts on the host, docs/boundary.md): what an exported function
// pays to cross JSI against the work it does natively. One export per (parameter shape, work per element):
//   shapes: Float64Array (no copy), number[], records {x, y}[], two Float64Array columns, Map<number, number>, string,
//           string[];
//   work:   Sum (one cheap pass), Light (one pass, a square root and three operations per element), Two (one pass,
//           a sine and a cosine per element), Heavy (one pass, three transcendental calls per element), Sort (O(n log n)),
//           Pairs (O(n²)).
// Then the patterns of the guide: state in an exported class, batching, returning small results, round trips to the
// runtime and async exports. checks/js/b8boundary.ts has the same text (tests/rn-bench.test.ts): the JS reference.
// Exported names start with `fr` (unique in the app).

type FrP = { x: f64; y: f64 };

function frLight(v: f64): f64 {
  return Math.sqrt(Math.abs(v)) * 0.5 + v;
}

function frTwo(v: f64): f64 {
  return Math.sin(v) + Math.cos(v);
}

function frExpensive(v: f64): f64 {
  return Math.sqrt(Math.abs(Math.sin(v) * Math.cos(v))) + Math.log(1 + Math.abs(v));
}

// ---- Sum: one cheap pass ----
export function frSumF64(a: Float64Array): f64 {
  let s: f64 = 0;
  for (let i: i32 = 0; i < a.length; i++) s += a[i];
  return s;
}
export function frSumArr(a: f64[]): f64 {
  let s: f64 = 0;
  for (let i: i32 = 0; i < a.length; i++) s += a[i];
  return s;
}
export function frSumRec(a: FrP[]): f64 {
  let s: f64 = 0;
  for (const p of a) s += p.x + p.y;
  return s;
}
export function frSumCols(xs: Float64Array, ys: Float64Array): f64 {
  let s: f64 = 0;
  for (let i: i32 = 0; i < xs.length; i++) s += xs[i] + ys[i];
  return s;
}
export function frSumMap(m: Map<f64, f64>): f64 {
  let s: f64 = 0;
  for (const [k, v] of m) s += k + v;
  return s;
}
export function frSumStr(t: string): f64 {
  let s: f64 = 0;
  for (let i: i32 = 0; i < t.length; i++) s += t.charCodeAt(i);
  return s;
}
export function frSumStrs(a: string[]): f64 {
  let s: f64 = 0;
  for (const t of a) s += t.length;
  return s;
}

// ---- Light: one pass, a square root and three operations per element ----
export function frLightF64(a: Float64Array): f64 {
  let s: f64 = 0;
  for (let i: i32 = 0; i < a.length; i++) s += frLight(a[i]);
  return s;
}
export function frLightArr(a: f64[]): f64 {
  let s: f64 = 0;
  for (let i: i32 = 0; i < a.length; i++) s += frLight(a[i]);
  return s;
}
export function frLightRec(a: FrP[]): f64 {
  let s: f64 = 0;
  for (const p of a) s += frLight(p.x + p.y);
  return s;
}
export function frLightCols(xs: Float64Array, ys: Float64Array): f64 {
  let s: f64 = 0;
  for (let i: i32 = 0; i < xs.length; i++) s += frLight(xs[i] + ys[i]);
  return s;
}
export function frLightMap(m: Map<f64, f64>): f64 {
  let s: f64 = 0;
  for (const [k, v] of m) s += frLight(k + v);
  return s;
}
export function frLightStr(t: string): f64 {
  let s: f64 = 0;
  for (let i: i32 = 0; i < t.length; i++) s += frLight(t.charCodeAt(i));
  return s;
}
export function frLightStrs(a: string[]): f64 {
  let s: f64 = 0;
  for (const t of a) s += frLight(t.length);
  return s;
}

// ---- Two: one pass, a sine and a cosine per element ----
export function frTwoF64(a: Float64Array): f64 {
  let s: f64 = 0;
  for (let i: i32 = 0; i < a.length; i++) s += frTwo(a[i]);
  return s;
}
export function frTwoArr(a: f64[]): f64 {
  let s: f64 = 0;
  for (let i: i32 = 0; i < a.length; i++) s += frTwo(a[i]);
  return s;
}
export function frTwoRec(a: FrP[]): f64 {
  let s: f64 = 0;
  for (const p of a) s += frTwo(p.x + p.y);
  return s;
}
export function frTwoCols(xs: Float64Array, ys: Float64Array): f64 {
  let s: f64 = 0;
  for (let i: i32 = 0; i < xs.length; i++) s += frTwo(xs[i] + ys[i]);
  return s;
}
export function frTwoMap(m: Map<f64, f64>): f64 {
  let s: f64 = 0;
  for (const [k, v] of m) s += frTwo(k + v);
  return s;
}
export function frTwoStr(t: string): f64 {
  let s: f64 = 0;
  for (let i: i32 = 0; i < t.length; i++) s += frTwo(t.charCodeAt(i));
  return s;
}
export function frTwoStrs(a: string[]): f64 {
  let s: f64 = 0;
  for (const t of a) s += frTwo(t.length);
  return s;
}

// ---- Heavy: one pass, sin, cos, sqrt and log per element ----
export function frHeavyF64(a: Float64Array): f64 {
  let s: f64 = 0;
  for (let i: i32 = 0; i < a.length; i++) s += frExpensive(a[i]);
  return s;
}
export function frHeavyArr(a: f64[]): f64 {
  let s: f64 = 0;
  for (let i: i32 = 0; i < a.length; i++) s += frExpensive(a[i]);
  return s;
}
export function frHeavyRec(a: FrP[]): f64 {
  let s: f64 = 0;
  for (const p of a) s += frExpensive(p.x + p.y);
  return s;
}
export function frHeavyCols(xs: Float64Array, ys: Float64Array): f64 {
  let s: f64 = 0;
  for (let i: i32 = 0; i < xs.length; i++) s += frExpensive(xs[i] + ys[i]);
  return s;
}
export function frHeavyMap(m: Map<f64, f64>): f64 {
  let s: f64 = 0;
  for (const [k, v] of m) s += frExpensive(k + v);
  return s;
}
export function frHeavyStr(t: string): f64 {
  let s: f64 = 0;
  for (let i: i32 = 0; i < t.length; i++) s += frExpensive(t.charCodeAt(i));
  return s;
}
export function frHeavyStrs(a: string[]): f64 {
  let s: f64 = 0;
  for (const t of a) s += frExpensive(t.length);
  return s;
}

// ---- Sort: O(n log n) on a copy; the result is the middle element ----
export function frSortF64(a: Float64Array): f64 {
  const b = new Float64Array(a);
  b.sort();
  return b.length > 0 ? b[b.length >> 1]! : 0;
}
export function frSortArr(a: f64[]): f64 {
  const b = a.slice();
  b.sort((p, q) => p - q);
  return b.length > 0 ? b[b.length >> 1]! : 0;
}
export function frSortRec(a: FrP[]): f64 {
  const b = a.map((p): FrP => ({ x: p.x, y: p.y }));
  b.sort((p, q) => p.x + p.y - (q.x + q.y));
  return b.length > 0 ? b[b.length >> 1]!.x : 0;
}
export function frSortCols(xs: Float64Array, ys: Float64Array): f64 {
  const b = new Float64Array(xs.length);
  for (let i: i32 = 0; i < xs.length; i++) b[i] = xs[i] + ys[i];
  b.sort();
  return b.length > 0 ? b[b.length >> 1]! : 0;
}
export function frSortMap(m: Map<f64, f64>): f64 {
  const b: f64[] = [];
  for (const [k, v] of m) b.push(k + v);
  b.sort((p, q) => p - q);
  return b.length > 0 ? b[b.length >> 1]! : 0;
}
export function frSortStr(t: string): f64 {
  const b: f64[] = [];
  for (let i: i32 = 0; i < t.length; i++) b.push(t.charCodeAt(i));
  b.sort((p, q) => p - q);
  return b.length > 0 ? b[b.length >> 1]! : 0;
}
export function frSortStrs(a: string[]): f64 {
  const b = a.slice();
  b.sort();
  return b.length > 0 ? b[b.length >> 1]!.length : 0;
}

// ---- Pairs: O(n²), the closest pair ----
export function frPairsF64(a: Float64Array): f64 {
  let best = Infinity;
  for (let i: i32 = 0; i < a.length; i++) {
    for (let j: i32 = (i + 1) | 0; j < a.length; j++) best = Math.min(best, Math.abs(a[i] - a[j]));
  }
  return best;
}
export function frPairsArr(a: f64[]): f64 {
  let best = Infinity;
  for (let i: i32 = 0; i < a.length; i++) {
    for (let j: i32 = (i + 1) | 0; j < a.length; j++) best = Math.min(best, Math.abs(a[i] - a[j]));
  }
  return best;
}
export function frPairsRec(a: FrP[]): f64 {
  let best = Infinity;
  for (let i: i32 = 0; i < a.length; i++) {
    for (let j: i32 = (i + 1) | 0; j < a.length; j++) {
      const dx = a[i].x - a[j].x;
      const dy = a[i].y - a[j].y;
      best = Math.min(best, dx * dx + dy * dy);
    }
  }
  return best;
}
export function frPairsCols(xs: Float64Array, ys: Float64Array): f64 {
  let best = Infinity;
  for (let i: i32 = 0; i < xs.length; i++) {
    for (let j: i32 = (i + 1) | 0; j < xs.length; j++) {
      const dx = xs[i] - xs[j];
      const dy = ys[i] - ys[j];
      best = Math.min(best, dx * dx + dy * dy);
    }
  }
  return best;
}
export function frPairsMap(m: Map<f64, f64>): f64 {
  const v: f64[] = [];
  for (const [k, w] of m) v.push(k + w);
  let best = Infinity;
  for (let i: i32 = 0; i < v.length; i++) {
    for (let j: i32 = (i + 1) | 0; j < v.length; j++) best = Math.min(best, Math.abs(v[i] - v[j]));
  }
  return best;
}
export function frPairsStr(t: string): f64 {
  let same: f64 = 0;
  for (let i: i32 = 0; i < t.length; i++) {
    for (let j: i32 = (i + 1) | 0; j < t.length; j++) if (t.charCodeAt(i) === t.charCodeAt(j)) same++;
  }
  return same;
}
export function frPairsStrs(a: string[]): f64 {
  let same: f64 = 0;
  for (let i: i32 = 0; i < a.length; i++) {
    for (let j: i32 = (i + 1) | 0; j < a.length; j++) if (a[i] === a[j]) same++;
  }
  return same;
}

// ---- Pattern: state in an exported class (the nearest point, asked many times) ----
/** Before: the points cross on every call (records, copied). */
export function frNearestRec(ps: FrP[], x: f64, y: f64): i32 {
  let best = Infinity;
  let at: i32 = -1;
  for (let i: i32 = 0; i < ps.length; i++) {
    const dx = ps[i].x - x;
    const dy = ps[i].y - y;
    const d = dx * dx + dy * dy;
    if (d < best) {
      best = d;
      at = i;
    }
  }
  return at;
}
/** Columns: no copy, but still passed on every call. */
export function frNearestCols(xs: Float64Array, ys: Float64Array, x: f64, y: f64): i32 {
  let best = Infinity;
  let at: i32 = -1;
  for (let i: i32 = 0; i < xs.length; i++) {
    const dx = xs[i] - x;
    const dy = ys[i] - y;
    const d = dx * dx + dy * dy;
    if (d < best) {
      best = d;
      at = i;
    }
  }
  return at;
}
/** After: the points cross once, into an instance that keeps them natively; each query passes two numbers. */
export class FrPoints {
  #xs: Float64Array;
  #ys: Float64Array;
  constructor(xs: Float64Array, ys: Float64Array) {
    this.#xs = new Float64Array(xs);
    this.#ys = new Float64Array(ys);
  }
  get size(): i32 {
    return this.#xs.length;
  }
  nearest(x: f64, y: f64): i32 {
    let best = Infinity;
    let at: i32 = -1;
    for (let i: i32 = 0; i < this.#xs.length; i++) {
      const dx = this.#xs[i] - x;
      const dy = this.#ys[i] - y;
      const d = dx * dx + dy * dy;
      if (d < best) {
        best = d;
        at = i;
      }
    }
    return at;
  }
}

// ---- Pattern: batching (a distance asked for many pairs) ----
const FR_R: f64 = 6371000;
function frRad(d: f64): f64 {
  return (d * Math.PI) / 180;
}
function frHav(lat1: f64, lon1: f64, lat2: f64, lon2: f64): f64 {
  const dLat = frRad(lat2 - lat1);
  const dLon = frRad(lon2 - lon1);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(frRad(lat1)) * Math.cos(frRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * FR_R * Math.asin(Math.min(1, Math.sqrt(h)));
}
type FrGeo = { lat: f64; lon: f64 };
/** Before: one call per pair, two records each. */
export function frHaversine(a: FrGeo, b: FrGeo): f64 {
  return frHav(a.lat, a.lon, b.lat, b.lon);
}
/** One call per pair, four numbers. */
export function frHaversine4(lat1: f64, lon1: f64, lat2: f64, lon2: f64): f64 {
  return frHav(lat1, lon1, lat2, lon2);
}
/** After: one call for every pair (columns in, results written into `out`). */
export function frHaversineAll(lat1: Float64Array, lon1: Float64Array, lat2: Float64Array, lon2: Float64Array, out: Float64Array): void {
  const n = out.length;
  if (lat1.length !== n || lon1.length !== n || lat2.length !== n || lon2.length !== n) throw new RangeError('columns of different lengths');
  for (let i: i32 = 0; i < n; i++) out[i] = frHav(lat1[i]!, lon1[i]!, lat2[i]!, lon2[i]!);
}

// ---- Pattern: returning small results ----
/** A result as big as the input, as an `Array` (copied out element by element). */
export function frPrefixArr(a: Float64Array): f64[] {
  const out: f64[] = [];
  let s: f64 = 0;
  for (let i: i32 = 0; i < a.length; i++) {
    s += a[i];
    out.push(s);
  }
  return out;
}
/** The same result as a new `Float64Array`. */
export function frPrefixF64(a: Float64Array): Float64Array {
  const out = new Float64Array(a.length);
  let s: f64 = 0;
  for (let i: i32 = 0; i < a.length; i++) {
    s += a[i];
    out[i] = s;
  }
  return out;
}
/** The same result written into a buffer the caller passes (no copy either way). */
export function frPrefixInto(a: Float64Array, out: Float64Array): void {
  let s: f64 = 0;
  for (let i: i32 = 0; i < a.length; i++) {
    s += a[i];
    out[i] = s;
  }
}
/** Records out, built with one cheap pass (each record is a new JS object made by the bridge). */
export function frToRecords(xs: Float64Array, ys: Float64Array): FrP[] {
  const out: FrP[] = [];
  if (ys.length !== xs.length) throw new RangeError('columns of different lengths');
  for (let i: i32 = 0; i < xs.length; i++) out.push({ x: xs[i], y: ys[i] });
  return out;
}
type FrStats = { min: f64; max: f64; mean: f64 };
/** Only what the screen shows: three numbers in a record. */
export function frStats(a: Float64Array): FrStats {
  let min = Infinity;
  let max = -Infinity;
  let s: f64 = 0;
  for (let i: i32 = 0; i < a.length; i++) {
    s += a[i];
    min = Math.min(min, a[i]);
    max = Math.max(max, a[i]);
  }
  return { min, max, mean: a.length > 0 ? s / a.length : 0 };
}

// ---- Pattern: round trips to the runtime in a hot loop ----
/** Before: `toLocaleString` per element (each one asks the JavaScript runtime). */
export function frLabelsLocale(a: Float64Array): f64 {
  let n: f64 = 0;
  for (let i: i32 = 0; i < a.length; i++) n += a[i].toLocaleString('en-US').length;
  return n;
}
/** After: a format that needs no locale, computed natively. */
export function frLabelsFixed(a: Float64Array): f64 {
  let n: f64 = 0;
  for (let i: i32 = 0; i < a.length; i++) n += a[i].toFixed(2).length;
  return n;
}
/** Before: a comparator with `localeCompare` (one round trip per comparison). */
export function frSortLocale(a: string[]): string {
  const b = a.slice();
  b.sort((p, q) => p.localeCompare(q));
  return b.length > 0 ? b[0] : '';
}
/** After: code-unit order natively (when the text is keys or ASCII). */
export function frSortCodes(a: string[]): string {
  const b = a.slice();
  b.sort();
  return b.length > 0 ? b[0] : '';
}

// ---- Pattern: async exports for long work ----
function frPairsRange(a: Float64Array, from: i32, to: i32): f64 {
  let best = Infinity;
  for (let i: i32 = from; i < to; i++) {
    for (let j: i32 = (i + 1) | 0; j < a.length; j++) best = Math.min(best, Math.abs(a[i] - a[j]));
  }
  return best;
}
/** The O(n²) pass off the JavaScript thread. */
export async function frPairsAsync(a: Float64Array): Promise<f64> {
  return frPairsRange(a, 0, a.length);
}
/** A slice of the rows, so that `Promise.all` can run several on the worker threads. */
export async function frPairsAsyncPart(a: Float64Array, from: i32, to: i32): Promise<f64> {
  return frPairsRange(a, from, to);
}
