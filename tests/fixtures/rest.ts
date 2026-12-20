// Rest parameters, spread in calls and in Math (tests/spread.test.ts).
function sum(a: f64, ...xs: f64[]): f64 {
  let s = a;
  for (const x of xs) s = s * 10 + x;
  return s + xs.length * 1000;
}

/** The rest Array is new: changing it does not change the caller's. */
function change(...xs: f64[]): f64 {
  xs.push(1);
  xs[0] = 5;
  return xs.length * 10 + xs[0];
}

function optional(a: f64, b?: f64, ...xs: i32[]): f64 {
  return a + (b ?? 0.5) + xs.length;
}

function names(...ns: string[]): string {
  return ns.join('-');
}

export function rest(a: f64[], b: Float64Array): f64 {
  const r = sum(1) + sum(1, 2, 3) * 2 + sum(0, ...a, 4, ...b) * 3 + change() + change(...a);
  return r + a[0] + optional(1) + optional(1, 2) + optional(1, undefined, 3, 4);
}

/** Evaluation order: the fixed arguments, then the rest ones, left to right. */
export function order(): f64 {
  const log: f64[] = [];
  const mark = (v: f64): f64 => {
    log.push(v);
    return v;
  };
  sum(mark(1), mark(2), ...[mark(3), mark(4)], mark(5));
  let s = 0;
  for (const x of log) s = s * 10 + x;
  return s;
}

export function texts(s: string): string {
  return names() + '|' + names('a') + '|' + names(...[...s], 'z');
}

/** Exported with rest: JavaScript passes the arguments separately; the wrapper gathers them. */
export function exported(n: f64, ...xs: f64[]): f64 {
  return n * 100 + xs.length * 10 + (xs.length > 0 ? xs[xs.length - 1] : 0);
}

export function maxima(a: f64[], b: Int32Array, s: Set<f64>): f64 {
  const empty: f64[] = [];
  return Math.max(...a) * 1000 + Math.min(10, ...b, ...s) * 100 + Math.hypot(...a, 3) + Math.max(...empty) + Math.min(...empty);
}

export function signs(a: f64[]): f64 {
  return 1 / Math.max(...a) + 1 / Math.min(...a);
}

export function points(s: string): f64 {
  const cs = [...s];
  return cs.length * 100 + cs[cs.length - 1].length;
}
