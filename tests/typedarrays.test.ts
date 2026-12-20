// All typed arrays: each element type stores with the JS conversion (ToInt8, ToUint16,
// ToUint8Clamp, rounding to float32…) and reads back its exact value. Rust is compared with the same .ts run in Node.
import '../packages/xtrjs/types/runtime.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { compareWithRust, emit, rsF64, rsVec, runRust, type Case } from './support.ts';
import { compileAndLoad, INTS, TYPES, VALS } from './typed-support.ts';

function typesSource(): string {
  return TYPES.map(([T, , val]) => {
    const integer = T !== 'Float64Array' && T !== 'Float32Array';
    const aF64 = val === 'f64' ? 'v' : 'f64(v)';
    return `
export function storeF_${T}(xs: Float64Array): ${T} { const a = new ${T}(xs.length); for (let i: i32 = 0; i < xs.length; i++) a[i] = xs[i]; return a; }
export function read_${T}(xs: Float64Array): f64 { const a = new ${T}(xs); let s: f64 = 0; for (const v of a) s = s * 3 + ${aF64}; return s + ${val === 'f64' ? 'a[0]' : 'f64(a[0])'}; }
export function arith_${T}(xs: Float64Array, y: f64): ${T} {
  const a = new ${T}(xs);
  for (let i: i32 = 0; i < a.length; i++) { a[i] += y; a[i] *= y; a[i] -= 1.5; a[i] /= y; a[i] %= 7; a[i] **= 1; }
  return a;
}
export function copyF_${T}(xs: Float64Array): ${T} { return new ${T}(xs); }
export function back_${T}(xs: Float64Array): Float64Array { return new Float64Array(new ${T}(xs)); }
export function toI8_${T}(xs: Float64Array): Int8Array { return new Int8Array(new ${T}(xs)); }
export function toClamped_${T}(xs: Float64Array): Uint8ClampedArray { return new Uint8ClampedArray(new ${T}(xs)); }
export function lit_${T}(): ${T} { return new ${T}([1, -1, 300, -129, 65537, 0, 1.5, 2.5, -0.5, 254.5, 255.5, 1e10]); }
export function of_${T}(x: f64): ${T} { return ${T}.of(x, 1, -2.5); }
export function from_${T}(xs: Float64Array): ${T} { return ${T}.from(new ${T}(xs)); }
export function fromLit_${T}(): ${T} { return ${T}.from([3, -7.5, 1e3]); }
export function bytes_${T}(n: i32): i32 {
  const a = new ${T}(n);
  return (${T}.BYTES_PER_ELEMENT + Math.imul(a.byteLength, 100) + Math.imul(a.BYTES_PER_ELEMENT, 10000)) | 0;
}
${integer ? `
export function storeI_${T}(xs: Int32Array): ${T} { const a = new ${T}(xs.length); for (let i: i32 = 0; i < xs.length; i++) a[i] = xs[i]; return a; }
export function copyI_${T}(xs: Int32Array): ${T} { return new ${T}(xs); }
export function arithI_${T}(xs: Int32Array, k: i32): ${T} {
  const a = new ${T}(xs);
  for (let i: i32 = 0; i < a.length; i++) { a[i] += k; a[i] -= 3; a[i] *= k; }
  return a;
}
export function bits_${T}(xs: Int32Array, k: i32): ${T} {
  const a = new ${T}(xs);
  for (let i: i32 = 0; i < a.length; i++) { a[i] |= k; a[i] ^= 0x55; a[i] <<= 3; a[i] >>= 1; ${T === 'Int32Array' ? '' : 'a[i] >>>= 2;'} a[i] &= k; }
  return a;
}
export function mod_${T}(xs: Int32Array): i32 { const a = new ${T}(xs); let h: i32 = 0; for (let i: i32 = 0; i < a.length; i++) h = (Math.imul(h, 31) ^ a[i]) | 0; return h; }` : ''}
`;
  }).join('\n');
}

