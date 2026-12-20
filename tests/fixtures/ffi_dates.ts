// Dates at the JS boundary (tests/dates-jsi.test.ts): the same object, its changes and new dates.
export type Event = { name: string; when: Date };

/** Changes the received date: JS sees the change in its object. */
export function moves(d: Date, ms: f64): void {
  d.setTime(d.getTime() + ms);
}
/** The same JS object passed twice is the same date. */
export function same(a: Date, b: Date): boolean {
  return a === b;
}
/** Returning a received date returns the same JS object. */
export function returns(d: Date): Date {
  return d;
}
export function fresh(ms: f64): Date {
  return new Date(ms);
}
/** A new date twice in the result is a single object; two new dates, two. */
export function freshOnes(ms: f64): Date[] {
  const d = new Date(ms);
  return [d, d, new Date(ms)];
}
/** Inside an Array the function does not change: the date does change (it is another object). */
export function firstAtStart(ds: Date[]): i32 {
  if (ds.length > 0) ds[0].setTime(0);
  return ds.length;
}
export function event(name: string, ms: f64): Event {
  return { name, when: new Date(ms) };
}
export function when(e: Event): f64 {
  e.when.setMonth(0);
  return e.when.getTime();
}
export function optional(d?: Date): f64 {
  return d === undefined ? -1 : d.getTime();
}
/** The change made before throwing stays, as in JS. */
export function throwsAfter(d: Date): void {
  d.setFullYear(2000);
  throw new RangeError('after');
}
/** The local time with the rule of the running Hermes version. */
export function local(d: Date): string {
  return `${d.getTimezoneOffset()} ${d.getHours()} ${d.toString()}`;
}
export function invalid(d: Date): f64 {
  d.setTime(NaN);
  return d.getTime();
}

// ---- Written-back parameters with dates inside: the same JS object in every place (by its id). ----
/** Adds a new Date and the one received in another parameter; changes one inside; puts another's Date in a field. */
export function agenda(es: Event[], d: Date): i32 {
  es.push({ name: 'updated', when: new Date(5) });
  es.push({ name: 'got', when: d });
  es[0].when.setTime(1);
  if (es.length > 3) es[1].when = es[0].when;
  return es.length;
}
/** Reorders dates, adds a new one twice and returns it: the same object in all three places. */
export function rotate(ds: Date[]): Date {
  if (ds.length === 0) throw new RangeError('no dates');
  const u: i32 = (ds.length - 1) | 0;
  const a = ds[0];
  ds[0] = ds[u];
  ds[u] = a;
  const n = new Date(9);
  ds.push(n);
  ds.push(n);
  return n;
}
export function enMap(m: Map<string, Date>, d: Date): void {
  m.set('d', d);
  m.set('n', new Date(3));
  m.get('a')?.setTime(2);
  m.delete('b');
}

// ---- async: a Date parameter read before the first await (JS reads it at the call, like the bridge). ----
async function zero(): Promise<f64> {
  return 0;
}
export async function insideOf(d: Date, ms: f64): Promise<Date> {
  const t = d.getTime();
  const h = d.getUTCHours();
  const z = await zero();
  return new Date(t + ms + f64(h) + z);
}
export async function optionalAsync(d?: Date): Promise<f64> {
  return d === undefined ? -1 : d.getTime();
}
