// Nested records and Array, Map and Set inside records: same results in Node and in Rust.
type Point = { x: f64; y: f64 };
type Boxed = { min: Point; max: Point };
type Route = { id: i32; pts: Point[]; boxes: Boxed[]; marks: Set<i32>; weights: Map<i32, f64> };

export function area(c: Boxed): f64 {
  return (c.max.x - c.min.x) * (c.max.y - c.min.y);
}

export function boxed(xs: f64[], ys: f64[]): Boxed {
  const c: Boxed = { min: { x: Infinity, y: Infinity }, max: { x: -Infinity, y: -Infinity } };
  for (let i: i32 = 0; i < xs.length; i++) {
    c.min.x = Math.min(c.min.x, xs[i]);
    c.min.y = Math.min(c.min.y, ys[i]);
    c.max.x = Math.max(c.max.x, xs[i]);
    c.max.y = Math.max(c.max.y, ys[i]);
  }
  return c;
}

export function path(n: i32): Route {
  const r: Route = { id: n, pts: [], boxes: [], marks: new Set<i32>(), weights: new Map<i32, f64>() };
  for (let i: i32 = 0; i < n; i++) {
    r.pts.push({ x: f64(i), y: f64(i) * 2 });
    r.marks.add((i % 3) | 0);
    r.weights.set(i, f64(i) / 4);
  }
  const c: Boxed = { min: { x: 0, y: 0 }, max: { x: 1, y: 1 } };
  c.max.x = 3;
  r.boxes.push(c);
  r.boxes.push({ min: { x: -1, y: -1 }, max: { x: 0, y: 2 } });
  if (r.pts.length > 0) r.pts[0].y = -1;
  r.boxes[0].min.y += 0.5;
  return r;
}

export function summary(r: Route): f64[] {
  let s = 0;
  for (const p of r.pts) s += p.x * 10 + p.y;
  const out: f64[] = [s, f64(r.id), f64(r.marks.size), f64(r.weights.size)];
  for (const c of r.boxes) out.push(area(c), c.min.y);
  r.weights.forEach((v, k) => {
    out.push(f64(k) + v);
  });
  return out;
}

// A record moved into another one and replaced by a new one.
export function moves(n: i32): f64[] {
  const rs: Route[] = [];
  for (let i: i32 = 0; i < n; i++) {
    const r = path(i);
    r.id = Math.imul(i, 10);
    rs.push(r);
  }
  const out: f64[] = [];
  for (const r of rs) out.push(...summary(r));
  return out;
}
