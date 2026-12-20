// console.log/info/warn/error/debug in a .xtr.ts. In JS it is the runtime's console; in native code, the Rust code
// calls back into that same console through the ABI host (XtrHost: the JSI installer converts the arguments
// and calls globalThis.console[method]). This checks that the argument list is the same in both.
import '../packages/xtrjs/types/runtime.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cargoCheck, emit } from './support.ts';
import { loadProgram, PRELUDE_PATH } from '../packages/xtrjs/src/compiler/frontend.ts';
import { checkSubset } from '../packages/xtrjs/src/compiler/subset.ts';
import { compileCrate } from '../packages/xtrjs/src/compiler/project.ts';
import { fails, registers } from './fixtures/console.ts';

const root = fileURLToPath(new URL('..', import.meta.url));
const CPP = join(root, 'packages/xtrjs/cpp');
const FIXTURE = join(root, 'tests/fixtures/console.ts');
const EMA = join(root, 'examples/kernels/ema.ts');

function subset(source: string) {
  const dir = mkdtempSync(join(tmpdir(), 'tsn-'));
  const file = join(dir, 'prog.ts');
  writeFileSync(file, source);
  const { program, diagnostics } = loadProgram([file]);
  return [...diagnostics, ...checkSubset(program)];
}

// ---- compiler ----

