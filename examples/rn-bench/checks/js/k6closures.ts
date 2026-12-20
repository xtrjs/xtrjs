// Sixth batch of on-device checks (checks/run.ts, MODE=sixth): a copy of tests/fixtures/closures.ts with exports prefixed k6.
// Closures: functions inside functions and functions as values. Each exported function runs in Node and in Rust with
// the same inputs and returns a string with everything it saw (tests/closures.test.ts).

// ---- local functions: they read and write the variables around them, shared with the outer code ----

export function k6Locales(a: f64, n: i32, s: string): string {
  let total: f64 = 0;
  let count: i32 = 0;
  let text = s;
  let ready = false;
  const xs: f64[] = [];
  function sum(x: f64): void {
    total += x;
    count++;
    xs.push(x);
  }
  const twice = (x: f64): f64 => x * 2 + total;
  const mark = (t: string): void => {
    text += t;
    ready = !ready;
  };
  sum(a);
  sum(twice(1));
  total = total + 1;
  sum(twice(a));
  mark('!');
  mark(`${count}`);
  for (let i: i32 = 0; i < n; i++) sum(f64(i));
  return `${total} ${count} ${text} ${ready} ${xs.join(',')} ${twice(0.5)}`;
}

// A function declaration is hoisted: it can be called before its line, once the variables it uses exist.
export function k6Hoisted(n: i32): string {
  const k: i32 = n;
  const r = triple();
  function triple(): i32 {
    return Math.imul(k, 3);
  }
  return `${(r + triple()) | 0}`;
}

// ---- recursion, mutual recursion, nesting ----

export function k6Recursion(n: i32): string {
  let calls: i32 = 0;
  function fib(k: i32): f64 {
    calls++;
    return k < 2 ? f64(k) : fib((k - 1) | 0) + fib((k - 2) | 0);
  }
  function pair(k: i32): boolean {
    return k === 0 ? true : odd((k - 1) | 0);
  }
  function odd(k: i32): boolean {
    return k === 0 ? false : pair((k - 1) | 0);
  }
  const f = fib(n);
  return `${f} ${calls} ${pair(n)} ${odd(n)}`;
}

export function k6Nested(a: f64): string {
  let acc: f64 = 0;
  function external(x: f64): f64 {
    let local = x;
    function internal(y: f64): void {
      acc += y;
      local += y;
    }
    internal(1);
    internal(x);
    return local;
  }
  const r = external(a) + external(2);
  return `${r} ${acc}`;
}

// A local function whose own parameter has the name of a variable that another local function uses.
export function k6Shadows(a: f64): string {
  const n = a + 1;
  function base(): f64 {
    return n * 10;
  }
  function uses(n: f64): f64 {
    return n + base();
  }
  return `${uses(a)} ${uses(2)}`;
}

// ---- local functions as callbacks of array methods, objects captured and changed ----

export function k6Callbacks(xs: Float64Array, k: f64): string {
  let seen: i32 = 0;
  const scale = (x: f64): f64 => {
    seen++;
    return x * k;
  };
  const ys = xs.map(scale);
  const list: f64[] = [];
  function keep(x: f64): void {
    list.push(x);
  }
  ys.forEach(keep);
  const zs: f64[] = [3, 1, 2];
  const order = (p: f64, q: f64): f64 => q - p;
  zs.sort(order);
  const greater = (x: f64): boolean => x > k;
  return `${ys.join(',')} ${seen} ${list.join(',')} ${zs.join(',')} ${list.filter(greater).length}`;
}

type Point = { x: f64; y: f64 };

export function k6Objects(n: i32): string {
  const pts: Point[] = [];
  const m = new Map<string, f64>();
  function append(x: f64, y: f64): void {
    pts.push({ x, y });
    m.set(`${x}`, y);
  }
  function moves(dx: f64): void {
    for (let i: i32 = 0; i < pts.length; i++) pts[i].x += dx;
  }
  for (let i: i32 = 0; i < n; i++) append(f64(i), f64(i) * 2);
  moves(0.5);
  const sum = (): f64 => pts.reduce((s, p) => s + p.x + p.y, 0);
  return `${pts.length} ${sum()} ${m.size} ${m.get('1') ?? -1}`;
}

// ---- `this` inside an arrow function in a method ----