test('the nine typed arrays store with the JS conversion and read back their exact value (like Node)', async () => {
  const { code, js } = await compileAndLoad(typesSource());
  const cases: Case[] = [];
  const xs = rsVec('f64', VALS);
  const is = rsVec('i32', INTS);
  for (const [T] of TYPES) {
    const integer = T !== 'Float64Array' && T !== 'Float32Array';
    const f = (n: string) => js[`${n}_${T}`];
    cases.push({ rs: `storeF_${T}(&${xs})`, js: f('storeF')(Float64Array.from(VALS)) as ArrayLike<number>, ty: 'arr' });
    cases.push({ rs: `read_${T}(&${xs})`, js: f('read')(Float64Array.from(VALS)) as number, ty: 'f64' });
    for (const y of [3, -0.5, 1e-3, 1e9, NaN]) {
      cases.push({ rs: `arith_${T}(&${xs}, ${rsF64(y)})`, js: f('arith')(Float64Array.from(VALS), y) as ArrayLike<number>, ty: 'arr' });
    }
    cases.push({ rs: `copyF_${T}(&${xs})`, js: f('copyF')(Float64Array.from(VALS)) as ArrayLike<number>, ty: 'arr' });
    cases.push({ rs: `back_${T}(&${xs})`, js: f('back')(Float64Array.from(VALS)) as ArrayLike<number>, ty: 'arr' });
    cases.push({ rs: `toI8_${T}(&${xs})`, js: f('toI8')(Float64Array.from(VALS)) as ArrayLike<number>, ty: 'arr' });
    cases.push({ rs: `toClamped_${T}(&${xs})`, js: f('toClamped')(Float64Array.from(VALS)) as ArrayLike<number>, ty: 'arr' });
    cases.push({ rs: `lit_${T}()`, js: f('lit')() as ArrayLike<number>, ty: 'arr' });
    for (const x of [-0, 2.5, 1e10, NaN]) cases.push({ rs: `of_${T}(${rsF64(x)})`, js: f('of')(x) as ArrayLike<number>, ty: 'arr' });
    cases.push({ rs: `from_${T}(&${xs})`, js: f('from')(Float64Array.from(VALS)) as ArrayLike<number>, ty: 'arr' });
    cases.push({ rs: `fromLit_${T}()`, js: f('fromLit')() as ArrayLike<number>, ty: 'arr' });
    cases.push({ rs: `bytes_${T}(3)`, js: f('bytes')(3) as number, ty: 'i32' });
    if (integer) {
      cases.push({ rs: `storeI_${T}(&${is})`, js: f('storeI')(Int32Array.from(INTS)) as ArrayLike<number>, ty: 'arr' });
      cases.push({ rs: `copyI_${T}(&${is})`, js: f('copyI')(Int32Array.from(INTS)) as ArrayLike<number>, ty: 'arr' });
      cases.push({ rs: `mod_${T}(&${is})`, js: f('mod')(Int32Array.from(INTS)) as number, ty: 'i32' });
      for (const k of [7, -1, 65537, 2147483647]) {
        cases.push({ rs: `arithI_${T}(&${is}, ${k})`, js: f('arithI')(Int32Array.from(INTS), k) as ArrayLike<number>, ty: 'arr' });
        cases.push({ rs: `bits_${T}(&${is}, ${k})`, js: f('bits')(Int32Array.from(INTS), k) as ArrayLike<number>, ty: 'arr' });
      }
    }
  }
  assert.deepEqual(compareWithRust(code, cases), []);
});

test('parameters of the new types: &[T] / &mut [T] over the caller memory', () => {
  const { code, diagnostics } = emit(`
export function inc(a: Uint8Array): void { for (let i: i32 = 0; i < a.length; i++) a[i] += 1; }
export function half(a: Float32Array): void { for (let i: i32 = 0; i < a.length; i++) a[i] = a[i] / 2; }
export function sum(a: Uint32Array): f64 { let s: f64 = 0; for (const v of a) s += v; return s; }`);
  assert.deepEqual(diagnostics, []);
  assert.match(code, /fn inc\(mut a: &mut \[u8\]\)/);
  assert.match(code, /fn half\(mut a: &mut \[f32\]\)/);
  assert.match(code, /fn sum\(mut a: &\[u32\]\) -> f64/);
  const out = runRust(code, 'let mut a = vec![255_u8, 1]; inc(&mut a); let mut b = vec![3.0_f32, 1e-45]; half(&mut b); println!("{:?} {:?} {}", a, b, sum(&[4294967295, 1]));');
  assert.equal(out.trim(), '[0, 2] [1.5, 0.0] 4294967296');
});

