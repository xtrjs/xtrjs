import '../packages/xtrjs/types/runtime.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ema } from '../examples/kernels/ema.ts';
import { rsi } from '../examples/kernels/rsi.ts';
import { loadProgram } from '../packages/xtrjs/src/compiler/frontend.ts';
import { emitRust } from '../packages/xtrjs/src/compiler/emit.ts';
import { checkFfi, emitFfiRust, emitHeader } from '../packages/xtrjs/src/compiler/ffi.ts';

const root = fileURLToPath(new URL('..', import.meta.url));
const cli = join(root, 'packages/xtrjs/src/cli.ts');
const EMA = join(root, 'examples/kernels/ema.ts');
const RSI = join(root, 'examples/kernels/rsi.ts');
const PROBE = join(root, 'tests/fixtures/ffi_probe.ts');

function exportsOf(source: string) {
  const dir = mkdtempSync(join(tmpdir(), 'tsn-'));
  const file = join(dir, 'prog.ts');
  writeFileSync(file, source);
  const r = emitRust(loadProgram([file]).program);
  assert.deepEqual(r.diagnostics, []);
  return r.exports;
}

function fileExports(files: string[]) {
  const r = emitRust(loadProgram(files).program);
  assert.deepEqual(r.diagnostics, []);
  return r.exports;
}

// ---- generation ----

