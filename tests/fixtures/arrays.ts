// Array<T>: each function runs in Node and in Rust with the same data (tests/arrays.test.ts).
export type Coordinate = { x: f64; y: f64 };

// The user's case.
export function center(xs: Array<f64>, ys: Array<f64>): Coordinate {
  const n = f64(xs.length);
  return { x: xs.reduce((a, v) => a + v, 0) / n, y: ys.reduce((a, v) => a + v, 0) / n };
}

export function stack(xs: f64[]): f64[] {
  const a: f64[] = [];
  for (const x of xs) a.push(x, x * 2);
  const n = a.push(-1);
  a.unshift(f64(n), 0.5);
  a.pop();
  a.shift();
  const removed = a.splice(1, 2, 7, 8, 9);
  const b = a.concat(removed, [100], 200);
  b.reverse();
  b.sort((p, q) => p - q);
  const c = b.slice(1, -1);
  c.fill(3, 0, 1);
  return [...c, f64(b.length), f64(b.indexOf(9)), f64(b.lastIndexOf(8)), b.includes(NaN) ? 1 : 0, b.at(-1)!, a.pop() ?? -5];
}

export function empties(): f64[] {
  const a: f64[] = [];
  const x = a.pop() ?? 42;
  const y = a.shift() ?? 43;
  const z = a.at(3) ?? 44;
  const w = a.find((v) => v > 0) ?? 45;
  a.splice(0);
  return [x, y, z, w, f64(a.length)];
}

export function integers(n: i32): Int32Array {
  const a: i32[] = Array.from({ length: n }, (_, i) => Math.imul(i, i) | 0);
  const b = a.map((v, i) => (v + i) | 0);
  const c = b.filter((v) => (v & 1) === 0);
  const s = c.reduceRight((acc, v) => (acc + v) | 0, 0);
  const ok = a.every((v) => v >= 0) && a.some((v) => v > 3);
  const out = new Int32Array(4);
  out[0] = s;
  out[1] = ok ? 1 : 0;
  out[2] = c.findIndex((v) => v > 10);
  out[3] = c.findLastIndex((v) => v > 10);
  return out;
}

export function bools(xs: boolean[]): i32 {
  let k: i32 = 0;
  const ys = xs.map((b) => !b);
  for (const [i, b] of ys.entries()) if (b) k = (k + i) | 0;
  return (k + (ys.includes(true) ? 100 : 0) + ys.indexOf(false)) | 0;
}

export function points(n: i32): Coordinate[] {
  const ps: Coordinate[] = [];
  for (let i: i32 = 0; i < n; i++) ps.push({ x: f64(i), y: f64(n) - f64(i) });
  ps[0] = { x: -1, y: -1 };
  ps[ps.length] = { x: 99, y: 99 };
  for (let i: i32 = 0; i < ps.length; i++) ps[i].x += 0.5;
  ps.sort((a, b) => a.y - b.y);
  return ps;
}

export function sumPoints(ps: Coordinate[]): f64 {
  let s = 0;
  for (const p of ps) s += p.x * p.y;
  const far = ps.some((p) => p.x > 2) ? ps.find((p) => p.x > 2)!.x : 0;
  return s + ps.map((p) => p.x + p.y).reduce((a, v) => a + v, 0) + far + f64(ps.findIndex((p) => p.y < 0));
}

export function matrix(n: i32): f64[][] {
  const m: f64[][] = [];
  for (let i: i32 = 0; i < n; i++) {
    const row: f64[] = new Array<f64>(n).fill(0);
    row[i] = 1;
    m.push(row);
  }
  m[0].push(7);
  return m;
}

export function trace(m: f64[][]): f64 {
  let t = 0;
  for (let i: i32 = 0; i < m.length; i++) t += m[i][i] + f64(m[i].length);
  return t;
}

export function shorten(xs: f64[], n: i32): f64[] {
  const a = xs.slice();
  a.length = n;
  return a;
}

export function fromTyped(v: Float64Array): f64[] {
  const a = Array.from(v);
  const b = Array.from(v, (x, i) => x * f64(i));
  return Array.of(...a, ...b, ...[1, 2]);
}

export function accumulate(xs: f64[]): f64[] {
  return xs.reduce((acc: f64[], v) => {
    acc.push(v * 10);
    return acc;
  }, []);
}

export function several(xs: f64[]): f64[] {
  const m: f64[][] = [[1, 2], [3]];
  m[1][0] = xs.length > 0 ? xs[0] : -1;
  m[1].push(...xs);
  let s = 0;
  m.forEach((row, i) => {
    s += f64(row.length) * (f64(i) + 1);
  });
  const last = xs.findLast((v) => v < 5) ?? -7;
  const r = [...xs].reverse();
  r.fill(0, 1, 2);
  const same = xs.every((v, i) => v === r[(r.length - 1 - i) | 0]);
  return [s, last, xs.at(-1) ?? NaN, same ? 1 : 0, ...r, ...m[1], m.length > 1 ? f64(m[1].lastIndexOf(3)) : -2];
}
