// Intl and the locale-dependent methods: native code asks the runtime for each operation (XtrHost.intl),
// so its result must be that of the JavaScript version of this file in the same Hermes (tests/intl-jsi.test.ts).

export function numbers(x: f64, currency: string, digits: i32): string {
  const nf = new Intl.NumberFormat('es-ES', { style: 'currency', currency: currency, maximumFractionDigits: digits });
  const pct = new Intl.NumberFormat('en-US', { style: 'percent', signDisplay: 'always' });
  const n = (Math.imul(digits, 1000) + 7) | 0;
  return [nf.format(x), pct.format(x), x.toLocaleString(), x.toLocaleString('de-DE'), x.toLocaleString(undefined, { useGrouping: false }), n.toLocaleString('hi-IN'), new Intl.NumberFormat().format(x)].join('|');
}

export function dates(t: f64, zone: string): string {
  const d = new Date(t);
  const length = new Intl.DateTimeFormat('en-US', { timeZone: zone, dateStyle: 'full', timeStyle: 'long' });
  const shortFmt = new Intl.DateTimeFormat('es', { year: 'numeric', month: 'short', day: '2-digit', hour: '2-digit', hour12: false });
  return [
    d.toLocaleString(), d.toLocaleDateString('pt-PT'), d.toLocaleTimeString('en-GB', { timeZone: zone }),
    length.format(d), length.format(t), shortFmt.format(d), d.toLocaleString('ja-JP', { timeZone: 'UTC', era: 'long' }),
  ].join('|');
}

export function compareCases(a: string, b: string): f64[] {
  const base = new Intl.Collator('de', { sensitivity: 'base' });
  const num = new Intl.Collator(undefined, { numeric: true });
  return [a.localeCompare(b), a.localeCompare(b, 'sv'), a.localeCompare(b, 'en', { sensitivity: 'accent' }), base.compare(a, b), num.compare(a, b)];
}

export function uppercase(s: string): string {
  return [s.toLocaleUpperCase(), s.toLocaleUpperCase('tr'), s.toLocaleLowerCase('lt'), s.toLocaleLowerCase(undefined)].join('|');
}

function sortWith(xs: string[], c: Intl.Collator): void {
  xs.sort((a, b) => c.compare(a, b));
}

export function sortItems(xs: string[]): string[] {
  const c = new Intl.Collator('es');
  const ys = xs.slice();
  sortWith(ys, c);
  const zs = xs.slice();
  zs.sort((a, b) => a.localeCompare(b, 'sv'));
  return ys.concat(zs);
}

export function errors(): string[] {
  const out: string[] = [];
  try {
    out.push(new Intl.NumberFormat('en', { maximumFractionDigits: 200 }).format(1));
  } catch (e) {
    if (e instanceof RangeError) out.push(`RangeError ${e.message}`);
  }
  try {
    out.push(new Intl.DateTimeFormat('en', { timeZone: 'Mars/Olympus' }).format(0));
  } catch (e) {
    if (e instanceof Error) out.push(`${e.name} ${e.message}`);
  }
  try {
    out.push(new Intl.DateTimeFormat('en').format(new Date(NaN)));
  } catch (e) {
    if (e instanceof Error) out.push(`${e.name} ${e.message}`);
  }
  try {
    out.push((1).toLocaleString('xx_YY!'));
  } catch (e) {
    if (e instanceof Error) out.push(`${e.name} ${e.message}`);
  }
  return out;
}

/** No catch: the error leaves the function and the bridge throws it in JS with its class and message. */
export function throws(digits: i32): string {
  return new Intl.NumberFormat('en', { minimumFractionDigits: digits }).format(1);
}

class Price {
  fmt: Intl.NumberFormat;
  constructor(currency: string) {
    this.fmt = new Intl.NumberFormat('en-US', { style: 'currency', currency: currency });
  }
  text(x: f64): string {
    return this.fmt.format(x);
  }
}

