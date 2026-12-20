// Shared helpers and types, imported by route.xtr.ts. Tested in tests/docs-examples.test.ts.

// #region geo
export type LatLon = { lat: number; lon: number };

export const EARTH_M = 6371008.8;
const DEG = Math.PI / 180;

/** Great-circle distance in metres. Exported so other *.xtr.ts files can call it natively. */
export function metersBetween(a: LatLon, b: LatLon): number {
  const s =
    Math.sin(((b.lat - a.lat) * DEG) / 2) ** 2 +
    Math.cos(a.lat * DEG) * Math.cos(b.lat * DEG) * Math.sin(((b.lon - a.lon) * DEG) / 2) ** 2;
  return 2 * EARTH_M * Math.asin(Math.min(1, Math.sqrt(s)));
}
// #endregion geo
