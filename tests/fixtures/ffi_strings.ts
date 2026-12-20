// Strings over the C ABI (tests/strings-ffi.test.ts): XTR_STRING16 parameters and results, the exact message of an
// error (message16) and the operations native code asks the host for (XtrHost.string_op).

export function echo(s: string): string {
  return s;
}

export function join(a: string, b: string, n: i32): string {
  return `${a}|${b}|${n}`;
}

export function length(s: string): i32 {
  return s.length;
}

export function upper(s: string): string {
  return s.toUpperCase();
}

export function nfd(s: string): string {
  return s.normalize('NFD');
}

export function fails(s: string): string {
  if (s.length > 0) throw new RangeError('bad: ' + s);
  return s;
}

class Failure extends TypeError {
  n: f64;
  constructor(s: string, n: f64) {
    super('failure: ' + s);
    this.n = n;
  }
}

export function failsCustom(s: string): string {
  if (s.length > 0) throw new Failure(s, -0.5);
  return s;
}

export function captureHost(s: string): string {
  try {
    console.log(s);
  } catch (e) {
    if (e instanceof Error) return e.name + '/' + e.message;
  }
  return 'no error';
}