test('Uint32Array: an element as a bitwise operand is its 32 bits (ToInt32), and when read it is an f64', () => {
  const src = `export function h(u: Uint32Array): i32 { let x: i32 = 0; for (let i: i32 = 0; i < u.length; i++) x = (x ^ u[i]) | 0; return (x + (u[0] & 255)) | 0; }
export function big(u: Uint32Array): f64 { return u[0] + 1; }`;
  const { code, diagnostics } = emit(src);
  assert.deepEqual(diagnostics, []);
  const cases: Case[] = [
    { rs: 'h(&[4294967295, 2147483648, 7])', js: (() => { const u = Uint32Array.of(4294967295, 2147483648, 7); let x = 0; for (const v of u) x = (x ^ v) | 0; return (x + (u[0] & 255)) | 0; })(), ty: 'i32' },
    { rs: 'big(&[4294967295])', js: 4294967296, ty: 'f64' },
  ];
  assert.deepEqual(compareWithRust(code, cases), []);
});

test('errors for the new types: i32 in a floating-point array, f64 as an index, BigInt64Array', () => {
  const diag = (src: string) => emit(src).diagnostics.map((d) => d.code);
  assert.ok(diag('export function f(a: Float32Array, k: i32): void { a[0] = k; }').includes('TSN013'));
  // `a[0] |= 1` on a Float32Array: ToInt32 of the element, exact (formerly TSN026; see bitwise.test.ts).
  assert.deepEqual(diag('export function f(a: Float32Array): void { a[0] |= 1; }'), []);
  assert.ok(diag('export function f(a: BigInt64Array): void { }').includes('TSN011'));
  assert.ok(diag('export function f(a: Uint8Array): Uint8Array { return new Uint8Array(a, 1); }').includes('TSN030'));
  assert.ok(diag('export function f(): Uint8Array { return Uint8Array.prototype; }').length > 0);
});

test('C header and FFI layer: one struct and one xtr_free_<type> per element type; those names cannot be exported (TSN041)', async () => {
  const { emitHeader, emitFfiRust, checkFfi } = await import('../packages/xtrjs/src/compiler/ffi.ts');
  const { loadProgram } = await import('../packages/xtrjs/src/compiler/frontend.ts');
  const { emitRust } = await import('../packages/xtrjs/src/compiler/emit.ts');
  const exportsOf = (src: string) => {
    const dir = mkdtempSync(join(tmpdir(), 'tsn-ffi-'));
    writeFileSync(join(dir, 'a.ts'), src);
    return emitRust(loadProgram([join(dir, 'a.ts')]).program).exports;
  };
  const ex = exportsOf('export function f(a: Uint8ClampedArray, b: Int16Array): Float32Array { b[0] = 1; return new Float32Array(a); }');
  const h = emitHeader(ex);
  for (const s of ['typedef struct XtrU8ClampedArray {\n  uint8_t *ptr;', 'typedef struct XtrF32Array {\n  float *ptr;', 'void xtr_free_u8c(XtrU8ClampedArray a);', 'void xtr_free_u32(XtrU32Array a);']) {
    assert.ok(h.includes(s), s);
  }
  assert.match(h, /XtrF32Array xtr_f\(const uint8_t \*a_ptr, size_t a_len, int16_t \*b_ptr, size_t b_len, XtrError \*err\);/);
  const rs = emitFfiRust(ex);
  assert.match(rs, /a0_ptr: \*const u8, a0_len: usize, a1_ptr: \*mut i16/);
  assert.match(rs, /xtr_no_alias\("b", a1_ptr as usize, a1_len \* 2, "a", a0_ptr as usize, a0_len \* 1\)/);
  assert.match(rs, /13 => xtr_free_u8c\(/);
  const d = checkFfi(exportsOf('export function free_u8c(x: f64): f64 { return x; }'));
  assert.equal(d[0]?.code, 'TSN041');
});
