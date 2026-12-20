type Point = { x: number; y: number };

export function lastPoint(ps: Point[]): Point {
  const i = ps.length - 1;
  if (i < 0) throw new RangeError('no points');
  return { x: ps[i].x, y: ps[i].y }; // a new record: the same value on both sides
}
