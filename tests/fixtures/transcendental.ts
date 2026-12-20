// Math's transcendental functions and `**` (tests/transcendental.test.ts). Natively they call the same libm symbol of
// the platform as Hermes; on the host they are compared bit for bit with that libm (a C program) and, with a tolerance in
// ULP, with Node (V8 ships its own libm).
//
// `deviceCheck` is for running on a device (iOS and Android): the same function in Hermes and natively must
// fill `out` with the same bits. Measured on the iOS simulator and the Android emulator: see docs/language.md.

export function m1(k: i32, x: f64): f64 {
  switch (k) {
    case 0:
      return Math.sin(x);
    case 1:
      return Math.cos(x);
    case 2:
      return Math.tan(x);
    case 3:
      return Math.asin(x);
    case 4:
      return Math.acos(x);
    case 5:
      return Math.atan(x);
    case 6:
      return Math.sinh(x);
    case 7:
      return Math.cosh(x);
    case 8:
      return Math.tanh(x);
    case 9:
      return Math.asinh(x);
    case 10:
      return Math.acosh(x);
    case 11:
      return Math.atanh(x);
    case 12:
      return Math.exp(x);
    case 13:
      return Math.expm1(x);
    case 14:
      return Math.log(x);
    case 15:
      return Math.log1p(x);
    case 16:
      return Math.log2(x);
    case 17:
      return Math.log10(x);
    default:
      return Math.cbrt(x);
  }
}

export function atan2(y: f64, x: f64): f64 {
  return Math.atan2(y, x);
}

export function pow(x: f64, y: f64): f64 {
  return Math.pow(x, y);
}

export function starStar(x: f64, y: f64): f64 {
  return x ** y;
}

export function starStarEq(x: f64, y: f64): f64 {
  let r: f64 = x;
  r **= y;
  return r;
}

// Literal arguments: neither rustc nor LLVM may compute them at compile time (with the compiling machine's libm) nor
// replace them with something else (pow(x, 2) → x * x, pow(x, 0.5) → sqrt, sin + cos → sincos).
export function literals(out: Float64Array): void {
  out[0] = Math.sin(1);
  out[1] = Math.cos(1);
  out[2] = Math.pow(3, 2);
  out[3] = Math.pow(2, 0.5);
  out[4] = Math.exp(1);
  out[5] = Math.log(10);
  out[6] = Math.atan2(1, 2);
  out[7] = 10 ** -2;
  out[8] = Math.cbrt(27);
  out[9] = Math.tan(0.5) + Math.sinh(0.5);
}

// For the device: each function over a fixed grid of inputs (no Math.random). The inputs cover
// each domain, its edges and large values, where libms tend to differ.
export function deviceCheckSize(): i32 {
  return 1408; // 19 one-argument functions and 3 two-argument ones, 64 inputs each
}

function entry(i: i32): f64 {
  switch (i) {
    case 0:
      return 0;
    case 1:
      return -0;
    case 2:
      return NaN;
    case 3:
      return Infinity;
    case 4:
      return -Infinity;
    case 5:
      return 1;
    case 6:
      return -1;
    case 7:
      return 0.5;
    case 8:
      return 1e-300;
    case 9:
      return 1e300;
    case 10:
      return 710;
    case 11:
      return -745.5;
    default: {
      // The rest: a spiral of magnitudes between 1e-8 and 1e8 with alternating sign and irregular mantissas.
      const j: f64 = f64((i - 12) | 0);
      const m: f64 = 1 + ((j * 0.6180339887498949) % 1);
      const e: f64 = Math.floor(j / 3) - 8;
      const s: f64 = ((i & 1) === 0) ? 1 : -1;
      return s * m * (10 ** e);
    }
  }
}

export function deviceCheck(out: Float64Array): void {
  let n: i32 = 0;
  for (let k: i32 = 0; k < 19; k++) {
    for (let i: i32 = 0; i < 64; i++) {
      out[n] = m1(k, entry(i));
      n++;
    }
  }
  for (let i: i32 = 0; i < 64; i++) {
    const a: f64 = entry(i);
    const b: f64 = entry((63 - i) | 0);
    out[n] = Math.atan2(a, b);
    out[(n + 64) | 0] = Math.pow(a, b);
    out[(n + 128) | 0] = Math.pow(Math.abs(a), 1 / (1 + Math.abs(b)));
    n++;
  }
}
