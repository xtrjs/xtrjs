// What the other files in this folder import: a union of records, a union of literals, a constant, an exported
// class (native state) and an error class.
export type Shape = { kind: 'circle'; r: f64 } | { kind: 'rect'; w: f64; h: f64 };
export type Mode = 'area' | 'perimeter';
export const SCALE = 2;

export function area(f: Shape): f64 {
  if (f.kind === 'circle') return Math.PI * f.r * f.r;
  return f.w * f.h;
}

export function measurement(f: Shape, m: Mode): f64 {
  if (m === 'area') return area(f);
  if (f.kind === 'circle') return 2 * Math.PI * f.r;
  return 2 * (f.w + f.h);
}

export class OutOfRange extends Error {
  value: f64;
  constructor(value: f64) {
    super(`out of range: ${value}`);
    this.name = 'OutOfRange';
    this.value = value;
  }
}

export function verify(x: f64): f64 {
  if (x < 0) throw new OutOfRange(x);
  return x;
}

export class Counter {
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
