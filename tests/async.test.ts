// Async functions: the compiler (what is accepted and what is TSN010), the generated Rust, and the thread
// dispatch through the registry with a fake JS thread (tests/c/async_test.cpp over packages/xtrjs/cpp/xtr_async.h), compared with the
// same function run as JS in Node.
import '../packages/xtrjs/types/runtime.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { compileCrate } from '../packages/xtrjs/src/compiler/project.ts';
import { PRELUDE_PATH } from '../packages/xtrjs/src/compiler/frontend.ts';
import { emit } from './support.ts';
import { analyze } from '../packages/xtrjs/src/compiler/xtr-file.ts';
import * as A from './fixtures/async.ts';

const root = fileURLToPath(new URL('..', import.meta.url));
const CPP = join(root, 'packages/xtrjs/cpp');
const FIXTURE = join(root, 'tests/fixtures/async.ts');

const diags = (src: string) => analyze(join(mkdtempSync(join(tmpdir(), 'tsn-')), 'a.xtr.ts'), src).diagnostics;
const codes = (src: string) => diags(src).map((d) => d.code);

// ---- compiler ----

test('async function with Promise<T> compiles to a plain Rust function; await of another async is a call', () => {
  const r = emit(`
async function twice(x: f64): Promise<f64> { return x * 2; }
export async function f(x: f64): Promise<f64> { const y: f64 = await twice(x); return (await twice(y)) + 1; }
export async function g(): Promise<void> { await f(1); }`);
  assert.deepEqual(r.diagnostics, []);
  assert.match(r.code, /pub fn f\(mut x: f64\) -> f64 \{/);
  assert.match(r.code, /twice\(x\)/);
  assert.match(r.code, /pub fn g\(\) \{/);
});

test('TSN010: what cannot be done with async/await', () => {
  const cases: [string, string][] = [
    ['export async function f(x: f64): Promise<f64> { return await Promise.resolve(x); }', 'Promise.resolve'],
    ['export async function f(x: f64): Promise<f64> { return await x; }', 'await of a value'],
    ['async function g(x: f64): Promise<f64> { return x; }\nexport function f(x: f64): f64 { g(x); return x; }', 'call without await'],
    ['async function g(x: f64): Promise<f64> { return x; }\nexport async function f(x: f64): Promise<f64> { return g(x); }', 'return without await'],
    ['export async function f(a: Float64Array): Promise<void> { a[0] = 1; }', 'export async that writes an array'],
    ['export function f(a: Float64Array): f64 { return a.map(async (v) => v).length; }', 'arrow async'],
    ['async function g(x: f64): Promise<f64> { return x; }\nexport async function f(x: f64): Promise<f64> { return await Promise.race([g(x), g(x)]); }', 'Promise.race'],
    ['async function g(x: f64): Promise<f64> { return x; }\nexport async function f(x: f64): Promise<f64> { const [a] = await Promise.all([g(x++)]); return a; }', 'argument with side effects in Promise.all'],
    ['async function g(x: f64): Promise<f64> { return x; }\nexport async function f(x: f64): Promise<f64> { const [a] = await Promise.all([g(x), 1]); return a; }', 'element that is not an async call'],
    ['export async function f(x: f64): Promise<void> { await new Promise<void>((r) => setTimeout(() => r(), x)); }', 'callback in setTimeout'],
    ['export async function f(x: f64): Promise<void> { const v: f64 = await new Promise<f64>((r) => setTimeout(r, x)); }', 'wait used as a value'],
    ['export function f(x: f64): Promise<f64> { return f(x); }', 'Promise without async'],
  ];
  assert.ok(codes('export function f(x: f64): f64 { await f(x); return x; }').includes('TS1308'), 'await outside async: TypeScript reports it');
  for (const [src, what] of cases) assert.ok(codes(src).includes('TSN010'), `${what}: ${JSON.stringify(diags(src))}`);
});

test('the prelude setTimeout merges with lib.dom, @types/node and React Native (the app tsc)', async () => {
  const ts = (await import('typescript')).default;
  const dir = mkdtempSync(join(tmpdir(), 'tsn-'));
  const file = join(dir, 'a.ts');
  writeFileSync(file, 'export async function f(ms: f64): Promise<void> { await new Promise<void>((r) => setTimeout(r, ms)); setTimeout(() => {}, 1); }\n');
  const rn = join(root, 'examples/rn-bench/node_modules/react-native/src/types/globals.d.ts');
  const files = [PRELUDE_PATH, file, join(root, 'node_modules/@types/node/index.d.ts'), ...(existsSync(rn) ? [rn] : [])];
  const program = ts.createProgram(files, { strict: true, noEmit: true, skipLibCheck: false, types: [], lib: ['lib.dom.d.ts', 'lib.es2022.d.ts'], moduleResolution: ts.ModuleResolutionKind.Bundler, module: ts.ModuleKind.ESNext });
  const diags = ts.getPreEmitDiagnostics(program).filter((d) => d.file?.fileName === PRELUDE_PATH || d.file?.fileName === file);
  assert.deepEqual(diags.map((d) => ts.flattenDiagnosticMessageText(d.messageText, '\n')), []);
});

// ---- through the registry, with threads ----

function compile(): string {
  const out = mkdtempSync(join(tmpdir(), 'xtr-async-'));
  const r = compileCrate([FIXTURE], out, { jsi: true });
  assert.deepEqual(r.diagnostics, []);
  const b = spawnSync('cargo', ['build', '--release', '--lib', '--quiet'], { cwd: out, encoding: 'utf8' });
  assert.equal(b.status, 0, b.stderr);
  const bin = join(out, 'async_test');
  const cc = spawnSync('xcrun', ['clang++', '-std=c++20', '-Wall', '-Werror', '-O1', '-I', CPP, join(root, 'tests/c/async_test.cpp'), join(out, 'target/release/libxtr_out.a'), '-o', bin], { encoding: 'utf8' });
  assert.equal(cc.status, 0, cc.stderr);
  return bin;
}
let binary: string | undefined;
const bin = () => (binary ??= compile());

function run(args: string[], input = ''): string[] {
  const r = spawnSync(bin(), args, { input, encoding: 'utf8', timeout: 60_000 });
  assert.equal(r.status, 0, `exited with ${r.status} / ${r.signal}: ${r.stderr}`);
  return r.stdout.trim().split('\n');
}

const bits = (x: number) => new DataView(new Float64Array([x]).buffer).getBigUint64(0, true).toString(16).padStart(16, '0');
const hex = (x: number) => (Number.isNaN(x) ? 'n:nan' : `n:${bits(x)}`);
function serializes(v: unknown): string {
  if (v === undefined) return 'u';
  if (typeof v === 'number') return hex(v);
  if (typeof v === 'boolean') return `b:${v ? 1 : 0}`;
  if (typeof v === 'string') return `s:${Buffer.from(v, 'utf8').toString('hex')}`;
  if (ArrayBuffer.isView(v)) {
    const ta = v as unknown as { constructor: { name: string }; length: number; [i: number]: number };
    return `a:${ta.constructor.name}:${Array.from({ length: ta.length }, (_, i) => hex(ta[i])).join(',')}`;
  }
  return `r:{${Object.entries(v as object).map(([k, x]) => `${k}=${serializes(x)}`).join(',')}}`;
}
/** A nested result (UTF-16 strings, Array, Map, Set and records with them), as async_test writes it. */
function serializeRes(v: unknown): string {
  if (typeof v === 'string') return `s16:${Array.from({ length: v.length }, (_, i) => v.charCodeAt(i).toString(16)).join('.')}`;
  if (Array.isArray(v)) return `l[${v.map(serializeRes).join(',')}]`;
  if (v instanceof Set) return `t[${[...v].map(serializeRes).join(',')}]`;
  if (v instanceof Map) return `m[${[...v].map(([k, x]) => `${serializeRes(k)}=>${serializeRes(x)}`).join(',')}]`;
  if (typeof v === 'object' && v !== null && !ArrayBuffer.isView(v)) return `r:{${Object.entries(v).map(([k, x]) => `${k}=${serializeRes(x)}`).join(',')}}`;
  return serializes(v);
}
/** A nested argument (async_test's v: format). */
class Nested {
  readonly v: unknown;
  constructor(v: unknown) {
    this.v = v;
  }
}
function nested(v: unknown): string {
  if (typeof v === 'number') return bits(v);
  if (typeof v === 'boolean') return bits(v ? 1 : 0);
  if (typeof v === 'string') return `"${Array.from({ length: v.length }, (_, i) => v.charCodeAt(i).toString(16)).join('.')}"`;
  if (Array.isArray(v) || v instanceof Set) return `[${[...v].map(nested).join(',')}]`;
  if (v instanceof Map) return `[${[...v].flat().map(nested).join(',')}]`;
  return `{${Object.values(v as object).map(nested).join(',')}}`;
}
const CODE: Record<string, number> = { Error: 2, EvalError: 3, RangeError: 4, ReferenceError: 5, SyntaxError: 6, TypeError: 7, URIError: 8 };

/** An argument on an async_test line. */
function arg(v: unknown): string {
  if (v instanceof Nested) return `v:${nested(v.v)}`;
  if (typeof v === 'number') return `f64:${bits(v)}`;
  if (v instanceof Float64Array) return `arr:4:${Array.from(v, bits).join(',')}`;
  const p = v as A.Point;
  return `rec:${bits(p.x)},${p.n},${p.ok ? 1 : 0}`;
}
const i32 = (n: number) => ({ i32: n });
const line = (fn: string, args: unknown[]) => [fn, ...args.map((a) => (typeof a === 'object' && a !== null && 'i32' in a ? `i32:${(a as { i32: number }).i32}` : arg(a)))].join(' ');
const jsValue = (a: unknown) => (a instanceof Nested ? a.v : typeof a === 'object' && a !== null && 'i32' in a ? (a as { i32: number }).i32 : a);

/** Runs the calls in JS (Node) with a test console that can throw on call k. */
async function inJs(calls: [string, unknown[]][], throwAt = 0, cls = 'Error') {
  const lines: string[] = [];
  const c = console as unknown as Record<string, (...a: unknown[]) => void>;
  const methods = ['log', 'info', 'warn', 'error', 'debug'];
  const orig = Object.fromEntries(methods.map((m) => [m, c[m]]));
  let n = 0;
  for (const m of methods) {
    c[m] = (...args: unknown[]) => {
      lines.push(['console', m, ...args.map(serializes)].join('|'));
      if (++n === throwAt) throw new (globalThis as unknown as Record<string, new (m: string) => Error>)[cls]('console failed');
    };
  }
  try {
    const res: string[] = [];
    for (const [i, [fn, args]] of calls.entries()) {
      try {
        const v = await (A as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>)[fn](...args.map(jsValue));
        res.push(`${i} ok ${serializeRes(v)}`);
      } catch (e) {
        res.push(throwAt ? `${i} thrown ${(e as Error).constructor.name}` : `${i} err ${CODE[(e as Error).constructor.name]} ${(e as Error).message || '(null)'}`);
      }
    }
    return { lines, res };
  } finally {
    for (const m of methods) c[m] = orig[m];
  }
}

test('every async export carries XTR_FN_ASYNC in the registry', () => {
  const l = run(['list']);
  assert.ok(l.includes('sum 1') && l.includes('parallel 1'), l.join('\n'));
  assert.ok(!l.some((x) => x.startsWith('total ') || x.startsWith('sleep ')), 'internal functions are not exported');
});

test('native on worker threads = JS: values, arrays, records, errors (class and message), Promise.all and waits', async () => {
  const a = new Float64Array([1, 2.5, -0, 4, 8, 16]);
  const calls: [string, unknown[]][] = [
    ['sum', [a]],
    ['sum', [new Float64Array(0)]],
    ['scale', [a, -2]],
    ['bytes', [i32(5)]],
    ['point', [1.5, i32(2147483647)]],
    ['point', [-0, i32(0)]],
    ['moves', [{ x: 1, n: 7, ok: true }, 0.25]],
    ['root', [9]],
    ['root', [-1]],
    ['noMessage', []],
    ['nothing', []],
    ['parallel', [a, 5]],
    ['series', [a, 5]],
    ['firstError', [6]],
    ['firstError', [4]],
    ['firstError', [5.5]],
    ['catchAll', [4]],
    ['catchAll', [-1]],
    ['catchAll', [-3]],
    ['four', [new Float64Array([1, 2, 3, 4, 5, 6, 7, 8, 9])]],
    ['sleepFor', [3]],
  ];
  const js = await inJs(calls);
  const native = run(['run'], calls.map(([f, x]) => line(f, x)).join('\n') + '\n');
  assert.deepEqual(native, js.res);
});

test('native on worker threads = JS with strings, Array, Map, Set and nested records, also in Promise.all', async () => {
  const v = (x: unknown) => new Nested(x);
  const leg = { id: 7, pts: [{ x: 1.5, n: -2, ok: true }], labels: ['a', '\uD800', ''] };
  const calls: [string, unknown[]][] = [
    ['chunks', [v('one,two,,😀'), v(',')]],
    ['chunks', [v(''), v('')]],
    ['chunks', [v('a\uDC00b'), v('')]],
    ['unite', [v(['x', 'ñ', '\uD83D', '']), i32(3)]],
    ['unite', [v([]), i32(-1)]],
    ['count', [v(new Map([[1, [1, 2.5]], [NaN, [9]], [-0, []], [3, [-1, -0]]])), v(new Set([3, 0, 1]))]],
    ['count', [v(new Map()), v(new Set())]],
    ['keys', [v(new Map([[5, true], [-1, false], [2, true]]))]],
    ['lengthen', [v(leg), { x: -0, n: 3, ok: false }]],
    ['lengthen', [v({ id: 2147483647, pts: [], labels: [] }), { x: NaN, n: 0, ok: true }]],
    ['inParallel', [v(['ab', '😀']), v([]), v([[1, 5, -2], [], [NaN, 1]])]],
    ['groupBy', [v(new Map([['a', 'x'], ['', '\uD800'], ['é', 'y'], ['b', '']])), v({ name: 'a', n: 4 }), v(new Set(['é']))]],
    ['groupBy', [v(new Map()), v({ name: '', n: -1 }), v(new Set())]],
    ['mapsInParallel', [v(new Map([[1, [1, 2.5]], [NaN, [9]], [-0, []], [3, [-1, -0]]])), v(new Set([3, 0, 1]))]],
    ['mapsInParallel', [v(new Map()), v(new Set())]],
    ['textsInParallel', [v(new Map([['a', ['x', 'y']], ['', []], ['\uD800', ['😀']], ['é', ['']]])), v(new Set(['é', '', 'zz']))]],
    ['textsInParallel', [v(new Map()), v(new Set())]],
  ];
  const js = await inJs(calls);
  const native = run(['run'], calls.map(([f, x]) => line(f, x)).join('\n') + '\n');
  assert.deepEqual(native, js.res);
});

test('Map and Set pass to Promise.all threads (TsnMap/TsnSet are Send and Sync)', () => {
  const g = 'async function g(m: Map<i32, f64>): Promise<f64> { return f64(m.size); }\n';
  assert.deepEqual(codes(`${g}export async function f(m: Map<i32, f64>): Promise<f64> { const [a, b] = await Promise.all([g(m), g(m)]); return a + b; }`), []);
  const h = 'async function h(x: f64): Promise<Set<f64>> { return new Set([x]); }\n';
  assert.deepEqual(codes(`${h}export async function f(x: f64): Promise<f64> { const [s] = await Promise.all([h(x)]); return f64(s.size); }`), []);
  // A parameter the function mutates is still out: the calls run in parallel.
  const c = 'async function c(m: Map<i32, f64>): Promise<f64> { m.set(1, 1); return 0; }\n';
  assert.ok(codes(`${c}export async function f(): Promise<f64> { const m = new Map<i32, f64>(); const [a] = await Promise.all([c(m)]); return a; }`).includes('TSN010'));
  // Outside Promise.all, an async export does take and return Map and Set (they are decoded on the worker thread).
  // With string keys too (TsnStr shares its units through an Arc).
  const gs = 'async function gs(m: Map<string, string>, s: Set<string>): Promise<f64> { return f64(m.size) + f64(s.size); }\n';
  assert.deepEqual(codes(`${gs}export async function f(m: Map<string, string>, s: Set<string>): Promise<f64> { const [a, b] = await Promise.all([gs(m, s), gs(m, s)]); return a + b; }`), []);
  assert.deepEqual(codes('export async function f(m: Map<i32, f64>): Promise<Set<i32>> { const s = new Set<i32>(); for (const k of m.keys()) s.add(k); return s; }'), []);
});

test('`!` on undefined rejects with the XTR TypeError (not a panic)', () => {
  const r = spawnSync(bin(), ['run'], { input: 'outside arr:4: i32:3\n', encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.trim(), '0 err 7 XTR: non-null assertion failed: m.get(i)! is undefined (async.ts:60)');
});

test('console in an async function goes back to the JS thread, in order, with the same arguments', async () => {
  const calls: [string, unknown[]][] = [['speaks', [i32(3)]]];
  const js = await inJs(calls);
  const native = run(['run'], line('speaks', [i32(3)]) + '\n');
  assert.deepEqual(native, [...js.lines, ...js.res]);
  // A record with string fields (and a standalone string) from the worker thread.
  const calls2: [string, unknown[]][] = [['speakCard', [new Nested('ñandú'), i32(2)]]];
  const js2 = await inJs(calls2);
  assert.deepEqual(run(['run'], line('speakCard', [new Nested('ñandú'), i32(2)]) + '\n'), [...js2.lines, ...js2.res]);
});

test('a console that throws in an async function: an XTR catch catches it; otherwise the Promise rejects with it', async () => {
  // TypeError: catches() catches it and returns -1.
  const js1 = await inJs([['catches', [2]]], 1, 'TypeError');
  assert.deepEqual(js1.res, [`0 ok ${hex(-1)}`]);
  const n1 = run(['run', '--throw', '1', String(CODE.TypeError)], line('catches', [2]) + '\n');
  assert.deepEqual(n1, [...js1.lines, ...js1.res]);
  // Error: catches() rethrows it; the bridge rejects with the saved exception 1 (the same one, of class Error).
  const js2 = await inJs([['catches', [2]]], 1, 'Error');
  assert.deepEqual(js2.res, ['0 thrown Error']);
  const n2 = run(['run', '--throw', '1', String(CODE.Error)], line('catches', [2]) + '\n');
  assert.deepEqual(n2, [...js2.lines, `0 host 1 ${CODE.Error}`]);
});

test('many calls at once (2000) all finish with their result', () => {
  assert.deepEqual(run(['many', '2000']), ['many ok 2000']);
});

test('Promise.all runs in parallel on the pool; consecutive awaits, in series', () => {
  const l = run(['timing', '150']);
  const [p, s] = l[l.length - 1].split(' ').slice(1).map(Number);
  assert.ok(p >= 150 && p < 260, `parallel ${p} ms`);
  assert.ok(s >= 300, `series ${s} ms`);
});

test('runtime teardown with tasks running, queued and waiting for the console: nothing returns to JS, nothing hangs', () => {
  assert.deepEqual(run(['teardown', 'drop']), ['teardown delivered 0 joined']);
  assert.deepEqual(run(['teardown', 'flag']), ['teardown delivered 0 joined']);
});

test('toUpperCase/normalize from a worker thread: the platform function on that thread (Android: JNI); without it, the JS thread; without a runtime, an error', () => {
  // Worker threads used to lack string_op and native code used Rust's tables (different from the engine's).
  assert.deepEqual(run(['jsString', 'platform']), ['jsString 0 P21<241>x 0']);
  assert.deepEqual(run(['jsString', 'js']), ['jsString 0 J21<241>x 1']);
  assert.deepEqual(run(['jsString', 'dead']), ['jsString 9 - 0']); // XTR_OTHER_VALUE: native code panics
});

// Calls with nested values (task memory, output arena taken on the worker thread and released on the JS thread).
const NESTED = [
  line('chunks', [new Nested('a,b,😀'), new Nested(',')]),
  line('lengthen', [new Nested({ id: 1, pts: [{ x: 1, n: 2, ok: true }], labels: ['x'] }), { x: 2, n: 3, ok: false }]),
  line('count', [new Nested(new Map([[1, [1, 2]]])), new Nested(new Set([1]))]),
  line('inParallel', [new Nested(['ab']), new Nested(['c']), new Nested([[1, 2]])]),
  line('mapsInParallel', [new Nested(new Map([[1, [1, 2]], [3, [4]]])), new Nested(new Set([1, 3]))]),
].join('\n') + '\n';

test('ThreadSanitizer and AddressSanitizer: no races or invalid accesses (runtime teardown, many calls, Promise.all)', { skip: process.env.XTR_SKIP_SANITIZERS === '1' }, () => {
  const out = mkdtempSync(join(tmpdir(), 'xtr-async-san-'));
  const lib = join(bin(), '..', 'target/release/libxtr_out.a');
  for (const san of ['thread', 'address']) {
    const b = join(out, `async_${san}`);
    const cc = spawnSync('xcrun', ['clang++', '-std=c++20', '-g', '-O1', `-fsanitize=${san}`, '-I', CPP, join(root, 'tests/c/async_test.cpp'), lib, '-o', b], { encoding: 'utf8' });
    assert.equal(cc.status, 0, cc.stderr);
    for (const [args, input] of [[['jsString', 'js'], ''], [['teardown', 'drop'], ''], [['teardown', 'flag'], ''], [['many', '300'], ''], [['run'], 'four arr:4:3ff0000000000000,4000000000000000\nspeaks i32:2\nfirstError f64:4010000000000000\n' + NESTED]] as const) {
      const r = spawnSync(b, [...args], { input, encoding: 'utf8', timeout: 60_000 });
      assert.equal(r.status, 0, `${san} ${args.join(' ')}: ${r.stderr}`);
      assert.ok(!/WARNING: ThreadSanitizer|ERROR: AddressSanitizer/.test(r.stderr), `${san} ${args.join(' ')}: ${r.stderr}`);
    }
  }
});

test('JS fallback: the bundle wrapper picks the native of an async export just like a sync one; under Jest the async function remains', async () => {
  const { transformSource } = await import('../packages/xtrjs/src/transform.ts');
  const { readFileSync } = await import('node:fs');
  const src = readFileSync(FIXTURE, 'utf8');
  const prod = transformSource('/app/async.xtr.ts', src, { dev: false })!;
  assert.match(prod, /^ {7}async function parallel\(/m);
  assert.match(prod, /__xtrPick\("parallel", parallel\)/);
  const dev = transformSource('/app/async.xtr.ts', src, { dev: true })!;
  assert.match(dev, /export async function parallel\(/);
});
