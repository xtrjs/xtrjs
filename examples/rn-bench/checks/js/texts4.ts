// On-device check of the last string features: Map<string, V>, Set<string>, Map<K, string |
// undefined> and records with text fields (optional, nested, arrays of records; also an interface) through
// JSI: parameters, results, async exports, changed parameters written back and console; for … of over
// a string; encodeURI*, decodeURI* and their URIError.
// checks/js/texts4.ts has the same text (checked by tests/rn-bench.test.ts): it is the JS reference.

export interface T4Person {
  name: string;
  age: f64;
  nickname?: string;
}
export type T4Name = { name: string; n: f64; ok: boolean };
export type T4Team = { title: string; boss: T4Person; members: T4Person[]; labels: Map<string, string> };

// ---- Parameters and results ----
export function t4Count(xs: string[]): Map<string, i32> {
  const m = new Map<string, i32>();
  for (const x of xs) m.set(x, ((m.get(x) ?? 0) + 1) | 0);
  return m;
}

export function t4Read(m: Map<string, f64>): string {
  let out = `${m.size}|${m.has('')}|${m.get('a') ?? -1}|`;
  for (const [k, v] of m) out += `${k}=${v};`;
  return out;
}

export function t4Reverse(m: Map<string, string>): Map<string, string> {
  const r = new Map<string, string>();
  for (const [k, v] of m) r.set(v, k);
  return r;
}

export function t4Set(s: Set<string>, extra: string): Set<string> {
  const t = new Set<string>();
  for (const x of s) t.add(x + extra);
  t.add(extra);
  return t;
}

export function t4Optionals(m: Map<i32, string | undefined>): Map<i32, string | undefined> {
  const r = new Map<i32, string | undefined>();
  for (const [k, v] of m) r.set((k + k) | 0, v === undefined ? 'era undefined' : v.length > 1 ? v.toUpperCase() : undefined);
  return r;
}

export function t4Introduce(p: T4Person): string {
  return `${p.name} (${p.age})${p.nickname !== undefined ? ' «' + p.nickname + '»' : ''}`;
}

export function t4Resume(e: T4Team): string {
  let out = `${e.title}: ${t4Introduce(e.boss)} |`;
  for (const p of e.members) out += ` ${t4Introduce(p)};`;
  for (const [k, v] of e.labels) out += ` ${k}->${v}`;
  return out;
}

export function t4CreateTeam(ns: string[]): T4Team {
  const ps: T4Person[] = [];
  for (let i: i32 = 0; i < ns.length; i++) ps.push({ name: ns[i], age: f64(i) * 1.5, nickname: ((i % 2) | 0) === 0 ? undefined : ns[i].toUpperCase() });
  const et = new Map<string, string>();
  for (const p of ps) et.set(p.name, p.nickname ?? '');
  const e: T4Team = { title: 'eq' + ns.length, boss: { name: 'Ana', age: 40, nickname: undefined }, members: ps, labels: et };
  return e;
}

export function t4People(n: i32): T4Person[] {
  const r: T4Person[] = [];
  for (let i: i32 = 0; i < n; i++) r.push({ name: `p${i}`, age: f64(i), nickname: i > 1 ? `a${i}` : undefined });
  return r;
}

// ---- Changed parameters: written back into the same JS objects ----
export function t4ChangeMap(m: Map<string, f64>): void {
  m.delete('a');
  m.set('a', 10);
  m.set('fresh😀', -0);
  const b = m.get('b');
  if (b !== undefined) m.set('b', b * 2);
}

export function t4ChangeSet(s: Set<string>): void {
  s.delete('x');
  s.add('x');
  s.add('\uD800');
}

export function t4ChangeOptionals(m: Map<i32, string | undefined>): void {
  for (const [k, v] of m) m.set(k, v === undefined ? 'before undefined' : undefined);
}

export function t4ChangeTeam(e: T4Team): void {
  e.title += '!';
  e.boss.name = e.boss.name.toUpperCase();
  e.boss.nickname = 'boss';
  if (e.members.length > 0) e.members[0].nickname = undefined;
  e.members.push({ name: 'updated', age: -0, nickname: undefined });
  e.labels.set('updated', 'yes');
}

export function t4ChangePeople(ps: T4Person[]): void {
  for (let i: i32 = 0; i < ps.length; i++) {
    ps[i].name = ps[i].name + '·';
    if (ps[i].nickname === undefined) ps[i].nickname = 'none';
  }
}

// ---- async ----
export async function t4CountAsync(xs: string[]): Promise<Map<string, i32>> {
  return t4Count(xs);
}

