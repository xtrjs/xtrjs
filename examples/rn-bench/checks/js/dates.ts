// On-device check of Date: the cases of tests/fixtures/dates.ts (getters, formats, local
// time, Date.UTC, setters, Date.parse, identity, Date.now), the crossings of tests/fixtures/crossings-dates.ts (strings,
// collections and class fields with dates) and the boundary of tests/fixtures/ffi_dates.ts (the same object, setTime
// written back, new dates, also from an async export), with prefixed names (Fe…, fe…). Local time comes from the
// process TZ, as in Hermes. checks/js/dates.ts has the same text: it is the JS reference.

// ---- tests/fixtures/dates.ts ----

function feTimes(): f64[] {
  return [
  0, -1, 1, 86399999, -86400000, 951782400000, 1583020800000, 1489302000000, 1489305600000, 1509858000000, 1509861600000,
  1509865200000, 1711846800000, 1711850400000, 1729990800000, 1729994400000, 1700000000000.5, -1e12, -2208988800000,
  -62198755200000, -62135596800000, 253402300799999, 253402300800000, 4102444800000, 32503680000000, 8.64e15, -8.64e15,
  8.64e15 - 1, -8.64e15 + 1, 2147483647000, 2147483648000, -2147483648000, 1e15, -1e15, 1234567890123,
  ];
}

function feFields(d: Date): string {
  return `${d.getFullYear()} ${d.getMonth()} ${d.getDate()} ${d.getDay()} ${d.getHours()} ${d.getMinutes()} ${d.getSeconds()} ${d.getMilliseconds()} tz=${d.getTimezoneOffset()} | ${d.getUTCFullYear()} ${d.getUTCMonth()} ${d.getUTCDate()} ${d.getUTCDay()} ${d.getUTCHours()} ${d.getUTCMinutes()} ${d.getUTCSeconds()} ${d.getUTCMilliseconds()}`;
}

function feTexts(d: Date): string {
  let iso = '';
  try {
    iso = d.toISOString();
  } catch (e) {
    if (e instanceof RangeError) iso = `RangeError: ${e.message}`;
  }
  return `${d.toString()} | ${d.toDateString()} | ${d.toTimeString()} | ${d.toUTCString()} | ${iso} | ${d}`;
}

export function feGetters(): string[] {
  const r: string[] = [];
  const ts: f64[] = feTimes();
  for (const t of ts) {
    const d = new Date(t);
    r.push(`${t}: ${d.getTime()} ${feFields(d)}`);
  }
  r.push(feFields(new Date(NaN)));
  return r;
}

export function feFormats(): string[] {
  const r: string[] = [];
  const ts: f64[] = feTimes();
  for (const t of ts) r.push(feTexts(new Date(t)));
  r.push(feTexts(new Date(NaN)));
  r.push(feTexts(new Date(Date.UTC(-1, 0))));
  r.push(feTexts(new Date(Date.UTC(10000, 0))));
  r.push(feTexts(new Date(Date.UTC(0, 0))));
  return r;
}

export function feLocales(): string[] {
  const r: string[] = [];
  r.push(String(new Date(2017, 2, 12, 2, 30).getTime()));
  r.push(String(new Date(2017, 10, 5, 1, 30).getTime()));
  r.push(String(new Date(2024, 2, 31, 1, 30).getTime()));
  r.push(String(new Date(2024, 9, 27, 1, 30).getTime()));
  r.push(String(new Date(2024, 9, 6, 2, 30).getTime()));
  r.push(String(new Date(2024, 3, 7, 2, 30).getTime()));
  r.push(String(new Date(2020, 0).getTime()));
  r.push(String(new Date(99, 11, 31).getTime()));
  r.push(String(new Date(0, 0).getTime()));
  r.push(String(new Date(-1, 0).getTime()));
  r.push(String(new Date(100, 0).getTime()));
  r.push(String(new Date(2020, 13, 35, 25, 61, 61, 1001).getTime()));
  r.push(String(new Date(2020, -1, 0, -1).getTime()));
  r.push(String(new Date(2020, NaN).getTime()));
  r.push(String(new Date(2020, 0, 1, 0, 0, 0, 0.9).getTime()));
  r.push(String(new Date(1.9, 0.5).getTime()));
  r.push(String(new Date(275760, 8, 13).getTime()));
  r.push(String(new Date(1900, 5, 1).getTime()));
  r.push(String(new Date(1850, 5, 1).getTime()));
  r.push(String(new Date(2100, 6, 1).getTime()));
  r.push(String(new Date(-5000, 6, 1).getTime()));
  r.push(String(new Date(Infinity, 0).getTime()));
  const n: i32 = 7;
  r.push(String(new Date(2021, n, n).getTime()));
  return r;
}

