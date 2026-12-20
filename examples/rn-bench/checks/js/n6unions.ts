// Sixth batch of on-device checks (checks/run.ts, MODE=sixth): a copy of tests/fixtures/unions_number.ts with exports prefixed un6.
// Unions, literals and tuples with `number` (without choosing i32/f64) and the truthiness of literal types (tests/unions.test.ts).
type Point = [number, number];
type Direction = 1 | -1;
type Bit = 0 | 1;
type Empty = '' | 'x' | 'yz';
type Shape = { typ: 'c'; r: number } | { typ: 'r'; w: number; h: number };

function area(f: Shape): number {
  return f.typ === 'c' ? Math.PI * f.r * f.r : f.w * f.h;
}

function sum(p: Point): number {
  const [x, y] = p;
  return x + y;
}

export function un6WithNumber(n: number): string {
  const ps: Point[] = [];
  for (let i = 0; i < n; i++) ps.push([i * 1.5, -i]);
  let out = '';
  for (const p of ps) out += `${sum(p)};${p[0] / 2} `;
  const s: Direction = n % 2 === 0 ? 1 : -1;
  out += ` ${s * n} ${s / 3}`;
  const fs: Shape[] = [{ typ: 'c', r: n }, { typ: 'r', w: n, h: 0.5 }];
  for (const f of fs) out += ` ${f.typ}=${area(f)}`;
  const m = new Map<number, string>();
  for (let i = 0; i < n; i++) m.set(i / 2, `v${i}`);
  for (const [k, v] of [...m.entries()]) out += ` ${k}:${v}`;
  const t: [string, number] = ['a', n];
  return out + ` ${t[0]}${t[1] * 2} ${t.length}`;
}

export function un6Truthiness(k: number): string {
  const bits: Bit[] = [0, 1];
  const vs: Empty[] = ['', 'x', 'yz'];
  const b = bits[k % 2] ?? 0;
  const v = vs[k % 3] ?? '';
  let out = '';
  if (b) out += 'b1';
  else out += 'b0';
  out += v ? `[${v}]` : '[empty]';
  out += ` ${!b} ${!!v} ${b || 7} ${v || 'def'} ${b && 5} ${v && 'z'}`;
  const op: Empty | undefined = k > 3 ? undefined : v;
  out += ` ${op ? 'si' : 'no'} ${op ?? 'u'}`;
  const f: Shape = k > 1 ? { typ: 'c', r: 0 } : { typ: 'r', w: k, h: 1 };
  if (f.typ) out += ' typ';
  out += f.typ === 'r' && f.w ? ' width' : ' nowidth';
  return out;
}
