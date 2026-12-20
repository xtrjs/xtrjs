// The prelude cases outside *.xtr.ts (TSN150), shared by the Babel, Vitest and ESLint tests.

// Uses as a value: each one, with its line and column (1-based).
export const VALUES = `const a = i32(2.5);
const b = f64(1) + 1;
const f = i32;
const t = typeof i32 === 'function';
const o = { i32 };
const c = (i32 as any)(1);
const d = [f64];
export const e = new (f64 as any)(1);
`;
export const EXPECTED_VALUES: [number, number, string][] = [
  [1, 11, 'i32'],
  [2, 11, 'f64'],
  [3, 11, 'i32'],
  [4, 18, 'i32'],
  [5, 13, 'i32'],
  [6, 12, 'i32'],
  [7, 12, 'f64'],
  [8, 23, 'f64'],
];

// Types and names that are not the global: nothing.
export const VALID = `type T = typeof i32;
type U = { n: i32; xs: Array<f64>; f: (x: f64) => i32 };
interface I { k: i32; [i32: string]: f64 }
const a: i32 = 1 as i32;
const b = <T extends f64>(x: T): Array<i32> => [x as unknown as i32];
const o = { i32: 1, f64() { return 2; } };
const p = o.i32 + o.f64();
class C { i32 = 1; f64(): i32 { return this.i32; } }
function g(i32: number): f64 { return i32 + 1; }
function h(): number { function f64(x: number): number { return x; } return f64(1); }
const k = ((): number => { const i32 = (x: number): number => x | 0; return i32(3.5); })();
export type { T, U, I };
export { a, b, p, C, g, h, k };
`;
