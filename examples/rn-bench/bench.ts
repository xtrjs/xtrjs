// Measurement of Hermes (JS) against XTR over JSI.
// - The app code is the *.xtr.ts files in calc/, imported normally: in development they run as JS
//   and in production the Metro wrapper (packages/metro) replaces them with global.__xtr.<name>. This
//   file does NOT call global.__xtr: it only looks at it to record which implementation is running.
// - The JS reference is calc/js/ema.ts and rsi.ts (no suffix: Metro leaves them alone), with the same text as
//   calc/*.xtr.ts and examples/kernels/*.ts (checked by tests/rn-bench.test.ts) plus, at the end, the import of f64() from
//   packages/xtrjs/types/runtime.ts: outside a *.xtr.ts the prelude does not exist (TSN150).
import { ema as emaJs } from './calc/js/ema';
import { rsi as rsiJs } from './calc/js/rsi';
import { ema } from './calc/ema.xtr';
import { at, throws, sum, zeros } from './calc/probe.xtr';
import { rsi } from './calc/rsi.xtr';

type Fn = (values: Float64Array, period: number) => Float64Array;

const N = 1_000_000;
const PERIOD = 14;
const WARMUP = 2;
const RUNS = 5;
const CALLS = 1000;
const SMALL = 16;

export const PREFIX = '[XTR_BENCH]';
// console.log goes to os_log (simulator: `log stream`); __xtrOut (native bridge) goes to stdout, which is what
// `devicectl device process launch --console` collects on a real iPhone.
const out = (globalThis as unknown as { __xtrOut?: (s: string) => void }).__xtrOut;
export const log = (...xs: unknown[]) => {
  console.log(PREFIX, ...xs);
  out?.([PREFIX, ...xs.map(String)].join(' '));
};

// Same series as benchmarks/hermes.ts and benchmarks/bench.ts (LCG with seed 42).
function series(n: number): Float64Array {
  let seed = 42;
  const rand = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296;
  const values = new Float64Array(n);
  let v = 100;
  for (let i = 0; i < n; i++) values[i] = v += (rand() - 0.5) * 2;
  return values;
}

const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];

// Every element; two NaNs count as equal, the rest exact (including -0).
function firstDifference(a: Float64Array, b: Float64Array): string | null {
  if (!(b instanceof Float64Array)) return 'the native result is not a Float64Array';
  if (a.length !== b.length) return `length ${a.length} vs ${b.length}`;
  for (let i = 0; i < a.length; i++) {
    if (Number.isNaN(a[i]) && Number.isNaN(b[i])) continue;
    if (!Object.is(a[i], b[i])) return `index ${i}: js=${a[i]} app=${b[i]}`;
  }
  return null;
}

function measure(fn: Fn, values: Float64Array): { ms: number; runs: number[]; out: Float64Array } {
  for (let w = 0; w < WARMUP; w++) fn(values, PERIOD);
  const runs: number[] = [];
  let out = new Float64Array(0);
  for (let r = 0; r < RUNS; r++) {
    const t = performance.now();
    out = fn(values, PERIOD);
    runs.push(performance.now() - t);
  }
  return { ms: median(runs), runs, out };
}

// Cost per call with small arrays: batches of CALLS calls; median of RUNS batches.
function measureCalls(fn: Fn, values: Float64Array): number {
  for (let i = 0; i < CALLS; i++) fn(values, PERIOD);
  const batches: number[] = [];
  for (let r = 0; r < RUNS; r++) {
    const t = performance.now();
    for (let i = 0; i < CALLS; i++) fn(values, PERIOD);
    batches.push(performance.now() - t);
  }
  return (median(batches) / CALLS) * 1000; // µs per call
}

/** 'native' (native) if the export the app sees is the function from global.__xtr (the wrapper chose it); otherwise 'js'. */
export function implementation(name: string, fn: unknown): 'native' | 'js' {
  const xtr = (globalThis as unknown as { __xtr?: Record<string, unknown> }).__xtr;
  return xtr != null && xtr[name] === fn ? 'native' : 'js';
}

const IMPLEMENTATIONS = () => ({
  ema: implementation('ema', ema),
  rsi: implementation('rsi', rsi),
  at: implementation('at', at),
  sum: implementation('sum', sum),
  zeros: implementation('zeros', zeros),
});