export function feUtc(): string[] {
  const r: string[] = [];
  r.push(`H: ${Date.UTC(50)} ${Date.UTC(99)} ${Date.UTC(100)} ${Date.UTC(2020)}`);
  r.push(`${Date.UTC(50, 0)} ${Date.UTC(99, 11, 31, 23, 59, 59, 999)} ${Date.UTC(2020, 1, 29)}`);
  r.push(`${Date.UTC(2020, 12)} ${Date.UTC(2020, -13)} ${Date.UTC(NaN, 0)} ${Date.UTC(275760, 8, 13, 0, 0, 0, 1)} ${Date.UTC(-271821, 3, 20)}`);
  r.push(`${Date.UTC(1e20, 0)} ${Date.UTC(2020, 0, 1, 0, 0, 0, -0.5)} ${Date.UTC(-0.5, 0)}`);
  return r;
}

export function feSetters(): string[] {
  const r: string[] = [];
  const base: f64[] = [1583020800000, 1489302000000, 1509858000000, 1711846800000, -1e12, NaN];
  for (const t of base) {
    const d = new Date(t);
    const s: f64[] = [];
    s.push(d.setMilliseconds(999));
    s.push(d.setSeconds(70));
    s.push(d.setSeconds(5, 5));
    s.push(d.setMinutes(30));
    s.push(d.setMinutes(30, 1));
    s.push(d.setMinutes(30, 1, 2));
    s.push(d.setHours(2));
    s.push(d.setHours(2, 30));
    s.push(d.setHours(1, 30, 0, 0));
    s.push(d.setDate(31));
    s.push(d.setMonth(1));
    s.push(d.setMonth(2, 12));
    s.push(d.setFullYear(2017));
    s.push(d.setFullYear(2017, 10, 5));
    s.push(d.setFullYear(2017, 10));
    s.push(d.setHours(25));
    const u = new Date(t);
    s.push(u.setUTCMilliseconds(-1));
    s.push(u.setUTCSeconds(61, 1));
    s.push(u.setUTCMinutes(-1, 2, 3));
    s.push(u.setUTCHours(48, 1, 2, 3));
    s.push(u.setUTCDate(0));
    s.push(u.setUTCMonth(12, 31));
    s.push(u.setUTCFullYear(2000, 1, 29));
    s.push(u.setUTCFullYear(2001));
    s.push(u.setTime(1e15 + 0.7));
    s.push(u.setTime(9e15));
    s.push(u.setUTCFullYear(2001));
    s.push(u.setFullYear(1999));
    s.push(u.setMonth(NaN));
    s.push(u.setFullYear(2000, 0));
    r.push(s.join(' '));
  }
  return r;
}

export function feText(): string[] {
  const r: string[] = [];
  const ss: string[] = [
    '2020-01-01', '2020-01-01T00:00', '2020-01-01T00:00Z', '2020-01-01T10:20:30.456Z', '2020-01-01T10:20:30.4567891Z',
    '2020-01-01T10:20:30.4+05:30', '2020-01-01T10:20:30-0800', '2020-01-01 10:20', '2020', '2020-06', '+002020-01-01',
    '-000001-01-01T00:00:00Z', 'H: -1-01-01', 'H: 2020-13-01', 'H: 2020-02-30', 'H: 2020-1-1', 'H: 2020-01-01T25:00Z', 'H: 2020-01-01T10:20:30.Z',
    '2020-01-01T10', '2020-01-01T10:20:30+05', 'H: 2020-01-01T10:20:30+5:30', 'H: 2020-01-01T10:20:30z', 'H: 2020/01/01', 'H: 01/02/2020',
    'Tue Mar 10 2020 10:00:00 GMT+0100 (CET)', 'Tue Mar 10 2020 10:00:00 GMT+0100', 'Tue Mar 10 2020 10:00:00 GMT', 'Tue Mar 10 2020 10:00:00',
    'Tue Mar 10 2020', 'Tue, 10 Mar 2020 10:00:00 GMT', 'Tue, 10 Mar 2020 10:00:00 PST', 'Tue, 10 Mar 2020 10:00:00 EDT', 'H: Tue, 10 Mar 2020 10:00:00 XYZ',
    'H: Tue, 10 Mar 2020 10:00:00 CDT+0700', 'H: Mon Mar 10 2020', 'H: Tue March 10 2020', 'Tue 10-Mar-2020', 'H: Tue garbage Mar 10 2020 10:00:00 GMT',
    'H: Tue Mar 10 2020 10:00:00 GMT-0700 (Pacific Daylight Time)', 'H: Tue Mar 10 2020 10:00:00 GMT-0700 (', 'H: Tue Mar 10 2020 10:00', 'H: Tue Mar 10 20 10:00:00',
    'H: Sat Jan 01 -100 00:00:00 GMT', '', ' ', 'garbage', 'Thu Jan 01 1970 00:00:00 GMT+0000', new Date(1234567890123).toString(), new Date(-1e14).toUTCString(),
    new Date(8.64e15).toISOString(), '2020-01-01T10:20:30.456+0000', 'H: 99999999999-01-01', 'H: 2020-01-01T00:00:00.000+24:00',
  ];
  for (const x of ss) {
    const s = x.startsWith('H: ') ? x.slice(3) : x;
    r.push(`${x} => ${Date.parse(s)} ${new Date(s).getTime()}`);
  }
  return r;
}

