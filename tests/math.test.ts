// Math.floor/ceil/trunc/round/sign/hypot and the constants: the same bits in Node and in Rust.
// Math.round and Math.hypot follow Hermes's algorithm (lib/VM/JSLib/Math.cpp), which for hypot is the same
// as V8's; so comparing with Node also compares with Hermes.
import '../packages/xtrjs/types/runtime.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import * as m from './fixtures/math.ts';
import { compareWithRust, emit, emitFile, rsF64, runRust, type Case } from './support.ts';

const filePath = fileURLToPath(new URL('./fixtures/math.ts', import.meta.url));

function mulberry32(seed: number) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const EXTREMES = [
  NaN, Infinity, -Infinity, 0, -0, 0.5, -0.5, 1.5, -1.5, 2.5, -2.5, 0.49999999999999994, -0.49999999999999994,
  0.5000000000000001, -0.5000000000000001, 4503599627370495.5, -4503599627370495.5, 4503599627370496, 9007199254740991,
  -9007199254740993, 1e300, -1e300, 5e-324, -5e-324, 2.2250738585072014e-308, 1.7976931348623157e308, -0.0000001, 0.9999999999999999,
];

function values(n: number, seed: number): number[] {
  const rng = mulberry32(seed);
  const out = [...EXTREMES];
  for (let i = 0; i < n; i++) {
    const scale = 10 ** Math.floor(rng() * 40 - 20);
    out.push((rng() - 0.5) * scale, Math.round((rng() - 0.5) * 2000) / 4); // includes exact halves
  }
  return out;
}

test('floor, ceil, trunc, round and sign give the same bits as Node (halves, -0, NaN, ±Infinity, > 2^52)', () => {
  const { code, diagnostics } = emitFile(filePath);
  assert.deepEqual(diagnostics, []);
  const cases: Case[] = [];
  for (const x of values(300, 11)) {
    for (const f of ['floor', 'ceil', 'trunc', 'round', 'sign'] as const) cases.push({ rs: `${f}(${rsF64(x)})`, js: m[f](x), ty: 'f64' });
  }
  assert.deepEqual(compareWithRust(code, cases), []);
});

test('Math.hypot (2 and 3 arguments) gives the same bits as Node: no overflow, Infinity beats NaN, signed zeros', () => {
  const { code } = emitFile(filePath);
  const xs = values(150, 23);
  const rng = mulberry32(5);
  const cases: Case[] = [];
  for (let i = 0; i < 700; i++) {
    const [a, b, c] = [xs[Math.floor(rng() * xs.length)], xs[Math.floor(rng() * xs.length)], xs[Math.floor(rng() * xs.length)]];
    cases.push({ rs: `hypot2(${rsF64(a)}, ${rsF64(b)})`, js: m.hypot2(a, b), ty: 'f64' });
    cases.push({ rs: `hypot3(${rsF64(a)}, ${rsF64(b)}, ${rsF64(c)})`, js: m.hypot3(a, b, c), ty: 'f64' });
  }
  for (const [a, b] of [[NaN, Infinity], [-Infinity, NaN], [-0, -0], [3, 4], [1e308, 1e308], [5e-324, 5e-324]]) {
    cases.push({ rs: `hypot2(${rsF64(a)}, ${rsF64(b)})`, js: m.hypot2(a, b), ty: 'f64' });
  }
  assert.deepEqual(compareWithRust(code, cases), []);
});

test('Rust f64::hypot (system libm) does not always match Math.hypot: hence our own algorithm', () => {
  // Coordinates in meters like those of a bus line: it is enough for one to differ.
  const rng = mulberry32(3);
  const evens = Array.from({ length: 2000 }, () => [(rng() - 0.5) * 3000, (rng() - 0.5) * 3000]);
  const main = evens.map(([a, b]) => `println!("{:016x}", ${rsF64(a)}.hypot(${rsF64(b)}).to_bits());`).join('\n');
  const rust = runRust('', main).trim().split('\n');
  const toHex = (x: number) => new DataView(new Float64Array([x]).buffer).getBigUint64(0, true).toString(16).padStart(16, '0');
  const distinct = evens.filter(([a, b], i) => toHex(Math.hypot(a, b)) !== rust[i]).length;
  assert.ok(distinct > 0, 'if they ever always match, our own algorithm is still correct');
});

test('on i32 they are the identity (floor/ceil/round/trunc) and signum (sign); the constants are those of JS', () => {
  const { code } = emitFile(filePath);
  const cases: Case[] = [-2147483648, -7, -1, 0, 1, 2147483647].map((a) => ({ rs: `intOps(${a})`, js: m.intOps(a), ty: 'i32' }));
  cases.push({ rs: 'constants()', js: m.constants(), ty: 'f64' }, { rs: 'pi()', js: m.pi(), ty: 'f64' });
  for (const d of [0, 1, 45, 90, -180, 40.28]) cases.push({ rs: `degToRad(${rsF64(d)})`, js: m.degToRad(d), ty: 'f64' });
  assert.deepEqual(compareWithRust(code, cases), []);
});

test('Math.hypot and the transcendentals with an i32: converted to f64 (exact; previously TSN013)', () => {
  assert.deepEqual(emit('export function f(x: i32): f64 { return Math.hypot(x, 1); }').diagnostics, []);
  assert.deepEqual(emit('export function f(x: i32): f64 { return Math.sin(x); }').diagnostics, []);
});