export async function t4TeamAsync(e: T4Team, extra: string): Promise<T4Team> {
  const ms: T4Person[] = e.members.map((p) => ({ name: p.name + extra, age: p.age, nickname: p.nickname }));
  const et = new Map<string, string>(e.labels);
  et.set(extra, extra);
  return { title: e.title, boss: { name: e.boss.name, age: e.boss.age, nickname: e.boss.nickname }, members: ms, labels: et };
}

export async function t4SetAsync(s: Set<string>): Promise<Set<string>> {
  return t4Set(s, '+');
}

export async function t4OptionalsAsync(m: Map<i32, string | undefined>): Promise<Map<i32, string | undefined>> {
  return t4Optionals(m);
}

// ---- console ----
export function t4Speak(m: Map<string, string>, s: Set<string>, p: T4Person, q: T4Name): i32 {
  console.log('t4', p.name, q, m.get('a') ?? 'no a', s.has('x'));
  console.warn(p.nickname ?? 'no nickname', q.name);
  for (const [k, v] of m) console.info(k, v);
  for (const x of s) console.log(x);
  return (m.size + s.size) | 0;
}

export async function t4SpeakAsync(m: Map<string, string>, q: T4Name): Promise<i32> {
  console.log('t4 async', q, m.get('a') ?? 'no a');
  return m.size;
}

// ---- Inside the function (the same as tests/fixtures/strings_maps.ts) ----
export function t4Walk(n: i32): string {
  const m = new Map<string, string>();
  for (let i: i32 = 0; i < n; i++) m.set(`k${i}`, `v${i}`);
  let out = '';
  for (const [k, v] of m) {
    out += `${k}=${v} `;
    if (k === 'k1') m.delete('k3');
    if (k === 'k2') m.set('k0', 'once more');
    if (k.length < 3 && m.size < 30) m.set(k + '!', v + '?');
  }
  return `${out}| ${m.size} ${[...m.keys()].join(',')}`;
}

export function t4ManyKeys(n: i32): string {
  const m = new Map<string, i32>();
  const length = 'x'.repeat(40);
  for (let i: i32 = 0; i < n; i++) {
    m.set(`${i}${length}`, i);
    m.set(`${length}${i}`, (-i) | 0);
  }
  for (let i: i32 = 0; i < n; i = (i + 3) | 0) m.delete(`${i}${length}`);
  let sum: i32 = 0;
  for (const v of m.values()) sum = (sum + v) | 0;
  return `${m.size} ${sum} ${m.get(`${length}${(n - 1) | 0}`) ?? 0} ${m.has(`0${length}`)} ${[...m.keys()].slice(0, 3).map((k) => k.slice(0, 4)).join(',')}`;
}

export function t4Points(s: string): string {
  let t = s;
  let out = '';
  let n: i32 = 0;
  for (const c of t) {
    t = 'another';
    n++;
    if (c === ' ') continue;
    out += `[${c.length}:${c.codePointAt(0) ?? -1}]`;
    if (c === '!') break;
  }
  const seen = new Set<string>();
  for (const c of s + s) seen.add(c);
  return `${out} ${n} ${seen.size} ${t}`;
}

// ---- encodeURI*, decodeURI* ----
export function t4Encode(s: string, component: boolean): string {
  return component ? encodeURIComponent(s) : encodeURI(s);
}
export function t4Decode(s: string, component: boolean): string {
  return component ? decodeURIComponent(s) : decodeURI(s);
}
export function t4TakeURI(s: string): string {
  try {
    return decodeURIComponent(s) + '|' + encodeURIComponent(s);
  } catch (e) {
    if (e instanceof URIError) return `URIError ${e.name} ${e.message}`;
    return 'other';
  }
}
export function t4EncodeTimes(s: string, n: i32): i32 {
  let t: i32 = 0;
  for (let i: i32 = 0; i < n; i++) t = (t + encodeURIComponent(s).length) | 0;
  return t;
}

// ---- Cost per entry at the boundary ----
export function t4SumMap(m: Map<string, f64>): f64 {
  let s: f64 = 0;
  for (const v of m.values()) s += v;
  return s;
}
export function t4MakeMap(n: i32): Map<string, f64> {
  const m = new Map<string, f64>();
  for (let i: i32 = 0; i < n; i++) m.set(`k${i}`, f64(i));
  return m;
}
export function t4TamSet(s: Set<string>): i32 {
  return s.size;
}
import { f64 } from '../../../../packages/xtrjs/types/runtime.ts';
