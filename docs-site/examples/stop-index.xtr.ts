// State across calls: an exported class keeps its data natively, built once and queried many times.
// The shape of the street-graph and trip-planner classes of the first real migration.
// Tested in tests/docs-examples.test.ts.

const DEG_TO_M = 111320;

// #region class
export class StopIndex {
  #lat: Float64Array;
  #lon: Float64Array;
  #cellDeg: number;
  #cells: Map<number, i32[]> = new Map();

  /** Built once: copies the columns and buckets every stop into a grid cell of `cellDeg` degrees. */
  constructor(lat: Float64Array, lon: Float64Array, cellDeg: number) {
    if (lon.length !== lat.length) throw new RangeError('lat and lon must have the same length');
    if (!(cellDeg > 0)) throw new RangeError('cellDeg must be positive');
    this.#lat = new Float64Array(lat);
    this.#lon = new Float64Array(lon);
    this.#cellDeg = cellDeg;
    for (let i: i32 = 0; i < lat.length; i++) {
      const key = this.#key(Math.floor(lat[i] / cellDeg), Math.floor(lon[i] / cellDeg));
      if (!this.#cells.has(key)) this.#cells.set(key, []);
      this.#cells.get(key)!.push(i);
    }
  }

  get size(): number {
    return this.#lat.length;
  }

  /** Index of the closest stop, or -1 for an empty index. */
  nearest(lat: number, lon: number): number {
    let best = -1;
    let bestD = Infinity;
    for (let i = 0; i < this.#lat.length; i++) {
      const d = this.#dist2(lat, lon, i);
      if (d < bestD) {
        bestD = d;
        best = i;
      }
    }
    return best;
  }

  /** The stops within `meters` of (lat, lon), in index order. Looks only at the cells around the point. */
  within(lat: number, lon: number, meters: number): Int32Array {
    const r = Math.ceil(meters / DEG_TO_M / this.#cellDeg);
    const cy = Math.floor(lat / this.#cellDeg);
    const cx = Math.floor(lon / this.#cellDeg);
    const hits: i32[] = [];
    for (let y = cy - r; y <= cy + r; y++) {
      for (let x = cx - r; x <= cx + r; x++) {
        const key = this.#key(y, x);
        if (!this.#cells.has(key)) continue;
        for (const i of this.#cells.get(key)!) {
          if (this.#dist2(lat, lon, i) <= meters * meters) hits.push(i);
        }
      }
    }
    hits.sort((a, b) => a - b);
    const out = new Int32Array(hits.length);
    for (let k = 0; k < hits.length; k++) out[k] = hits[k];
    return out;
  }

  #key(cy: number, cx: number): number {
    return cy * 1000003 + cx;
  }

  /** Squared distance in metres (equirectangular: fine at city scale). */
  #dist2(lat: number, lon: number, i: number): number {
    const dy = (this.#lat[i]! - lat) * DEG_TO_M;
    const dx = (this.#lon[i]! - lon) * DEG_TO_M * Math.cos(lat * (Math.PI / 180));
    return dx * dx + dy * dy;
  }
}
// #endregion class
