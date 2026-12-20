// Imports another *.xtr.ts file: natively a plain Rust call in the same crate, nothing crosses JSI.

// #region route
import { metersBetween, type LatLon } from './geo.xtr';
import * as geo from './geo.xtr';

/** Length of a route given as columns; the records live only inside native code. */
export function routeMeters(lat: Float64Array, lon: Float64Array): number {
  if (lon.length !== lat.length) throw new RangeError('lat and lon must have the same length');
  let total = 0;
  for (let i = 1; i < lat.length; i++) {
    const a: LatLon = { lat: lat[i - 1], lon: lon[i - 1] };
    const b: LatLon = { lat: lat[i], lon: lon[i] };
    total += metersBetween(a, b);
  }
  return total;
}

/** The same constant through a namespace import. */
export function earthCircumference(): number {
  return 2 * Math.PI * geo.EARTH_M;
}
// #endregion route
