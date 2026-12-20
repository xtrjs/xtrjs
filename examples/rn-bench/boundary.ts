// The boundary matrix and the guide's patterns (docs/boundary.md), measured with the exports of checks/b8boundary.xtr.ts:
// `N` is the native module (global.__xtr, or what the Metro wrapper exports in Release) and `J` the same text as JS
// (checks/js/b8boundary.ts). The same file runs in the app (MODE=boundary, App.tsx) and on the host in Hermes with the
// real bridge (benchmarks/boundary/bench.ts transpiles it into the script): no imports, plain functions.
//
// Each case: the median time of one call, in a batch long enough to time (about BATCH_MS), over RUNS batches. For small
// sizes that is the cost of calling the export in a loop from JS; for 100,000 elements a batch is one call.
// Rows: { kind: 'matrix', shape, work, n, native_us, js_us, ratio } (ratio = js / native: > 1, native wins) and
// { kind: 'pattern', pattern, variant, ms }.

type Any = any;
type Row = Record<string, string | number | boolean>;

const BATCH_MS = 4;
const RUNS = 5;

function frMedian(xs: number[]): number {
  const s = xs.slice().sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
}

/** µs per call of `f`: batches of `r` calls (r chosen from one timed call), median of RUNS batches. */
function frPerCall(now: () => number, f: () => unknown): number {
  f();
  let t = now();
  f();
  const one = Math.max(now() - t, 0.0005);
  const r = Math.max(1, Math.min(200000, Math.ceil(BATCH_MS / one)));
  const batches: number[] = [];
  for (let k = 0; k < RUNS; k++) {
    t = now();
    for (let i = 0; i < r; i++) f();
    batches.push((now() - t) / r);
  }
  return frMedian(batches) * 1000;
}

/** ms of one run of `f` (median of RUNS runs after one warm-up). */
function frMs(now: () => number, f: () => unknown, runs = RUNS): number {
  f();
  const xs: number[] = [];
  for (let k = 0; k < runs; k++) {
    const t = now();
    f();
    xs.push(now() - t);
  }
  return frMedian(xs);
}

function frSeries(n: number, seed: number): Float64Array {
  let s = seed >>> 0;
  const out = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    out[i] = (s / 4294967296) * 200 - 100;
  }
  return out;
}

const FR_SHAPES = ['F64', 'Arr', 'Rec', 'Cols', 'Map', 'Str', 'Strs'];
const FR_WORKS = ['Sum', 'Light', 'Two', 'Heavy', 'Sort', 'Pairs'];

/** The arguments of each shape for `n` elements (built once, outside the timing). */
function frInputs(n: number): Record<string, unknown[]> {
  const v = frSeries(n, 42);
  const w = frSeries(n, 7);
  const arr: number[] = [];
  const rec: { x: number; y: number }[] = [];
  const m = new Map<number, number>();
  const strs: string[] = [];
  let txt = '';
  for (let i = 0; i < n; i++) {
    arr.push(v[i]);
    rec.push({ x: v[i], y: w[i] });
    m.set(i, v[i]);
    strs.push(`k${Math.floor((w[i] + 100) * 1000)}`);
    txt += String.fromCharCode(32 + (Math.floor((v[i] + 100) * 1000) % 95));
  }
  return { F64: [v], Arr: [arr], Rec: [rec], Cols: [v, w], Map: [m], Str: [txt], Strs: [strs] };
}

function frEqual(a: unknown, b: unknown): boolean {
  return a === b || (typeof a === 'number' && typeof b === 'number' && (Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a)) || (a !== a && b !== b)));
}

export function frMatrix(N: Any, J: Any, now: () => number, log: (s: string) => void, sizes = [10, 1000, 100000]): Row[] {
  const rows: Row[] = [];
  for (const n of sizes) {
    const ent = frInputs(n);
    for (const work of FR_WORKS) {
      // O(n²) at 100,000 elements is 5·10⁹ pairs: out.
      if (work === 'Pairs' && n > 1000) continue;
      for (const shape of FR_SHAPES) {
        const name = `fr${work}${shape}`;
        const args = ent[shape];
        const nat = N[name](...args);
        const js = J[name](...args);
        const native_us = frPerCall(now, () => N[name](...args));
        const js_us = frPerCall(now, () => J[name](...args));
        const row: Row = { kind: 'matrix', shape, work, n, native_us: +native_us.toFixed(3), js_us: +js_us.toFixed(3), ratio: +(js_us / native_us).toFixed(2), same: frEqual(nat, js) };
        rows.push(row);
        log(`ROW ${JSON.stringify(row)}`);
      }
    }
  }
  return rows;
}