function registerImpls(): Record<string, string> {
  const imp = IMPLEMENTATIONS();
  const installed = (globalThis as unknown as { __xtr?: unknown }).__xtr != null;
  log(`__DEV__=${typeof __DEV__ !== 'undefined' ? __DEV__ : '?'}; global.__xtr ${installed ? 'installed' : 'NOT installed'}`);
  for (const [k, v] of Object.entries(imp)) log(`implementation ${k}: ${v === 'native' ? 'native (global.__xtr, Rust over JSI)' : 'js (Hermes)'}`);
  return imp;
}

// Development: a light check (in debug Hermes the 1 M benchmark would be slow and tell nothing).
export function checkDev(): Record<string, unknown> {
  const imp = registerImpls();
  const v = series(8);
  const e = ema(v, 3);
  const r = rsi(v, 3);
  log(`ema(series(8), 3) = ${Array.from(e, (x) => x.toFixed(4)).join(' ')}`);
  log(`rsi(series(8), 3) = ${Array.from(r, (x) => x.toFixed(4)).join(' ')}`);
  const sameEma = firstDifference(emaJs(v, 3), e) ?? 'yes';
  const sameRsi = firstDifference(rsiJs(v, 3), r) ?? 'yes';
  log(`same as examples/: ema ${sameEma}, rsi ${sameRsi}`);
  return { mode: 'development', implementations: imp, ema: Array.from(e), rsi: Array.from(r), sameEma, sameRsi };
}

function testErrors(): Record<string, string> {
  const r: Record<string, string> = {};
  const cases: [string, () => unknown][] = [
    ['period_not_integer', () => ema(new Float64Array(4), 1.5)],
    ['period_out_of_range', () => ema(new Float64Array(4), 2 ** 31)],
    ['values_no_typed', () => ema([1, 2, 3] as unknown as Float64Array, 3)],
    ['values_int32', () => ema(new Int32Array(4) as unknown as Float64Array, 3)],
    // From JS a misaligned Float64Array cannot be created (byteOffset must be a multiple of 8), so
    // the bridge's alignment check is only defensive; here another array type is tested.
    ['values_float32', () => ema(new Float32Array(4) as unknown as Float64Array, 3)],
    // A Rust panic (index out of range) and a RangeError (negative length) from calc/probe.xtr.ts: they must arrive
    // as a JS exception, without aborting the app.
    ['panic_index', () => at(new Float64Array(3), 7)],
    ['panic_negative_length', () => zeros(-1)],
    ['arity', () => (ema as unknown as (x: Float64Array) => unknown)(new Float64Array(2))],
  ];
  for (const [k, f] of cases) {
    try {
      f();
      r[k] = 'no error';
    } catch (e) {
      r[k] = String((e as Error).message ?? e);
    }
  }
  // JS errors thrown by the XTR code (throw, or a negative length): natively they must arrive as an error of
  // the same class, with the same message, as in the JS version (no own message if it was created without one).
  const thrown: [string, () => unknown][] = [
    ['throw_range', () => throws(1)],
    ['throw_type_no_message', () => throws(2)],
    ['throw_negative_length', () => zeros(-1)],
  ];
  for (const [k, f] of thrown) {
    try {
      f();
      r[k] = 'no error';
    } catch (e) {
      const err = e as Error;
      const cls = err instanceof RangeError ? 'RangeError' : err instanceof TypeError ? 'TypeError' : err instanceof Error ? 'Error' : 'no-Error';
      r[k] = `${cls} name=${err.name} message=${JSON.stringify(err.message)} ownField=${Object.prototype.hasOwnProperty.call(err, 'message')}`;
    }
  }
  // A subarray with an aligned byteOffset is read without copying: it must give the same as the JS.
  const base = series(64);
  const sub = base.subarray(8, 40);
  r.subarray_identical = firstDifference(emaJs(sub, 5), ema(sub, 5)) ?? 'yes';
  r.after_panics_keeps_working = at(new Float64Array([1.5, 2.5]), 1) === 2.5 ? 'yes' : 'NO';
  return r;
}

// Many large outputs in a row: if the external ArrayBuffer were not freed (xtr_free_f64 from the
// MutableBuffer destructor), memory would grow by about 8 MB per call.
export function memoryStress(values: Float64Array, times: number): number {
  let s = 0;
  for (let i = 0; i < times; i++) s += rsi(values, PERIOD).length;
  return s;
}