class Counter {
  total: f64 = 0;
  steps: i32 = 0;
  sum(xs: f64[]): f64 {
    const one = (x: f64): void => {
      this.total += x;
      this.steps++;
    };
    xs.forEach(one);
    one(1);
    return this.total;
  }
}

export function k6Methods(a: f64): string {
  const c = new Counter();
  const r = c.sum([a, 2, 3]);
  return `${r} ${c.total} ${c.steps}`;
}

// ---- errors thrown inside a local function ----

export function k6Errors(a: f64): string {
  let step: i32 = 0;
  function verify(x: f64): f64 {
    step++;
    if (x < 0) throw new RangeError('negative');
    return Math.sqrt(x);
  }
  let r = '';
  try {
    r = `${verify(4)} ${verify(a)}`;
  } catch (e) {
    r = `caught ${e instanceof RangeError}`;
  }
  return `${r} ${step}`;
}

// ---- each iteration of `for (let …)` has its own variable ----

export function k6Iterations(n: i32): string {
  const out: f64[] = [];
  for (let i: i32 = 0; i < n; i++) {
    const square = (): f64 => f64(i) * f64(i);
    out.push(square());
  }
  return out.join(',');
}

// ---- functions as values: parameters, locals, results, record and class fields ----

function apply(f: (x: f64) => f64, x: f64): f64 {
  return f(x);
}

function compose(f: (x: f64) => f64, g: (x: f64) => f64): (x: f64) => f64 {
  return (x) => g(f(x));
}

function adder(k: f64): (x: f64) => f64 {
  return (x: f64): f64 => x + k;
}

function square(x: f64): f64 {
  return x * x;
}

type Operation = { name: string; f: (a: f64, b: f64) => f64 };

export function k6Values(a: f64, s: string): string {
  const sum5 = adder(5);
  const twice = (x: f64): f64 => x * 2;
  const g = compose(twice, sum5);
  const h: (x: f64) => f64 = square;
  let chosen = h;
  if (a > 1) chosen = twice;
  const prefix = s;
  const label = (x: f64): string => `${prefix}${x}`;
  const ops: Operation[] = [
    { name: 'sum', f: (x, y) => x + y },
    { name: 'subtract', f: (x: f64, y: f64): f64 => x - y },
  ];
  let r = '';
  for (const op of ops) r += `${op.name}=${op.f(a, 2)} `;
  const first = ops[0].f;
  const times = (f: (x: f64) => f64, n: i32): (x: f64) => f64 => {
    return (x: f64): f64 => {
      let v = x;
      for (let i: i32 = 0; i < n; i++) v = f(v);
      return v;
    };
  };
  return `${apply(square, a)} ${apply(twice, a)} ${apply((x) => x - 1, a)} ${g(a)} ${sum5(a)} ${chosen(a)} ${label(a)} ${r}${first(1, a)} ${times(twice, 3)(a)}`;
}

class Button {
  #action: (x: f64) => f64;
  times: i32 = 0;
  constructor(action: (x: f64) => f64) {
    this.#action = action;
  }
  press(x: f64): f64 {
    this.times++;
    return this.#action(x);
  }
}

class Boxed {
  n: f64 = 0;
}

function counter(step: f64): () => f64 {
  const c = new Boxed();
  return () => {
    c.n += step;
    return c.n;
  };
}

export function k6State(a: f64, k: i32): string {
  const factor = a;
  const b = new Button((x) => x * factor);
  const c = new Button(square);
  const sig = counter(1);
  const other = counter(a);
  let r = '';
  for (let i: i32 = 0; i < k; i++) r += `${sig()},`;
  return `${b.press(2)} ${c.press(a)} ${b.times} ${r} ${other()} ${other()}`;
}

// Each iteration of `for (let i …)` keeps its own `i` in the closures created there.
type Action = { f: () => f64 };

export function k6InLoop(n: i32): string {
  const fs: Action[] = [];
  for (let i: i32 = 0; i < n; i++) fs.push({ f: () => f64(i) * 10 });
  let r = '';
  for (const c of fs) r += `${c.f()},`;
  return r;
}

function warns(x: f64, cb?: (x: f64) => f64): f64 {
  if (cb) return cb(x);
  return -x;
}

export function k6Optionals(a: f64): string {
  return `${warns(a)} ${warns(a, square)} ${warns(a, (x) => x + 0.5)}`;
}

