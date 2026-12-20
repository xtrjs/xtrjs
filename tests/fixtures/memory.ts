// Native memory kept by exported classes, through the real bridge in Hermes (tests/memory.test.ts): a big block whose
// native size the garbage collector must learn, and an instance that keeps a function that keeps the instance.

export class Block {
  #xs: f64[] = [];
  #names: string[] = [];
  constructor(n: f64) {
    for (let i = 0; i < n; i++) this.#xs.push(i);
  }
  get size(): f64 {
    return this.#xs.length;
  }
  grows(n: f64): void {
    for (let i = 0; i < n; i++) this.#xs.push(i);
  }
  empty(): void {
    this.#xs = [];
  }
  mentions(n: f64, s: string): void {
    for (let i = 0; i < n; i++) this.#names.push(s);
  }
  sum(x: f64): f64 {
    return this.#xs.length + x;
  }
}

class ChainLink {
  sig: ChainLink | null = null;
  data: f64[] = [];
}

export class Listener {
  #cb: () => f64 = () => 0;
  #n: f64 = 0;
  #data: f64[] = [];
  #ring: ChainLink | null = null;
  constructor(n: f64) {
    for (let i = 0; i < n; i++) this.#data.push(i);
  }
  arm(): void {
    // The instance keeps a function that keeps the instance.
    this.#cb = () => ++this.#n + this.#data.length;
  }
  ring(n: f64): void {
    // A ring of instances kept by the exported one.
    const a = new ChainLink();
    let x = a;
    for (let i = 0; i < n; i++) {
      const y = new ChainLink();
      y.data.push(i);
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
}

export function nothing(x: f64): f64 {
  return x;
}
