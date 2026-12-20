// Runtime definitions of f64() and i32() for running the .ts files uncompiled (Node, Bun, Hermes).
// They reproduce the semantics of the generated Rust: i32() truncates, saturates and turns NaN into 0.
// `import 'xtrjs/runtime'` defines them as globals (for *.xtr.ts files that run as they are); in a regular file,
// use `import { i32, f64 } from 'xtrjs/runtime'` (the type and the function): there the global does not exist (TSN150).
const g = globalThis as any;
g.f64 = (x: number): number => x;
g.i32 = (x: number): number =>
  Number.isNaN(x) ? 0 : Math.max(-2147483648, Math.min(2147483647, Math.trunc(x))) + 0; // + 0 turns -0 into 0

export type f64 = number;
export type i32 = number;
export const f64: (x: number) => f64 = g.f64;
export const i32: (x: number) => i32 = g.i32;