test('console.log with numbers, booleans, text literals, arrays and records: host call, no diagnostics', () => {
  const r = emit(`type P = { x: f64; n: i32 };
export function f(x: f64, k: i32, a: Float64Array, p: P): void {
  console.log('x =', x, k, x > 0, a, p);
  console.warn(a.subarray(1));
  console.error();
}`);
  assert.deepEqual(r.diagnostics, []);
  assert.match(r.code, /tsn_console::call\(0, /);
  assert.match(r.code, /tsn_console::call\(2, /);
  assert.match(r.code, /tsn_console::call\(3, &\[\]\)/);
  assert.match(r.code, /tsn_console::s\("x ="\)/);
  assert.match(r.code, /pub const tsn_console_used: bool = true;/);
  assert.ok(cargoCheck(r.code).ok, cargoCheck(r.code).stderr);
});

test('without console, the registry does not publish set_host (tsn_console_used = false)', () => {
  const r = emit('export function f(x: f64): f64 { return x; }');
  assert.deepEqual(r.diagnostics, []);
  assert.match(r.code, /pub const tsn_console_used: bool = false;/);
});

test('console with strings: literals, variables, templates and lone surrogates (UTF-16)', () => {
  assert.deepEqual(subset("export function f(): void { console.log('a', `b`); }"), []);
  const r = emit("export function f(x: f64, s: string): void { const t: string = 'a' + s; console.log(`x = ${x}`, t, s, '\\uD800'); }");
  assert.deepEqual(r.diagnostics, []);
  assert.match(r.code, /tsn_console::s16\(&tsn_c\d+\[\.\.\]\)/);
  assert.match(r.code, /tsn_console::s16\(\(&\[55296_u16\] as &\[u16\]\)\)/);
  assert.ok(cargoCheck(r.code).ok, cargoCheck(r.code).stderr);
});

test('other console methods: TSN099 with the list of supported ones', () => {
  for (const m of ['table', 'trace', 'assert', 'time', 'count', 'group', 'dir']) {
    const r = emit(`export function f(x: f64): void { console.${m}(x); }`);
    assert.deepEqual(r.diagnostics.map((d) => d.code), ['TSN099'], m);
    assert.match(r.diagnostics[0].message, new RegExp(`console\\.${m} is not supported.*console\\.log, console\\.info, console\\.warn, console\\.error and console\\.debug`));
  }
});

test('arguments that cannot be passed to console: TSN050', () => {
  const cases: [string, RegExp][] = [
    ['function g(): void {} export function f(): void { console.log(g()); }', /undefined/],
    ['export function f(a: Float64Array): void { console.log(...a); }', /spread/],
    ['export function f(a: Float64Array): void { console.log(a.map((x) => x), (x: f64) => x); }', /function/],
    ['function g(): void {} export function f(): void { console.log(g); }', /function/],
    ['export function f(): void { console.log(undefined); }', /undefined/],
    ['export function f(a: Float64Array): void { a.sort((x, y) => { console.log(x); return x - y; }); }', /comparator/],
  ];
  for (const [src, msg] of cases) {
    const r = emit(src);
    const d = r.diagnostics.find((x) => x.code === 'TSN050');
    assert.ok(d, `${src}: ${JSON.stringify(r.diagnostics)}`);
    assert.match(d.message, msg, src);
  }
});

test('TSN050 for an array, a map, a set, a tuple or a record that is not flat: the reason and what to write', () => {
  const cases: [string, RegExp][] = [
    ['type P = { x: f64; name: string | null };\nexport function f(p: P): void { console.log(p); }', /^P cannot be passed to console in native code: its field "name" can be null \(string \| null\).*log its fields instead, that one checked first: `console\.log\(p\.x, p\.name \?\? ''\)`$/],
    ['type P = { x: f64; note?: string };\nexport function f(p: P): void { console.log(p); }', /its field "note" can be undefined \(string \| undefined\)/],
    ['type P = { x: f64; tags: f64[] };\nexport function f(p: P): void { console.log(p); }', /^P cannot .*: its field "tags" is an array \(Array<f64>\), and only records whose fields are numbers, booleans or strings are passed whole; log its fields instead: `console\.log\(p\.x\)`$/],
    ['type Q = { y: f64 };\ntype P = { q: Q; x: i32 };\nexport function f(p: P): void { console.log(p); }', /its field "q" is a nested record \(Q\)/],
    ['type P = { m: Map<string, f64> };\nexport function f(p: P): void { console.log(p); }', /its field "m" is a Map \(Map<string, f64>\).*log its fields instead$/],
    ['type A = { kind: "a"; x: f64 };\ntype B = { kind: "b"; xs: f64[] };\nexport function f(u: A | B): void { console.log(u); }', /its variant B has the field "xs", which is an array/],
    ['export function f(xs: f64[]): void { console.log(xs); }', /^Array<f64> cannot be passed to console in native code: arrays are not converted for the console; log its elements \(`console\.log\(xs\.join\(', '\)\)`\), or use a typed array \(Float64Array\), which is passed as a copy$/],
    ['export function f(m: Map<string, f64>): void { console.log(m); }', /a Map is not converted for the console; log its entries: `for \(const \[k, v\] of m\) console\.log\(k, v\)`$/],
    ['export function f(s: Set<i32>): void { console.log(s); }', /a Set is not converted for the console; log its values: `for \(const v of s\) console\.log\(v\)`$/],
    ['export function f(t: [f64, string]): void { console.log(t); }', /a tuple is not converted for the console; log its elements: `console\.log\(t\[0\], t\[1\]\)`$/],
  ];
  for (const [src, msg] of cases) {
    const d = emit(src).diagnostics.find((x) => x.code === 'TSN050');
    assert.ok(d, src);
    assert.match(d.message, msg, src);
    assert.doesNotMatch(d.message, /with objects inside/, src);
  }
});

test('console inside a forEach callback and as the body of an arrow function', () => {
  const r = emit('export function f(a: Int32Array): void { a.forEach((v, i) => console.log(i, v)); a.forEach((v) => { console.info(v); }); }');
  assert.deepEqual(r.diagnostics, []);
  assert.ok(cargoCheck(r.code).ok, cargoCheck(r.code).stderr);
});

test('a local console (a parameter named console) is not the console', () => {
  const r = emit('export function f(console: f64): f64 { return console; }');
  assert.deepEqual(r.diagnostics, []);
});

test('the prelude console merges with the ones from lib.dom, @types/node and React Native (the app tsc)', async () => {
  const ts = (await import('typescript')).default;
  const dir = mkdtempSync(join(tmpdir(), 'tsn-'));
  const file = join(dir, 'a.ts');
  writeFileSync(file, 'export function f(x: f64): void { console.log("x", x); console.table(x); }\n');
  const rn = join(root, 'examples/rn-bench/node_modules/react-native/src/types/globals.d.ts');
  const files = [PRELUDE_PATH, file, join(root, 'node_modules/@types/node/index.d.ts'), ...(existsSync(rn) ? [rn] : [])];
  const program = ts.createProgram(files, { strict: true, noEmit: true, skipLibCheck: false, types: [], lib: ['lib.dom.d.ts', 'lib.es2022.d.ts'], moduleResolution: ts.ModuleResolutionKind.Bundler, module: ts.ModuleKind.ESNext });
  const diags = ts.getPreEmitDiagnostics(program).filter((d) => d.file?.fileName === PRELUDE_PATH || d.file?.fileName === file);
  assert.deepEqual(diags.map((d) => ts.flattenDiagnosticMessageText(d.messageText, '\n')), []);
});

// ---- JS versus native through the ABI (C test host) ----

const METHODS = ['log', 'info', 'warn', 'error', 'debug'] as const;
const hex = (x: number) => (Number.isNaN(x) ? 'n:nan' : `n:${new DataView(new Float64Array([x]).buffer).getBigUint64(0, true).toString(16).padStart(16, '0')}`);

function serializes(v: unknown): string {
  if (typeof v === 'number') return hex(v);
  if (typeof v === 'boolean') return `b:${v ? 1 : 0}`;
  if (typeof v === 'string') return `s:${Buffer.from(v, 'utf8').toString('hex')}`;
  if (ArrayBuffer.isView(v) && !(v instanceof DataView)) {
    const ta = v as unknown as { constructor: { name: string }; length: number; [i: number]: number };
    return `a:${ta.constructor.name}:${Array.from({ length: ta.length }, (_, i) => hex(ta[i])).join(',')}`;
  }
  if (typeof v === 'object' && v !== null) return `r:{${Object.entries(v).map(([k, x]) => `${k}=${serializes(x)}`).join(',')}}`;
  throw new Error(`unexpected argument: ${String(v)}`);
}

/** Runs f with a test console (serialization happens at call time, as with real formatting). */
function withConsole<T>(f: () => T, failsAt?: string): { lines: string[]; ret?: T; error?: unknown } {
  const lines: string[] = [];
  const c = console as unknown as Record<string, (...a: unknown[]) => void>;
  const orig = Object.fromEntries(METHODS.map((m) => [m, c[m]]));
  for (const m of METHODS) {
    c[m] = (...args: unknown[]) => {
      lines.push([m, ...args.map(serializes)].join('|'));
      if (m === failsAt) throw new Error(`console.${m} failed`);
    };
  }
  try {
    return { lines, ret: f() };
  } catch (error) {
    return { lines, error };
  } finally {
    for (const m of METHODS) c[m] = orig[m];
  }
}

function binary(files: string[]): string {
  const out = mkdtempSync(join(tmpdir(), 'xtr-console-'));
  const r = compileCrate(files, out, { jsi: true });
  assert.deepEqual(r.diagnostics, []);
  const b = spawnSync('cargo', ['build', '--release', '--lib', '--quiet'], { cwd: out, encoding: 'utf8' });
  assert.equal(b.status, 0, b.stderr);
  const bin = join(out, 'console_test');
  const cc = spawnSync('cc', ['-std=c11', '-Wall', '-Werror', '-O1', '-I', CPP, join(root, 'tests/c/console_test.c'), join(out, 'target/release/libxtr_out.a'), '-o', bin], { encoding: 'utf8' });
  assert.equal(cc.status, 0, cc.stderr);
  return bin;
}

let withConsoleBin: string | undefined;
const bin = () => (withConsoleBin ??= binary([FIXTURE]));

const run = (mode: string) => {
  const r = spawnSync(bin(), [mode], { encoding: 'utf8' });
  assert.equal(r.status, 0, `exited with ${r.status} / ${r.signal}: ${r.stderr}`);
  return r.stdout.trim().split('\n');
};

test('native through the registry: the console receives the same arguments as in JS, in the same order', () => {
  const js = withConsole(() =>
    registers(1.5, -7, new Float64Array([0.5, -0, NaN]), new Int32Array([1, 2, 3]), new Uint8ClampedArray([0, 128, 255]), { x: -0, y: 2.5, n: 42, ok: true }),
  );
  assert.equal(js.error, undefined);
  const native = run('run');
  const end = native.findIndex((l) => l.startsWith('ret '));
  assert.ok(end > 0, native.join('\n'));
  assert.deepEqual(native.slice(0, end), js.lines);
  assert.equal(native[end], `ret 0 ${hex(js.ret!)}`);
});

test('a console that throws ends the native function at that point, with an error the bridge rethrows', () => {
  const js = withConsole(() => fails(2), 'error');
  assert.ok(js.error instanceof Error);
  const native = run('run');
  const ini = native.findIndex((l) => l.startsWith('ret '));
  const err = native.findIndex((l) => l.startsWith('err '));
  assert.deepEqual(native.slice(ini + 1, err), js.lines);
  // XTR_HOST_THROW(1, XTR_ERROR): the first exception the host stored, an Error; the bridge rethrows it.
  assert.equal(native[err], `err ${(1 << 8) | 2} (null)`);
  assert.equal(native[err + 1], 'restore ok null');
});

test('without a host (native code called from C with no installer) console does nothing', () => {
  const js = withConsole(() =>
    registers(1.5, -7, new Float64Array([0.5, -0, NaN]), new Int32Array([1, 2, 3]), new Uint8ClampedArray([0, 128, 255]), { x: -0, y: 2.5, n: 42, ok: true }),
  );
  assert.deepEqual(run('nohost'), [`ret 0 ${hex(js.ret!)}`]);
});

test('set_host: present if the code uses console, NULL if not (the installer does not touch the thread on every call)', () => {
  assert.deepEqual(run('host'), ['set_host ok']);
  const hostBin = binary([EMA]);
  const r = spawnSync(hostBin, ['host'], { encoding: 'utf8' });
  assert.equal(r.stdout.trim(), 'set_host null');
});

// ---- JSI bridge ----

test('the JSI installer calls globalThis.console[method] with this = console and rethrows its exception', () => {
  const src = readFileSync(join(CPP, 'xtr_jsi.cpp'), 'utf8');
  assert.match(src, /getPropertyAsObject\(rt, "console"\)/);
  assert.match(src, /callWithThis\(/);
  assert.match(src, /set_host/);
  assert.match(src, /rethrow_exception/);
});
