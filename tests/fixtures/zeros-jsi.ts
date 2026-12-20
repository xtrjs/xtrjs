// -0 in the Sets and Maps the bridge returns (tests/zeros-jsi.test.ts): Hermes keeps -0 in new Set(array) and in the
// set operations; the Set the bridge creates for a result must keep it too.
type Boxed = { s: Set<f64>; n: f64 };

export function fromArray(xs: f64[]): Set<f64> {
  return new Set<f64>(xs);
}
export function withAdd(xs: f64[]): Set<f64> {
  const s = new Set<f64>();
  for (const x of xs) s.add(x);
  return s;
}
export function union(xs: f64[], ys: f64[]): Set<f64> {
  return new Set<f64>(xs).union(new Set<f64>(ys));
}
export function copy(s: Set<f64>): Set<f64> {
  return new Set<f64>(s);
}
export function inBox(xs: f64[]): Boxed {
  return { s: new Set<f64>(xs), n: 1 };
}
export function map(xs: f64[]): Map<f64, f64> {
  const m = new Map<f64, f64>();
  for (const x of xs) m.set(x, x);
  return m;
}
export function groups(xs: f64[]): Map<f64, f64[]> {
  return Map.groupBy(xs, (x) => x);
}
export async function fromArrayAsync(xs: f64[]): Promise<Set<f64>> {
  return new Set<f64>(xs);
}
