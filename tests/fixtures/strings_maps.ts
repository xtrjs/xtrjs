// Strings × Map, Set and records: same results in Node and in Rust (tests/strings-maps.test.ts).

// Text keys: UTF-16 unit by unit, in insertion order ('a' and 'A', 'é' composed and decomposed, lone surrogates
// and '' are different keys).
export function count(xs: string[]): string {
  const m = new Map<string, i32>();
  for (const x of xs) m.set(x, ((m.get(x) ?? 0) + 1) | 0);
  let out = `${m.size}|${m.has('a')}|${m.get('') ?? -1}|`;
  for (const [k, v] of m) out += `${k}=${v};`;
  if (xs.length > 0) {
    m.delete(xs[0]);
    m.set(xs[0], 99);
  }
  for (const k of m.keys()) out += `${k},`;
  m.forEach((v, k) => {
    out += `${k}:${v} `;
  });
  return out;
}

// Text values and numeric keys; get of a missing key; the value changes without moving the key.
export function names(ks: f64[], vs: string[]): string {
  const m = new Map<f64, string>();
  for (let i: i32 = 0; i < ks.length && i < vs.length; i++) m.set(ks[i], vs[i]);
  let out = `${m.get(-0) ?? '(nothing)'}|${m.get(NaN) ?? '(nothing)'}|`;
  for (const [k, v] of m) out += `${k}->${v};`;
  for (const v of m.values()) out += v.toUpperCase();
  m.set(ks.length > 0 ? ks[0] : 0, 'changed');
  out += '|' + Array.from(m.values()).join('/');
  return out;
}

// Map<string, string>: changing the Map while iterating (added entries are visited, deleted ones are not).
export function walkStrings(n: i32): string {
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

// Set<string>: add, has, delete, clear, spread, Array.from with a function, new Set(array) and forEach (the element twice).
export function set(xs: string[]): string {
  const s = new Set<string>(xs);
  let out = `${s.size}|${s.has('')}|${s.has('b')}|`;
  s.forEach((v, w) => {
    out += v + w + ';';
  });
  s.delete('b');
  s.add('updated');
  out += [...s].join(',') + '|' + Array.from(s, (v, i) => `${i}:${v.length}`).join(' ');
  const t = new Set<string>();
  for (const x of s) if (x.length > 1) t.add(x.slice(1));
  s.clear();
  out += `|${s.size}|${[...t].join(',')}`;
  return out;
}

// Many keys (the index grows and compacts) and long keys that differ only at the start or at the end.
export function manyKeys(n: i32): string {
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

// Optional text values.
export function optionals(xs: string[]): string {
  const m = new Map<i32, string | undefined>();
  for (let i: i32 = 0; i < xs.length; i++) m.set(i, xs[i].length > 0 ? xs[i] : undefined);
  let out = '';
  for (const [k, v] of m) out += `${k}:${v ?? '-'} `;
  out += `${m.has(0) && m.get(0) === undefined}`;
  return out;
}

// Records with text fields (also optional, nested and in arrays). An interface that is a list of fields is
// a record, like the alias.
export interface Person {
  name: string;
  age: f64;
  nickname?: string;
}
export type Team = { title: string; boss: Person; members: Person[]; labels: Map<string, string> };

function describe(p: Person): string {
  return `${p.name} (${p.age})${p.nickname !== undefined ? ' «' + p.nickname + '»' : ''}`;
}

export function people(ns: string[]): string {
  const ps: Person[] = [];
  for (let i: i32 = 0; i < ns.length; i++) ps.push({ name: ns[i], age: f64(i) * 1.5, nickname: ((i % 2) | 0) === 0 ? undefined : ns[i].toUpperCase() });
  const e: Team = { title: 'eq', boss: { name: 'Ana', age: 40, nickname: undefined }, members: ps, labels: new Map<string, string>() };
  for (let i: i32 = 0; i < e.members.length; i++) e.labels.set(e.members[i].name, e.members[i].nickname ?? '');
  e.boss.name += '!';
  e.title = e.title + ':' + e.members.length;
  if (e.members.length > 0) e.members[0].nickname = 'first';
  const n = e.boss.name;
  e.boss.name = 'other';
  let out = `${e.title} ${describe(e.boss)} ${n} |`;
  for (const p of e.members) out += ` ${describe(p)}`;
  out += ' | ' + e.members.map((p) => p.name.length).join(',');
  out += ' | ' + [...e.labels.keys()].join(',') + ' ' + e.members.map((p) => (p.nickname === undefined ? p.name : '')).join('+');
  const copy: Person = { name: e.boss.name, age: e.boss.age, nickname: e.boss.nickname };
  copy.name = 'copy';
  return out + ' | ' + describe(copy) + ' ' + e.boss.name;
}

// for … of over a string: code points (a surrogate pair together, a lone one alone); reassigning the variable does not
// change what is iterated; break and continue.
export function points(s: string): string {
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

// encodeURI*, decodeURI*: the same text, and URIError (which a catch catches) with a lone surrogate or a malformed %.
export function encode(s: string, component: boolean): string {
  return component ? encodeURIComponent(s) : encodeURI(s);
}
export function decode(s: string, component: boolean): string {
  return component ? decodeURIComponent(s) : decodeURI(s);
}
export function writeback(s: string): string {
  try {
    return decodeURIComponent(encodeURIComponent(s)) === s ? 'ok' : 'different';
  } catch (e) {
    if (e instanceof URIError) return 'URIError ' + e.message;
    return 'other';
  }
}
