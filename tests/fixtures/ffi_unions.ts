// Unions, literals and tuples at the boundary (tests/unions.test.ts, with the real bridge in Hermes): parameters,
// results, fields, elements, Map values, optionals and an async function.
export type Mode = 'bus' | 'train' | 'walk';
export type Leg = { kind: 'stop'; id: i32; name: string } | { kind: 'walk'; meters: f64 } | { kind: 'none' };
export type Stop = { name: string; mode: Mode; pos: [f64, f64] };
type Fixed = { typ: 'fixed'; v: f64 };

export function speed(m: Mode): f64 {
  switch (m) {
    case 'bus':
      return 30;
    case 'train':
      return 80;
    case 'walk':
      return 5;
  }
}

export function next(m: Mode): Mode {
  return m === 'bus' ? 'train' : m === 'train' ? 'walk' : 'bus';
}

export function list(ms: Mode[]): string {
  let out = '';
  for (const m of ms) out += `${m}:${speed(m)} `;
  return out;
}

export function direction(s: 1 | -1, x: f64): f64 {
  return s * x;
}

export function describe(t: Leg): string {
  switch (t.kind) {
    case 'stop':
      return `stop ${t.id} ${t.name}`;
    case 'walk':
      return `walk ${t.meters}`;
    case 'none':
      return 'none';
  }
}

export function create(k: i32): Leg {
  if (k === 0) return { kind: 'stop', id: 7, name: 'Plaça' };
  if (k === 1) return { kind: 'walk', meters: 240.5 };
  return { kind: 'none' };
}

export function reverse(ts: Leg[]): Leg[] {
  const out: Leg[] = [];
  for (let i: i32 = (ts.length - 1) | 0; i >= 0; i--) {
    const t = ts[i];
    if (t.kind === 'walk') out.push({ kind: 'walk', meters: t.meters * 2 });
    else if (t.kind === 'stop') out.push({ kind: 'stop', id: t.id, name: t.name + '!' });
    else out.push({ kind: 'none' });
  }
  return out;
}

export function maybe(t: Leg | undefined): string {
  if (t === undefined) return 'nothing';
  return t.kind;
}

export function byKey(m: Map<string, Leg>): string {
  let out = '';
  for (const [k, t] of m) out += `${k}=${t.kind};`;
  return out;
}

export function sum(p: [f64, f64]): f64 {
  return p[0] + p[1];
}

export function pair(x: f64): [f64, string] {
  return [x * 2, `x${x}`];
}

export function stop(p: Stop): Stop {
  const [x, y] = p.pos;
  return { name: p.name.toUpperCase(), mode: next(p.mode), pos: [y, x] };
}

export function evens(n: i32): [i32, Mode][] {
  const out: [i32, Mode][] = [];
  for (let i: i32 = 0; i < n; i++) out.push([i, i === 0 ? 'bus' : 'walk']);
  return out;
}

export function fixed(f: Fixed): f64 {
  return f.v;
}

export function makeFixed(v: f64): Fixed {
  return { typ: 'fixed', v };
}

export function registers(t: Leg, m: Mode): void {
  console.log(m, t.kind);
  if (t.kind === 'stop') console.log(t);
  const f: Fixed = { typ: 'fixed', v: 1.5 };
  console.log(f);
}

export async function asyncFn(t: Leg, p: [f64, f64]): Promise<Leg> {
  if (t.kind === 'walk') return { kind: 'walk', meters: t.meters + p[0] };
  return t.kind === 'none' ? { kind: 'none' } : { kind: 'stop', id: (t.id + 1) | 0, name: t.name };
}

// A field of literal type 0: -0 is not accepted (natively the constant field would read as +0).
export type Zero = { c: 0; x: f64 };

export function zero(z: Zero): f64 {
  return 1 / z.c + z.x;
}

// With `number` (without choosing i32/f64).
export function half(p: [number, number], s: 1 | -1): [number, number] {
  return [(p[0] * s) / 2, p[1] / 2];
}
