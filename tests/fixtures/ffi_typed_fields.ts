// Records with typed arrays at the boundary (tests/fields-typed.test.ts): read as a copy (the function does not write them)
// and returned as new typed arrays.
export type Signal = { name: string; xs: Float64Array; marks: Uint8Array };
export type Layer = { weight: Float32Array; ids: Int32Array };

export function summary(s: Signal): f64 {
  let t: f64 = 0;
  for (let i: i32 = 0; i < s.xs.length; i++) t += s.xs[i] * f64(s.marks[i % s.marks.length | 0] ?? 1);
  return t + f64(s.name.length);
}

export function create(n: i32): Signal {
  const xs = new Float64Array(n);
  for (let i: i32 = 0; i < n; i++) xs[i] = f64(i) / 3;
  return { name: `s${n}`, xs, marks: new Uint8Array(n).fill(7) };
}

export function scaled(s: Signal, k: f64): Signal {
  const xs = new Float64Array(s.xs);
  for (let i: i32 = 0; i < xs.length; i++) xs[i] *= k;
  return { name: s.name, xs, marks: s.marks.slice() };
}

export function layers(n: i32): Layer[] {
  const out: Layer[] = [];
  for (let i: i32 = 0; i < n; i++) out.push({ weight: new Float32Array(2).fill(f64(i) + 0.1), ids: Int32Array.of(i, (-i) | 0) });
  return out;
}

export function weights(cs: Layer[]): f64 {
  let t: f64 = 0;
  for (const c of cs) t += c.weight.reduce((a, x) => a + x, 0) + f64(c.ids[1]);
  return t;
}
