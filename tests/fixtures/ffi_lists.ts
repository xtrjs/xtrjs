// Array<T> through the registry (tests/registry.test.ts): lists of numbers, booleans, records and lists, copied
// into XtrValue trees (input: the caller's memory; output: the Rust arena, take_output/free_output).
type Coordinate = { x: f64; y: f64 };

// The user's case: Array<f64> as input and a record as output.
export function center(xs: Array<f64>, ys: Array<f64>): Coordinate {
  const n = f64(xs.length);
  return { x: xs.reduce((a, v) => a + v, 0) / n, y: ys.reduce((a, v) => a + v, 0) / n };
}

export function shift(ps: Coordinate[], dx: f64): Coordinate[] {
  return ps.map((p) => ({ x: p.x + dx, y: p.y }));
}

export function rows(n: i32): i32[][] {
  const m: i32[][] = [];
  for (let i: i32 = 0; i < n; i++) {
    const f: i32[] = [];
    for (let j: i32 = 0; j <= i; j++) f.push(j);
    m.push(f);
  }
  return m;
}

export function count(bs: boolean[]): i32 {
  return bs.filter((b) => b).length;
}

// a.length = n: RangeError with negative n; growing (holes) is a panic.
export function length(xs: f64[], n: i32): f64[] {
  const a = xs.slice();
  a.length = n;
  return a;
}

// Records with an Array inside, and nested records.
type Leg = { id: i32; pts: Coordinate[] };
type Line = { a: Coordinate; b: Coordinate };

export function lengthen(t: Leg, p: Coordinate): Leg {
  const pts: Coordinate[] = t.pts.map((q) => ({ x: q.x, y: q.y }));
  pts.push({ x: p.x, y: p.y });
  return { id: (t.id + 1) | 0, pts };
}

export function lineLen(l: Line): f64 {
  return Math.hypot(l.b.x - l.a.x, l.b.y - l.a.y);
}

// Array<string> : each element crosses as XTR_STRING16 inside the list.
export function chunks(s: string, sep: string): string[] {
  return s.split(sep);
}

export function unite(xs: string[]): string {
  return xs.join('+');
}
