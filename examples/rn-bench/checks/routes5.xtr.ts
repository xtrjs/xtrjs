// Imports from geo5.xtr.ts (functions, a record, a constant, with and without renaming). checks/js/routes5.ts has the
// same text (imports from ./geo5).
import { g5Scale, g5Haversine as distance, G5_RADIO as R, g5Sqrt, g5Shift } from './geo5.xtr';
import type { G5Point } from './geo5.xtr';
import type { G5Point as Place } from './geo5.xtr';

type Leg = { from: i32; upTo: i32; m: f64 };
type Boxed = { min: G5Point; max: Place };

/** The same name as the helper in geo5.xtr.ts, with a different result. */
function rad(g: f64): f64 {
  return g * 2;
}

export function r5Length(lats: Float64Array, lons: Float64Array): f64 {
  if (lons.length !== lats.length) return NaN;
  let total: f64 = 0;
  for (let i: i32 = 1; i < lats.length; i++) {
    const a: G5Point = { lat: lats[i - 1], lon: lons[i - 1] };
    const b: Place = { lat: lats[i], lon: lons[i] };
    total += distance(a, b);
  }
  return total;
}

export function r5Legs(lats: Float64Array, lons: Float64Array): Leg[] {
  if (lons.length !== lats.length) return [];
  const out: Leg[] = [];
  for (let i: i32 = 1; i < lats.length; i++) {
    out.push({ from: (i - 1) | 0, upTo: i, m: distance({ lat: lats[i - 1], lon: lons[i - 1] }, { lat: lats[i], lon: lons[i] }) });
  }
  return out;
}

export function r5Diagonal(c: Boxed): f64 {
  return distance(c.min, c.max);
}

export function r5Double(v: Float64Array): void {
  g5Scale(v, 2);
}

export function r5Move(ps: G5Point[]): i32 {
  g5Shift(ps, 0.5);
  return ps.length;
}

export function r5RootOrMinus(x: f64): f64 {
  try {
    return g5Sqrt(x);
  } catch (e) {
    return -1;
  }
}

export function r5RootThrows(x: f64): f64 {
  return g5Sqrt(x) + 1;
}

export function r5RadLocal(x: f64): f64 {
  return rad(x) + R * 0;
}

export function r5Radio(): f64 {
  return R;
}
