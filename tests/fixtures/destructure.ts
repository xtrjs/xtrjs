// Destructuring of records and arrays (tests/destructure.test.ts).
export type Stop = { id: i32; name: string; lat: f64; lon: f64; zone?: i32 };

export function sum(p: Stop): f64 {
  const { lat, lon: lo } = p;
  return lat + lo;
}

export function zone(p: Stop): i32 {
  const { zone = -1, id } = p;
  return (Math.imul(zone, 100) + id) | 0;
}

export function label({ name, id }: Stop): string {
  return name + '#' + id;
}

export function firstOnes(xs: f64[]): f64 {
  const [a, , c] = xs;
  return a * 10 + c;
}

export function withDefault(xs: i32[]): i32 {
  const [a, b = 7] = xs;
  return (a + b) | 0;
}

export function typedArrays(xs: Float64Array): f64 {
  let [x, y] = xs;
  x += 1;
  return x * y;
}

export function walk(ps: Stop[]): f64 {
  let s: f64 = 0;
  for (const { lat, zone = 0 } of ps) s += lat * f64(zone);
  return s;
}

export function evens(ps: f64[][]): f64 {
  let s: f64 = 0;
  for (const [a, b] of ps) s += a - b;
  return s;
}
