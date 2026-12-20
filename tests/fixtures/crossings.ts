// Crossings between strings in Map, Set and records and the pending items (get_mut, new Map(pairs), flat/with/toSpliced):
// same results in Node and in Rust (tests/crossings.test.ts).
export type Card = { name: string; n: i32; notes: string[] };

// m.get(k)!.push(x) and m.get(k)?.push(x) on a Map<string, string[]>: the array that is in the map.
export function groupStrings(xs: string[]): string {
  const m = new Map<string, string[]>();
  for (const x of xs) {
    const k = x.length > 0 ? x.slice(0, 1) : '';
    if (!m.has(k)) m.set(k, []);
    m.get(k)!.push(x);
    m.get(k + '?')?.push('never');
  }
  m.get('a')?.push('extra');
  let out = `${m.size}|`;
  for (const [k, v] of m) out += `${k}=${v.join(',')};`;
  return out;
}

// m.get(k)!.field = …, m.get(k)!.notes.push(…) and m.get(k)?.n with a record that has string fields.
export function cards(xs: string[]): string {
  const m = new Map<string, Card>();
  for (const x of xs) {
    if (!m.has(x)) m.set(x, { name: x, n: 1, notes: [] });
    else {
      m.get(x)!.n = (m.get(x)!.n + 1) | 0;
      m.get(x)!.notes.push(`#${m.get(x)!.n}`);
      m.get(x)!.name = m.get(x)!.name + '+';
    }
  }
  m.get('zz')?.notes.push('never');
  let out = '';
  for (const [k, f] of m) out += `${k}:${f.name}/${f.n}/${f.notes.join('.')} `;
  return out;
}

// new Map([[k, v], …]) with string keys: repeated, '' and lone surrogates; new Map(m) and new Set(s) copy.
export function stringMap(a: string, b: string): string {
  const m = new Map<string, i32>([
    [a, 1],
    [b, 2],
    ['', 3],
    [a, 4],
    ['\uD800', 5],
  ]);
  const c = new Map(m);
  c.set(b, 20);
  c.delete('');
  const s = new Set<string>([a, b, a, '']);
  const t = new Set(s);
  t.add('updated');
  let out = `${m.size} ${c.size} ${s.size} ${t.size}|`;
  for (const [k, v] of m) out += `${k}=${v};`;
  for (const [k, v] of c) out += `${k}:${v};`;
  for (const k of t) out += `${k},`;
  return out;
}

function pair(x: string): Card[] {
  return [
    { name: x, n: 0, notes: [] },
    { name: x + x, n: 1, notes: ['d'] },
  ];
}

// flat, flatMap, with and toSpliced on string[]; flat and flatMap on new arrays of records with string fields
// (with and toSpliced with records are TSN017: they would put the same objects into another array).
export function lists(xs: string[]): string {
  const nested: string[][] = [xs.slice(), [], ['x', 'y']];
  const flat = nested.flat();
  const doubled = xs.flatMap((x) => [x, x.toUpperCase()]);
  const looseArgs = xs.flatMap((x) => x + '.');
  const changed = xs.length > 0 ? xs.with(-1, 'last') : xs.slice();
  const spliced = xs.toSpliced(1, 1, 'a', 'b');
  const fs: Card[] = xs.map((x, i) => ({ name: x, n: i, notes: [x, `${i}`] }));
  const fsFlat = xs.map((x) => pair(x)).flat();
  const fsPlus: Card[] = fs.flatMap((f) => [{ name: f.name + '!', n: (f.n + 10) | 0, notes: f.notes.slice() }]);
  const notes = fs.map((f) => f.notes.slice()).flat();
  return [
    flat.join(','),
    doubled.join(','),
    looseArgs.join(','),
    changed.join(','),
    spliced.join(','),
    fsFlat.map((f) => `${f.name}${f.n}${f.notes.join('')}`).join(','),
    fsPlus.map((f) => `${f.name}${f.n}${f.notes.join('')}`).join(','),
    notes.join(','),
  ].join('|');
}
