// Ninth batch: what the other import files import (tests/fixtures/imports/shapes.xtr.ts): a union of
// records, a union of literals, a constant, an exported class and an error class. checks/js/q9shapes.ts: same text.
export type Q9Shape = { kind: 'circle'; r: f64 } | { kind: 'rect'; w: f64; h: f64 };
export type Q9Mode = 'area' | 'perimeter';
export const Q9_SCALE = 2;

export function imArea(f: Q9Shape): f64 {
  if (f.kind === 'circle') return Math.PI * f.r * f.r;
  return f.w * f.h;
}

export function imMeasurement(f: Q9Shape, m: Q9Mode): f64 {
  if (m === 'area') return imArea(f);
  if (f.kind === 'circle') return 2 * Math.PI * f.r;
  return 2 * (f.w + f.h);
}

export class Q9OutOfRange extends Error {
  value: f64;
  constructor(value: f64) {
    super(`out of range: ${value}`);
    this.name = 'Q9OutOfRange';
    this.value = value;
  }
}

export function imCheck(x: f64): f64 {
  if (x < 0) throw new Q9OutOfRange(x);
  return x;
}

export class Q9Counter {
  #n: f64 = 0;
  #steps: f64[] = [];

  sum(x: f64): f64 {
    this.#n += x;
    this.#steps.push(x);
    return this.#n;
  }

  get total(): f64 {
    return this.#n;
  }

  get steps(): i32 {
    return this.#steps.length;
  }
}

/** For the benchmark of a call to another file versus the same call within the file. */
export function imMix(h: i32, x: i32): i32 {
  return (Math.imul(h ^ x, 0x01000193) + 0x9e3779b9) | 0;
}
