// Sixth batch of on-device checks (checks/run.ts, MODE=sixth): a copy of tests/fixtures/tuples.ts with exports prefixed tu6.
// Tuples (tests/unions.test.ts): literals, constant index, destructuring, parameters, results, fields,
// array elements and the entries of a Map as pairs.
type Point = [f64, f64];
type Labeled = { name: string; pos: Point; pair: readonly [string, i32] };

function sum(p: Point): f64 {
  return p[0] + p[1];
}

function half(p: readonly [f64, f64]): Point {
  const [x, y] = p;
  return [x / 2, y / 2];
}

function name(e: Labeled): string {
  const [s, n] = e.pair;
  return `${e.name}:${s}${n}@${e.pos[0]},${e.pos[1]}`;
}

export function tu6Points(n: i32): string {
  const ps: Point[] = [];
  for (let i: i32 = 0; i < n; i++) {
    const f = f64(i);
    ps.push([f * 1.5, -f]);
  }
  let out = '';
  for (const p of ps) out += `${sum(p)};`;
  for (const [x, y] of ps) out += `(${x},${y})`;
  const m = half([3, 5]);
  out += ` ${m[0]} ${m[1]} ${m.length}`;
  let t: [string, f64] = ['a', 1];
  t = [t[0] + 'b', t[1] * 3];
  out += ` ${t[0]}${t[1]}`;
  const e: Labeled = { name: 'e', pos: [1, 2], pair: ['k', 7] };
  out += ' ' + name(e);
  e.pos = [e.pos[1], e.pos[0]];
  out += ' ' + name(e);
  return out;
}

export function tu6Entries(n: i32): string {
  const evens: [string, i32][] = [];
  for (let i: i32 = 0; i < n; i++) evens.push([`k${(i % 3) | 0}`, i]);
  const m = new Map(evens);
  const m2 = new Map<string, i32>(evens);
  let out = `${m.size} ${m2.size};`;
  for (const [k, v] of m) out += `${k}=${v} `;
  const list: [string, i32][] = Array.from(m);
  const list2 = [...m.entries()];
  for (const [k, v] of list) out += `${k}:${v} `;
  for (const pair of list2) out += `${pair[0]}/${pair[1]} `;
  for (const [k, v] of evens) out += `${k}${v}`;
  return out;
}

type Cell = { x: i32; y: i32 };

export function tu6Cells(n: i32): string {
  const m = new Map<string, Cell>();
  for (let i: i32 = 0; i < n; i++) m.set(`c${i}`, { x: i, y: Math.imul(i, 2) });
  let out = '';
  for (const [k, c] of [...m.entries()]) out += `${k}:${c.x},${c.y} `;
  const ks = Array.from(m.entries(), (e, i) => `${e[0]}#${i}`);
  return out + ks.join('|');
}
import { f64 } from '../../../../packages/xtrjs/types/runtime.ts';
