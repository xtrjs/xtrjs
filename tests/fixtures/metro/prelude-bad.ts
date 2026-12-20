// Plain file (no .xtr.ts suffix) that uses the prelude's i32() as a value: it does not exist there (TSN150). As a type, it is fine.
export function truncate(x: number): i32 {
  return i32(x);
}
