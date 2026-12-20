// A record and a helper with the same names as in geo.xtr.ts, without importing it: they are different ones.
type Point = { x: f64; y: f64 };

function rad(g: f64): f64 {
  return g - 1;
}

export function norm(p: Point): f64 {
  return Math.sqrt(p.x * p.x + p.y * p.y) + rad(0);
}

export function origin(): Point {
  return { x: 0, y: rad(1) };
}
