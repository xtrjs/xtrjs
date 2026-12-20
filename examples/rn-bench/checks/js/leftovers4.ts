// On-device check of `x!` on undefined used as an object (Hermes's
// TypeError, tests/fixtures/non_null.ts), `a[i]++` as a value in Arrays and typed arrays (tests/increment-elem.test.ts) and
// dates in parameters that are written back and in async exports (tests/fixtures/ffi_dates.ts), with prefixed
// names (R4…, r4…). checks/js/leftovers4.ts has the same text: it is the JS reference.

// ---- x! without a value used as an object ----
type R4P = { x: f64; tags: string[] };

class R4Box {
  n: f64 = 1;
  raise(): f64 {
    this.n += 1;
    return this.n;
  }
}

export function r4MapPush(k: i32): string {
  const m = new Map<i32, f64[]>();
  m.set(1, [1]);
  try {
    m.get(k)!.push(2);
    return `ok ${m.get(1)!.length}`;
  } catch (e) {
    if (e instanceof TypeError) return `TypeError: ${e.message}`;
    return 'other';
  }
}

export function r4MapField(k: i32): string {
  const m = new Map<string, R4P>();
  m.set('a', { x: 2, tags: [] });
  try {
    const v: f64 = m.get(k === 1 ? 'a' : 'b')!.x;
    m.get(k === 1 ? 'a' : 'b')!.x = 5;
    m.get(k === 1 ? 'a' : 'b')!.x += 1;
    return `ok ${v} ${m.get('a')!.x}`;
  } catch (e) {
    if (e instanceof TypeError) return `TypeError: ${e.message}`;
    return 'other';
  }
}

export function r4MapAssign(k: i32): string {
  const m = new Map<string, R4P>();
  m.set('a', { x: 2, tags: [] });
  try {
    m.get(k === 1 ? 'a' : 'b')!.x = 5;
    return `ok ${m.get('a')!.x}`;
  } catch (e) {
    if (e instanceof TypeError) return `TypeError: ${e.message}`;
    return 'other';
  }
}

export function r4Optionals(n: i32): string {
  const s: string | undefined = n > 0 ? 'hola' : undefined;
  const q: R4P | null = n > 1 ? { x: 1, tags: ['t'] } : null;
  const xs: f64[] | null | undefined = n > 2 ? [7] : n === 2 ? null : undefined;
  let r = '';
  try {
    r += `${s!.length} `;
  } catch (e) {
    if (e instanceof TypeError) r += `TypeError: ${e.message} | `;
  }
  try {
    r += `${q!.tags.length} `;
  } catch (e) {
    if (e instanceof TypeError) r += `TypeError: ${e.message} | `;
  }
  try {
    r += `${xs![0]} `;
  } catch (e) {
    if (e instanceof TypeError) r += `TypeError: ${e.message} | `;
  }
  try {
    r += `${xs!.length} `;
  } catch (e) {
    if (e instanceof TypeError) r += `TypeError: ${e.message} | `;
  }
  return r;
}

export function r4Find(xs: f64[], i: i32): string {
  const ps: R4P[] = xs.map((x) => ({ x: x, tags: [] }));
  try {
    const a: f64 = ps.find((p) => p.x > 10)!.x;
    return `ok ${a}`;
  } catch (e) {
    let r = e instanceof TypeError ? `TypeError: ${e.message}` : 'other';
    try {
      r += ` / ${ps.at(i)!.x}`;
    } catch (e2) {
      if (e2 instanceof TypeError) r += ` / TypeError: ${e2.message}`;
    }
    return r;
  }
}

export function r4Instances(n: i32): string {
  const m = new Map<i32, R4Box>();
  m.set(0, new R4Box());
  try {
    return `ok ${m.get(n)!.raise()} ${m.get(n)!.n}`;
  } catch (e) {
    if (e instanceof TypeError) return `TypeError: ${e.message}`;
    return 'other';
  }
}

