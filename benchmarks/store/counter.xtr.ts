// The kernel of benchmarks/store/bench.ts: the same class twice, once plain and once extending Store. `inc` writes the
// field the subscribers read; `bump` writes another one.
import { Store } from 'xtrjs/store';

export class PlainCounter {
  #n: i32 = 0;
  #other: i32 = 0;
  inc(): void { this.#n++; }
  bump(): void { this.#other++; }
  get n(): i32 { return this.#n; }
  get other(): i32 { return this.#other; }
}

export class StoreCounter extends Store {
  #n: i32 = 0;
  #other: i32 = 0;
  inc(): void { this.#n++; }
  bump(): void { this.#other++; }
  get n(): i32 { return this.#n; }
  get other(): i32 { return this.#other; }
}

/** A record of the table: 4 fields. */
export type Row = { id: i32; a: f64; b: f64; c: f64 };

// 50 records behind a selector that copies them: `rewrite` puts an equal record in place of the first one (the selector
// runs again and gives an equal result), `change` replaces one record with a different one (a new result, one notice).
export class Table extends Store {
  #rows: Row[] = [];
  #k: i32 = 0;
  #t: f64 = 0;
  constructor() {
    super();
    for (let i: i32 = 0; i < 50; i++) this.#rows.push({ id: i, a: 0, b: 1, c: 2 });
  }
  rows(): Row[] { return this.#rows.map((r) => ({ id: r.id, a: r.a, b: r.b, c: r.c })); }
  rewrite(): void { this.#rows.splice(0, 1, { id: 0, a: 0, b: 1, c: 2 }); }
  change(): void {
    this.#k = this.#k === 49 ? 0 : (this.#k + 1) | 0;
    this.#t += 1;
    this.#rows.splice(this.#k, 1, { id: this.#k, a: this.#t, b: 1, c: 2 });
  }
}
