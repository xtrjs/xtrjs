// Errors: throw, try/catch/finally and instanceof. Each function runs in Node and in Rust with the same inputs;
// the returned value or the class and message of the escaping error are compared. The traces are numbers (t * 10 + step),
// because there are no strings yet.

export function checkedSqrt(x: f64): f64 {
  if (x < 0) throw new RangeError('negative input');
  return Math.sqrt(x);
}

export function kinds(k: i32): i32 {
  switch (k) {
    case 0:
      throw new Error('plain');
    case 1:
      throw new RangeError('range');
    case 2:
      throw new TypeError('type');
    case 3:
      throw new SyntaxError('syntax');
    case 4:
      throw new ReferenceError('reference');
    case 5:
      throw new EvalError('eval');
    case 6:
      throw new URIError('uri');
    case 7:
      throw new Error();
    case 8:
      throw TypeError('called without new');
    case 9:
      throw new RangeError(`template "quoted" \\ ñ ✓ 𝄞	tab
newline`);
    default:
      return k;
  }
}

export function classify(k: i32): i32 {
  try {
    kinds(k);
    return -1;
  } catch (e) {
    if (e instanceof RangeError) return 1;
    if (e instanceof TypeError) return 2;
    if (e instanceof SyntaxError) return 3;
    if (e instanceof ReferenceError) return 4;
    if (e instanceof EvalError) return 5;
    if (e instanceof URIError) return 6;
    if (e instanceof Error) return 0;
    return 99;
  }
}

// try/catch/finally inside a loop: normal completion, throw, break, continue and return from the try.
export function flow(n: i32, mode: i32): f64 {
  let t: f64 = 0;
  for (let i: i32 = 0; i < n; i++) {
    try {
      t = t * 10 + 1;
      if (mode === 1 && i === 1) throw new Error('x');
      if (mode === 2 && i === 1) break;
      if (mode === 3 && i === 1) continue;
      if (mode === 4 && i === 1) return t;
      if (mode === 5 && i === 1) kinds(2);
      t = t * 10 + 2;
    } catch (e) {
      t = t * 10 + 3;
      if (mode === 6) throw e;
    } finally {
      t = t * 10 + 4;
    }
    t = t * 10 + 5;
  }
  return t;
}

// A return (or a break) in the finally replaces the pending return or error.
export function finallyOverrides(mode: i32): i32 {
  for (let i: i32 = 0; i < 3; i++) {
    try {
      if (mode === 0) return 1;
      if (mode === 1) throw new TypeError('lost');
      if (mode === 2) break;
    } finally {
      if (mode < 3) return 2;
    }
  }
  return 3;
}

export function finallyBreak(mode: i32): i32 {
  let r: i32 = 0;
  outer: for (let i: i32 = 0; i < 2; i++) {
    try {
      if (mode === 0) throw new Error('lost');
      r = (r + 10) | 0;
    } finally {
      r = (r + 1) | 0;
      if (mode < 2) break outer;
    }
  }
  return r;
}

// Nested try: the inner catch rethrows only RangeErrors.
export function rethrow(k: i32): f64 {
  let t: f64 = 0;
  try {
    try {
      t = t * 10 + 1;
      kinds(k);
      t = t * 10 + 2;
    } catch (e) {
      t = t * 10 + 3;
      if (e instanceof RangeError) throw e;
      t = t * 10 + 4;
    } finally {
      t = t * 10 + 5;
    }
  } catch (e) {
    t = t * 10 + 6;
    if (e instanceof TypeError) t = t * 10 + 7;
  }
  return t;
}

// Jumps that cross two finally blocks (continue and break with a label).
export function nestedFinally(n: i32): f64 {
  let t: f64 = 0;
  outer: for (let i: i32 = 0; i < n; i++) {
    try {
      for (let j: i32 = 0; j < n; j++) {
        try {
          if (j === 1) continue outer;
          if (i === 2) break outer;
          t = t * 10 + 1;
        } finally {
          t = t * 10 + 2;
        }
      }
    } finally {
      t = t * 10 + 3;
    }
  }
  return t;
}

// An error nobody catches leaves the function with its class and message (after the finally blocks).
export function uncaught(k: i32, out: Float64Array): i32 {
  try {
    return kinds(k);
  } finally {
    out[0] = out[0] + 1;
  }
}

export function optionalBinding(x: f64): i32 {
  try {
    checkedSqrt(x);
    return 1;
  } catch {
    return 0;
  }
}

