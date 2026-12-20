// On-device check: undefined and null through the bridge (optional and default parameters, optional
// fields, null versus undefined; ABI codes 37–39).
// checks/js/optionals.ts has the same text (checked by tests/rn-bench.test.ts): it is the JS reference.
export type CkNote = { id: i32; value?: f64; weight: f64 | null; label: string[] | undefined };

export function withOptional(x: f64, k?: f64): string {
  return k === undefined ? 'x=' + String(x) + ' no k' : 'x=' + String(x) + ' k=' + String(k);
}

export function withDefault(x: f64, k: f64 = 2, j: f64 = k + 1): f64 {
  return x * k + j;
}

export function readNote(n: CkNote): string {
  const v: string = n.value === undefined ? 'undefined' : String(n.value);
  const p: string = n.weight === null ? 'null' : String(n.weight);
  const e: string = n.label === undefined ? 'undefined' : n.label.join('+');
  return String(n.id) + '|' + v + '|' + p + '|' + e;
}

export function createNote(id: i32, v: f64 | undefined, p: f64 | null): CkNote {
  return { id, value: v, weight: p, label: id > 0 ? ['a', 'b'] : undefined };
}

export function state(x: f64 | null | undefined): i32 {
  if (x === undefined) return 0;
  if (x === null) return 1;
  return 2;
}

export function undefinedOnly(x: f64 | undefined): i32 {
  return x === undefined ? 0 : 2;
}

export function nullOnly(x: string | null): string {
  return x === null ? 'null' : x;
}

export function countHoles(xs: (f64 | undefined)[]): i32 {
  let n: i32 = 0;
  for (const x of xs) if (x === undefined) n = (n + 1) | 0;
  return n;
}

export function optionalMap(n: i32): Map<i32, f64 | null> {
  const m = new Map<i32, f64 | null>();
  for (let i: i32 = 0; i < n; i++) m.set(i, ((i % 2) | 0) === 0 ? null : f64(i));
  return m;
}

export function returnsOptional(k: i32): f64 | undefined {
  if (k > 0) return f64(k) / 2;
}

export function returnsNull(k: i32): string | null {
  return k > 0 ? 'v' + String(k) : null;
}

export function returnsThree(k: i32): f64 | null | undefined {
  if (k === 0) return undefined;
  if (k === 1) return null;
  return f64(k);
}

export function optionalChain(xs: f64[] | undefined, i: i32): f64 {
  return xs?.[i] ?? -1;
}
import { f64 } from '../../../../packages/xtrjs/types/runtime.ts';
