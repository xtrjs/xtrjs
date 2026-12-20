// Strings × Array : each function runs in Node and in Rust with the same data (tests/strings-arrays.test.ts).

export function joinNumbers(xs: f64[], sep: string): string {
  return xs.join(sep) + '|' + xs.join() + '|' + xs.toString() + '|' + `${xs.length}`;
}

export function joinIntegers(xs: i32[]): string {
  return xs.join(' - ');
}

export function joinBooleans(bs: boolean[]): string {
  return bs.join('');
}

// sort() without a comparator: JS sorts by string conversion, UTF-16 unit by unit, and is stable.
export function sortNumbers(xs: f64[]): string {
  const a = xs.slice();
  a.sort();
  return a.join();
}

export function sortIntegers(xs: i32[]): string {
  const a = xs.slice();
  a.sort();
  a.push(-1);
  return a.join(' ');
}

export function sortBools(bs: boolean[]): string {
  const a = bs.slice();
  a.sort();
  return a.join();
}

// Array<string>: the usual methods with strings (=== and SameValueZero are unit-by-unit equality).
export function texts(xs: string[]): string {
  const a: string[] = [];
  for (const x of xs) a.push(x, x + '!');
  const b = a.slice(1);
  b.reverse();
  const c = b.concat(['z'], 'y');
  const first = c[0];
  if (c.length > 2) c[1] = first + c[2];
  let out = '';
  for (let i = 0; i < c.length; i++) out += c[i] + ',';
  const d = c.map((s) => s.toUpperCase());
  const e = d.filter((s) => s.length > 1);
  const n = (e.indexOf('A!') + (e.includes('B') ? 10 : 0) + e.lastIndexOf('Z')) | 0;
  const p = c.pop() ?? 'none';
  const f = c.find((s) => s.startsWith('b')) ?? '-';
  const g = c.reduce((acc, s, i) => acc + f64(s.length) * f64(i), 0);
  const h = c.some((s) => s === '') ? 'empty' : 'full';
  c.unshift('<');
  c.splice(1, 1, '[', ']');
  const k = c.findIndex((s) => s.endsWith('!'));
  return `${out}${n}${p}${f}${c.length}${c.at(-1) ?? '?'}${g}${h}${k}${c.join('')}`;
}

export function sortStrings(xs: string[]): string {
  const a = xs.slice();
  a.sort();
  const b = a.map((s) => s.length);
  return a.join('/') + '|' + b.join();
}

export function numbersInText(xs: f64[]): string {
  return xs.map((x) => String(x)).sort().join(' ');
}

// split with a text separator (or without one) and a limit (ToUint32, as in JS).
export function chop(s: string, sep: string): string {
  const xs = s.split(sep);
  return `${xs.length}:${xs.join('|')}`;
}

export function chopUntil(s: string, sep: string, n: f64): string {
  return `${s.split(sep, n).join('|')}#${s.split(sep, i32(n)).length}`;
}

export function words(s: string): string {
  const ps = s.split(' ').filter((w) => w.length > 0).map((w) => w.toUpperCase());
  let n = 0;
  for (const p of ps) n += f64(p.length);
  for (const [i, p] of ps.entries()) n += f64(i) * p.charCodeAt(0);
  ps.reverse();
  return `${ps.join(',')}=${n} ${ps.indexOf('B')} ${ps.includes('X')}`;
}

export function moreStrings(xs: string[]): string {
  const a = [...xs, 'q'];
  const b = Array.from(xs);
  const c = Array.of('x', 'y');
  const d: string[] = new Array<string>();
  d.push(...c);
  const e = xs.map((s, i) => `${i}${s}`);
  e.sort((p, q) => (p < q ? 1 : p > q ? -1 : 0));
  const f = xs.reduce((acc, s) => acc + s, '>');
  const g = new Array<string>(2).fill('w');
  const h = Array.from({ length: 3 }, (_, i) => String(i));
  h.fill('z', 1);
  return `${a.join()};${b.join()};${d.join()};${e.join()};${f};${g.join()};${h.join()};${xs.length > 0 ? xs[0] : '-'}`;
}
