// Math's transcendental functions (sin, exp, pow…) and `**`.
//
// Hermes computes them by calling the platform's libm (lib/VM/JSLib/MathStdFunctions.def: std::sin… and ::sinh…);
// the generated code calls the same symbol through an opaque pointer. Hence:
// - against the host's libm (a C program that calls those functions) it must give the same bits, also with
//   literal arguments (nothing is folded at compile time or rewritten);
// - against Node (V8 has its own libm, a port of fdlibm) it may differ in the last bit: measured in ULP.
import '../packages/xtrjs/types/runtime.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as t from './fixtures/transcendental.ts';
import { emit, emitFile, runRust, TARGET } from './support.ts';

const filePath = fileURLToPath(new URL('./fixtures/transcendental.ts', import.meta.url));

// Same order as m1() in the fixture.
const M1 = ['sin', 'cos', 'tan', 'asin', 'acos', 'atan', 'sinh', 'cosh', 'tanh', 'asinh', 'acosh', 'atanh', 'exp', 'expm1', 'log', 'log1p', 'log2', 'log10', 'cbrt'];

/** Tolerance against Node (V8): measured on this Mac (libsystem_m) on 2026-12-11; see docs/language.md. */
const ULP_NODE = 2;

function mulberry32(seed: number) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let r = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    r = (r + Math.imul(r ^ (r >>> 7), 61 | r)) ^ r;
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
}

const SPECIALS = [0, -0, NaN, Infinity, -Infinity, 1, -1, 0.5, -0.5, 2, -2, 1e-300, -1e-300, 5e-324, 1e300, -1e300, 709.78, 710, -745.2, -746, 1e22, Math.PI, Math.PI / 2, 0.9999999999999999, 1.0000000000000002];

function values(n: number, seed: number): number[] {
  const rng = mulberry32(seed);
  const out = [...SPECIALS];
  for (let i = 0; i < n; i++) {
    out.push((rng() - 0.5) * 10 ** Math.floor(rng() * 24 - 12)); // varied magnitudes
    out.push((rng() - 0.5) * 8); // the range where they are used most (angles, small exponents)
    out.push(rng() * 2 - 1); // domain of asin, acos, atanh
  }
  return out;
}

const bits = (x: number) => new DataView(new Float64Array([x]).buffer).getBigUint64(0, true);
const hex = (x: number) => bits(x).toString(16).padStart(16, '0');

/** Distance in ULP between two doubles given in hex (both NaN: 0; only one NaN: infinite). */
function ulps(a: string, b: string): number {
  const ord = (h: string) => {
    const v = BigInt('0x' + h);
    return v >> 63n ? -(v & 0x7fffffffffffffffn) : v; // linear order of the doubles; -0 and +0 end up equal
  };
  const nan = (h: string) => ((BigInt('0x' + h) >> 52n) & 0x7ffn) === 0x7ffn && (BigInt('0x' + h) & 0xfffffffffffffn) !== 0n;
  if (nan(a) || nan(b)) return nan(a) && nan(b) ? 0 : Infinity;
  const d = ord(a) - ord(b);
  return Number(d < 0n ? -d : d);
}

/** Compiles and runs a C program without optimizations or builtins: every call reaches the host's libm. */
function runC(body: string): string[] {
  const dir = mkdtempSync(join(tmpdir(), 'tsn-c-'));
  const src = `#include <math.h>
#include <stdio.h>
#include <stdint.h>
#include <string.h>
static double dbl(uint64_t b) { double d; memcpy(&d, &b, 8); return d; }
static void p(double d) { uint64_t b; memcpy(&b, &d, 8); printf("%016llx\\n", (unsigned long long)b); }
/* Hermes's Math.pow (expOp): the cases where C and JavaScript differ. */
static double js_pow(double x, double y) {
  if (isnan(y)) return NAN;
  if (y == 0) return 1;
  if ((x == 1 || x == -1) && isinf(y)) return NAN;
  return pow(x, y);
}
int main(void) {
${body}
  return 0;
}
`;
  writeFileSync(join(dir, 'p.c'), src);
  const cc = spawnSync('cc', ['-O0', '-fno-builtin', '-o', join(dir, 'p'), join(dir, 'p.c'), '-lm'], { encoding: 'utf8' });
  if (cc.status !== 0) throw new Error(cc.stderr);
  const r = spawnSync(join(dir, 'p'), [], { encoding: 'utf8', maxBuffer: 64 << 20 });
  if (r.status !== 0) throw new Error(r.stderr);
  return r.stdout.trim().split('\n');
}

// Operations compared: code, C name and Node value. The inputs go in a file (bits in hex)
// so the Rust and C programs stay small and compile fast.
const OPS = [...M1.map((f) => ({ rs: `m1(${M1.indexOf(f)}, a)`, c: `${f}(a)` })), { rs: 'atan2(a, b)', c: 'atan2(a, b)' }, { rs: 'pow(a, b)', c: 'js_pow(a, b)' }, { rs: 'starStar(a, b)', c: 'js_pow(a, b)' }, { rs: 'starStarEq(a, b)', c: 'js_pow(a, b)' }];
const ATAN2 = M1.length;
const POW = ATAN2 + 1;

