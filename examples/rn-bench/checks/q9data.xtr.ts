// Ninth batch: what q9es2025.xtr.ts imports (Sets and arrays made in another file). checks/js/q9data.ts: same text.
export function esMultiples(k: i32, n: i32): Set<i32> {
  const s = new Set<i32>();
  for (let i: i32 = 0; i < n; i++) if (i % k === 0) s.add(i);
  return s;
}
export function esWords(): string[] {
  return 'one two three four five seis siete'.split(' ');
}