export function execute(): Record<string, unknown> {
  const imp = registerImpls();
  // Local references to the imports: in production Metro uses inlineRequires and every use of an import
  // inside a function is a call to require() (~0.06 µs measured), which would pollute the cost per call.
  const app = { ema, rsi, at, sum };
  const label = (n: 'ema' | 'rsi') => (imp[n] === 'native' ? 'XTR over JSI' : 'JS via wrapper (fallback, no native)');
  const hermes = (globalThis as unknown as { HermesInternal?: { getRuntimeProperties?: () => Record<string, string> } }).HermesInternal;
  const props = hermes?.getRuntimeProperties?.() ?? {};

  const values = series(N);
  // [name, JS reference (examples/), what the app imports (calc/*.xtr.ts)]
  const functions: ['ema' | 'rsi', Fn, Fn][] = [
    ['ema', emaJs, app.ema],
    ['rsi', rsiJs, app.rsi],
  ];
  const results: Record<string, unknown> = {};
  for (const [name, js, native] of functions) {
    const a = measure(js, values);
    log(`${name} JS (Hermes): ${a.ms.toFixed(2)} ms (runs ${a.runs.map((x) => x.toFixed(2)).join(', ')})`);
    const b = measure(native, values);
    log(`${name} ${label(name)}: ${b.ms.toFixed(2)} ms (runs ${b.runs.map((x) => x.toFixed(2)).join(', ')})`);
    const diff = firstDifference(a.out, b.out);
    log(`${name} identical results: ${diff === null ? 'yes' : 'NO, ' + diff}`);
    results[name] = {
      implementation: imp[name],
      jsMs: a.ms,
      nativeMs: b.ms,
      speedup: a.ms / b.ms,
      identical: diff === null,
      difference: diff,
      jsRuns: a.runs,
      nativeRuns: b.runs,
    };
  }

  const small = series(SMALL);
  const calls: Record<string, unknown> = { elements: SMALL, callsPerBatch: CALLS, batches: RUNS };
  for (const [name, js, native] of functions) {
    const usJs = measureCalls(js, small);
    const usNative = measureCalls(native, small);
    calls[name] = { jsUsPerCall: usJs, nativeUsPerCall: usNative };
    log(`${name} with ${SMALL} elements: JS ${usJs.toFixed(3)} µs/call, ${label(name)} ${usNative.toFixed(3)} µs/call`);
  }

  // Cost of crossing JSI with almost no work: scalars (sum) and an input array without an array output (at).
  const sumJs = (a: number, b: number) => (a + b) | 0;
  const atJs = (v: Float64Array, i: number) => v[i];
  const crossings: [string, Fn, Fn][] = [
    ['sum_i32', () => sumJs(1, 2) as unknown as Float64Array, () => app.sum(1, 2) as unknown as Float64Array],
    ['at_16', (v) => atJs(v, 3) as unknown as Float64Array, (v) => app.at(v, 3) as unknown as Float64Array],
  ];
  for (const [name, js, native] of crossings) {
    const usJs = measureCalls(js, small);
    const usNative = measureCalls(native, small);
    calls[name] = { jsUsPerCall: usJs, nativeUsPerCall: usNative };
    log(`${name}: JS ${usJs.toFixed(3)} µs/call, app (${implementation(name === 'sum_i32' ? 'sum' : 'at', name === 'sum_i32' ? sum : at)}) ${usNative.toFixed(3)} µs/call`);
  }

  // Bridge errors and memory stress: they only make sense with the native code installed.
  let errors: Record<string, string> = {};
  if (Object.values(imp).every((x) => x === 'native')) {
    errors = testErrors();
    for (const [k, v] of Object.entries(errors)) log(`error ${k}: ${v}`);
    const STRESS = 200;
    const t0 = performance.now();
    memoryStress(values, STRESS);
    log(`memory stress: ${STRESS} outputs of ${N} f64 (${((STRESS * N * 8) / 1e6).toFixed(0)} MB in total) in ${(performance.now() - t0).toFixed(0)} ms`);
  } else {
    log('no native code: skipping the bridge error tests and the memory stress');
  }

  return {
    implementations: imp,
    motor: { hermes: Boolean(hermes), ...props },
    dev: typeof __DEV__ !== 'undefined' ? __DEV__ : null,
    n: N,
    period: PERIOD,
    warmups: WARMUP,
    runs: RUNS,
    results,
    calls,
    errors,
  };
}
