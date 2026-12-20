// On-device check of Intl and the locale-dependent methods: the cases of
// tests/fixtures/ffi_intl.ts with prefixed names (In…, in…), more locales (es-ES, pt-PT, en-US, ar-EG, ja-JP, de-CH…)
// and the measurements. Native code asks the runtime for each operation (XtrHost.intl): it must match Hermes.
// checks/js/intl.ts has the same text: it is the JS reference.

export function inNumbers(x: f64, currency: string, digits: i32): string {
  const nf = new Intl.NumberFormat('es-ES', { style: 'currency', currency: currency, maximumFractionDigits: digits });
  const pct = new Intl.NumberFormat('en-US', { style: 'percent', signDisplay: 'always' });
  const n = (Math.imul(digits, 1000) + 7) | 0;
  return [nf.format(x), pct.format(x), x.toLocaleString(), x.toLocaleString('de-DE'), x.toLocaleString(undefined, { useGrouping: false }), n.toLocaleString('hi-IN'), new Intl.NumberFormat().format(x)].join('|');
}

/** The same operations in the locale `loc` (a string that comes from JS). */
export function inInLanguage(x: f64, t: f64, loc: string): string {
  const d = new Date(t);
  const nf = new Intl.NumberFormat(loc, { style: 'currency', currency: 'EUR', currencyDisplay: 'name' });
  const cf = new Intl.NumberFormat(loc, { notation: 'compact', compactDisplay: 'long' });
  const uf = new Intl.NumberFormat(loc, { style: 'unit', unit: 'kilometer-per-hour', unitDisplay: 'short' });
  const df = new Intl.DateTimeFormat(loc, { timeZone: 'UTC', weekday: 'long', year: 'numeric', month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  const c = new Intl.Collator(loc);
  return [
    x.toLocaleString(loc), x.toLocaleString(loc, { minimumFractionDigits: 3 }), nf.format(x), cf.format(x), uf.format(x),
    d.toLocaleString(loc), d.toLocaleDateString(loc, { timeZone: 'UTC' }), d.toLocaleTimeString(loc, { timeZone: 'UTC', hour12: true }),
    df.format(d), `${'abc'.localeCompare('ABC', loc)} ${c.compare('ä', 'z')}`, 'İstanbul'.toLocaleLowerCase(loc), 'ijs'.toLocaleUpperCase(loc),
  ].join('|');
}

export function inDates(t: f64, zone: string): string {
  const d = new Date(t);
  const length = new Intl.DateTimeFormat('en-US', { timeZone: zone, dateStyle: 'full', timeStyle: 'long' });
  const shortFmt = new Intl.DateTimeFormat('es', { year: 'numeric', month: 'short', day: '2-digit', hour: '2-digit', hour12: false });
  return [
    d.toLocaleString(), d.toLocaleDateString('pt-PT'), d.toLocaleTimeString('en-GB', { timeZone: zone }),
    length.format(d), length.format(t), shortFmt.format(d), d.toLocaleString('ja-JP', { timeZone: 'UTC', era: 'long' }),
    d.toLocaleDateString(), d.toLocaleTimeString(), new Intl.DateTimeFormat().format(d),
  ].join('|');
}

export function inCompare(a: string, b: string): f64[] {
  const base = new Intl.Collator('de', { sensitivity: 'base' });
  const num = new Intl.Collator(undefined, { numeric: true });
  const may = new Intl.Collator('en', { caseFirst: 'upper' });
  return [a.localeCompare(b), a.localeCompare(b, 'sv'), a.localeCompare(b, 'en', { sensitivity: 'accent' }), base.compare(a, b), num.compare(a, b), may.compare(a, b), a.localeCompare(b, 'ja-JP'), a.localeCompare(b, 'ar-EG')];
}

export function inUppercase(s: string): string {
  return [s.toLocaleUpperCase(), s.toLocaleUpperCase('tr'), s.toLocaleLowerCase('lt'), s.toLocaleLowerCase(undefined), s.toLocaleLowerCase('az'), s.toLocaleUpperCase('el')].join('|');
}

function inSortWith(xs: string[], c: Intl.Collator): void {
  xs.sort((a, b) => c.compare(a, b));
}

function inCollator(loc: string): Intl.Collator {
  return new Intl.Collator(loc, { sensitivity: 'variant', ignorePunctuation: true });
}

export function inSort(xs: string[]): string[] {
  const c = new Intl.Collator('es');
  const ys = xs.slice();
  inSortWith(ys, c);
  const zs = xs.slice();
  zs.sort((a, b) => a.localeCompare(b, 'sv'));
  const ws = xs.slice();
  inSortWith(ws, inCollator('de-CH'));
  const vs = xs.slice();
  vs.sort((a, b) => a.localeCompare(b));
  return ys.concat(zs, ws, vs);
}

/** The sign of NaN, which Android's Intl writes ("-NaN"): Hermes's NaN carries it, the one from Math.sqrt(-1) does not. */
export function inSignNaN(x: f64): string {
  const n: f64 = NaN;
  const nf = new Intl.NumberFormat('en', { maximumFractionDigits: 1 });
  return [x.toLocaleString(), n.toLocaleString(), (-x).toLocaleString(), nf.format(x), nf.format(n), Math.sqrt(x).toLocaleString(), (x * 0).toLocaleString(), Math.abs(x).toLocaleString(), (x + 1).toLocaleString('ar-EG')].join('|');
}

export function inErrors(): string[] {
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
  try {
    out.push((1).toLocaleString('en', { style: 'currency' }));
  } catch (e) {
    if (e instanceof Error) out.push(`${e.name} ${e.message}`);
  }
  try {
    out.push(`${'a'.localeCompare('b', '123')}`);
  } catch (e) {
    if (e instanceof Error) out.push(`${e.name} ${e.message}`);
  }
  try {
    out.push(new Intl.NumberFormat('en', { style: 'currency', currency: 'EURO' }).format(1));
  } catch (e) {
    if (e instanceof Error) out.push(`${e.name} ${e.message}`);
  }
  try {
    out.push(new Date(0).toLocaleDateString('en', { dateStyle: 'full', year: 'numeric' }));
  } catch (e) {
    if (e instanceof Error) out.push(`${e.name} ${e.message}`);
  }
  try {
    out.push(new Intl.NumberFormat('en', { style: 'unit', unit: 'parsec' }).format(1));
  } catch (e) {
    if (e instanceof Error) out.push(`${e.name} ${e.message}`);
  }
  return out;
}

/** No catch: the error leaves the function and the bridge throws it in JS with its class and message. */
export function inThrows(digits: i32): string {
  return new Intl.NumberFormat('en', { minimumFractionDigits: digits }).format(1);
}

export function inThrowsLanguage(loc: string): string {
  return 'x'.localeCompare('y', loc).toString();
}

class InPrice {
  fmt: Intl.NumberFormat;
  date: Intl.DateTimeFormat;
  constructor(currency: string) {
    this.fmt = new Intl.NumberFormat('en-US', { style: 'currency', currency: currency });
    this.date = new Intl.DateTimeFormat('de-CH', { timeZone: 'Europe/Zurich', dateStyle: 'short' });
  }
  text(x: f64): string {
    return this.fmt.format(x);
  }
}

function inFormat(nf: Intl.NumberFormat, x: f64): string {
  return nf.format(x);
}

export function inPrices(xs: f64[]): string {
  const p = new InPrice('JPY');
  const q = p.fmt;
  const ar = new InPrice('EGP');
  return xs.map((x) => p.text(x)).join(' ') + ' ' + q.format(0.5) + ' ' + inFormat(ar.fmt, 1234.5) + ' ' + p.date.format(new Date(1.7e12));
}

export async function inAsync(x: f64, s: string): Promise<string> {
  const c = new Intl.Collator('fr');
  let r = x.toLocaleString('de-DE') + ' ' + c.compare(s, 'e') + ' ' + s.toLocaleUpperCase('tr') + ' ' + x.toLocaleString('ar-EG');
  try {
    r += new Intl.NumberFormat('en', { maximumSignificantDigits: 50 }).format(x);
  } catch (e) {
    if (e instanceof RangeError) r += ' ' + e.message;
  }
  return r;
}

/** No catch in an async function: the promise rejects with Intl's RangeError. */
export async function inAsyncThrows(d: i32): Promise<string> {
  return new Intl.NumberFormat('en', { maximumFractionDigits: d }).format(1);
}

async function inPart(x: f64): Promise<string> {
  return x.toLocaleString('fr-FR');
}

export async function inInParallel(x: f64): Promise<string> {
  const [a, b, c] = await Promise.all([inPart(x), inPart(x * 2), inPart(x * 3)]);
  return `${a}|${b}|${c}`;
}

async function inZero(): Promise<f64> {
  return 0;
}

export async function inDateAsync(d: Date, zone: string): Promise<string> {
  const s = new Intl.DateTimeFormat('en-US', { timeZone: zone, dateStyle: 'medium', timeStyle: 'long' }).format(d);
  const t = d.toLocaleString('es', { timeZone: zone });
  await inZero();
  return `${s}|${t}`;
}

/** Several locale operations from the worker thread, with awaits in between. */
export async function inSortAsync(xs: string[], loc: string): Promise<string[]> {
  const c = new Intl.Collator(loc);
  const ys = xs.slice();
  ys.sort((a, b) => c.compare(a, b));
  await inZero();
  const zs = xs.slice();
  zs.sort((a, b) => a.localeCompare(b, loc));
  return ys.concat(zs);
}

export function inNonNullLocale(k: i32): string {
  const m = new Map<i32, Date>();
  m.set(1, new Date(0));
  try {
    return m.get(k)!.toLocaleDateString('en', { timeZone: 'UTC' });
  } catch (e) {
    if (e instanceof TypeError) return `TypeError: ${e.message}`;
    return 'other';
  }
}

// ---- Measurements: n operations in a single boundary crossing ----
export function inMeasureFormat(n: i32): f64 {
  const nf = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 });
  let length = 0;
  for (let i = 0; i < n; i++) length += f64(nf.format(f64(i) + 0.25).length);
  return length;
}

export function inMeasureToLocale(n: i32): f64 {
  let length = 0;
  for (let i = 0; i < n; i++) length += f64((f64(i) + 0.25).toLocaleString('de-DE').length);
  return length;
}

export function inMeasureCompare(xs: string[]): string[] {
  const ys = xs.slice();
  ys.sort((a, b) => a.localeCompare(b));
  return ys;
}

export function inMeasureCollator(xs: string[]): string[] {
  const c = new Intl.Collator();
  const ys = xs.slice();
  ys.sort((a, b) => c.compare(a, b));
  return ys;
}

export async function inMeasureFormatAsync(n: i32): Promise<f64> {
  return inMeasureFormat(n);
}
import { f64 } from '../../../../packages/xtrjs/types/runtime.ts';