// A comparator kept in a variable and passed to a helper.
function sortWith(xs: f64[], cmp: (a: f64, b: f64) => f64): f64[] {
  const ys = xs.slice();
  ys.sort(cmp);
  return ys;
}

export function k6Comparators(a: f64): string {
  const desc = (x: f64, y: f64): f64 => y - x;
  const near = (x: f64, y: f64): f64 => Math.abs(x - a) - Math.abs(y - a);
  const xs: f64[] = [3, -1, a, 7, 0.5];
  return `${sortWith(xs, desc).join(',')} ${sortWith(xs, near).join(',')} ${sortWith(xs, (x, y) => x - y).join(',')}`;
}

// ---- edge cases: a variable read by one local function and written by another it calls; loop elements; async ----

export function k6Edges(a: f64): string {
  let x = a;
  function raise(): void {
    x += 1;
  }
  function reads(): f64 {
    const before = x;
    raise();
    return before * 100 + x;
  }
  const r1 = reads();
  const pts: Point[] = [{ x: 1, y: 2 }, { x: a, y: 4 }];
  let sum: f64 = 0;
  for (const p of pts) {
    const uses = (): void => {
      sum += p.x * p.y;
    };
    uses();
  }
  const ws = ['a', 'b'];
  let t = '';
  ws.forEach((w) => {
    const hit = (): void => {
      t += w;
    };
    hit();
    hit();
  });
  return `${r1} ${x} ${sum} ${t}`;
}

function mean(xs: f64[]): f64 {
  let s: f64 = 0;
  const sum = (x: f64): void => {
    s += x;
  };
  xs.forEach(sum);
  return xs.length > 0 ? s / f64(xs.length) : 0;
}

export async function k6Async(a: f64): Promise<string> {
  let n: i32 = 0;
  function count(): void {
    n++;
  }
  let marks = a;
  const mark: () => void = () => {
    marks *= 2;
  };
  const m = mark;
  count();
  m();
  await new Promise((r) => setTimeout(r, 1));
  count();
  m();
  return `${n} ${mean([a, 2, 3])} ${marks}`;
}

function mapTo<T>(xs: T[], f: (x: T) => T): T[] {
  const out: T[] = [];
  const append = (x: T): void => {
    out.push(f(x));
  };
  xs.forEach(append);
  return out;
}

export function k6Generics(a: f64, s: string): string {
  return `${mapTo([a, 1], (x) => x * 3).join(',')} ${mapTo([s, 'q'], (x) => x + '!').join(',')}`;
}

// ---- JavaScript reads the target of `x op= …` before evaluating the right side, even when a call changes it ----

export function k6CompoundOrder(a: f64): string {
  let x = a;
  let s = 'a';
  let k: i32 = 3;
  let y = a;
  function g(): f64 {
    x = 10;
    s = 'z';
    k = 100;
    y = -1;
    return 2;
  }
  x += g();
  const r1 = `${x}`;
  s = 'a';
  s += `${g()}`;
  const r2 = s;
  k = 3;
  k |= i32(g());
  const r3 = k;
  y = a;
  y **= g();
  return `${r1} ${r2} ${r3} ${y}`;
}

// ---- function values that share a variable that changes (shared cells) ----

type Account = { raise: () => f64; reads: () => f64; name: () => string };

function count(start: f64, label: string): Account {
  let n = start;
  let times: i32 = 0;
  return {
    raise: () => {
      n += 1;
      times++;
      label += '+';
      return n;
    },
    reads: () => n * 10 + f64(times),
    name: () => label,
  };
}

function accumulate(s: f64): (x: f64) => f64 {
  return (x) => {
    s += x;
    return s;
  };
}

function repeats(f: () => void, times: i32): void {
  for (let i: i32 = 0; i < times; i++) f();
}

class Presser {
  #onPress: () => void = () => {};
  put(f: () => void): void {
    this.#onPress = f;
  }
  press(): void {
    this.#onPress();
  }
}

