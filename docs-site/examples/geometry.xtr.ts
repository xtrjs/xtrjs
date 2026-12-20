// Distances over coordinates passed as columns: one Float64Array per field, which crosses to native code without a copy.
// Tested in tests/docs-examples.test.ts.

// #region helpers
const EARTH_RADIUS_M = 6371008.8;
const DEG = Math.PI / 180;

function hav(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const dLat = (lat2 - lat1) * DEG;
  const dLon = (lon2 - lon1) * DEG;
  const s = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * DEG) * Math.cos(lat2 * DEG) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(s)));
}
// #endregion helpers

// #region exports
/** Length in metres of the polyline through the points (lat[i], lon[i]). */
export function polylineLength(lat: Float64Array, lon: Float64Array): number {
  if (lon.length !== lat.length) throw new RangeError('lat and lon must have the same length');
  let total = 0;
  for (let i = 1; i < lat.length; i++) total += hav(lat[i - 1], lon[i - 1], lat[i], lon[i]);
  return total;
}

/** Index of the point closest to (qLat, qLon), or -1 when there are no points. */
export function nearestPoint(lat: Float64Array, lon: Float64Array, qLat: number, qLon: number): number {
  if (lon.length !== lat.length) throw new RangeError('lat and lon must have the same length');
  let best = -1;
  let bestD = Infinity;
  for (let i = 0; i < lat.length; i++) {
    const d = hav(qLat, qLon, lat[i], lon[i]);
    if (d < bestD) {
      bestD = d;
      best = i;
    }
  }
  return best;
}

/** One call for many pairs: writes the distance of pair i into out[i] (the caller's buffer, no copy either way). */
export function distancesInto(lat1: Float64Array, lon1: Float64Array, lat2: Float64Array, lon2: Float64Array, out: Float64Array): void {
  const n = out.length;
  if (lat1.length !== n || lon1.length !== n || lat2.length !== n || lon2.length !== n) {
    throw new RangeError('columns of different lengths');
  }
  for (let i = 0; i < n; i++) out[i] = hav(lat1[i], lon1[i], lat2[i], lon2[i]);
}
// #endregion exports
