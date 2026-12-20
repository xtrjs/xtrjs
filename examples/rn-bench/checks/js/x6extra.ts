// Sixth batch of on-device checks (checks/run.ts, MODE=sixth): costs and cases that are not in the host
// fixtures. Index loops with `number` and with i32, local time (getHours with Hermes's cache), in-place upper
// case of a large string, JSON of about 66 KB, and the platform (upper case, normalize, local time) from the
// worker threads of async functions.

// ---- index loops: `number` (the compiler uses integers where it proves they give the same result) versus i32 ----
export function x6LapsNumber(a: Float64Array, times: number): number {
  let s = 0;
  for (let r = 0; r < times; r++) {
    for (let i = 0; i < a.length; i++) s += a[i];
  }
  return s;
}

export function x6LapsI32(a: Float64Array, times: i32): f64 {
  let s: f64 = 0;
  for (let r: i32 = 0; r < times; r++) {
    for (let i: i32 = 0; i < a.length; i++) s += a[i];
  }
  return s;
}

export function x6DifferencesNumber(a: number[], times: number): number {
  let s = 0;
  for (let r = 0; r < times; r++) {
    for (let i = 1; i < a.length; i++) s += a[i] - a[i - 1];
  }
  return s;
}

export function x6DifferencesI32(a: f64[], times: i32): f64 {
  let s: f64 = 0;
  for (let r: i32 = 0; r < times; r++) {
    for (let i: i32 = 1; i < a.length; i++) s += a[i] - a[(i - 1) | 0];
  }
  return s;
}

// ---- local time ----
/** n reads of getHours after setTime, with steps of `step` ms. */
export function x6Hours(t0: f64, n: i32, step: f64): f64 {
  const d = new Date(t0);
  let s: f64 = 0;
  for (let i: i32 = 0; i < n; i++) {
    d.setTime(t0 + f64(i) * step);
    s += d.getHours();
  }
  return s;
}

/** n local dates with the constructor (local time → UTC). */
export function x6Locales(n: i32): f64 {
  let s: f64 = 0;
  for (let i: i32 = 0; i < n; i++) s += new Date(2024, i % 12, 1 + (i % 28), i % 24, 30).getTime() / 1e9;
  return s;
}

// ---- upper case of a large string ----
/** In place: nobody shares the native string. */
export function x6Uppercase(text: string): string {
  return text.toUpperCase();
}

/** With a copy: `text` is used afterwards. */
export function x6UppercaseCopy(text: string): string {
  const u = text.toUpperCase();
  return text.length < 0 ? text : u;
}

/** n times toUpperCase / normalize('NFD') inside native code (without crossing JSI for each one). */
export function x6UpperTimes(text: string, n: i32): f64 {
  let total: f64 = 0;
  for (let i: i32 = 0; i < n; i++) total += (text + '').toUpperCase().length;
  return total;
}

export function x6NormalizeTimes(text: string, n: i32): f64 {
  let total: f64 = 0;
  for (let i: i32 = 0; i < n; i++) total += text.normalize('NFD').length;
  return total;
}

// ---- JSON of about 66 KB ----
type StopE = { id: string; name: string; lat: number; lon: number; lines: string[]; zone: number; accessible: boolean; note: string | null };
type StopL = { id: string; name: string; lat: number; lon: number; lines: string[]; zone: number; accessible: boolean; note: string | null };

function stops(n: i32): StopE[] {
  const ps: StopE[] = [];
  for (let i: i32 = 0; i < n; i++) {
    const ls: string[] = [];
    for (let k: i32 = 0; k < 1 + (i % 4); k++) ls.push(`L${(i * 7 + k) % 23}`);
    ps.push({ id: `p${i}`, name: `Stop ${i} – Plaça Major`, lat: 40.28 + i * 1e-4, lon: -7.5 - i / 3e4, lines: ls, zone: i % 5, accessible: i % 3 === 0, note: i % 4 === 0 ? 'obras até março' : null });
  }
  return ps;
}

/** The text of n stops (to build the JSON on both sides). */
export function x6Text(n: i32): string {
  return JSON.stringify(stops(n));
}

/** JSON.stringify of the same n stops `times` times: the sum of the lengths. */
export function x6Stringify(n: i32, times: i32): f64 {
  const ps = stops(n);
  let total: f64 = 0;
  for (let r: i32 = 0; r < times; r++) total += JSON.stringify(ps).length;
  return total;
}

/** Typed JSON.parse `times` times: a summary of what was read. */
export function x6Parse(text: string, times: i32): f64 {
  let total: f64 = 0;
  for (let r: i32 = 0; r < times; r++) {
    const ps: StopL[] = JSON.parse(text);
    let s = 0;
    for (const p of ps) s += p.lat + p.lines.length + (p.note === null ? 0 : p.note.length) + (p.accessible ? 1 : 0);
    total += s;
  }
  return total;
}

/** Round trip: read, change and write. */
export function x6RoundTrip(text: string): string {
  const ps: StopL[] = JSON.parse(text);
  const out: StopE[] = [];
  for (const p of ps) out.push({ id: p.id, name: p.name.toUpperCase(), lat: p.lat, lon: p.lon, lines: p.lines.slice(), zone: p.zone + 1, accessible: !p.accessible, note: p.note });
  return JSON.stringify(out, null, 1);
}

// ---- the platform from a worker thread (async) ----
export async function x6PlatformThread(text: string, t0: f64): Promise<string[]> {
  const out: string[] = [];
  out.push(text.toUpperCase(), text.toLowerCase(), text.normalize(), text.normalize('NFD'), text.normalize('NFKC'), text.normalize('NFKD'));
  out.push((text + 'ǅﬃßİ').toUpperCase(), (text + 'ΑΣ').toLowerCase());
  const d = new Date(t0);
  for (let k: i32 = 0; k < 400; k++) {
    d.setTime(t0 + f64(k) * 37 * 3600000);
    out.push(`${d.getHours()}:${d.getMinutes()} ${d.getDay()} ${d.getTimezoneOffset()} ${d.toString()}`);
  }
  for (let k: i32 = 0; k < 50; k++) out.push(`${new Date(1900 + k * 3, k % 12, 1 + (k % 28), k % 24, 30).getTime()}`);
  return out;
}

export async function x6UpperThread(text: string, k: i32): Promise<string> {
  return `${k} ${text.toUpperCase()} ${text.normalize('NFD').length} ${text.toLowerCase()}`;
}
import { f64 } from '../../../../packages/xtrjs/types/runtime.ts';
