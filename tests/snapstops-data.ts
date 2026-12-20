// Reference implementation and generated data for tests/snapstops.test.ts (and the benchmarks).
//
// `snapStopsOriginal` is the original JavaScript of the kernel ported in tests/fixtures/snapstops.ts, copied as is
// (only the types around it are simplified). The lines are generated with a seeded PRNG: random walks of 200–2000
// points in a city, with lines that come back along the same street, stops near the line, stops far from it, stops
// out of order, and short lines where no ordered assignment exists (the fallback path).

type LatLon = { lat: number; lon: number };
type Line = {
  x: Float64Array;
  y: Float64Array;
  along: Float64Array;
  dx: Float64Array;
  dy: Float64Array;
  len2: Float64Array;
  lat0: number;
  lon0: number;
  kx: number;
};

const METERS_PER_DEG = 111_194.93; // 2π·6371000/360

function toX(line: Pick<Line, 'lon0' | 'kx'>, p: LatLon): number {
  return (p.lon - line.lon0) * line.kx;
}

function toY(line: Pick<Line, 'lat0'>, p: LatLon): number {
  return (p.lat - line.lat0) * METERS_PER_DEG;
}

type Segments = Pick<Line, 'x' | 'y' | 'dx' | 'dy' | 'len2'>;

function tOnSegment(line: Segments, j: number, px: number, py: number): number {
  const len2 = line.len2[j]!;
  if (!(len2 > 0)) return 0;
  const t = ((px - line.x[j]!) * line.dx[j]! + (py - line.y[j]!) * line.dy[j]!) / len2;
  return t < 0 ? 0 : t > 1 ? 1 : t;
}

/** How many times the original took the fallback (no ordered assignment). */
export const fallbacks = { count: 0 };

// ---- original, verbatim ----
export function snapStopsOriginal(line: Line, stops: LatLon[], ordered = true): number[] {
  const m = line.x.length - 1;
  const n = stops.length;
  const back = new Int32Array(n * m); // segment of the previous stop in the best assignment that puts this one in segment j
  let prev = new Float64Array(m);
  let cur = new Float64Array(m);
  let prevT = new Float64Array(m); // where the previous stop falls on each segment
  let curT = new Float64Array(m);
  const { x, y, dx, dy, len2 } = line;
  for (let k = 0; k < n; k++) {
    const px = toX(line, stops[k]!);
    const py = toY(line, stops[k]!);
    const row = k * m;
    let before = Infinity; // the best cost of the previous stop on a segment before j
    let beforeArg = -1;
    // The hot loop (stops × segments) has no calls: in an interpreter like Hermes they are costly.
    for (let j = 0; j < m; j++) {
      const ax = x[j]!;
      const ay = y[j]!;
      const vx = dx[j]!;
      const vy = dy[j]!;
      const l2 = len2[j]!;
      let t = l2 > 0 ? ((px - ax) * vx + (py - ay) * vy) / l2 : 0;
      t = t < 0 ? 0 : t > 1 ? 1 : t;
      const ex = ax + t * vx - px;
      const ey = ay + t * vy - py;
      const d = Math.sqrt(ex * ex + ey * ey);
      curT[j] = t;
      if (k === 0) {
        cur[j] = d;
        continue;
      }
      const p = prev[j]!;
      if ((!ordered || prevT[j]! <= t) && p < before) {
        cur[j] = d + p;
        back[row + j] = j;
      } else {
        cur[j] = d + before;
        back[row + j] = beforeArg;
      }
      if (p < before) {
        before = p;
        beforeArg = j;
      }
    }
    [prev, cur] = [cur, prev];
    [prevT, curT] = [curT, prevT];
  }
  let j = 0;
  for (let i = 1; i < m; i++) if (prev[i]! < prev[j]!) j = i;
  if (prev[j] === Infinity) {
    fallbacks.count++;
    return snapStopsOriginal(line, stops, false);
  }
  const segment = new Array<number>(n);
  for (let k = n - 1; k >= 0; k--) {
    segment[k] = j;
    if (k > 0) j = back[k * m + j]!;
  }
  const out: number[] = [];
  let last = 0;
  for (let k = 0; k < n; k++) {
    const s = segment[k]!;
    const t = tOnSegment(line, s, toX(line, stops[k]!), toY(line, stops[k]!));
    // Two stops on the same segment can end up reversed: the second does not go before the first.
    last = Math.max(last, line.along[s]! + t * (line.along[s + 1]! - line.along[s]!));
    out.push(last);
  }
  return out;
}
// ---- end of the original ----

