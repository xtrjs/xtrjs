// Records (tests/records.test.ts): parameters, locals, return, written fields, ?: and recursion.
export type Vec2 = { x: f64; y: f64 };
export type Hit = { index: i32; t: f64; inside: boolean };

export function add(a: Vec2, b: Vec2): Vec2 {
  return { x: a.x + b.x, y: a.y + b.y };
}

export function len(v: Vec2): f64 {
  return Math.hypot(v.x, v.y);
}

// Local written field by field; also with ++ and compound assignment.
export function walk(start: Vec2, steps: i32): Hit {
  const p: Vec2 = { x: start.x, y: start.y };
  const h: Hit = { index: 0, t: 0, inside: false };
  for (let i: i32 = 0; i < steps; i++) {
    p.x += 0.5;
    p.y = p.y * -1.5;
    h.index++;
    h.t = h.t + len(p);
  }
  h.inside = p.x < 10 && p.y > -10;
  return h;
}

// The closest of a list of points (arrays) to a point: a record computed in a loop.
export function closest(xs: Float64Array, ys: Float64Array, q: Vec2): Hit {
  if (ys.length !== xs.length) return { index: -1, t: NaN, inside: false };
  let best: Hit = { index: -1, t: Infinity, inside: false };
  for (let i: i32 = 0; i < xs.length; i++) {
    const d: f64 = len(add({ x: xs[i], y: ys[i] }, { x: -q.x, y: -q.y }));
    best = d < best.t ? { index: i, t: d, inside: d < 1 } : best.inside ? flip(best) : keep(best);
  }
  return best;
}

function flip(h: Hit): Hit {
  return { index: h.index, t: h.t, inside: !h.inside };
}

function keep(h: Hit): Hit {
  return { index: h.index, t: h.t, inside: h.inside };
}

// Recursion with records.
export function halve(v: Vec2, n: i32): Vec2 {
  if (n <= 0) return { x: v.x, y: v.y };
  return halve({ x: v.x / 2, y: v.y / 2 }, (n - 1) | 0);
}

// Shorthand and fields of a call.
export function make(x: f64, y: f64): f64 {
  const v: Vec2 = { x, y };
  return add(v, v).x + halve(v, 3).y;
}
