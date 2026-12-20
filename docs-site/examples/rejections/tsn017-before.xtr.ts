type Point = { x: number; y: number };

export function lastPoint(ps: Point[]): Point {
  const p = ps[ps.length - 1]!;
  return p;
}
