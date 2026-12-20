// Uses shapes.xtr.ts through its namespace (`import * as`), through the barrel (re-exports) and its classes.
import * as fm from './shapes.xtr.ts';
import { area as surface, SCALE, measure, sum, type Shape, type Pair } from './barrel.xtr.ts';
import { Counter, OutOfRange } from './shapes.xtr.ts';

export function total(rs: Float64Array): f64 {
  let t: f64 = 0;
  for (const r of rs) {
    const f: fm.Shape = { kind: 'circle', r };
    t += fm.area(f) * fm.SCALE + surface({ kind: 'rect', w: r, h: 1 });
  }
  return t;
}

export function perimeters(w: f64, h: f64): f64 {
  const f: Shape = { kind: 'rect', w, h };
  const m: fm.Mode = 'perimeter';
  const p: Pair = { a: w, b: h };
  return measure(f, m) + sum(p) * SCALE + fm.measurement(f, 'area');
}

export function count(xs: Float64Array): f64 {
  const c = new Counter();
  for (const x of xs) c.sum(x);
  return c.total + c.steps;
}

export function safe(x: f64): f64 {
  try {
    return fm.verify(x);
  } catch (e) {
    if (e instanceof OutOfRange) return -e.value;
    throw e;
  }
}

/** An instance of a class from another file as a parameter of an exported function. */
export function usesCounter(c: Counter, x: f64): f64 {
  return c.sum(x) * 10;
}

/** Throws an error class from another file to JavaScript. */
export function throwsFromOther(x: f64): f64 {
  if (x > 1) throw new OutOfRange(x);
  return x;
}