/** A case: the line (as `buildLine` makes it) and its stops, also as two arrays for the port. */
export type Case = { name: string; line: Line; stops: LatLon[]; stopLat: Float64Array; stopLon: Float64Array };

/** The line of a list of points, exactly as the original `buildLine` computes it. */
export function buildLine(points: LatLon[]): Line {
  const lat0 = points[0]!.lat;
  const lon0 = points[0]!.lon;
  const base = { lat0, lon0, kx: Math.cos((lat0 * Math.PI) / 180) * METERS_PER_DEG };
  const n = points.length;
  const x = new Float64Array(n);
  const y = new Float64Array(n);
  const along = new Float64Array(n);
  const dx = new Float64Array(n - 1);
  const dy = new Float64Array(n - 1);
  const len2 = new Float64Array(n - 1);
  points.forEach((p, i) => {
    x[i] = toX(base, p);
    y[i] = toY(base, p);
  });
  for (let j = 0; j + 1 < n; j++) {
    dx[j] = x[j + 1]! - x[j]!;
    dy[j] = y[j + 1]! - y[j]!;
    len2[j] = dx[j]! * dx[j]! + dy[j]! * dy[j]!;
    along[j + 1] = along[j]! + Math.sqrt(len2[j]!);
  }
  return { ...base, x, y, along, dx, dy, len2 };
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const DEG_PER_M = 1 / METERS_PER_DEG;

/** Random walk of `n` points (3–20 m apart, gentle turns), around a city centre. */
function walk(rand: () => number, n: number): LatLon[] {
  const pts: LatLon[] = [{ lat: 40.28 + (rand() - 0.5) * 0.02, lon: -7.5 + (rand() - 0.5) * 0.02 }];
  let heading = rand() * 2 * Math.PI;
  for (let i = 1; i < n; i++) {
    heading += (rand() - 0.5) * 0.8;
    const step = 3 + rand() * 17;
    const p = pts[i - 1]!;
    pts.push({ lat: p.lat + Math.sin(heading) * step * DEG_PER_M, lon: p.lon + (Math.cos(heading) * step * DEG_PER_M) / 0.763 });
  }
  return pts;
}

/** A point of the polyline at fraction `f` of its points, moved up to `noise` meters. */
function near(rand: () => number, pts: LatLon[], f: number, noise: number): LatLon {
  const i = Math.min(pts.length - 1, Math.floor(f * pts.length));
  const p = pts[i]!;
  return { lat: p.lat + (rand() - 0.5) * 2 * noise * DEG_PER_M, lon: p.lon + ((rand() - 0.5) * 2 * noise * DEG_PER_M) / 0.763 };
}

function makeCase(name: string, points: LatLon[], stops: LatLon[]): Case {
  return {
    name,
    line: buildLine(points),
    stops,
    stopLat: Float64Array.from(stops, (s) => s.lat),
    stopLon: Float64Array.from(stops, (s) => s.lon),
  };
}

/** `count` realistic cases (seeded), cycling through the kinds; plus short lines that need the fallback. */
export function generateCases(count: number, seed = 1): Case[] {
  const rand = mulberry32(seed);
  const cases: Case[] = [];
  const kinds = ['ordered', 'out-and-back', 'off-line', 'out-of-order', 'repeated-points'] as const;
  for (let c = 0; c < count; c++) {
    const kind = kinds[c % kinds.length]!;
    const nPts = 200 + Math.floor(rand() * 1801);
    const nStops = 10 + Math.floor(rand() * 51);
    let pts = walk(rand, kind === 'out-and-back' ? Math.ceil(nPts / 2) : nPts);
    // Back along the same street: the same points in reverse, a few meters to the side (the other lane).
    if (kind === 'out-and-back') pts = [...pts, ...pts.slice(0, -1).reverse().map((p) => ({ lat: p.lat + 4 * DEG_PER_M, lon: p.lon }))];
    // Repeated consecutive points (zero-length segments: the `l2 > 0` branch).
    if (kind === 'repeated-points') pts = pts.flatMap((p, i) => (i % 7 === 3 ? [p, { ...p }] : [p]));
    const fs = Array.from({ length: nStops }, () => rand()).sort((a, b) => a - b);
    let stops = fs.map((f) => near(rand, pts, f, 15));
    if (kind === 'off-line') stops = stops.map((s) => (rand() < 0.3 ? { lat: s.lat + (200 + rand() * 600) * DEG_PER_M, lon: s.lon - (100 + rand() * 300) * DEG_PER_M } : s));
    if (kind === 'out-of-order') {
      // Some pairs swapped, and a reversed run.
      for (let i = 0; i + 1 < stops.length; i += 4) [stops[i], stops[i + 1]] = [stops[i + 1]!, stops[i]!];
      const a = Math.floor(stops.length / 3);
      stops = [...stops.slice(0, a), ...stops.slice(a, 2 * a).reverse(), ...stops.slice(2 * a)];
    }
    cases.push(makeCase(`${kind} ${pts.length} points ${stops.length} stops`, pts, stops));
  }
  // Short lines with more stops than segments, in reverse: no ordered assignment, the original calls itself again.
  for (let c = 0; c < 6; c++) {
    const pts = walk(rand, 2 + c);
    const stops = Array.from({ length: 10 + c }, (_, i) => near(rand, pts, 1 - i / (10 + c), 10));
    cases.push(makeCase(`fallback ${pts.length} points ${stops.length} stops`, pts, stops));
  }
  return cases;
}

/** All cases in one Float64Array: [count, then per case: nPoints, nStops, lat0, lon0, kx, x, y, along, dx, dy, len2, lat, lon]. */
export function encodeCases(cases: Case[]): Float64Array {
  const parts: number[] = [cases.length];
  for (const c of cases) {
    const l = c.line;
    parts.push(l.x.length, c.stops.length, l.lat0, l.lon0, l.kx, ...l.x, ...l.y, ...l.along, ...l.dx, ...l.dy, ...l.len2, ...c.stopLat, ...c.stopLon);
  }
  return Float64Array.from(parts);
}

/** Rust `main` that reads encodeCases() from the file in argv[1] and prints the bits of each result, one case per line. */
export const RUST_MAIN = `
fn main() {
    let args: Vec<String> = std::env::args().collect();
    let bytes = std::fs::read(&args[1]).unwrap();
    let all: Vec<f64> = bytes.chunks_exact(8).map(|c| f64::from_le_bytes(c.try_into().unwrap())).collect();
    let reps: usize = args.get(2).map(|s| s.parse().unwrap()).unwrap_or(1);
    let mut o = 1;
    let take = |n: usize, o: &mut usize| { let v = all[*o..*o + n].to_vec(); *o += n; v };
    let mut cases = Vec::new();
    for _ in 0..(all[0] as usize) {
        let h = take(5, &mut o);
        let (np, ns) = (h[0] as usize, h[1] as usize);
        let frame = Frame { lat0: h[2], lon0: h[3], kx: h[4] };
        let x = take(np, &mut o); let y = take(np, &mut o); let along = take(np, &mut o);
        let dx = take(np - 1, &mut o); let dy = take(np - 1, &mut o); let len2 = take(np - 1, &mut o);
        let lat = take(ns, &mut o); let lon = take(ns, &mut o);
        cases.push((frame, x, y, along, dx, dy, len2, lat, lon));
    }
    let start = std::time::Instant::now();
    let mut outs = Vec::new();
    for r in 0..reps {
        for c in &cases {
            let out = tsn_val(snapStops(c.0, &c.1, &c.2, &c.3, &c.4, &c.5, &c.6, &c.7, &c.8));
            if r == 0 { outs.push(out); }
        }
    }
    let ns = start.elapsed().as_nanos();
    for out in &outs {
        println!("{}", out.iter().map(|v| format!("{:016x}", v.to_bits())).collect::<Vec<_>>().join(" "));
    }
    eprintln!("ns {}", ns);
}
`;

export const bitsOf = (xs: ArrayLike<number>): string =>
  Array.from(xs, (v) => new DataView(new Float64Array([v]).buffer).getBigUint64(0, true).toString(16).padStart(16, '0')).join(' ');
