// The argument limit of a spread in a call (tests/spread.test.ts). Hermes puts each argument on its register
// stack (128 × 1024) and throws RangeError if they do not fit; natively, the same error above what Hermes allows
// in the best case (with nothing else on the stack).
function f(...xs: f64[]): f64 {
  return xs.length;
}

function f3(a: f64, b: f64, c: f64, ...xs: f64[]): f64 {
  return a + b + c + xs.length;
}

function codeOf(m: string): f64 {
  if (m === 'Maximum call stack size exceeded') return 1;
  if (m === 'Maximum call stack size exceeded (native stack depth)') return 2;
  return 3;
}

/** 0 if the call with `n` spread elements works; 1 or 2 depending on the RangeError message; 3 another message, 4 another class. */
export function limit(shape: i32, n: i32): f64 {
  const a: f64[] = new Array<f64>(n).fill(1);
  const b: f64[] = [];
  try {
    if (shape === 0) f(...a);
    else if (shape === 1) f3(1, 2, 3, ...a);
    else if (shape === 2) f(1, ...a, 2);
    else if (shape === 3) Math.max(...a);
    else if (shape === 4) Math.min(1, ...a);
    else if (shape === 5) Math.hypot(...a);
    else if (shape === 6) b.push(...a);
    else if (shape === 7) b.unshift(...a);
    else if (shape === 8) Array.of(...a);
    return 0;
  } catch (e) {
    if (e instanceof RangeError) return codeOf(e.message);
    return 4;
  }
}
