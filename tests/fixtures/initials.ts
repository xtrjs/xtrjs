// Initial arrays without holes and composite keys (tests/initials.test.ts): the usual forms, as in Node.

/** `new Array(n).fill(v)` without `<T>`: the type comes from the value. */
export function paddings(n: i32): f64[] {
  const zeros = new Array(n).fill(0);
  const marks = Array(n).fill(false);
  const counts = new Array(n).fill(n);
  const names = new Array(n).fill('-');
  for (let i: i32 = 0; i < n; i = (i + 2) | 0) {
    zeros[i] += 0.5 * f64(i);
    marks[i] = true;
    counts[i] = (counts[i] - i) | 0;
  }
  const out: f64[] = [...zeros, f64(counts.reduce((a, x) => (a + x) | 0, 0)), f64(names.join('').length)];
  for (const m of marks) out.push(m ? 1 : 0);
  return out;
}

/** Matrices: a new row per position (not the same row n times). */
export function matrices(n: i32): f64[] {
  const a: f64[][] = Array.from({ length: n }, () => new Array<f64>(n).fill(0));
  const b = Array.from({ length: n }, (_, i) => Array.from({ length: n }, (_, j) => f64(i) * f64(n) + f64(j)));
  const ids = Array.from({ length: n }, (_, i) => (i + i) | 0);
  for (let i: i32 = 0; i < n; i++) a[i][i] = b[i][(n - 1 - i) | 0] ?? NaN;
  return [...a.flat(), ...ids.map((x) => f64(x))];
}

/** Composite keys with a template and missing values with `??`. */
export function keys(n: i32): f64[] {
  const cells = new Map<string, f64>();
  for (let i: i32 = 0; i < n; i++) {
    for (let j: i32 = 0; j <= i; j++) cells.set(`${i},${j}`, f64(i) * 10 + f64(j));
  }
  const count = new Map<string, i32>();
  for (const p of ['a|x', 'b|y', 'a|x', 'a|y', 'a|x']) count.set(p, ((count.get(p) ?? 0) + 1) | 0);
  const out: f64[] = [];
  for (let i: i32 = 0; i < n; i++) out.push(cells.get(`${i},${(n - 1 - i) | 0}`) ?? -1, cells.get(`${i},0`) ?? NaN);
  out.push(f64(count.get('a|x') ?? 0), f64(count.get('z|z') ?? 0), f64(cells.size), cells.has(`1,1`) ? 1 : 0);
  return out;
}
