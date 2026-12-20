// Crossings of Date with strings and collections: only UTC methods and Date.parse, compared with
// Hermes (and with Node where it agrees) in tests/crossings-dates.test.ts.

type Event = { name: string; when: Date; label?: string };

/** Date.parse of strings built with text operations (slice, padStart, templates, concatenation, split). */
export function parseStrings(year: i32, month: i32, day: i32): string {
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

/** toISOString as key and value of Map<string, …> and in text fields of records. */
export function isoInMaps(ts: f64[]): string {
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

/** Date as a Map value, in arrays and in records next to text fields (also optional). */
export function datesInCollections(ts: f64[]): string {
  const byName = new Map<string, Date>();
  const list: Date[] = [];
  const events: Event[] = [];
  let i: i32 = 0;
  for (const t of ts) {
    const d = new Date(t);
    list.push(d);
    byName.set(`e${(i % 3) | 0}`, d);
    events.push(((i % 2) | 0) === 0 ? { name: `n${i}`, when: d, label: 'pair' } : { name: `n${i}`, when: d, label: undefined });
    i = (i + 1) | 0;
  }
  // The same object: changing it through one side is seen through the others (as in JavaScript).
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

/** A planner: a Date field, an optional Date, collections of Date and of text, counters in a Map<string, i32>. */
class Agenda {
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

class Special extends Agenda {
  mark: Date = new Date(0);
  constructor(t: f64) {
    super(t);
    this.name = 'special';
  }
}

/** Date as a class field: the same object as the local (changing it through one side is seen through the other, as in JS). */
export function datesInClasses(ts: f64[]): string {
  const a = new Agenda(1700000000000);
  const e = new Special(-1);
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
