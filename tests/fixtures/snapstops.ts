// Port of a real kernel (tests/snapstops.test.ts): `snapStops` from a bus app, which places each stop of a bus
// pattern along the pattern's polyline. Dynamic programming over (stop, segment): each stop goes to the closest point
// of its segment, and two consecutive stops on the same segment stay in order; the assignment with the smallest sum
// of distances wins. If no ordered assignment exists (stops in the opposite direction of the line), disorder within a
// segment is allowed and fixed at the end.
//
// What stays in JavaScript: decoding the polyline, building the line (x, y, along, dx, dy, len2 in meters on a local
// plane) and `kx`, which needs Math.cos (not supported: not bit-identical across engines). They come in as arrays and a
// record. Differences with the original: stops come as two arrays (lat, lon) instead of objects, the result is a
// Float64Array instead of number[], `ordered` is an explicit parameter of an internal function, and i32 arithmetic is
// written in the asm.js style. Everything else, including the order of floating-point operations, is the same.

export type Frame = { lat0: f64; lon0: f64; kx: f64 };

function metersPerDeg(): f64 {
  return 111_194.93; // 2π·6371000/360
}

function toX(f: Frame, lon: f64): f64 {
  return (lon - f.lon0) * f.kx;
}

function toY(f: Frame, lat: f64): f64 {
  return (lat - f.lat0) * metersPerDeg();
}

// Parameter (0 … 1) of the point of segment `j` closest to (px, py).
function tOnSegment(x: Float64Array, y: Float64Array, dx: Float64Array, dy: Float64Array, len2: Float64Array, j: i32, px: f64, py: f64): f64 {
  const l2: f64 = len2[j];
  if (!(l2 > 0)) return 0;
  const t: f64 = ((px - x[j]) * dx[j] + (py - y[j]) * dy[j]) / l2;
  return t < 0 ? 0 : t > 1 ? 1 : t;
}

export function snapStops(
  frame: Frame,
  x: Float64Array,
  y: Float64Array,
  along: Float64Array,
  dx: Float64Array,
  dy: Float64Array,
  len2: Float64Array,
  stopLat: Float64Array,
  stopLon: Float64Array,
): Float64Array {
  return place(frame, x, y, along, dx, dy, len2, stopLat, stopLon, true);
}

function place(
  frame: Frame,
  x: Float64Array,
  y: Float64Array,
  along: Float64Array,
  dx: Float64Array,
  dy: Float64Array,
  len2: Float64Array,
  stopLat: Float64Array,
  stopLon: Float64Array,
  ordered: boolean,
): Float64Array {
  if (stopLon.length !== stopLat.length) throw new RangeError('stopLat and stopLon differ');
  const m: i32 = (x.length - 1) | 0;
  const n: i32 = stopLat.length;
  const back: Int32Array = new Int32Array(Math.imul(n, m)); // segment of the previous stop in the best assignment that puts this one on segment j
  let prev: Float64Array = new Float64Array(m);
  let cur: Float64Array = new Float64Array(m);
  let prevT: Float64Array = new Float64Array(m); // where the previous stop lies on each segment
  let curT: Float64Array = new Float64Array(m);
  for (let k: i32 = 0; k < n; k++) {
    const px: f64 = toX(frame, stopLon[k]);
    const py: f64 = toY(frame, stopLat[k]);
    const row: i32 = Math.imul(k, m);
    let before: f64 = Infinity; // the best cost of the previous stop on a segment before j
    let beforeArg: i32 = -1;
    for (let j: i32 = 0; j < m; j++) {
      const ax: f64 = x[j];
      const ay: f64 = y[j];
      const vx: f64 = dx[j];
      const vy: f64 = dy[j];
      const l2: f64 = len2[j];
      let t: f64 = l2 > 0 ? ((px - ax) * vx + (py - ay) * vy) / l2 : 0;
      t = t < 0 ? 0 : t > 1 ? 1 : t;
      const ex: f64 = ax + t * vx - px;
      const ey: f64 = ay + t * vy - py;
      const d: f64 = Math.sqrt(ex * ex + ey * ey);
      curT[j] = t;
      if (k === 0) {
        cur[j] = d;
        continue;
      }
      const p: f64 = prev[j];
      if ((!ordered || prevT[j] <= t) && p < before) {
        cur[j] = d + p;
        back[(row + j) | 0] = j;
      } else {
        cur[j] = d + before;
        back[(row + j) | 0] = beforeArg;
      }
      if (p < before) {
        before = p;
        beforeArg = j;
      }
    }
    [prev, cur] = [cur, prev];
    [prevT, curT] = [curT, prevT];
  }
  let j: i32 = 0;
  for (let i: i32 = 1; i < m; i++) if (prev[i] < prev[j]) j = i;
  if (prev[j] === Infinity) return place(frame, x, y, along, dx, dy, len2, stopLat, stopLon, false);
  const segment: Int32Array = new Int32Array(n);
  for (let k: i32 = (n - 1) | 0; k >= 0; k--) {
    segment[k] = j;
    if (k > 0) j = back[(Math.imul(k, m) + j) | 0] ?? 0;
  }
  const out: Float64Array = new Float64Array(n);
  let last: f64 = 0;
  for (let k: i32 = 0; k < n; k++) {
    const s: i32 = segment[k];
    const t: f64 = tOnSegment(x, y, dx, dy, len2, s, toX(frame, stopLon[k]), toY(frame, stopLat[k]));
    // Two stops on the same segment may come out reversed: the second one does not go before the first.
    last = Math.max(last, along[s] + t * (along[(s + 1) | 0] - along[s]));
    out[k] = last;
  }
  return out;
}
