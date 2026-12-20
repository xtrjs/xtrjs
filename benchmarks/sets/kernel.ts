// The ES2025 Set methods in a loop (benchmarks/sets/bench.ts): each export runs one method `reps` times on the same
// two sets and returns a checksum (the sizes of the results, or how many times the answer was true).

export function union(a: Set<i32>, b: Set<i32>, reps: i32): i32 {
  let t: i32 = 0;
  for (let r: i32 = 0; r < reps; r++) t = (t + a.union(b).size) | 0;
  return t;
}
export function intersection(a: Set<i32>, b: Set<i32>, reps: i32): i32 {
  let t: i32 = 0;
  for (let r: i32 = 0; r < reps; r++) t = (t + a.intersection(b).size) | 0;
  return t;
}
export function difference(a: Set<i32>, b: Set<i32>, reps: i32): i32 {
  let t: i32 = 0;
  for (let r: i32 = 0; r < reps; r++) t = (t + a.difference(b).size) | 0;
  return t;
}
export function symmetricDifference(a: Set<i32>, b: Set<i32>, reps: i32): i32 {
  let t: i32 = 0;
  for (let r: i32 = 0; r < reps; r++) t = (t + a.symmetricDifference(b).size) | 0;
  return t;
}
// a ⊆ c (c is a copy of a): every element is looked up.
export function isSubsetOf(a: Set<i32>, c: Set<i32>, reps: i32): i32 {
  let t: i32 = 0;
  for (let r: i32 = 0; r < reps; r++) if (a.isSubsetOf(c)) t = (t + 1) | 0;
  return t;
}
export function isSupersetOf(a: Set<i32>, c: Set<i32>, reps: i32): i32 {
  let t: i32 = 0;
  for (let r: i32 = 0; r < reps; r++) if (a.isSupersetOf(c)) t = (t + 1) | 0;
  return t;
}
// a and d have nothing in common: every element is looked up.
export function isDisjointFrom(a: Set<i32>, d: Set<i32>, reps: i32): i32 {
  let t: i32 = 0;
  for (let r: i32 = 0; r < reps; r++) if (a.isDisjointFrom(d)) t = (t + 1) | 0;
  return t;
}
