// Sixth batch of on-device checks (checks/run.ts, MODE=sixth): a copy of tests/fixtures/ffi_unions.ts with exports prefixed uf6.
// Unions, literals and tuples at the boundary (tests/unions.test.ts, with the real bridge in Hermes): parameters,
// results, fields, elements, Map values, optionals and an async function.
export type Mode = 'bus' | 'train' | 'walk';
export type Leg = { kind: 'stop'; id: i32; name: string } | { kind: 'walk'; meters: f64 } | { kind: 'none' };
export type Stop = { name: string; mode: Mode; pos: [f64, f64] };
type Fixed = { typ: 'fixed'; v: f64 };

export function uf6Speed(m: Mode): f64 {
  switch (m) {
    case 'bus':
      return 30;
    case 'train':
      return 80;
    case 'walk':
      return 5;
  }
}

export function uf6Next(m: Mode): Mode {
  return m === 'bus' ? 'train' : m === 'train' ? 'walk' : 'bus';
}

export function uf6List(ms: Mode[]): string {
  let out = '';
  for (const m of ms) out += `${m}:${uf6Speed(m)} `;
  return out;
}

export function uf6Direction(s: 1 | -1, x: f64): f64 {
  return s * x;
}

export function uf6Describe(t: Leg): string {
  switch (t.kind) {
    case 'stop':
      return `stop ${t.id} ${t.name}`;
    case 'walk':
      return `walk ${t.meters}`;
    case 'none':
      return 'none';
  }
}

export function uf6Create(k: i32): Leg {
  if (k === 0) return { kind: 'stop', id: 7, name: 'Plaça' };
  if (k === 1) return { kind: 'walk', meters: 240.5 };
  return { kind: 'none' };
}

export function uf6Reverse(ts: Leg[]): Leg[] {
  const out: Leg[] = [];
  for (let i: i32 = (ts.length - 1) | 0; i >= 0; i--) {
    const t = ts[i];
    if (t.kind === 'walk') out.push({ kind: 'walk', meters: t.meters * 2 });
    else if (t.kind === 'stop') out.push({ kind: 'stop', id: t.id, name: t.name + '!' });
    else out.push({ kind: 'none' });
  }
  return out;
}

export function uf6Maybe(t: Leg | undefined): string {
  if (t === undefined) return 'nothing';
  return t.kind;
}

export function uf6ByKey(m: Map<string, Leg>): string {
  let out = '';
  for (const [k, t] of m) out += `${k}=${t.kind};`;
  return out;
}

export function uf6Sum(p: [f64, f64]): f64 {
  return p[0] + p[1];
}

export function uf6Pair(x: f64): [f64, string] {
  return [x * 2, `x${x}`];
}

export function uf6Stop(p: Stop): Stop {
  const [x, y] = p.pos;
  return { name: p.name.toUpperCase(), mode: uf6Next(p.mode), pos: [y, x] };
}

export function uf6Pairs(n: i32): [i32, Mode][] {
  const out: [i32, Mode][] = [];
  for (let i: i32 = 0; i < n; i++) out.push([i, i === 0 ? 'bus' : 'walk']);
  return out;
}

export function uf6Fixed(f: Fixed): f64 {
  return f.v;
}

export function uf6MakeFixed(v: f64): Fixed {
  return { typ: 'fixed', v };
}

export function uf6Register(t: Leg, m: Mode): void {
  console.log(m, t.kind);
  if (t.kind === 'stop') console.log(t);
  const f: Fixed = { typ: 'fixed', v: 1.5 };
  console.log(f);
}

export async function uf6Async(t: Leg, p: [f64, f64]): Promise<Leg> {
  if (t.kind === 'walk') return { kind: 'walk', meters: t.meters + p[0] };
  return t.kind === 'none' ? { kind: 'none' } : { kind: 'stop', id: (t.id + 1) | 0, name: t.name };
}

// A field of literal 0: -0 does not fit (natively the constant field would read as +0).
export type Zero = { c: 0; x: f64 };

export function uf6Zero(z: Zero): f64 {
  return 1 / z.c + z.x;
}

// With `number` (without choosing i32/f64).
export function uf6Half(p: [number, number], s: 1 | -1): [number, number] {
  return [(p[0] * s) / 2, p[1] / 2];
}
