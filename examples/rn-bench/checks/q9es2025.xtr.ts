// Ninth batch: ES2024–ES2025 (tests/fixtures/es2025.ts, zeros-jsi.ts and es2025-imports): Set methods, Map.groupBy,
// isWellFormed/toWellFormed, -0 in the returned Sets, and the same methods on values from q9data.xtr.ts.
// checks/js/q9es2025.ts: same text (imports from ./q9data).
import { esMultiples, esWords } from './q9data.xtr';
import * as DD from './q9data.xtr';

export type Q9BoxSet = { s: Set<f64>; n: f64 };

// -0 is told apart from 0 (Hermes keeps -0 in a Set made from an Array; see tests/es2025.test.ts).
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

// The seven operations in both directions: the order of the result depends on the sizes (intersection walks the
// smaller of the two, and the receiver if they are equal).
export function esOperations(a: f64[], b: f64[]): string {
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

// Sets with holes (deleted elements), chained results, new receivers and the result as a value.
export function esChained(n: i32): string {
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

// Strings: compared by their UTF-16 code units.
export function esStrings(a: string, b: string): string {
  const x = new Set<string>(a.split(','));
  const y = new Set<string>(b.split(','));
  return [
    Array.from(x.union(y)).join('/'), Array.from(x.intersection(y)).join('/'), Array.from(y.intersection(x)).join('/'),
    Array.from(x.difference(y)).join('/'), Array.from(x.symmetricDifference(y)).join('/'),
    bools(x.isSubsetOf(y), x.isSupersetOf(y), x.isDisjointFrom(y)),
  ].join(' ');
}

// Map.groupBy: the key order is that of first appearance; the callback receives (element, index) in order.
function key(x: f64, i: i32): string {
  return x > 2 ? 'big' : i % 2 === 0 ? 'pair' : 'odd';
}
export function esGroups(xs: f64[]): string {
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
export function esGroupsTyped(n: i32): string {
  const a = new Int32Array(n);
  for (let i: i32 = 0; i < n; i++) a[i] = (i * 5) % 7 | 0;
  const g = Map.groupBy(a, (x) => x % 3 | 0);
  let out = '';
  for (const [k, v] of g) out += `${k}:${v.join(',')};`;
  const words = Map.groupBy('one two three four five seis'.split(' '), (s) => s.length);
  for (const [k, v] of words) out += ` ${k}=${v.join('+')}`;
  return out;
}

// isWellFormed / toWellFormed: a lone surrogate (high or low) is replaced by U+FFFD.
export function esWellFormed(s: string): string {
  return (s.isWellFormed() ? 'T' : 'F') + s.toWellFormed() + (s.toWellFormed().isWellFormed() ? 'T' : 'F');
}

// new Set(array) in Hermes keeps -0 as is (add and typed arrays store it as 0); the operations copy
// the elements as they are stored.
export function esNegativeZero(a: f64[], b: f64[]): string {
  const x = new Set<f64>(a);
  const c = new Set<f64>(x);
  x.add(0);
  const t = new Set<f64>(Float64Array.from(a));
  const s = new Set<f64>();
  for (const v of a) s.add(v);
  return `${list(x)} ${list(c)} ${list(t)} ${list(s)} ${x.has(0) ? 'T' : 'F'} ${esOperations(a, b)}`;
}

// ---- -0 in the Sets and Maps returned by the bridge (tests/fixtures/zeros-jsi.ts) ----
export function esFromArray(xs: f64[]): Set<f64> {
  return new Set<f64>(xs);
}
export function esWithAdd(xs: f64[]): Set<f64> {
  const s = new Set<f64>();
  for (const x of xs) s.add(x);
  return s;
}
export function isUnion(xs: f64[], ys: f64[]): Set<f64> {
  return new Set<f64>(xs).union(new Set<f64>(ys));
}
export function esCopy(s: Set<f64>): Set<f64> {
  return new Set<f64>(s);
}
export function esInBox(xs: f64[]): Q9BoxSet {
  return { s: new Set<f64>(xs), n: 1 };
}
export function isMap(xs: f64[]): Map<f64, f64> {
  const m = new Map<f64, f64>();
  for (const x of xs) m.set(x, x);
  return m;
}
export function esGroupsMap(xs: f64[]): Map<f64, f64[]> {
  return Map.groupBy(xs, (x) => x);
}
export async function esFromArrayAsync(xs: f64[]): Promise<Set<f64>> {
  return new Set<f64>(xs);
}

/** Set methods on Sets that come from JavaScript, returning Sets. */
export type Q9Ops = { u: Set<f64>; i: Set<f64>; ib: Set<f64>; d: Set<f64>; x: Set<f64> };
export function esSetsBoundary(a: Set<f64>, b: Set<f64>): Q9Ops {
  return { u: a.union(b), i: a.intersection(b), ib: b.intersection(a), d: a.difference(b), x: a.symmetricDifference(b) };
}
export function esPredicates(a: Set<string>, b: Set<string>): boolean[] {
  return [a.isSubsetOf(b), a.isSupersetOf(b), a.isDisjointFrom(b), b.isSubsetOf(a)];
}
export function esGroupsBoundary(xs: string[]): Map<f64, string[]> {
  return Map.groupBy(xs, (s, i) => (s.length + i) % 3);
}

// ---- On values from another file (tests/fixtures/es2025-imports/uses.xtr.ts) ----
export function esSets(n: i32): string {
  const a = esMultiples(2, n);
  const b = DD.esMultiples(3, n);
  return [
    Array.from(a.union(b)).join(','), Array.from(b.intersection(a)).join(','), Array.from(a.difference(b)).join(','),
    Array.from(a.symmetricDifference(DD.esMultiples(4, n))).join(','),
    `${DD.esMultiples(6, n).isSubsetOf(a)} ${a.isSupersetOf(esMultiples(4, n))} ${esMultiples(2, n).isDisjointFrom(DD.esMultiples(7, 1))}`,
  ].join(' | ');
}

export function esGroupsOther(): string {
  let out = '';
  for (const [k, v] of Map.groupBy(esWords(), (s) => s.length)) out += `${k}=${v.join('+')};`;
  for (const [k, v] of Map.groupBy(DD.esWords(), (s, i) => i % 2 === 0)) out += ` ${k}:${v.length}`;
  return out;
}

// ---- Benchmarks: Set methods inside native code versus Hermes ----
export function esBenchSets(a: Int32Array, b: Int32Array, times: i32): f64 {
  const x = new Set<i32>(a);
  const y = new Set<i32>(b);
  let t: f64 = 0;
  for (let r: i32 = 0; r < times; r++) {
    t += x.union(y).size + x.intersection(y).size + x.difference(y).size + x.symmetricDifference(y).size;
    if (x.isSubsetOf(y)) t += 1;
  }
  return t;
}

export function esBenchGroups(xs: Float64Array, times: i32): f64 {
  let t: f64 = 0;
  for (let r: i32 = 0; r < times; r++) {
    const g = Map.groupBy(xs, (x) => Math.floor(x * 16));
    t += g.size;
  }
  return t;
}