test('the C header declares each export with pointers, lengths and XtrError*', () => {
  const h = emitHeader(fileExports([EMA, RSI, PROBE]));
  assert.match(h, /#include <stdint\.h>/);
  assert.match(h, /typedef struct XtrF64Array \{\s*double \*ptr;\s*size_t len;\s*\} XtrF64Array;/);
  assert.match(h, /typedef struct XtrI32Array \{\s*int32_t \*ptr;\s*size_t len;\s*\} XtrI32Array;/);
  assert.match(h, /typedef struct XtrError \{\s*int32_t code;\s*char \*message;\s*uint16_t \*message16;\s*size_t message16_len;\s*char \*stack;\s*\} XtrError;/);
  assert.ok(h.includes('XtrF64Array xtr_ema(const double *values_ptr, size_t values_len, int32_t period, XtrError *err);'), h);
  assert.ok(h.includes('XtrF64Array xtr_rsi(const double *values_ptr, size_t values_len, int32_t period, XtrError *err);'));
  assert.ok(h.includes('double xtr_at(const double *values_ptr, size_t values_len, int32_t i, XtrError *err);'));
  assert.ok(h.includes('int32_t xtr_sum(int32_t a, int32_t b, XtrError *err);'));
  assert.ok(h.includes('bool xtr_positive(double x, XtrError *err);'));
  assert.ok(h.includes('XtrI32Array xtr_twice(const int32_t *values_ptr, size_t values_len, XtrError *err);'));
  assert.ok(h.includes('void xtr_nothing(double x, XtrError *err);'));
  assert.match(h, /typedef struct xtr_Point \{\s*double x;\s*double y;\s*int32_t n;\s*bool ok;\s*\} xtr_Point;/);
  assert.ok(h.includes('xtr_Point xtr_moves(xtr_Point p, double dx, XtrError *err);'), 'records by value');
  assert.ok(h.includes('void xtr_copy(double *dst_ptr, size_t dst_len, const double *src_ptr, size_t src_len, double k, XtrError *err);'), 'a writable parameter is not const');
  for (const f of ['void xtr_free_f64(XtrF64Array a);', 'void xtr_free_i32(XtrI32Array a);', 'void xtr_free_error(char *message);']) {
    assert.ok(h.includes(f), f);
  }
  assert.match(h, /extern "C"/);
  assert.ok(!h.includes('rsiValue'), 'non-exported functions do not appear in the header');
});

test('the extern "C" functions use catch_unwind and return arrays without copying', () => {
  const rs = emitFfiRust(fileExports([EMA]));
  assert.match(rs, /#\[no_mangle\]\s*pub unsafe extern "C" fn xtr_ema\(/);
  assert.match(rs, /catch_unwind/);
  assert.match(rs, /#\[repr\(C\)\]\s*pub struct XtrF64Array/);
  assert.match(rs, /fn xtr_free_f64\(/);
  assert.match(rs, /into_boxed_slice/);
  assert.match(rs, /crate::ema\(/);
});

test('an export whose name is not a valid C symbol gives TSN040', () => {
  const diags = checkFfi(exportsOf('export function ñu(x: f64): f64 { return x; }'));
  assert.equal(diags.length, 1);
  assert.equal(diags[0].code, 'TSN040');
  assert.match(diags[0].message, /ñu/);
  assert.equal(diags[0].line, 1);
});

test('an export that clashes with an FFI runtime symbol gives TSN041', () => {
  const diags = checkFfi(exportsOf('export function free_f64(x: f64): f64 { return x; }\nexport function install(x: f64): f64 { return x; }\nexport function registry(x: f64): f64 { return x; }'));
  assert.deepEqual(diags.map((d) => d.code), ['TSN041', 'TSN041', 'TSN041']);
  assert.match(diags[0].message, /xtr_free_f64/);
  assert.equal(diags[1].line, 2);
});

test('two exports with the same name in different files give TSN042', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tsn-'));
  writeFileSync(join(dir, 'a.ts'), 'export function f(x: f64): f64 { return x; }\n');
  writeFileSync(join(dir, 'b.ts'), 'export function f(x: f64): f64 { return x; }\n');
  const r = emitRust(loadProgram([join(dir, 'a.ts'), join(dir, 'b.ts')]).program);
  const diags = checkFfi(r.exports);
  assert.deepEqual(diags.map((d) => d.code), ['TSN042']);
});

test('compile --jsi writes the staticlib, header and registry (the JSI bridge is fixed); without --jsi it does not', () => {
  const out = mkdtempSync(join(tmpdir(), 'tsn-out-'));
  const c = spawnSync('node', [cli, 'compile', EMA, RSI, '--out', out, '--jsi'], { encoding: 'utf8' });
  assert.equal(c.status, 0, c.stderr);
  for (const f of ['Cargo.toml', 'src/lib.rs', 'src/ffi.rs', 'src/main.rs', 'include/xtr.h']) {
    assert.ok(existsSync(join(out, f)), f);
  }
  assert.ok(!existsSync(join(out, 'jsi')), 'the JSI bridge is no longer generated');
  assert.match(readFileSync(join(out, 'src/ffi.rs'), 'utf8'), /pub extern "C" fn xtr_registry\(\)/);
  const toml = readFileSync(join(out, 'Cargo.toml'), 'utf8');
  assert.match(toml, /crate-type = \["rlib", "staticlib"\]/);
  assert.match(toml, /panic = "unwind"/);
  assert.match(readFileSync(join(out, 'src/lib.rs'), 'utf8'), /pub mod ffi;/);

  const jsOnlyOut = mkdtempSync(join(tmpdir(), 'tsn-out-'));
  const c2 = spawnSync('node', [cli, 'compile', EMA, '--out', jsOnlyOut], { encoding: 'utf8' });
  assert.equal(c2.status, 0, c2.stderr);
  assert.ok(!existsSync(join(jsOnlyOut, 'include')));
  assert.ok(!readFileSync(join(jsOnlyOut, 'Cargo.toml'), 'utf8').includes('staticlib'));
});

test('compile --jsi with an export invalid for FFI exits with code 1 and TSN040', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tsn-'));
  const file = join(dir, 'prog.ts');
  writeFileSync(file, 'export function ñu(x: f64): f64 { return x; }\n');
  const c = spawnSync('node', [cli, 'compile', file, '--out', join(dir, 'out'), '--jsi'], { encoding: 'utf8' });
  assert.equal(c.status, 1);
  assert.match(c.stderr, /prog\.ts:1:17 TSN040 /);
});

// ---- real test of the C layer: a C program linked against the staticlib ----

const toHex = (x: number) => new DataView(new Float64Array([x]).buffer).getBigUint64(0, true).toString(16).padStart(16, '0');
const fromHex = (h: string) => {
  const dv = new DataView(new ArrayBuffer(8));
  dv.setBigUint64(0, BigInt('0x' + h), true);
  return dv.getFloat64(0, true);
};

function compileTest(): string {
  const out = mkdtempSync(join(tmpdir(), 'tsn-ffi-'));
  const c = spawnSync('node', [cli, 'compile', EMA, RSI, PROBE, '--out', out, '--jsi'], { encoding: 'utf8' });
  assert.equal(c.status, 0, c.stderr);
  const b = spawnSync('cargo', ['build', '--release', '--lib', '--quiet'], { cwd: out, encoding: 'utf8' });
  assert.equal(b.status, 0, b.stderr);
  const bin = join(out, 'ffi_test');
  const cc = spawnSync(
    'cc',
    ['-std=c11', '-Wall', '-Werror', '-O1', '-I', join(out, 'include'), join(root, 'tests/c/ffi_test.c'), join(out, 'target/release/libxtr_out.a'), '-o', bin],
    { encoding: 'utf8' },
  );
  assert.equal(cc.status, 0, cc.stderr);
  return bin;
}

let binary: string | undefined;
const bin = () => (binary ??= compileTest());

function mulberry32(seed: number) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function equal(js: ArrayLike<number>, c: ArrayLike<number>): string | null {
  if (js.length !== c.length) return `length ${js.length} vs ${c.length}`;
  for (let i = 0; i < js.length; i++) {
    if (Number.isNaN(js[i]) && Number.isNaN(c[i])) continue;
    if (!Object.is(js[i], c[i])) return `index ${i}: js=${js[i]} c=${c[i]}`;
  }
  return null;
}

test('C → xtr_ema/xtr_rsi gives the same as the .ts in Node (including NaN, ±Infinity and -0)', () => {
  const rng = mulberry32(7);
  const specials = [NaN, Infinity, -Infinity, -0, 0];
  const cases: { period: number; values: number[] }[] = [
    { period: 3, values: [1, 2, 4] },
    { period: 14, values: [] },
    { period: 2, values: [NaN, 1, 2, 3] },
    { period: 1, values: [-0, -0, -0] },
  ];
  for (let k = 0; k < 40; k++) {
    let v = 100;
    const n = Math.floor(rng() * 400);
    const values = Array.from({ length: n }, () => (rng() < 0.02 ? specials[Math.floor(rng() * 5)] : (v += (rng() - 0.5) * 2)));
    cases.push({ period: [-1, 0, 1, 2, 14, 50, 500][Math.floor(rng() * 7)], values });
  }
  for (const [name, fn] of [['ema', ema], ['rsi', rsi]] as const) {
    for (const c of cases) {
      const r = spawnSync(bin(), ['calc'], { input: `${name} ${c.period}\n${c.values.map(toHex).join(' ')}\n`, encoding: 'utf8' });
      assert.equal(r.status, 0, r.stderr);
      const real = r.stdout.split('\n').filter(Boolean).map(fromHex);
      const diff = equal(fn(Float64Array.from(c.values), c.period), real);
      assert.equal(diff, null, `${name}(period=${c.period}, n=${c.values.length}): ${diff}`);
    }
  }
});

test('`x!` without a value (the XTR TypeError) and an error thrown with throw come back as an error (with the error class) and the C program stays alive', () => {
  const r = spawnSync(bin(), ['probe'], { encoding: 'utf8' });
  assert.equal(r.status, 0, `exited with ${r.status} / ${r.signal}: ${r.stderr}`);
  const l = Object.fromEntries(r.stdout.trim().split('\n').map((x) => [x.split(' ')[0], x.slice(x.indexOf(' ') + 1)]));
  assert.equal(l.at_ok, '0 -2');
  assert.equal(l.at_outside, '7 XTR: non-null assertion failed: values.at(i)! is undefined (ffi_probe.ts:4)');
  assert.equal(l.zeros_neg_ptr, 'null 0');
  // Negative length: a JS RangeError (code 4), not a panic.
  assert.equal(l.zeros_neg, '4 A negative value cannot be an index');
  assert.match(l.at_null, /^1 .*null pointer/);
  assert.equal(l.zeros_ok, '0 4 0');
  assert.equal(l.zeros_empty, '0 0');
  assert.equal(l.sum, '0 -2147483648');
  assert.equal(l.positive, '0 0 1');
  assert.equal(l.twice, '0 3 2 -6 -2147483648');
  assert.equal(l.double_empty, '0 0');
  assert.equal(l.nothing, '0');
  assert.equal(l.no_err, 'nan');
  // Errors thrown with throw: class code and UTF-8 message; without a message, NULL; the return value is the empty one.
  assert.equal(l.throws_value, 'nan 1');
  assert.equal(l.throws_range, '4 out of range: ñ ✓');
  assert.equal(l.throws_type, '7 (null)');
  assert.equal(l.throws_error, '2 plain');
  assert.equal(l.throws_ok, '0 1.5');
  assert.equal(l.throws_void_written, '-2.5');
  assert.equal(l.throws_void, '8 after the write');
  assert.equal(l.codes, '2 3 4 5 6 7 8');
  assert.equal(l.still_alive, '1');
});
