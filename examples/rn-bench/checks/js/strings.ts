// On-device check: strings (lossless UTF-16, number ↔ text, upper case and normalize).
// checks/js/strings.ts has the same text (checked by tests/rn-bench.test.ts): it is the JS reference.
export function echo(s: string): string {
  return s;
}

export function codes(s: string): f64[] {
  const out: f64[] = [];
  for (let i: i32 = 0; i < s.length; i++) out.push(s.charCodeAt(i));
  return out;
}

export function fromCodes(cs: f64[]): string {
  let s: string = '';
  for (const c of cs) s += String.fromCharCode(c);
  return s;
}

export function wraps(s: string): string {
  return `[${s}](${String(s.length)})` + s.slice(1) + (s.at(-1) ?? '~');
}

export function fails(s: string): f64 {
  throw new RangeError('bad: ' + s);
}

export function fixedOnes(xs: f64[], d: i32): string[] {
  return xs.map((x) => x.toFixed(d));
}

export function exponentials(xs: f64[], d: i32): string[] {
  return xs.map((x) => x.toExponential(d));
}

export function exponentialsNoDigits(xs: f64[]): string[] {
  return xs.map((x) => x.toExponential());
}

export function precisions(xs: f64[], p: i32): string[] {
  return xs.map((x) => x.toPrecision(p));
}

export function texts(xs: f64[]): string[] {
  return xs.map((x) => String(x));
}

export function integers(ss: string[], radix: i32): f64[] {
  return ss.map((s) => parseInt(s, radix));
}

export function floats(ss: string[]): f64[] {
  return ss.map((s) => parseFloat(s));
}

export function numbers(ss: string[]): f64[] {
  return ss.map((s) => Number(s));
}

export function upper(ss: string[]): string[] {
  return ss.map((s) => s.toUpperCase());
}

export function minus(ss: string[]): string[] {
  return ss.map((s) => s.toLowerCase());
}

export function normalize(ss: string[], shape: string): string[] {
  return ss.map((s) => s.normalize(shape));
}

// Cost: n calls to toUpperCase on the same string.
export function upperTimes(s: string, n: i32): i32 {
  let k: i32 = 0;
  for (let i: i32 = 0; i < n; i++) k = (k + s.toUpperCase().length) | 0;
  return k;
}

export function normalizeTimes(s: string, n: i32): i32 {
  let k: i32 = 0;
  for (let i: i32 = 0; i < n; i++) k = (k + s.normalize('NFD').length) | 0;
  return k;
}
