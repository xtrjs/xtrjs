// On-device check of imports between *.xtr.ts: routes5.xtr.ts imports functions, a record and a
// constant from here. It has a helper `rad` that is not exported; routes5.xtr.ts has another one with the same name and a
// different result (names are per file). checks/js/geo5.ts has the same text.
export type G5Point = { lat: f64; lon: f64 };
export const G5_RADIO = 6371000;

function rad(g: f64): f64 {
  return (g * Math.PI) / 180;
}

export function g5Haversine(a: G5Point, b: G5Point): f64 {
  const dLat: f64 = rad(b.lat - a.lat);
  const dLon: f64 = rad(b.lon - a.lon);
  const h: f64 = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 2 * G5_RADIO * Math.asin(Math.sqrt(h));
}

/** Writes its parameter: a caller from another file also writes it. */
export function g5Scale(v: Float64Array, k: f64): void {
  for (let i: i32 = 0; i < v.length; i++) v[i] *= k;
}

/** Throws: a caller from another file can also throw. */
export function g5Sqrt(x: f64): f64 {
  if (x < 0) throw new RangeError(`negative: ${x}`);
  return Math.sqrt(x);
}

/** Changes an array of records of the caller (written back, also from another file). */
export function g5Shift(ps: G5Point[], d: f64): void {
  for (let i: i32 = 0; i < ps.length; i++) ps[i].lat += d;
}