export function feIdentity(): string[] {
  const a = new Date(1000);
  const b = a;
  const c = new Date(a);
  const d = new Date(1000);
  b.setTime(2000);
  const r: string[] = [];
  r.push(`${a.getTime()} ${c.getTime()} ${a === b} ${a === c} ${c === d} ${a !== c} ${c < a} ${c <= d} ${a > c} ${a >= c}`);
  const n = new Date(NaN);
  r.push(`${n < a} ${n > a} ${n <= n} ${n === n} ${Number(a)} ${a.valueOf()} ${a.getTime() - c.getTime()}`);
  const xs: Date[] = [a, c, a];
  xs[2].setTime(5);
  r.push(`${a.getTime()} ${xs[0].getTime()} ${xs[0] === xs[2]}`);
  return r;
}

export function feNow(): string[] {
  const t0 = Date.now();
  const d = new Date();
  const t1 = Date.now();
  const s = Date();
  return [`${t0 <= d.getTime() && d.getTime() <= t1} ${Number.isInteger(t0)} ${d.getTime() === Math.trunc(d.getTime())} ${s.length > 20} ${t0 > 1.7e12}`];
}

// ---- tests/fixtures/crossings-dates.ts ----

type FeEvent = { name: string; when: Date; label?: string };

/** Date.parse of strings built with text operations (slice, padStart, templates, concatenation, split). */
export function feParseFromStrings(year: i32, month: i32, day: i32): string {
  const r: string[] = [];
  const base = `${year}`.padStart(4, '0') + '-' + String(month).padStart(2, '0') + '-' + String(day).padStart(2, '0');
  r.push(String(Date.parse(base)));
  r.push(String(Date.parse(base + 'T10:20:30Z')));
  r.push(String(Date.parse(`${base}T10:20:30.123+02:00`)));
  r.push(String(Date.parse(('  ' + base + 'T00:00:00.000Z  ').trim())));
  const parts = (base + 'T05:06:07Z|garbage').split('|');
  r.push(String(Date.parse(parts[0] ?? '')));
  r.push(String(Date.parse(parts[1] ?? '')));
  r.push(String(Date.parse(base.slice(0, 7))));
  r.push(String(Date.parse(base.slice(0, 4))));
  return r.join(',');
}

/** toISOString as a key and value of Map<string, …> and in text fields of records. */
export function feIsoInMaps(ts: f64[]): string {
  const m = new Map<string, i32>();
  const n = new Map<string, string>();
  for (const t of ts) {
    const iso = new Date(t).toISOString();
    m.set(iso.slice(0, 10), ((m.get(iso.slice(0, 10)) ?? 0) + 1) | 0);
    n.set(iso, new Date(t).toUTCString());
  }
  const r: string[] = [];
  for (const [k, v] of m) r.push(`${k}=${v}`);
  for (const [k, v] of n) r.push(`${k}->${v}`);
  return r.join(';');
}