type Case = { op: number; a: number; b: number; js: number };

const js = (op: number, a: number, b: number): number =>
  op < ATAN2 ? t.m1(op, a) : op === ATAN2 ? t.atan2(a, b) : op === POW ? t.pow(a, b) : op === POW + 1 ? t.starStar(a, b) : t.starStarEq(a, b);
const testCase = (op: number, a: number, b = 0): Case => ({ op, a, b, js: js(op, a, b) });

function cases(): Case[] {
  const out: Case[] = [];
  const xs = values(120, 7);
  M1.forEach((_, k) => xs.forEach((x) => out.push(testCase(k, x))));
  const rng = mulberry32(9);
  const evens: [number, number][] = [];
  for (const a of SPECIALS) for (const b of SPECIALS) evens.push([a, b]);
  for (let i = 0; i < 1500; i++) evens.push([xs[Math.floor(rng() * xs.length)], xs[Math.floor(rng() * xs.length)]]);
  for (let i = 0; i < 1500; i++) evens.push([rng() * 100, (rng() - 0.5) * 40]); // powers with a positive base
  for (const [a, b] of evens) out.push(testCase(ATAN2, a, b), testCase(POW, a, b));
  return out;
}

function entries(cs: Case[]): string {
  const dir = mkdtempSync(join(tmpdir(), 'tsn-in-'));
  const f = join(dir, 'in.txt');
  writeFileSync(f, cs.map((c) => `${c.op} ${hex(c.a)} ${hex(c.b)}`).join('\n') + '\n');
  return f;
}

/** Result of each case in Rust (generated code, in debug) as hex. */
function rust(code: string, cs: Case[]): string[] {
  const arms = OPS.map((o, i) => `${i} => ${o.rs},`).join(' ');
  const main = `for l in std::fs::read_to_string(${JSON.stringify(entries(cs))}).unwrap().lines() {
    let v: Vec<&str> = l.split(' ').collect();
    let op: u32 = v[0].parse().unwrap();
    let a = f64::from_bits(u64::from_str_radix(v[1], 16).unwrap());
    let b = f64::from_bits(u64::from_str_radix(v[2], 16).unwrap());
    let r: f64 = match op { ${arms} _ => unreachable!() };
    println!("{:016x}", r.to_bits());
  }`;
  return runRust(code, main).trim().split('\n');
}

/** Result of each case calling the host's libm from C. */
function libmHost(cs: Case[]): string[] {
  const arms = OPS.map((o, i) => `case ${i}: r = ${o.c}; break;`).join(' ');
  return runC(`  FILE *f = fopen(${JSON.stringify(entries(cs))}, "r");
  unsigned op; unsigned long long x, y;
  while (fscanf(f, "%u %llx %llx", &op, &x, &y) == 3) {
    double a = dbl(x), b = dbl(y), r = 0;
    switch (op) { ${arms} }
    p(r);
  }`);
}

test('sin, cos, exp, log, pow, atan2…: the same bits as the host libm, called from C', () => {
  const { code, diagnostics } = emitFile(filePath);
  assert.deepEqual(diagnostics, []);
  const cs = cases();
  const r = rust(code, cs);
  const c = libmHost(cs);
  assert.equal(r.length, cs.length);
  const distinct = cs.flatMap((x, i) => (r[i] === c[i] ? [] : [`${OPS[x.op].rs} a=${x.a} b=${x.b}: rust ${r[i]} c ${c[i]}`]));
  assert.deepEqual(distinct, []);
});