/** Uncaught: it leaves the export as a TypeError. */
export function r4Uncaught(k: i32): f64 {
  const m = new Map<i32, f64[]>();
  m.set(1, [3]);
  return f64(m.get(k)!.length);
}

export function r4UncaughtPush(k: i32): f64 {
  const m = new Map<i32, f64[]>();
  m.set(1, [3]);
  m.get(k)!.push(4);
  return f64(m.get(1)!.length);
}

export async function r4UncaughtAsync(k: i32): Promise<f64> {
  const m = new Map<i32, R4P>();
  m.set(1, { x: 3, tags: [] });
  return m.get(k)!.x;
}

// ---- a[i]++ as a value ----
export function r4List(xs: f64[], i: i32): f64[] {
  const a: f64[] = [...xs];
  a[i]++;
  const v: f64 = a[i]++ + 10 * ++a[0];
  const w: f64 = a[(i + 1) | 0]-- - --a[i];
  a.push(v, w);
  return a;
}
export function r4Integers(xs: i32[]): f64[] {
  const a: i32[] = [...xs];
  let k: i32 = 0;
  const v: i32 = a[k++]++;
  const w: i32 = ++a[k];
  a[k]--;
  const out: f64[] = [];
  for (const x of a) out.push(f64(x));
  out.push(f64(v), f64(w), f64(k));
  return out;
}
export function r4Int8(x: i32): f64[] {
  const a: Int8Array = new Int8Array(2);
  a[0] = x;
  a[1] = x;
  const p: i32 = a[0]++;
  const q: i32 = ++a[1];
  return [f64(a[0]), f64(a[1]), f64(p), f64(q)];
}
export function r4Clamped(x: f64): f64[] {
  const a: Uint8ClampedArray = new Uint8ClampedArray(1);
  a[0] = x;
  const q: i32 = ++a[0];
  a[0]++;
  return [f64(a[0]), f64(q)];
}
export function r4F32(x: f64): f64[] {
  const a: Float32Array = new Float32Array(1);
  a[0] = x;
  const q: f64 = ++a[0];
  const p: f64 = a[0]--;
  return [a[0], q, p];
}
export function r4U32(x: f64): f64[] {
  const a: Uint32Array = new Uint32Array(1);
  a[0] = x;
  const q: f64 = ++a[0];
  return [a[0], q];
}
export function r4Parameter(a: Float64Array, i: i32): f64 {
  a[i]++;
  return a[i]--;
}
type R4R = { xs: f64[] };
export function r4InRecord(r: R4R): f64 {
  r.xs[0]++;
  return ++r.xs[0];
}

// ---- Dates in written-back parameters (by id) and in async exports ----
export type R4Event = { name: string; when: Date };

export function r4Agenda(es: R4Event[], d: Date): i32 {
  es.push({ name: 'updated', when: new Date(5) });
  es.push({ name: 'got', when: d });
  es[0].when.setTime(1);
  if (es.length > 3) es[1].when = es[0].when;
  return es.length;
}
export function r4Rotate(ds: Date[]): Date {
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
export function r4InMap(m: Map<string, Date>, d: Date): void {
  m.set('d', d);
  m.set('n', new Date(3));
  m.get('a')?.setTime(2);
  m.delete('b');
}

async function r4Zero(): Promise<f64> {
  return 0;
}
export async function r4InsideOf(d: Date, ms: f64): Promise<Date> {
  const t = d.getTime();
  const h = d.getUTCHours();
  const z = await r4Zero();
  return new Date(t + ms + f64(h) + z);
}
export async function r4OptionalAsync(d?: Date): Promise<f64> {
  return d === undefined ? -1 : d.getTime();
}
export async function r4LocalAsync(d: Date): Promise<string> {
  const s = `${d.getHours()} ${d.getTimezoneOffset()} ${d.toString()} ${d.toLocaleString('pt-PT')}`;
  const f = new Intl.DateTimeFormat('ja-JP', { dateStyle: 'full', timeStyle: 'full' }).format(d);
  await r4Zero();
  return `${s}|${f}`;
}
import { f64 } from '../../../../packages/xtrjs/types/runtime.ts';