export function k6Shared(a: f64): string {
  const c = count(a, 'c');
  c.raise();
  c.raise();
  const r1 = `${c.reads()} ${c.name()}`;
  const c2 = count(1, 'd');
  c2.raise();
  // A function value that writes variables around it.
  let total: f64 = 0;
  let log = '';
  let ready = false;
  repeats(() => {
    total += a;
    log += 'x';
    ready = !ready;
  }, 3);
  // A function value that reads a variable changed after it is created.
  let m = 1;
  const ve = (): f64 => m;
  const fve: () => f64 = ve;
  m = a;
  const r2 = fve();
  m++;
  // A local function writes it, a function value reads it.
  let k: i32 = 0;
  function inc(): void {
    k++;
  }
  const readK: () => i32 = () => k;
  const fk = readK;
  inc();
  inc();
  const r3 = fk();
  // Order: the old value is read before the call changes it.
  let z = a;
  const puts = (): f64 => {
    z = 100;
    return 1;
  };
  const fpone = puts;
  z += fpone();
  const before = z++;
  [z, m] = [m, z];
  // The same variable through two function values and a class field.
  const ac = accumulate(a);
  ac(1);
  const p = new Presser();
  let presses: i32 = 0;
  p.put(() => {
    presses = (presses + 2) | 0;
  });
  p.press();
  p.press();
  // A closure created inside a function value, sharing the outer variable.
  let deep: f64 = 0;
  const factory = (): (() => void) => () => {
    deep += 1;
  };
  const f1 = factory();
  f1();
  f1();
  // Each call of a function that creates a function value gets its own variable.
  return `${r1} ${c2.reads()} ${total} ${log} ${ready} ${r2} ${ve()} ${fve()} ${readK()} ${r3} ${z} ${m} ${before} ${ac(2)} ${presses} ${deep}`;
}

export function k6Shared2(a: f64): string {
  // A function-typed variable that a function value reassigns.
  let op: (x: f64) => f64 = (x) => x + a;
  const change = (): void => {
    op = (x) => x * 10;
  };
  const r1 = op(2);
  repeats(change, 1);
  const uses = (): f64 => op(3);
  const fUses: () => f64 = uses;
  // A recursive local function used as a value, counting its calls in a shared variable.
  let steps: i32 = 0;
  function fib(n: f64): f64 {
    steps++;
    return n < 2 ? n : fib(n - 1) + fib(n - 2);
  }
  const f: (n: f64) => f64 = fib;
  // A variable written by an inline callback (not shared) next to one shared with a function value.
  let loose: f64 = 0;
  [1, 2, 3].forEach((v) => {
    loose += v * a;
  });
  return `${r1} ${op(2)} ${fUses()} ${f(10)} ${steps} ${loose}`;
}

// ---- closures with `number`, literal unions and tuples ----

type Mode = 'sum' | 'subtract';
type Pair = [number, number];
type ActionN = { f: () => number };

function sortNum(xs: number[], cmp: (a: number, b: number) => number): number[] {
  const ys = xs.slice();
  ys.sort(cmp);
  return ys;
}

function numCounter(): () => number {
  let n = 0;
  return () => {
    n++;
    return n;
  };
}

function operatorFor(m: Mode): (p: Pair) => number {
  return (p) => (m === 'sum' ? p[0] + p[1] : p[0] - p[1]);
}

function applyPair(f: (p: Pair) => Pair, p: Pair): Pair {
  return f(p);
}

function pickMode(f: (x: number) => Mode, x: number): Mode {
  return f(x);
}

export function k6WithNumber(a: number): string {
  const desc = (x: number, y: number): number => y - x;
  const r1 = sortNum([3, a, 1, 2], desc).join(',');
  const r2 = sortNum([3, 1, 2], (x, y) => x - y).join(',');
  const c = numCounter();
  c();
  c();
  // A `number` counter written by a local function and read by a function value.
  let k = 0;
  function raise(): void {
    k++;
  }
  const reads: () => number = () => k;
  for (let i = 0; i < 3; i++) raise();
  // Each iteration's `i` (stored as an integer by the compiler) kept by a function value.
  const fs: ActionN[] = [];
  for (let i = 0; i < 3; i++) fs.push({ f: () => i * a });
  const op = operatorFor('subtract');
  const flip = (p: Pair): Pair => [p[1], p[0]];
  const t = applyPair(flip, [a, 2]);
  const mode = pickMode((x) => (x > 0 ? 'sum' : 'subtract'), a);
  const op2 = operatorFor(mode);
  return `${r1} ${r2} ${c()} ${reads()} ${k} ${fs[2].f()} ${op([5, a])} ${t[0]} ${t[1]} ${mode} ${op2([a, 1])}`;
}
import { f64, i32 } from '../../../../packages/xtrjs/types/runtime.ts';