/** Date as a Map value, in arrays and in records next to text fields (also optional ones). */
export function feDatesInCollections(ts: f64[]): string {
  const byName = new Map<string, Date>();
  const list: Date[] = [];
  const events: FeEvent[] = [];
  let i: i32 = 0;
  for (const t of ts) {
    const d = new Date(t);
    list.push(d);
    byName.set(`e${(i % 3) | 0}`, d);
    events.push(((i % 2) | 0) === 0 ? { name: `n${i}`, when: d, label: 'pair' } : { name: `n${i}`, when: d, label: undefined });
    i = (i + 1) | 0;
  }
  // The same object: changing it on one side is seen on the others (as in JavaScript).
  if (list.length > 0) list[0].setUTCFullYear(2001);
  list.sort((a, b) => a.getTime() - b.getTime());
  const r: string[] = [];
  for (const d of list) r.push(d.toISOString());
  for (const [k, d] of byName) r.push(`${k}:${d.getUTCFullYear()}-${d.getUTCMonth()}`);
  for (const e of events) r.push(`${e.name}/${e.label ?? '-'}/${e.when.toISOString()}`);
  const newest = events.reduce((acc: string, e) => (e.when.toISOString() > acc ? e.when.toISOString() : acc), '');
  r.push(newest);
  return r.join('|');
}

/** A diary: a Date field, an optional Date, collections of Date and of text, counters in a Map<string, i32>. */
class FeAgenda {
  created: Date;
  latest: Date | undefined = undefined;
  name: string = 'agenda';
  days: Date[] = [];
  byMonth: Map<string, Date> = new Map();
  count: Map<string, i32> = new Map();
  seen: Set<string> = new Set();
  constructor(t: f64) {
    this.created = new Date(t);
  }
  annotate(d: Date): void {
    this.days.push(d);
    const month = d.toISOString().slice(0, 7);
    this.byMonth.set(month, d);
    this.count.set(month, ((this.count.get(month) ?? 0) + 1) | 0);
    this.seen.add(d.toUTCString());
    if (this.latest === undefined || d.getTime() > this.latest.getTime()) this.latest = d;
  }
  get summary(): string {
    return `${this.name}:${this.created.toISOString()}:${this.latest?.toISOString() ?? '-'}`;
  }
}

class FeSpecial extends FeAgenda {
  mark: Date = new Date(0);
  constructor(t: f64) {
    super(t);
    this.name = 'special';
  }
}

/** Date as a class field: the same object as the local (changing it on one side is seen on the other, as in JS). */
export function feDatesInClasses(ts: f64[]): string {
  const a = new FeAgenda(1700000000000);
  const e = new FeSpecial(-1);
  const r: string[] = [a.summary, e.summary];
  for (const t of ts) {
    const d = new Date(t);
    a.annotate(d);
    e.annotate(new Date(t));
  }
  // Alias: the field and the local are the same Date.
  const c = a.created;
  c.setUTCFullYear(1999);
  r.push(a.created.toISOString());
  a.created = e.mark;
  e.mark.setTime(86400000);
  r.push(a.created.toISOString());
  r.push(String(a.created === e.mark));
  // Changing a Date stored in the field's array is seen in the Map and in `latest`.
  if (a.days.length > 0) a.days[0].setUTCMonth(0);
  for (const d of a.days) r.push(d.toISOString());
  for (const [k, d] of a.byMonth) r.push(`${k}=${d.toISOString()}#${a.count.get(k) ?? 0}`);
  r.push(String(a.seen.size));
  r.push(a.summary, e.summary);
  return r.join('|');
}

// ---- tests/fixtures/ffi_dates.ts ----
type FeOccurrence = { name: string; when: Date };

/** Changes the date it receives: JS sees the change in its object. */
export function feMove(d: Date, ms: f64): void {
  d.setTime(d.getTime() + ms);
}
/** The same JS object passed twice is the same date. */
export function feSame(a: Date, b: Date): boolean {
  return a === b;
}
/** Returning a received date returns the same JS object. */
export function feReturns(d: Date): Date {
  return d;
}
export function feNew(ms: f64): Date {
  return new Date(ms);
}
/** A new date twice in the result is a single object; two new dates, two. */
export function feNewMany(ms: f64): Date[] {
  const d = new Date(ms);
  return [d, d, new Date(ms)];
}
/** Inside an Array the function does not change: the date does change (it is another object). */
export function feFirstAtStart(ds: Date[]): i32 {
  if (ds.length > 0) ds[0].setTime(0);
  return ds.length;
}
export function feEvent(name: string, ms: f64): FeOccurrence {
  return { name, when: new Date(ms) };
}
export function feWhen(e: FeOccurrence): f64 {
  e.when.setMonth(0);
  return e.when.getTime();
}
export function feOptional(d?: Date): f64 {
  return d === undefined ? -1 : d.getTime();
}
/** The change made before throwing stays, as in JS. */
export function feThrowsAfter(d: Date): void {
  d.setFullYear(2000);
  throw new RangeError('after');
}
/** Local time with the rule of the Hermes version that runs. */
export function feLocal(d: Date): string {
  return `${d.getTimezoneOffset()} ${d.getHours()} ${d.toString()}`;
}
export function feInvalid(d: Date): f64 {
  d.setTime(NaN);
  return d.getTime();
}

