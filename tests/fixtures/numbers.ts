// Number.*, isNaN/isFinite, Boolean(), Object.is, Math.fround, Math.clz32, variadic Math.min/max and Math.random.

export function numConst(k: i32): f64 {
  switch (k) {
    case 0:
      return Number.EPSILON;
    case 1:
      return Number.MAX_VALUE;
    case 2:
      return Number.MIN_VALUE;
    case 3:
      return Number.MAX_SAFE_INTEGER;
    case 4:
      return Number.MIN_SAFE_INTEGER;
    case 5:
      return Number.POSITIVE_INFINITY;
    case 6:
      return Number.NEGATIVE_INFINITY;
    default:
      return Number.NaN;
  }
}

// One bit per predicate.
export function preds(x: f64): i32 {
  let m: i32 = 0;
  if (Number.isNaN(x)) m |= 1;
  if (Number.isFinite(x)) m |= 2;
  if (Number.isInteger(x)) m |= 4;
  if (Number.isSafeInteger(x)) m |= 8;
  if (isNaN(x)) m |= 16;
  if (isFinite(x)) m |= 32;
  if (Boolean(x)) m |= 64;
  return m;
}

export function predsI32(x: i32): i32 {
  let m: i32 = 0;
  if (Number.isNaN(x)) m |= 1;
  if (Number.isFinite(x)) m |= 2;
  if (Number.isInteger(x)) m |= 4;
  if (Number.isSafeInteger(x)) m |= 8;
  if (isNaN(x)) m |= 16;
  if (isFinite(x)) m |= 32;
  if (Boolean(x)) m |= 64;
  return m;
}

export function toNumber(b: boolean, i: i32, x: f64): f64 {
  return Number(b) + Number(i) * 2 + Number(x) * 4;
}

export function boolOf(b: boolean): boolean {
  return Boolean(b) && !Boolean();
}

export function same(a: f64, b: f64): boolean {
  return Object.is(a, b);
}

export function sameI32(a: i32, b: i32): boolean {
  return Object.is(a, b);
}

export function fround(x: f64): f64 {
  return Math.fround(x);
}

export function froundI32(x: i32): f64 {
  return Math.fround(x);
}

export function clz(x: i32): i32 {
  return Math.clz32(x);
}

export function clzF64(x: f64): i32 {
  return Math.clz32(x);
}

export function max3(a: f64, b: f64, c: f64): f64 {
  return Math.max(a, b, c);
}

export function min3(a: f64, b: f64, c: f64): f64 {
  return Math.min(a, b, c);
}

export function max1(a: f64): f64 {
  return Math.max(a);
}

export function min1(a: f64): f64 {
  return Math.min(a);
}

export function maxNone(): f64 {
  return Math.max();
}

export function minNone(): f64 {
  return Math.min();
}

export function max4I32(a: i32, b: i32, c: i32, d: i32): i32 {
  return Math.max(a, b, 3, c, d);
}

export function min4I32(a: i32, b: i32, c: i32, d: i32): i32 {
  return Math.min(a, b, -3, c, d);
}

// Mean of n calls, or -1 if any falls outside [0, 1).
export function randomMean(n: i32): f64 {
  let s: f64 = 0;
  for (let i: i32 = 0; i < n; i++) {
    const r: f64 = Math.random();
    if (r < 0 || r >= 1) return -1;
    s += r;
  }
  return s / f64(n);
}
