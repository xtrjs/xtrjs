// On-device check of the new conveniences: destructuring, top-level constants, derived records
// (Pick/Omit/Partial/Readonly), typed arrays as record fields, borrows (`const r = rows[i]`) and
// `a[i - 1]` in i32. Prefix cm. checks/js/conveniences.ts has the same text.

// ---- Constants ----
const RADIO = 6371000;
const DIAM = 2 * RADIO;
const N: i32 = 4;
const M: i32 = -3;
export const CM_NAME = 'xtrjs';
const EMPTY = '';
const ON = true;
const TAU = Math.PI * 2;
const EPS = Number.EPSILON;
const NEG = -RADIO / 3;
const NOTHING = NaN;
const INF = -Infinity;
const OTHER_N: i32 = N;
const MAXI = Number.MAX_SAFE_INTEGER;

export function cmScale(x: f64): f64 {
  return x * DIAM + TAU - NEG;
}

export function cmShadow(x: f64): f64 {
  const RADIO: f64 = 1;
  return x + RADIO;
}

export function cmCount(): i32 {
  let s: i32 = 0;
  for (let i: i32 = 0; i < N; i++) s = (s + i) | 0;
  return ON ? (s + M) | 0 : -1;
}

export function cmTable(): Float64Array {
  const t = new Float64Array(OTHER_N);
  t.fill(EPS);
  t[N - 1] = RADIO;
  return t;
}

export function cmGreeting(n: i32): string {
  return `${CM_NAME}:${n}${EMPTY}` + CM_NAME.length;
}

export function cmClassify(k: i32): string {
  switch (k) {
    case N:
      return 'n';
    case M:
      return 'm';
    default:
      return CM_NAME;
  }
}

export function cmByDefault(x: f64 = DIAM): f64 {
  return x;
}

export function cmOdd(): f64 {
  return Number.isNaN(NOTHING) ? INF + MAXI : 0;
}

class Meter {
  base: f64 = RADIO;
  measures(x: f64): f64 {
    return this.base + x * TAU;
  }
}

export function cmMeasure(x: f64): f64 {
  return new Meter().measures(x);
}

// ---- Destructuring ----
export type CmStop = { id: i32; name: string; lat: f64; lon: f64; zone?: i32 };

export function cmSum(p: CmStop): f64 {
  const { lat, lon: lo } = p;
  return lat + lo;
}

export function cmZone(p: CmStop): i32 {
  const { zone = -1, id } = p;
  return (Math.imul(zone, 100) + id) | 0;
}

export function cmLabel({ name, id }: CmStop): string {
  return name + '#' + id;
}

export function cmFirst(xs: f64[]): f64 {
  const [a, , c] = xs;
  return a * 10 + c;
}

export function cmWithDefault(xs: i32[]): i32 {
  const [a, b = 7] = xs;
  return (a + b) | 0;
}

export function cmTypedArrays(xs: Float64Array): f64 {
  let [x, y] = xs;
  x += 1;
  return x * y;
}

export function cmTraverse(ps: CmStop[]): f64 {
  let s: f64 = 0;
  for (const { lat, zone = 0 } of ps) s += lat * f64(zone);
  return s;
}

export function cmPairs(ps: f64[][]): f64 {
  let s: f64 = 0;
  for (const [a, b] of ps) s += a - b;
  return s;
}

// ---- Derived records ----
type CmCoord = Pick<CmStop, 'lat' | 'lon'>;
type CmUnnamed = Omit<CmStop, 'name' | 'zone'>;
type CmChanges = Partial<CmCoord>;
type CmFixed = Readonly<CmStop>;

export function cmCenter(ps: CmFixed[]): CmCoord {
  let lat: f64 = 0;
  let lon: f64 = 0;
  for (const p of ps) {
    lat += p.lat;
    lon += p.lon;
  }
  const n = f64(ps.length);
  return { lat: lat / n, lon: lon / n };
}

export function cmUnnamed(p: CmStop): CmUnnamed {
  return { id: p.id, lat: p.lat, lon: p.lon };
}

