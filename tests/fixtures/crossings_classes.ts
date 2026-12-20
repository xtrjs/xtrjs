// Crossings between classes and shared strings, Map/Set of text, interfaces as records and array
// copies (flat/with/toSpliced): same results in Node and in Rust (tests/crossings-classes.test.ts).

interface Named {
  name: string;
  n: i32;
}

class Account implements Named {
  name: string;
  n: i32 = 0;
  alias?: string;
  constructor(name: string) {
    this.name = name;
  }
  sum(): i32 {
    this.n = (this.n + 1) | 0;
    this.name = this.name + '+';
    return this.n;
  }
  get label(): string {
    return `${this.name}#${this.n}${this.alias ?? ''}`;
  }
}

class Failure extends Error {
  field: string;
  codeOf: i32;
  constructor(field: string, codeOf: i32) {
    super(`failure in ${field}`);
    this.field = field;
    this.codeOf = codeOf;
  }
}

// Map<string, Account>: m.get(k)!.m() and m.get(k)?.m() change the instance in the map (it is a reference).
export function counts(xs: string[]): string {
  const m = new Map<string, Account>();
  for (const x of xs) {
    if (!m.has(x)) m.set(x, new Account(x));
    m.get(x)!.sum();
    m.get(x + '?')?.sum();
  }
  // The same instance under two keys: changing it through one is seen through the other.
  const c = m.get('a');
  if (c !== undefined) {
    m.set('alias of a', c);
    c.alias = '!';
    m.get('alias of a')!.sum();
  }
  let out = `${m.size}|`;
  for (const [k, v] of m) out += `${k}=${v.label};`;
  const v0 = m.get('a');
  const v1 = m.get('alias of a');
  out += v0 === v1 ? 'same' : 'notEqual';
  return out;
}

// with/toSpliced/flat/flatMap share the instances (they do not copy them): changing one afterwards is seen in both lists.
export function copies(xs: string[]): string {
  const a: Account[] = [];
  for (const x of xs) a.push(new Account(x));
  let out = '';
  if (a.length > 0) {
    const another = new Account('another');
    const b = a.with(0, another);
    const c = a.toSpliced(0, 1);
    const d = [a.slice(), b.slice()].flat();
    const e = a.flatMap((x) => [x, x]);
    const r = a.toReversed();
    a[0].sum();
    another.sum();
    let k: i32 = a.length;
    if (b.length === 0 || r.length === 0 || e.length < 2 || d.length <= k) return out;
    out += `${b[0].label},${b.length},${c.length},${d.length},${e.length},${r[(r.length - 1) | 0].label}|`;
    out += `${d[0] === a[0]},${e[1] === a[0]},${b[0] === another},${r[(r.length - 1) | 0] === a[0]},${d[k] === another}|`;
    if (a.length > 1 && c.length > 0) out += `${c[0] === a[1]},${a.indexOf(a[1])},${b.indexOf(another)},${a.includes(another)}|`;
  }
  for (const x of a) out += x.label + ' ';
  return out;
}

// An error class with text fields: throw, catch, instanceof and its fields.
function validates(s: string): i32 {
  if (s.length === 0) throw new Failure('empty', 1);
  if (s === 'x') throw new Failure(s + '😀', 2);
  return s.length;
}
export function errors(xs: string[]): string {
  let out = '';
  for (const x of xs) {
    try {
      out += `${validates(x)};`;
    } catch (e) {
      if (e instanceof Failure) out += `${e.name}:${e.message}:${e.field}:${e.codeOf};`;
      else out += 'other;';
    }
  }
  return out;
}

// new Map(pairs) and new Map(m) with instances: the copy of the map shares the instances; forEach and optional values.
export function sharedMaps(k: string): string {
  const a = new Account(k);
  const m = new Map<string, Account>([[k, a], ['another', a]]);
  const n = new Map(m);
  n.get(k)!.sum();
  m.forEach((v, _key) => {
    v.sum();
  });
  const o = new Map<string, Account | undefined>();
  o.set('nothing', undefined);
  o.set(k, a);
  let alive: i32 = 0;
  for (const v of o.values()) if (v !== undefined) alive = (alive + 1) | 0;
  return `${m.size},${n.size},${a.label},${m.get('another')!.label},${alive},${o.get(k) === a}`;
}
