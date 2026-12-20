// flat, flatMap, copyWithin and the ES2023 copying methods Hermes implements (toReversed, toSpliced, with): same
// results in Node and in Rust (tests/arrays-copies.test.ts). Not toSorted: Hermes does not have it.
type P = { x: f64 };

export function copy(xs: f64[], t: i32, s: i32, e: i32): f64[] {
  const a: f64[] = xs.slice();
  a.copyWithin(t, s, e);
  const b: f64[] = xs.slice();
  b.copyWithin(t, s);
  const c: string[] = xs.map((x) => String(x));
  c.copyWithin(t, s, e);
  return [...a, -99, ...b, -99, ...c.map((x) => parseFloat(x))];
}

export function copies(xs: f64[], i: i32, d: i32): f64[] {
  const r = xs.toReversed();
  const s0 = xs.toSpliced(0, 0);
  const s1 = xs.toSpliced(i);
  const s2 = xs.toSpliced(i, d);
  const s3 = xs.toSpliced(i, d, 7, 8, 9);
  let w: f64[] = [];
  try {
    w = xs.with(i, 42);
  } catch (e) {
    if (e instanceof RangeError) w = [-1];
  }
  const ss: string[] = xs.length > 0 ? xs.map((x) => String(x)).toReversed().with(0, 'z').toSpliced(1, 1) : [];
  return [...r, -99, ...s0, -99, ...s1, -99, ...s2, -99, ...s3, -99, ...w, -99, f64(ss.length), f64(xs.length)];
}

function makeB(a: f64[][]): f64[][][] {
  return [a.map((f) => f.slice()), [], [[1, 2], []]];
}

export function flatten(n: i32): f64[] {
  const a: f64[][] = [];
  for (let i: i32 = 0; i < n; i++) {
    const row: f64[] = [];
    for (let j: i32 = 0; j < i; j++) row.push(f64(i) * 10 + f64(j));
    a.push(row);
  }
  const b: f64[][][] = [a.map((f) => f.slice()), [], [[1, 2], []]];
  const one = a.flat();
  const zero = makeB(a).flat(0).length;
  const two = b.flat(2);
  const inf: f64[] = b.flat(20);
  const neg = makeB(a).flat(-1).length;
  const mid: f64[][] = makeB(a).flat();
  const mov = a.map((f) => [f.slice(), [f64(f.length)]]).flat();
  const m = a.flatMap((f, i) => [f64(i), ...f]);
  const m2 = one.flatMap((x) => x);
  const m3 = one.flatMap((x) => (x > 20 ? [x, -x] : []));
  const ps: P[] = one.flatMap((x) => [{ x }, { x: x + 0.5 }]);
  const pp: P[] = a.map((f): P[] => f.map((x): P => ({ x }))).flat();
  return [...one, -99, f64(zero), -99, ...two, -99, ...inf, -99, f64(neg), f64(mid.length), f64(mov.length), -99, ...m, -99, ...m2, -99, ...m3, -99, ...ps.map((p) => p.x), -99, ...pp.map((p) => p.x)];
}