export function deep(x: f64): f64 {
  return checkedSqrt(x) + checkedSqrt(x - 1);
}

export function inCondition(x: f64): i32 {
  let n: i32 = 0;
  while (checkedSqrt(x) > 1) {
    x = x / 2;
    n++;
  }
  return n;
}

// Errors thrown by JavaScript itself are caught the same way.
export function negLength(n: i32): i32 {
  try {
    const a: Float64Array = new Float64Array(n);
    return a.length;
  } catch (e) {
    return e instanceof RangeError ? -1 : -2;
  }
}

export function reduceEmpty(n: i32): i32 {
  const a: Int32Array = new Int32Array(n);
  a.fill(3);
  try {
    return a.reduce((s, v) => (s + v) | 0);
  } catch (e) {
    return e instanceof TypeError ? -1 : -2;
  }
}

export function setOffset(off: i32): f64 {
  const a: Float64Array = new Float64Array(3);
  try {
    a.set([1, 2], off);
    return a[0] + a[1] * 10 + a[2] * 100;
  } catch (e) {
    return e instanceof RangeError ? -1 : -2;
  }
}

export function uncaughtLength(n: i32): f64 {
  return f64(new Float64Array(n).length);
}

// Errors inside callbacks (compiled into the method's loop) and in a sort comparator (a closure).
export function inCallback(a: Float64Array): f64 {
  let calls: f64 = 0;
  try {
    return a.map((v) => {
      calls++;
      return checkedSqrt(v);
    }).reduce((s, v) => s + v, 0);
  } catch (e) {
    return -calls;
  }
}

export function inComparator(a: Float64Array): f64 {
  const b: Float64Array = a.slice();
  try {
    b.sort((x, y) => {
      if (Number.isNaN(x) || Number.isNaN(y)) throw new TypeError('NaN in sort');
      return x - y;
    });
    return b[0] ?? NaN;
  } catch (e) {
    return e instanceof TypeError ? -1 : -2;
  }
}

function cmpChecked(x: f64, y: f64): f64 {
  return checkedSqrt(x) - checkedSqrt(y);
}

export function namedComparator(a: Float64Array): f64 {
  const b: Float64Array = a.slice();
  b.sort(cmpChecked);
  return b[0] * 1000 + b[(b.length - 1) | 0];
}

// return inside a try … finally inside a callback: leaves the callback, not the function.
export function callbackFinally(a: Float64Array): f64 {
  let n: f64 = 0;
  const r: Float64Array = a.map((v) => {
    try {
      if (v < 0) return 0;
      return v;
    } finally {
      n += 1;
    }
  });
  return r.reduce((s, v) => s + v, 0) * 1000 + n;
}

export function catchInLoop(n: i32): i32 {
  let caught: i32 = 0;
  for (let i: i32 = 0; i < n; i++) {
    try {
      checkedSqrt(((i % 3) | 0) === 0 ? -1 : f64(i));
    } catch (e) {
      if (e instanceof RangeError) caught++;
      continue;
    }
    caught = (caught + 100) | 0;
  }
  return caught;
}

export function voidThrows(x: f64, out: Float64Array): void {
  if (x < 0) throw new RangeError('void');
  out[0] = x;
}

export function callsVoid(x: f64): f64 {
  const out: Float64Array = new Float64Array(1);
  try {
    voidThrows(x, out);
  } catch {
    out[0] = -1;
  }
  return out[0];
}

// A callback inside a comparator: its error leaves the comparator closure and the sort.
export function nestedInComparator(a: Float64Array, w: Float64Array): f64 {
  const b: Float64Array = a.slice();
  try {
    b.sort((x, y) => w.reduce((s, v) => s + checkedSqrt(v), 0) * 0 + x - y);
    return b[0] ?? NaN;
  } catch (e) {
    return e instanceof RangeError ? -1 : -2;
  }
}

// A try inside a switch and a throw in a loop condition inside a try … finally.
export function inSwitch(k: i32, x: f64): f64 {
  let t: f64 = 0;
  switch (k) {
    case 0:
      try {
        t = checkedSqrt(x);
        break;
      } finally {
        t += 100;
      }
    case 1:
      t += 1000;
      break;
    default:
      try {
        while (checkedSqrt(x) > 100) x = x / 2;
      } catch {
        t = -1;
      } finally {
        t += 10;
      }
  }
  return t;
}
