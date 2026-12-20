// On-device check: async functions (worker threads, Promise.all, the timer, console).
// checks/js/asynchronous.ts has the same text (checked by tests/rn-bench.test.ts): it is the JS reference.
async function wait(ms: f64): Promise<void> {
  await new Promise<void>((resolve) => setTimeout(resolve, ms));
}

async function work(n: i32, seed: f64): Promise<f64> {
  let s: f64 = seed;
  for (let i: i32 = 0; i < n; i++) s = s * 0.999999 + Math.sqrt(f64(i) + s);
  return s;
}

export async function compute(n: i32): Promise<f64> {
  return await work(n, 1);
}

export async function parallel(n: i32): Promise<f64> {
  const [a, b, c] = await Promise.all([work(n, 1), work(n, 2), work(n, 3)]);
  return a + b + c;
}

export async function sequential(n: i32): Promise<f64> {
  const a: f64 = await work(n, 1);
  const b: f64 = await work(n, 2);
  const c: f64 = await work(n, 3);
  return a + b + c;
}

export async function sleepFor(ms: f64): Promise<f64> {
  await wait(ms);
  return ms;
}

export async function withLog(k: i32): Promise<i32> {
  console.log('[XTR_CHECK] async console', k, 'before the wait');
  await wait(5);
  console.warn('[XTR_CHECK] async console', k, 'after the wait');
  return (k + 1) | 0;
}

export async function failsAsync(k: i32): Promise<f64> {
  await wait(1);
  if (k > 0) throw new RangeError('async ' + String(k));
  return 1;
}

export async function textAsync(s: string, n: i32): Promise<string> {
  await wait(1);
  return s.repeat(n);
}

export async function list(n: i32): Promise<f64[]> {
  return Array.from({ length: n }, (_, i) => f64(i) * 0.5);
}

export async function maybe(k: i32): Promise<f64 | undefined> {
  await wait(1);
  if (k > 0) return f64(k);
  return undefined;
}

export async function maybeNull(k: i32): Promise<string | null> {
  if (k > 0) return 'k' + String(k);
  return null;
}

export async function threeStates(k: i32): Promise<f64 | null | undefined> {
  if (k === 0) return undefined;
  if (k === 1) return null;
  return f64(k);
}
import { f64 } from '../../../../packages/xtrjs/types/runtime.ts';
