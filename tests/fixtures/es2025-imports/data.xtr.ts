// What uses.xtr.ts imports (tests/es2025.test.ts): Sets and arrays built in another file.
export function multiples(k: i32, n: i32): Set<i32> {
  const s = new Set<i32>();
  for (let i: i32 = 0; i < n; i++) if (i % k === 0) s.add(i);
  return s;
}
export function words(): string[] {
  return 'one two three four five seis siete'.split(' ');
}