export function prices(xs: f64[]): string {
  const p = new Price('JPY');
  const q = p.fmt;
  return xs.map((x) => p.text(x)).join(' ') + ' ' + q.format(0.5);
}

export async function asyncFn(x: f64, s: string): Promise<string> {
  const c = new Intl.Collator('fr');
  let r = x.toLocaleString('de-DE') + ' ' + c.compare(s, 'e') + ' ' + s.toLocaleUpperCase('tr');
  try {
    r += new Intl.NumberFormat('en', { maximumSignificantDigits: 50 }).format(x);
  } catch (e) {
    if (e instanceof RangeError) r += ' ' + e.message;
  }
  return r;
}

async function part(x: f64): Promise<string> {
  return x.toLocaleString('fr-FR');
}

export async function inParallel(x: f64): Promise<string> {
  const [a, b, c] = await Promise.all([part(x), part(x * 2), part(x * 3)]);
  return `${a}|${b}|${c}`;
}

// A Date parameter of an async: formatting it with Intl before the first await reads it (copies its time across), like getTime().
async function zero(): Promise<f64> {
  return 0;
}

export async function dateAsync(d: Date, zone: string): Promise<string> {
  const s = new Intl.DateTimeFormat('en-US', { timeZone: zone, dateStyle: 'medium', timeStyle: 'long' }).format(d);
  const t = d.toLocaleString('es', { timeZone: zone });
  await zero();
  return `${s}|${t}`;
}

/** `x!` on undefined used as an object, with a locale method: the Hermes TypeError. */
export function nonNullLocale(k: i32): string {
  const m = new Map<i32, Date>();
  m.set(1, new Date(0));
  try {
    return m.get(k)!.toLocaleDateString('en', { timeZone: 'UTC' });
  } catch (e) {
    if (e instanceof TypeError) return `TypeError: ${e.message}`;
    return 'other';
  }
}

// Measurements (tests/intl-jsi.test.ts): n operations in a single boundary crossing.
export function measureFormat(n: i32): f64 {
  const nf = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 });
  let length = 0;
  for (let i = 0; i < n; i++) length += f64(nf.format(f64(i) + 0.25).length);
  return length;
}

export function measureCompare(xs: string[]): string[] {
  const ys = xs.slice();
  ys.sort((a, b) => a.localeCompare(b));
  return ys;
}

export function measureCollator(xs: string[]): string[] {
  const c = new Intl.Collator();
  const ys = xs.slice();
  ys.sort((a, b) => c.compare(a, b));
  return ys;
}

export async function measureFormatAsync(n: i32): Promise<f64> {
  return measureFormat(n);
}

// The sign of a NaN: Hermes on Android writes it when formatting ("-NaN" if set) and its NaN constant carries it
// (0xfff8…), while a NaN that comes in through JSI (jsi::Value(double)) loses its sign. The bridge preserves it.
export function nanLocale(x: f64): string[] {
  const n: f64 = NaN;
  return [x.toLocaleString(), n.toLocaleString(), (-x).toLocaleString(), new Intl.NumberFormat('en').format(x), new Intl.NumberFormat('en').format(NaN)];
}
export function nanSame(x: f64): f64 {
  return x;
}
export function nanInArray(x: f64): Float64Array {
  const a = new Float64Array(3);
  a[0] = NaN;
  a[1] = x;
  a[2] = -x;
  return a;
}
/** The sign of NaN in Math methods and operators: the same as in Hermes (some propagate it, others give +NaN). */
export function nanOps(x: f64): string[] {
  const vs: f64[] = [Math.max(x, 1), Math.min(x, 1), Math.round(x), Math.sign(x), Math.abs(x), Math.floor(x), Math.ceil(x), Math.trunc(x), Math.fround(x), Math.sqrt(x), Math.exp(x), Math.pow(x, 2), Math.atan2(x, 1), Math.hypot(x, 1), x + 1, -x, x % 2, Math.cbrt(x), Math.log(x), Math.sin(x), x * 0, 0 / x, x ** 1];
  return vs.map((v) => v.toLocaleString());
}
