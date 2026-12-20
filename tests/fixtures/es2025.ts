// ES2024–ES2025 (tests/es2025.test.ts): the Set set-methods, Map.groupBy and String isWellFormed/toWellFormed,
// with the same results in Rust, in Node and in the Hermes of React Native 0.88/0.89.

// -0 is told apart from 0 (Hermes stores -0 in a Set built from an Array; see tests/es2025.test.ts).
function z(x: f64): string {
  return Object.is(x, -0) ? '-0' : `${x}`;
}
function list(s: Set<f64>): string {
  let out = '';
  for (const x of s) out += (out.length > 0 ? ',' : '') + z(x);
  return `[${out}]`;
}
function bools(a: boolean, b: boolean, c: boolean): string {
  return (a ? 'T' : 'F') + (b ? 'T' : 'F') + (c ? 'T' : 'F');
}

// The seven operations both ways: the order of the result depends on the sizes (intersection walks the
// smaller of the two, and the receiver if they are equal).
export function operations(a: f64[], b: f64[]): string {
  const x = new Set<f64>(a);
  const y = new Set<f64>(b);
  const parts: string[] = [
    list(x.union(y)), list(y.union(x)),
    list(x.intersection(y)), list(y.intersection(x)),
    list(x.difference(y)), list(y.difference(x)),
    list(x.symmetricDifference(y)), list(y.symmetricDifference(x)),
    bools(x.isSubsetOf(y), x.isSupersetOf(y), x.isDisjointFrom(y)),
    bools(y.isSubsetOf(x), y.isSupersetOf(x), y.isDisjointFrom(x)),
    list(x.union(x)), list(x.intersection(x)), list(x.difference(x)), list(x.symmetricDifference(x)),
    bools(x.isSubsetOf(x), x.isSupersetOf(x), x.isDisjointFrom(x)),
  ];
  return parts.join(' ');
}

// Sets with holes (deleted elements), chained results, fresh receivers and the result as a value.
export function chained(n: i32): string {
  const x = new Set<i32>();
  for (let i: i32 = 0; i < n; i++) x.add((i * 7) % 11 | 0);
  x.delete(3);
  x.delete(0);
  const five: i32[] = [5, 4, 3, 2, 1];
  const y = new Set<i32>(five);
  y.delete(4);
  const u = x.union(y).intersection(new Set<i32>(Int32Array.of(1, 2, 5, 9, 10)));
  u.add(100);
  let out = `${u.size}:`;
  for (const v of u) out += ` ${v}`;
  const d = new Set<i32>(Int32Array.of(9, 8, 7)).symmetricDifference(x);
  out += ` | ${Array.from(d).join(',')} | ${Array.from(x.difference(y)).join(',')}`;
  out += ` | ${bools(new Set<i32>().isSubsetOf(x), x.isSupersetOf(new Set<i32>()), new Set<i32>().isDisjointFrom(new Set<i32>()))}`;
  return out;
}

// Strings: compared by their UTF-16 units.
export function strings(a: string, b: string): string {
  const x = new Set<string>(a.split(','));
  const y = new Set<string>(b.split(','));
  return [
    Array.from(x.union(y)).join('/'), Array.from(x.intersection(y)).join('/'), Array.from(y.intersection(x)).join('/'),
    Array.from(x.difference(y)).join('/'), Array.from(x.symmetricDifference(y)).join('/'),
    bools(x.isSubsetOf(y), x.isSupersetOf(y), x.isDisjointFrom(y)),
  ].join(' ');
}

// Map.groupBy: key order is that of first appearance; the callback receives (element, index) in order.
function key(x: f64, i: i32): string {
  return x > 2 ? 'big' : i % 2 === 0 ? 'pair' : 'odd';
}
export function groups(xs: f64[]): string {
  let calls = '';
  const g = Map.groupBy(xs, (x, i) => {
    calls += `${i}`;
    return key(x, i);
  });
  let out = `${g.size} ${calls}`;
  for (const [k, v] of g) out += ` ${k}=${v.map(z).join(',')}`;
  // Numeric keys: -0 and 0 are the same (the key is stored as 0), NaN equals NaN.
  const h = Map.groupBy(xs, (x) => Math.trunc(x));
  for (const [k, v] of h) out += ` ${z(k)}:${v.map(z).join(',')}`;
  const p: Map<boolean, f64[]> = Map.groupBy(xs, (x) => x >= 0);
  out += ` ${p.has(true) ? p.get(true)!.length : 0}/${p.has(false) ? p.get(false)!.length : 0}`;
  return out;
}
export function typedGroups(n: i32): string {
  const a = new Int32Array(n);
  for (let i: i32 = 0; i < n; i++) a[i] = (i * 5) % 7 | 0;
  const g = Map.groupBy(a, (x) => x % 3 | 0);
  let out = '';
  for (const [k, v] of g) out += `${k}:${v.join(',')};`;
  const words = Map.groupBy('one two three four five seis'.split(' '), (s) => s.length);
  for (const [k, v] of words) out += ` ${k}=${v.join('+')}`;
  return out;
}

// isWellFormed / toWellFormed: a lone surrogate (high or low) is replaced with U+FFFD.
export function wellFormed(s: string): string {
  return (s.isWellFormed() ? 'T' : 'F') + s.toWellFormed() + (s.toWellFormed().isWellFormed() ? 'T' : 'F');
}

// new Set(array) in Hermes stores -0 as is (add and typed arrays store it as 0); the operations copy
// the elements as stored.
export function negativeZero(a: f64[], b: f64[]): string {
  const x = new Set<f64>(a);
  const c = new Set<f64>(x);
  x.add(0);
  const t = new Set<f64>(Float64Array.from(a));
  const s = new Set<f64>();
  for (const v of a) s.add(v);
  return `${list(x)} ${list(c)} ${list(t)} ${list(s)} ${x.has(0) ? 'T' : 'F'} ${operations(a, b)}`;
}
