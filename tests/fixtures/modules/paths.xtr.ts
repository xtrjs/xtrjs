// Imports from geo.xtr.ts (with the extension, as in Node; Metro also accepts './geo.xtr').
import { scale, haversine as distance, RADIO as R, root } from './geo.xtr.ts';
import type { Point } from './geo.xtr.ts';
import type { Point as Place } from './geo.xtr.ts';

/** The same name as a record in another file with other fields: each file has its own. */
type Leg = { from: i32; upTo: i32; m: f64 };
type Boxed = { min: Point; max: Place };

/** The same name as the helper in geo.xtr.ts, with a different result. */
function rad(g: f64): f64 {
  return g * 2;
}

export function length(lats: Float64Array, lons: Float64Array): f64 {
  if (lons.length !== lats.length) return NaN;
  let total: f64 = 0;
  for (let i: i32 = 1; i < lats.length; i++) {
    const a: Point = { lat: lats[(i - 1) | 0], lon: lons[(i - 1) | 0] };
    const b: Place = { lat: lats[i], lon: lons[i] };
    total += distance(a, b);
  }
  return total;
}

export function legs(lats: Float64Array, lons: Float64Array): Leg[] {
  if (lons.length !== lats.length) return [];
  const out: Leg[] = [];
  for (let i: i32 = 1; i < lats.length; i++) {
    out.push({ from: (i - 1) | 0, upTo: i, m: distance({ lat: lats[(i - 1) | 0], lon: lons[(i - 1) | 0] }, { lat: lats[i], lon: lons[i] }) });
  }
  return out;
}

export function diagonal(c: Boxed): f64 {
  return distance(c.min, c.max);
}

export function doubleUp(v: Float64Array): void {
  scale(v, 2);
}

export function rootOrMinus(x: f64): f64 {
  try {
    return root(x);
  } catch (e) {
    return -1;
  }
}

export function radLocal(x: f64): f64 {
  return rad(x) + R * 0;
}

export function radio(): f64 {
  return R;
}