export function cmApply(c: CmCoord, d: CmChanges): CmCoord {
  return { lat: d.lat ?? c.lat, lon: d.lon ?? c.lon };
}

// ---- Typed arrays as record fields ----
export type CmSignal = { name: string; xs: Float64Array; marks: Uint8Array };
export type CmLayer = { weight: Float32Array; ids: Int32Array };

function scaleInPlace(v: Float64Array, k: f64): void {
  for (let i: i32 = 0; i < v.length; i++) v[i] *= k;
}

export function cmSummary(s: CmSignal): f64 {
  let t: f64 = 0;
  for (let i: i32 = 0; i < s.xs.length; i++) t += s.xs[i] * f64(s.marks[i % s.marks.length | 0] ?? 1);
  return t + f64(s.name.length);
}

export function cmCreate(n: i32): CmSignal {
  const xs = new Float64Array(n);
  for (let i: i32 = 0; i < n; i++) xs[i] = f64(i) / 3;
  const s: CmSignal = { name: `s${n}`, xs, marks: new Uint8Array(n).fill(7) };
  scaleInPlace(s.xs, 2);
  s.marks[0] = 1;
  s.xs.subarray(1).sort();
  return s;
}

export function cmScaled(s: CmSignal, k: f64): CmSignal {
  const xs = new Float64Array(s.xs);
  for (let i: i32 = 0; i < xs.length; i++) xs[i] *= k;
  return { name: s.name, xs, marks: s.marks.slice() };
}

export function cmLayers(n: i32): CmLayer[] {
  const out: CmLayer[] = [];
  for (let i: i32 = 0; i < n; i++) out.push({ weight: new Float32Array(2).fill(f64(i) + 0.1), ids: Int32Array.of(i, (-i) | 0) });
  return out;
}

export function cmWeights(cs: CmLayer[]): f64 {
  let t: f64 = 0;
  for (const c of cs) t += c.weight.reduce((a, x) => a + x, 0) + f64(c.ids[1]);
  return t;
}

// ---- Borrows ----
type CmPoint = { x: f64; y: f64 };
type CmRow = { id: i32; total: f64; pts: CmPoint[] };

export function cmCloses(rows: CmRow[]): f64 {
  let s: f64 = 0;
  for (let i: i32 = 0; i < rows.length; i++) {
    const r = rows[i];
    r.total = r.pts.reduce((a, p) => a + p.x, 0);
    if (r.pts.length > 0) {
      const last = r.pts.at(-1)!;
      last.y = 0;
    }
    s += r.total;
  }
  return s;
}

export function cmRead(rows: CmRow[], i: i32): f64 {
  if (i < 0 || i >= rows.length) throw new RangeError(`no row ${i}`);
  const r = rows[i];
  const pts = r.pts;
  let s: f64 = f64(r.id);
  for (let k: i32 = 1; k < pts.length; k++) s += pts[k].x - pts[k - 1].x;
  return s;
}

export function cmBorrowedMap(n: i32): string {
  const m = new Map<i32, CmRow>();
  for (let i: i32 = 0; i < n; i++) m.set(i, { id: i, total: 0, pts: [{ x: f64(i), y: 1 }] });
  for (let i: i32 = 0; i < n; i++) {
    const f = m.get(i)!;
    f.total += f.pts[0].x * 2;
    f.pts.push({ x: f.total, y: 0 });
  }
  let out = '';
  for (const [k, f] of m) out += `${k}=${f.total}/${f.pts.length};`;
  return out;
}

// ---- i32: a[i - 1] and i < n - 1 ----
export function cmDifferences(xs: Int32Array): Int32Array {
  const out = new Int32Array(xs.length);
  for (let i: i32 = 1; i < xs.length; i++) out[i] = (xs[i] - xs[i - 1]) | 0;
  for (let i: i32 = 0; i < xs.length - 1; i++) out[i] = (out[i] + xs[i + 1]) | 0;
  return out;
}
import { f64 } from '../../../../packages/xtrjs/types/runtime.ts';
