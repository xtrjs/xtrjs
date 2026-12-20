import { Store } from 'xtrjs/store';

function last<T>(xs: T[]): T | undefined { return xs.length > 0 ? xs[xs.length - 1] : undefined; }
function grow(xs: f64[]): void { xs.push(0); }

export class Cart extends Store {
  #prices: f64[] = [];
  #label: string;
  #count: i32 = 0;
  constructor(label: string) { super(); this.#label = label; }
  get label(): string { return this.#label; }
  set label(s: string) { this.#label = s; }
  get count(): i32 { return this.#count; }
  add(p: f64): void { this.#prices.push(p); this.#bump(); }
  addTwo(p: f64): void { this.add(p); this.add(p); }
  addOrFail(p: f64): void { this.add(p); if (p < 0) throw new RangeError('negative'); }
  total(): f64 { let s: f64 = 0; for (const p of this.#prices) s += p; return s; }
  summary(): f64[] { return [this.total(), this.#prices.length]; }
  latest(): f64 | undefined { return last<f64>(this.#prices); }
  pad(): void { grow(this.#prices); }
  #bump(): void { this.#count++; }
}

export function fill(c: Cart, n: i32): void { for (let i: i32 = 0; i < n; i++) c.add(1); }
