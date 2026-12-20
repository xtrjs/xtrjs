// Functions and a record imported by other files (tests/modules.test.ts).
export type Point = { lat: f64; lon: f64 };
export const RADIO = 6371000;

/** A helper that is not exported: paths.xtr.ts has another one with the same name and a different result. */
function rad(g: f64): f64 {
  return (g * Math.PI) / 180;
}

export function haversine(a: Point, b: Point): f64 {
  const dLat: f64 = rad(b.lat - a.lat);
  const dLon: f64 = rad(b.lon - a.lon);
  const h: f64 = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 2 * RADIO * Math.asin(Math.sqrt(h));
}

/** Writes its parameter: a caller from another file writes it too. */
export function scale(v: Float64Array, k: f64): void {
  for (let i: i32 = 0; i < v.length; i++) v[i] *= k;
}

/** Throws: a caller from another file can throw too. */
export function root(x: f64): f64 {
  if (x < 0) throw new RangeError(`negative: ${x}`);
  return Math.sqrt(x);
}