// ---- Only on the device: instants and local times the app picks (transitions of the process time zone),
// texts and errors that cross JSI, Date.now, dates from async exports and from worker threads ----

/** The local and UTC fields and the texts of each instant. */
export function feInLocal(ts: f64[]): string[] {
  const r: string[] = [];
  for (const t of ts) {
    const d = new Date(t);
    r.push(`${feFields(d)} | ${feTexts(d)}`);
  }
  return r;
}

/** Dates from local times (y, m, d, h, min in steps of five): the instant and its text, and the local setters. */
export function feFromLocal(ps: f64[]): string[] {
  const r: string[] = [];
  for (let i: i32 = 0; ((i + 4) | 0) < ps.length; i = (i + 5) | 0) {
    const d = new Date(ps[i], ps[(i + 1) | 0], ps[(i + 2) | 0], ps[(i + 3) | 0], ps[(i + 4) | 0]);
    const e = new Date(0);
    const a = e.setFullYear(ps[i], ps[(i + 1) | 0], ps[(i + 2) | 0]);
    const b = e.setHours(ps[(i + 3) | 0], ps[(i + 4) | 0]);
    r.push(`${d.getTime()} ${d.getHours()}:${d.getMinutes()} ${d.getTimezoneOffset()} ${a} ${b} ${d}`);
  }
  return r;
}

/** Date.parse of texts the app builds (this zone's toString output, among others). */
export function feParse(ss: string[]): f64[] {
  const r: f64[] = [];
  for (const s of ss) r.push(Date.parse(s));
  return r;
}

/** toISOString uncaught: the RangeError of an invalid date crosses into JS. */
export function feIso(d: Date): string {
  return d.toISOString();
}
export function feIsoOf(ms: f64): string {
  return new Date(ms).toISOString();
}
export function feTextOf(ms: f64): string {
  const d = new Date(ms);
  return `${d.toString()}|${d.toDateString()}|${d.toTimeString()}|${d.toUTCString()}|${d.getTime()}|${d.getDay()}`;
}

export function feNowMs(): f64 {
  return Date.now();
}
export function feNewNow(): Date {
  return new Date();
}

/** A Map<string, Date> that comes out of a class field: the same dates are the same object. */
export function feAgendaMap(ts: f64[]): Map<string, Date> {
  const a = new FeAgenda(0);
  for (const t of ts) a.annotate(new Date(t));
  const m = new Map<string, Date>(a.byMonth);
  if (a.latest !== undefined) m.set('latest', a.latest);
  m.set('created', a.created);
  return m;
}

/** Dates inside a received Map: read and changed (setTime written back into the JS objects). */
export function feMoveInMap(m: Map<string, Date>, ms: f64): string {
  const r: string[] = [];
  for (const [k, d] of m) {
    r.push(`${k}=${d.getTime()}`);
    d.setTime(d.getTime() + ms);
  }
  return r.join(',');
}

export async function feNewAsync(ms: f64): Promise<Date> {
  return new Date(ms);
}
export async function feSeveralAsync(ms: f64): Promise<Date[]> {
  const d = new Date(ms);
  return [d, d, new Date(ms + 1)];
}
export async function feOccurrencesAsync(n: i32): Promise<FeOccurrence[]> {
  const r: FeOccurrence[] = [];
  const d = new Date(Date.UTC(2024, 2, 31, 1, 30));
  for (let i: i32 = 0; i < n; i++) r.push({ name: `s${i}`, when: ((i % 2) | 0) === 0 ? d : new Date(f64(i) * 3600000) });
  return r;
}
/** Local time computed on a worker thread (localtime_r there). */
export async function feInLocalAsync(ts: f64[]): Promise<string[]> {
  return feInLocal(ts);
}
export async function feMapAsync(ts: f64[]): Promise<Map<string, Date>> {
  return feAgendaMap(ts);
}
export async function feOptionalAsync(ms: f64): Promise<Date | undefined> {
  return ms < 0 ? undefined : new Date(ms);
}

/** Cost: getHours (local time, localtime_r) versus getUTCHours, `n` dates. */
export function feHoursTimes(n: i32, utc: boolean): f64 {
  let s = 0;
  for (let i: i32 = 0; i < n; i++) {
    const d = new Date(1e12 + f64(i) * 25200000);
    s += utc ? d.getUTCHours() : d.getHours();
  }
  return s;
}
import { f64 } from '../../../../packages/xtrjs/types/runtime.ts';
