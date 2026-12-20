// Enums (tests/enums.test.ts): numeric (automatic, explicit, computed), const enum, string enums, the reverse
// key, as types of parameters, fields and union tags, and in switch.
export enum Dir {
  Up,
  Down,
  Left = 10,
  Right,
}

export const enum Bits {
  A = 1 << 0,
  B = 1 << 1,
  AB = A | B,
  C = ~A,
  D = Bits.B * 3,
}

export enum Color {
  Red = 'red',
  Green = 'gr' + 'een',
  Blue = `blue`,
}

export enum Frac {
  Half = 0.5,
  Neg = -2.5,
  Big = 2 ** 40,
  Nan = 0 / 0,
  Inf = 1 / 0,
  Zero = 0,
  Continued,
}

export enum Dup {
  A = 1,
  B = 1,
  C,
}

export type Cell = { dir: Dir; color: Color; k: f64 };
export type Mov = { kind: Dir.Up; n: f64 } | { kind: Dir.Down; m: f64 };

export function step(d: Dir): f64 {
  switch (d) {
    case Dir.Up:
      return -1;
    case Dir.Down:
      return 1;
    case Dir.Left:
      return -10;
    default:
      return 10;
  }
}

export function sum(): f64 {
  return Dir.Up + Dir.Down * 2 + Dir.Left * 4 + Dir.Right * 8 + Frac.Continued;
}

/** i32 where needed: an integer member is an i32 literal. */
export function bits(x: i32): i32 {
  const m: i32 = Bits.AB;
  return ((x & m) | Bits.D) ^ Bits.C;
}

export function name(d: Dir): string {
  return Dir[d] ?? '?';
}

/** The reverse key of a number that is not a member: undefined (in a string, "undefined"). */
export function text(d: f64): string {
  return 'dir ' + Dir[d] + ' ' + (Dir[d] === undefined);
}

/** Two members with the same value: the reverse key is the last one. NaN: the key "NaN". */
export function inverses(): string {
  return Dup[Dup.A] + Dup[2] + Dup[Dup.C] + Frac[Frac.Nan] + Frac[-0] + Frac[Frac.Zero] + Frac[NaN];
}

export function color(c: Color): f64 {
  switch (c) {
    case Color.Red:
      return 1;
    case Color.Green:
      return 2;
    default:
      return c === Color.Blue ? 3 : 4;
  }
}

export function cell(d: Dir, c: Color): Cell {
  const x: Cell = { dir: d, color: c, k: Bits.AB };
  if (x.color === Color.Green) x.dir = Dir.Right;
  return x;
}

export function toStr(c: Color): string {
  return c + Color.Blue + c.length;
}

export function mov(d: Dir, v: f64): f64 {
  const m: Mov = d === Dir.Up ? { kind: Dir.Up, n: v } : { kind: Dir.Down, m: v * 2 };
  return m.kind === Dir.Up ? m.n : m.m;
}

export function fracs(): f64 {
  return Frac.Half + Frac.Neg + Frac.Big / 1e12 + (Frac.Nan === Frac.Nan ? 1 : 0) + (Frac.Inf > 1e308 ? 2 : 0) + 1 / Frac.Zero;
}

export function list(ds: Dir[]): f64 {
  let s = 0;
  for (const d of ds) s = s * 100 + d;
  return s;
}
