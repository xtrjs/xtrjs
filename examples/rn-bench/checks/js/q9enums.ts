// Ninth batch: enums (tests/fixtures/enums.ts) and their use from other files (q9enumsuses.xtr.ts, by name, renamed,
// `import * as` and through the barrel q9barrel.xtr.ts). checks/js/q9enums.ts has the same text.
export enum Q9Dir {
  Up,
  Down,
  Left = 10,
  Right,
}

export const enum Q9Bits {
  A = 1 << 0,
  B = 1 << 1,
  AB = A | B,
  C = ~A,
  D = Q9Bits.B * 3,
}

export enum Q9Color {
  Red = 'red',
  Green = 'gr' + 'een',
  Blue = `blue`,
}

export enum Q9Frac {
  Half = 0.5,
  Neg = -2.5,
  Big = 2 ** 40,
  Nan = 0 / 0,
  Inf = 1 / 0,
  Zero = 0,
  Continued,
}

export enum Q9Dup {
  A = 1,
  B = 1,
  C,
}

export type Q9Cell = { dir: Q9Dir; color: Q9Color; k: f64 };
export type Q9Mov = { kind: Q9Dir.Up; n: f64 } | { kind: Q9Dir.Down; m: f64 };

export function enStep(d: Q9Dir): f64 {
  switch (d) {
    case Q9Dir.Up:
      return -1;
    case Q9Dir.Down:
      return 1;
    case Q9Dir.Left:
      return -10;
    default:
      return 10;
  }
}

export function enSum(): f64 {
  return Q9Dir.Up + Q9Dir.Down * 2 + Q9Dir.Left * 4 + Q9Dir.Right * 8 + Q9Frac.Continued;
}

export function enBits(x: i32): i32 {
  const m: i32 = Q9Bits.AB;
  return ((x & m) | Q9Bits.D) ^ Q9Bits.C;
}

export function enName(d: Q9Dir): string {
  return Q9Dir[d] ?? '?';
}

export function enText(d: f64): string {
  return 'dir ' + Q9Dir[d] + ' ' + (Q9Dir[d] === undefined);
}

export function enInverses(): string {
  return Q9Dup[Q9Dup.A] + Q9Dup[2] + Q9Dup[Q9Dup.C] + Q9Frac[Q9Frac.Nan] + Q9Frac[-0] + Q9Frac[Q9Frac.Zero] + Q9Frac[NaN];
}

export function enColor(c: Q9Color): f64 {
  switch (c) {
    case Q9Color.Red:
      return 1;
    case Q9Color.Green:
      return 2;
    default:
      return c === Q9Color.Blue ? 3 : 4;
  }
}

/** A record with enum fields crosses the boundary (back, numbers and strings). */
export function inCell(d: Q9Dir, c: Q9Color): Q9Cell {
  const x: Q9Cell = { dir: d, color: c, k: Q9Bits.AB };
  if (x.color === Q9Color.Green) x.dir = Q9Dir.Right;
  return x;
}

/** A record with enum fields as a parameter. */
export function enFromCell(x: Q9Cell): string {
  return `${x.dir}/${x.color}/${x.k}/${enStep(x.dir)}`;
}

export function enString(c: Q9Color): string {
  return c + Q9Color.Blue + c.length;
}

export function enMov(d: Q9Dir, v: f64): f64 {
  const m: Q9Mov = d === Q9Dir.Up ? { kind: Q9Dir.Up, n: v } : { kind: Q9Dir.Down, m: v * 2 };
  return m.kind === Q9Dir.Up ? m.n : m.m;
}

export function enFracs(): f64 {
  return Q9Frac.Half + Q9Frac.Neg + Q9Frac.Big / 1e12 + (Q9Frac.Nan === Q9Frac.Nan ? 1 : 0) + (Q9Frac.Inf > 1e308 ? 2 : 0) + 1 / Q9Frac.Zero;
}

export function enList(ds: Q9Dir[]): f64 {
  let s = 0;
  for (const d of ds) s = s * 100 + d;
  return s;
}

/** Returns members (a number, a string) and arrays of them. */
export function enReturns(k: i32): Q9Dir {
  return k > 0 ? Q9Dir.Right : Q9Dir.Down;
}

export function enColors(k: i32): Q9Color[] {
  const out: Q9Color[] = [];
  for (let i: i32 = 0; i < k; i++) out.push(i % 3 === 0 ? Q9Color.Red : i % 3 === 1 ? Q9Color.Green : Q9Color.Blue);
  return out;
}

export function enMap(ds: Q9Dir[]): Map<Q9Dir, Q9Color> {
  const m = new Map<Q9Dir, Q9Color>();
  for (const d of ds) m.set(d, d === Q9Dir.Up ? Q9Color.Red : Q9Color.Blue);
  return m;
}
