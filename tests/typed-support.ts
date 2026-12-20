// Shared data and utilities for the typed array tests (typedarrays*.test.ts).
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { emitFile } from './support.ts';

/** Name, Rust element type and type of the value read. */
export const TYPES = [
  ['Float64Array', 'f64', 'f64'],
  ['Float32Array', 'f32', 'f64'],
  ['Int32Array', 'i32', 'i32'],
  ['Int16Array', 'i16', 'i32'],
  ['Int8Array', 'i8', 'i32'],
  ['Uint32Array', 'u32', 'f64'],
  ['Uint16Array', 'u16', 'i32'],
  ['Uint8Array', 'u8', 'i32'],
  ['Uint8ClampedArray', 'u8', 'i32'],
] as const;

export const F32_MAX = 3.4028234663852886e38;
/** Values that stress each conversion: limits, ties, NaN, infinities, -0, modulo 2^n. */
export const VALS = [
  0, -0, 1, -1, 0.5, -0.5, 1.5, 2.5, -1.5, -2.5, 0.49999999999999994, 127, 128, -128, -129, 254.5, 255, 255.5, 256, 300,
  32767, 32768, -32769, 65535, 65536, 2 ** 31 - 1, 2 ** 31, -(2 ** 31), -(2 ** 31) - 1, 2 ** 32 - 1, 2 ** 32, 2 ** 32 + 5,
  1e10 + 0.5, -1e10, 2 ** 53, 1e300, NaN, Infinity, -Infinity, F32_MAX, F32_MAX * (1 + 2 ** -25), F32_MAX * (1 + 2 ** -24),
  1 + 2 ** -24, 1 + 3 * 2 ** -24, 1.401298464324817e-45, 7.006492321624085e-46, 0.1, Math.PI,
];
export const INTS = [0, 1, -1, 127, 128, -128, -129, 255, 256, 300, 32767, 32768, -32769, 65535, 65536, 2147483647, -2147483648, 123456789];

/** Writes `src` to a temporary file and returns the generated Rust and the JS module (the same file in Node). */
export async function compileAndLoad(src: string): Promise<{ code: string; js: Record<string, (...a: unknown[]) => unknown> }> {
  const dir = mkdtempSync(join(tmpdir(), 'tsn-ta-'));
  const file = join(dir, 'ta.ts');
  writeFileSync(file, src);
  const { code, diagnostics } = emitFile(file);
  const lines = src.split('\n');
  assert.deepEqual(diagnostics.map((d) => `${d.code} ${d.message} @ ${lines[d.line - 1]?.slice(d.col - 1, d.col + 60)}`), []);
  return { code, js: await import(pathToFileURL(file).href) };
}