function frPattern(rows: Row[], log: (s: string) => void, pattern: string, variant: string, ms: number, extra: Row = {}) {
  const row: Row = { kind: 'pattern', pattern, variant, ms: +ms.toFixed(3), ...extra };
  rows.push(row);
  log(`ROW ${JSON.stringify(row)}`);
}

export async function frPatterns(N: Any, J: Any, now: () => number, log: (s: string) => void): Promise<Row[]> {
  const rows: Row[] = [];

  // State in an exported class: 10,000 points, 100 nearest-point queries.
  {
    const n = 10000;
    const q = 100;
    const xs = frSeries(n, 1);
    const ys = frSeries(n, 2);
    const ps: { x: number; y: number }[] = [];
    for (let i = 0; i < n; i++) ps.push({ x: xs[i], y: ys[i] });
    const qx = frSeries(q, 3);
    const qy = frSeries(q, 4);
    const queries = (f: (x: number, y: number) => number) => () => {
      let s = 0;
      for (let i = 0; i < q; i++) s += f(qx[i], qy[i]);
      return s;
    };
    frPattern(rows, log, 'state', 'js records', frMs(now, queries((x, y) => J.frNearestRec(ps, x, y))));
    frPattern(rows, log, 'state', 'native records every call', frMs(now, queries((x, y) => N.frNearestRec(ps, x, y))));
    frPattern(rows, log, 'state', 'native columns every call', frMs(now, queries((x, y) => N.frNearestCols(xs, ys, x, y))));
    const native = new N.FrPoints(xs, ys);
    const js = new J.FrPoints(xs, ys);
    frPattern(rows, log, 'state', 'native class: constructor once', frMs(now, () => new N.FrPoints(xs, ys)));
    frPattern(rows, log, 'state', 'native class: queries', frMs(now, queries((x, y) => native.nearest(x, y))));
    frPattern(rows, log, 'state', 'js class: queries', frMs(now, queries((x, y) => js.nearest(x, y))));
    const same = queries((x, y) => native.nearest(x, y))() === queries((x, y) => J.frNearestRec(ps, x, y))();
    frPattern(rows, log, 'state', 'same result', 0, { same: same });
  }

  // Batching: 10,000 distances.
  {
    const n = 10000;
    const lat1 = frSeries(n, 5).map((v) => 40 + v / 1000);
    const lon1 = frSeries(n, 6).map((v) => -7 + v / 1000);
    const lat2 = frSeries(n, 7).map((v) => 40 + v / 1000);
    const lon2 = frSeries(n, 8).map((v) => -7 + v / 1000);
    const a: { lat: number; lon: number }[] = [];
    const b: { lat: number; lon: number }[] = [];
    for (let i = 0; i < n; i++) {
      a.push({ lat: lat1[i], lon: lon1[i] });
      b.push({ lat: lat2[i], lon: lon2[i] });
    }
    const out = new Float64Array(n);
    const byPair = (f: (p: Any, q: Any) => number) => () => {
      let s = 0;
      for (let i = 0; i < n; i++) s += f(a[i], b[i]);
      return s;
    };
    frPattern(rows, log, 'batching', 'js one call per pair (records)', frMs(now, byPair((p, q) => J.frHaversine(p, q))));
    frPattern(rows, log, 'batching', 'native one call per pair (records)', frMs(now, byPair((p, q) => N.frHaversine(p, q))));
    frPattern(rows, log, 'batching', 'native one call per pair (4 numbers)', frMs(now, () => {
      let s = 0;
      for (let i = 0; i < n; i++) s += N.frHaversine4(lat1[i], lon1[i], lat2[i], lon2[i]);
      return s;
    }));
    frPattern(rows, log, 'batching', 'js one call for all (columns)', frMs(now, () => J.frHaversineAll(lat1, lon1, lat2, lon2, out)));
    frPattern(rows, log, 'batching', 'native one call for all (columns)', frMs(now, () => N.frHaversineAll(lat1, lon1, lat2, lon2, out)));
  }

  // Returning small results: 100,000 elements in.
  {
    const n = 100000;
    const v = frSeries(n, 9);
    const out = new Float64Array(n);
    frPattern(rows, log, 'results', 'js number[] result', frMs(now, () => J.frPrefixArr(v)));
    frPattern(rows, log, 'results', 'native number[] result', frMs(now, () => N.frPrefixArr(v)));
    frPattern(rows, log, 'results', 'native Float64Array result', frMs(now, () => N.frPrefixF64(v)));
    frPattern(rows, log, 'results', 'native into a caller buffer', frMs(now, () => N.frPrefixInto(v, out)));
    frPattern(rows, log, 'results', 'native small record result', frMs(now, () => N.frStats(v)));
    frPattern(rows, log, 'results', 'js small record result', frMs(now, () => J.frStats(v)));
    const w = frSeries(n, 12);
    frPattern(rows, log, 'results', 'js records result', frMs(now, () => J.frToRecords(v, w)));
    frPattern(rows, log, 'results', 'native records result', frMs(now, () => N.frToRecords(v, w)));
  }

  // Round trips to the runtime: 1,000 elements.
  {
    const n = 1000;
    const v = frSeries(n, 10);
    const strs: string[] = [];
    for (let i = 0; i < n; i++) strs.push(`k${Math.floor((v[i] + 100) * 1000)}`);
    frPattern(rows, log, 'runtime', 'js toLocaleString per element', frMs(now, () => J.frLabelsLocale(v)));
    frPattern(rows, log, 'runtime', 'native toLocaleString per element', frMs(now, () => N.frLabelsLocale(v)));
    frPattern(rows, log, 'runtime', 'js toFixed per element', frMs(now, () => J.frLabelsFixed(v)));
    frPattern(rows, log, 'runtime', 'native toFixed per element', frMs(now, () => N.frLabelsFixed(v)));
    frPattern(rows, log, 'runtime', 'js sort with localeCompare', frMs(now, () => J.frSortLocale(strs)));
    frPattern(rows, log, 'runtime', 'native sort with localeCompare', frMs(now, () => N.frSortLocale(strs)));
    frPattern(rows, log, 'runtime', 'js sort by code units', frMs(now, () => J.frSortCodes(strs)));
    frPattern(rows, log, 'runtime', 'native sort by code units', frMs(now, () => N.frSortCodes(strs)));
  }

  // Async exports: an O(n²) pass over 4,000 numbers.
  {
    const n = 4000;
    const v = frSeries(n, 11);
    frPattern(rows, log, 'async', 'js sync (JS thread blocked)', frMs(now, () => J.frPairsF64(v), 3));
    frPattern(rows, log, 'async', 'native sync (JS thread blocked)', frMs(now, () => N.frPairsF64(v), 3));
    const blockTimes: number[] = [];
    const totals: number[] = [];
    const parts: number[] = [];
    for (let k = 0; k < 4; k++) {
      const t0 = now();
      const p = N.frPairsAsync(v);
      const t1 = now();
      await p;
      const t2 = now();
      if (k > 0) {
        blockTimes.push(t1 - t0);
        totals.push(t2 - t0);
      }
      const t3 = now();
      // Rows split so that each part has about the same number of pairs.
      const cuts = [0, Math.round(n * (1 - Math.sqrt(0.75))), Math.round(n * (1 - Math.sqrt(0.5))), Math.round(n * (1 - Math.sqrt(0.25))), n];
      const ps: Promise<number>[] = [];
      for (let c = 0; c < 4; c++) ps.push(N.frPairsAsyncPart(v, cuts[c], cuts[c + 1]));
      await Promise.all(ps);
      if (k > 0) parts.push(now() - t3);
    }
    frPattern(rows, log, 'async', 'native async: JS thread blocked', frMedian(blockTimes));
    frPattern(rows, log, 'async', 'native async: until resolved', frMedian(totals));
    frPattern(rows, log, 'async', 'native async: 4 parts with Promise.all', frMedian(parts));
  }
  return rows;
}
