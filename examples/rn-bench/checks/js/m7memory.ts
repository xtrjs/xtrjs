// Seventh round: memory of kept native state. An instance that keeps a function that keeps the instance (and a ring of
// instances), with about 2 MB of numbers, created and dropped many times (MODE=memory7, docs/language.md#exported-classes-state-across-calls).

class M7Link {
  sig: M7Link | null = null;
  v: f64 = 0;
}

export class M7Listener {
  #cb: () => f64 = () => 0;
  #n: f64 = 0;
  #data: Float64Array;
  #ring: M7Link | null = null;
  constructor(n: i32) {
    this.#data = new Float64Array(n).fill(1);
  }
  arm(): void {
    // The instance keeps a function that keeps the instance.
    this.#cb = () => ++this.#n + this.#data.length;
  }
  ring(n: f64): void {
    const a = new M7Link();
    let x = a;
    for (let i = 0; i < n; i++) {
      const y = new M7Link();
      y.v = i;
      x.sig = y;
      x = y;
    }
    x.sig = a;
    this.#ring = a;
  }
  ringLen(): f64 {
    const a = this.#ring;
    if (!a) return 0;
    let n: f64 = 1;
    let x = a.sig;
    while (x && x !== a) {
      n++;
      x = x.sig;
    }
    return n;
  }
  fire(): f64 {
    return this.#cb();
  }
  get total(): f64 {
    return this.#data.reduce((s, x) => s + x, 0);
  }
}

/** Cycles through function values inside one call (a cell holding a function that keeps the cell, an instance whose
 * field keeps a function that keeps it): all freed when the call returns. */
class M7Node {
  v: f64;
  cb: () => f64 = () => 0;
  data: f64[] = [];
  constructor(v: f64) {
    this.v = v;
  }
}

export function m7Cycles(n: f64): f64 {
  let total: f64 = 0;
  for (let i = 0; i < n; i++) {
    const a = new M7Node(i);
    for (let k = 0; k < 1000; k++) a.data.push(k);
    a.cb = () => a.v + a.data.length;
    let f: (x: f64) => f64 = (x) => x;
    f = (x) => (x <= 0 ? 0 : x + f(x - 1));
    total += a.cb() + f(3);
  }
  return total;
}

export function m7Nothing(x: f64): f64 {
  return x;
}
