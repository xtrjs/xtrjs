// Cycles through function values (tests/memory.test.ts): a function value that keeps an instance (or a shared cell)
// and is stored where that instance (or cell) reaches it. Each export gives the same number in Node and natively, and
// natively all its memory must be freed when the exported call returns.

class Node {
  v: f64;
  cb: () => f64;
  data: f64[] = [];
  constructor(v: f64) {
    this.v = v;
    this.cb = () => 0;
  }
  bind(): void {
    // `this` kept by a function stored in a field of the same instance.
    this.cb = () => this.v + this.data.length;
  }
}

export function thisCycle(n: f64): f64 {
  const a = new Node(n);
  a.data.push(1, 2, 3);
  a.bind();
  return a.cb();
}

export function localCycle(n: f64): f64 {
  const a = new Node(n);
  const b = new Node(n + 1);
  a.cb = () => b.v;
  b.cb = () => a.v;
  return a.cb() + b.cb();
}

export function cellCycle(n: f64): f64 {
  // A function variable that changes lives in a shared cell; the function stored in it keeps the cell.
  let f: (x: f64) => f64 = (x) => x;
  f = (x) => (x <= 0 ? 0 : x + f(x - 1));
  return f(n);
}

type Op = { name: string; f: () => f64 };

class Boxed {
  ops: Op[] = [];
  n: f64 = 1;
  append(): void {
    this.ops.push({ name: 'x', f: () => this.n + this.ops.length });
  }
}

export function recordCycle(): f64 {
  const c = new Boxed();
  c.append();
  c.append();
  return c.ops[0].f() + c.ops[1].f();
}

/** The same cycle, then an element that does not exist: Hermes's TypeError; the memory is freed all the same on throw. */
export function cycleThrows(i: f64): f64 {
  const c = new Boxed();
  c.append();
  return c.ops[i].f();
}

class Button {
  #onClick?: () => f64;
  clicks: f64 = 0;
  arm(): void {
    this.#onClick = () => ++this.clicks;
  }
  press(): f64 {
    const f = this.#onClick;
    return f ? f() : -1;
  }
}

export function optionalCycle(): f64 {
  const b = new Button();
  const before = b.press();
  b.arm();
  b.press();
  return before + b.press();
}

// A function that keeps another function that keeps the instance: a cycle of three.
class Pair {
  f: () => f64 = () => 0;
  n: f64 = 5;
}

export function threeCycle(): f64 {
  const p = new Pair();
  const g = (): f64 => p.n;
  p.f = () => g() * 2;
  return p.f();
}

// Garbage and live data in the same call: what the result needs stays, the cycle goes.
export function cycleAndLive(n: f64): f64 {
  let total: f64 = 0;
  for (let i = 0; i < n; i++) {
    const a = new Node(i);
    a.bind();
    total += a.cb();
  }
  return total;
}

// A cycle of instances reached from a function value kept in an exported instance: it lives as long as the instance.
class List {
  sig: List | null = null;
  v: f64 = 7;
}

export class State {
  #f: () => f64;
  #g: () => f64;
  #n: f64 = 1;
  #data: f64[] = [];
  constructor(n: f64) {
    const l = new List();
    l.sig = l;
    l.v = n;
    this.#f = () => {
      const s = l.sig;
      return s ? s.v : -1;
    };
    this.#g = () => 0;
    for (let i = 0; i < n; i++) this.#data.push(i);
  }
  reads(): f64 {
    return this.#f();
  }
  bind(): void {
    // The instance keeps a function that keeps the instance.
    this.#g = () => this.#n + this.#data.length;
  }
  g(): f64 {
    return this.#g();
  }
  loose(): void {
    this.#f = () => 0;
  }
  /** Past the end: a catchable RangeError (JS would leave holes); the method throws and the instance stays unchanged. */
  put(i: f64, v: f64): void {
    this.#data[i] = v;
  }
}

export function stateInJs(n: f64): f64 {
  const e = new State(n);
  const a = e.reads();
  e.bind();
  const b = e.g();
  e.loose();
  return a * 1000 + b * 10 + e.reads();
}