test(`against Node (V8, its own libm) they differ by at most ${ULP_NODE} ULP`, () => {
  const { code } = emitFile(filePath);
  const cs = cases();
  const r = rust(code, cs);
  let max = 0;
  let distinct = 0;
  const byFunction = new Map<string, number>();
  const bad: string[] = [];
  cs.forEach((x, i) => {
    const d = ulps(r[i], hex(x.js));
    if (d > 0) {
      distinct++;
      const f = OPS[x.op].c.replace(/\(.*/, '');
      byFunction.set(f, (byFunction.get(f) ?? 0) + 1);
    }
    if (d > max) max = d;
    if (d > ULP_NODE) bad.push(`${OPS[x.op].rs} a=${x.a} b=${x.b}: rust ${r[i]} node ${hex(x.js)} (${d} ULP)`);
  });
  assert.deepEqual(bad, []);
  // Informational: how many differ in the last bit on this machine.
  console.log(`transcendental: ${distinct} of ${cs.length} differ from Node in the last bit (max ${max} ULP): ${[...byFunction].map(([f, n]) => `${f} ${n}`).join(', ')}`);
});

test('Math.pow, ** and **=: the JavaScript special cases give the same as Node, bit for bit', () => {
  const { code } = emitFile(filePath);
  const specials: [number, number][] = [
    [1, NaN], [-1, NaN], [NaN, 0], [NaN, -0], [Infinity, 0], [1, Infinity], [1, -Infinity], [-1, Infinity], [-1, -Infinity],
    [0, -1], [-0, -1], [-0, -2], [-0, 3], [-0, 0.5], [-Infinity, 3], [-Infinity, -3], [-Infinity, 2], [-8, 1 / 3], [-2, 0.5],
    [0.5, Infinity], [2, -Infinity], [NaN, 1], [2, 0.5], [3, 2], [10, -2], [2, 1024], [2, -1075], [-2, 1023], [1.0000001, 1e10],
  ];
  const cs = specials.flatMap(([a, b]) => [testCase(POW, a, b), testCase(POW + 1, a, b), testCase(POW + 2, a, b)]);
  const r = rust(code, cs);
  const bad = cs.flatMap((c, i) => (ulps(r[i], hex(c.js)) === 0 ? [] : [`${OPS[c.op].rs} a=${c.a} b=${c.b}: ${r[i]} vs ${hex(c.js)}`]));
  assert.deepEqual(bad, []);
});

test('with literal arguments, in release: calls the libm (nm) and gives its bits; does not fold pow(3, 2) or merge sin + cos', () => {
  const { code } = emitFile(filePath);
  const dir = mkdtempSync(join(tmpdir(), 'tsn-rel-'));
  mkdirSync(join(dir, 'src'));
  writeFileSync(join(dir, 'Cargo.toml'), `[package]\nname = "tsn_rel_${process.pid}"\nversion = "0.0.0"\nedition = "2021"\n\n[profile.release]\nopt-level = 3\nlto = "fat"\ncodegen-units = 1\n`);
  writeFileSync(
    join(dir, 'src/main.rs'),
    `${code}\nfn main() { let mut o = [0.0_f64; 10]; literals(&mut o); for x in o { println!("{:016x}", x.to_bits()); } }\n`,
  );
  const target = join(TARGET, 'release-libm');
  const b = spawnSync('cargo', ['build', '--release', '--quiet'], { cwd: dir, encoding: 'utf8', env: { ...process.env, CARGO_TARGET_DIR: target } });
  assert.equal(b.status, 0, b.stderr);
  const exe = join(target, 'release', `tsn_rel_${process.pid}`);
  const nm = spawnSync('nm', ['-u', exe], { encoding: 'utf8' });
  assert.equal(nm.status, 0, nm.stderr);
  const undef = new Set(nm.stdout.split('\n').map((s) => s.trim().replace(/^_/, '').replace(/@.*$/, '')));
  for (const f of ['sin', 'cos', 'pow', 'exp', 'log', 'atan2', 'cbrt', 'tan', 'sinh']) assert.ok(undef.has(f), `missing the call to ${f}`);
  for (const f of ['__sincos_stret', 'sincos']) assert.ok(!undef.has(f), `${f}: LLVM merged sin and cos`);
  const r = spawnSync(exe, [], { encoding: 'utf8' }).stdout.trim().split('\n');
  const c = runC(
    ['sin(1.0)', 'cos(1.0)', 'js_pow(3.0, 2.0)', 'js_pow(2.0, 0.5)', 'exp(1.0)', 'log(10.0)', 'atan2(1.0, 2.0)', 'js_pow(10.0, -2.0)', 'cbrt(27.0)', 'tan(0.5) + sinh(0.5)']
      .map((x) => `  p(${x});`)
      .join('\n'),
  );
  assert.deepEqual(r, c);
});

test('deviceCheck (for the device) compiles and fills its 1408 values', () => {
  const { code } = emitFile(filePath);
  const n = t.deviceCheckSize();
  assert.equal(n, 1408);
  const out = new Float64Array(n);
  t.deviceCheck(out);
  const r = runRust(code, `let mut o = vec![0.0_f64; deviceCheckSize() as usize]; deviceCheck(&mut o); let mut d = 0; let js: [u64; ${n}] = [${[...out].map((x) => `0x${hex(x)}`).join(', ')}]; for i in 0..o.len() { if o[i].to_bits() != js[i] && !(o[i].is_nan() && f64::from_bits(js[i]).is_nan()) { d += 1; } } println!("{}", d);`);
  // Against Node it only has to compile and run; on the device, Hermes and native must give 0 differences.
  assert.ok(Number(r.trim()) < n / 4, `${r.trim()} differences from Node`);
});

test('**= only on f64; ** on f64 (an i32 converts implicitly, exactly)', () => {
  const d = emit('export function f(x: i32): i32 { let r: i32 = x; r **= 2; return r; }').diagnostics[0];
  assert.equal(d?.code, 'TSN013');
  assert.equal(emit('export function f(x: i32): i32 { return x ** 2; }').diagnostics[0]?.code, 'TSN110');
  assert.deepEqual(emit('export function f(x: i32): f64 { return x ** 2; }').diagnostics, []);
  assert.deepEqual(emit('export function f(x: i32): f64 { return f64(x) ** 2; }').diagnostics, []);
});
