// The Set methods and Map.groupBy on values from another *.xtr.ts (named import and import * as).
import { multiples, words } from './data.xtr.ts';
import * as D from './data.xtr.ts';

export function sets(n: i32): string {
  const a = multiples(2, n);
  const b = D.multiples(3, n);
  return [
    Array.from(a.union(b)).join(','), Array.from(b.intersection(a)).join(','), Array.from(a.difference(b)).join(','),
    Array.from(a.symmetricDifference(D.multiples(4, n))).join(','),
    `${D.multiples(6, n).isSubsetOf(a)} ${a.isSupersetOf(multiples(4, n))} ${multiples(2, n).isDisjointFrom(D.multiples(7, 1))}`,
  ].join(' | ');
}

export function groups(): string {
  let out = '';
  for (const [k, v] of Map.groupBy(words(), (s) => s.length)) out += `${k}=${v.join('+')};`;
  for (const [k, v] of Map.groupBy(D.words(), (s, i) => i % 2 === 0)) out += ` ${k}:${v.length}`;
  return out;
}
