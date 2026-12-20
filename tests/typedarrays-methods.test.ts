// %TypedArray%.prototype methods without callbacks: fill, slice, subarray (a view: the same memory), set,
// copyWithin, indexOf/lastIndexOf/includes, reverse, sort(), at, keys()/entries()/values(). Rust versus Node.
import '../packages/xtrjs/types/runtime.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compareWithRust, emit, rsF64, rsVec, runRust, type Case } from './support.ts';
import { compileAndLoad, TYPES, VALS } from './typed-support.ts';

function source(): string {
  return TYPES.map(([T, , val]) => {
    const n = (x: string) => (val === 'f64' ? x : `f64(${x})`);
    return `
function dbl_${T}(b: ${T}): void { for (let i: i32 = 0; i < b.length; i++) b[i] *= 2; }
export function fill_${T}(xs: Float64Array, v: f64, s: i32, e: i32): ${T} { const a = new ${T}(xs); a.fill(v, s, e); return a; }
export function fillNew_${T}(n: i32, v: f64): ${T} { return new ${T}(n).fill(v); }
export function slice_${T}(xs: Float64Array, s: i32, e: i32): ${T} { return new ${T}(xs).slice(s, e); }
export function slice1_${T}(xs: Float64Array, s: i32): ${T} { const a = new ${T}(xs); return a.slice(s); }
export function sub_${T}(xs: Float64Array, s: i32, e: i32, v: f64): ${T} {
  const a = new ${T}(xs);
  a.subarray(s, e).fill(v);
  a.subarray(s).subarray(1, e).reverse();
  return a;
}
export function subLen_${T}(xs: Float64Array, s: i32, e: i32): i32 {
  const a = new ${T}(xs);
  return (a.subarray(s, e).length + Math.imul(a.subarray(s, e).byteLength, 1000) + Math.imul(a.length > 2 ? a.subarray(s, e).indexOf(a[2]) : -1, 1000000)) | 0;
}
export function subArg_${T}(xs: Float64Array, s: i32, e: i32): ${T} { const a = new ${T}(xs); dbl_${T}(a.subarray(s, e)); return a; }
export function set_${T}(xs: Float64Array, ys: Float64Array, off: i32): ${T} { const a = new ${T}(xs); a.set(new Int8Array(ys), off); a.set(new ${T}(ys)); return a; }
export function setSame_${T}(xs: Float64Array, s: i32, e: i32, off: i32): ${T} { const a = new ${T}(xs); a.set(a.subarray(s, e), off); return a; }
export function setLit_${T}(xs: Float64Array, off: i32): ${T} { const a = new ${T}(xs); a.set([1.5, -1, 300], off); a.subarray(off).set([7]); return a; }
export function cw_${T}(xs: Float64Array, t: i32, s: i32, e: i32): ${T} { const a = new ${T}(xs); a.copyWithin(t, s, e); a.subarray(1, 9).copyWithin(-2, 0); return a; }
export function idx_${T}(xs: Float64Array, v: f64, from: i32): i32 {
  const a = new ${T}(xs);
  return (a.indexOf(v, from) + Math.imul(a.lastIndexOf(v, from), 1000) + (a.includes(v, from) ? 1000000 : 0)) | 0;
}
export function idx0_${T}(xs: Float64Array, v: f64): i32 {
  const a = new ${T}(xs);
  return (a.indexOf(v) + Math.imul(a.lastIndexOf(v), 1000) + (a.includes(v) ? 1000000 : 0) + (a.length > 3 && a.includes(a[3]) ? 10000000 : 0)) | 0;
}
export function rev_${T}(xs: Float64Array): ${T} { const a = new ${T}(xs); a.reverse(); return a; }
export function sort_${T}(xs: Float64Array): ${T} { const a = new ${T}(xs); a.sort(); a.subarray(0, 5).reverse(); return a; }
export function at_${T}(xs: Float64Array, i: i32): f64 { const a = new ${T}(xs); return ${n('a.at(i)!')}; }
export function iter_${T}(xs: Float64Array): f64 {
  const a = new ${T}(xs);
  let s: f64 = 0;
  for (const i of a.keys()) s = s * 0.5 + f64(i);
  for (const [i, v] of a.entries()) s += f64(i) * ${n('v')};
  for (const [, v] of a.entries()) s -= ${n('v')};
  for (const v of a.values()) s += ${n('v')};
  for (const v of a.subarray(1, 3)) s += ${n('v')};
  for (const v of new ${T}(xs).subarray(-2)) s *= ${n('v')};
  return s;
}`;
  }).join('\n');
}

const IDX = [-100, -5, 0, 2, 47, 100];

test('fill, slice, subarray, set, copyWithin, indexOf/lastIndexOf/includes, reverse, sort, at, keys/entries/values: as in Node', async () => {
  const { code, js } = await compileAndLoad(source());
  const cases: Case[] = [];
  // A constant (not a literal per case): with thousands of cases the test main would be huge.
  const xs = 'TSN_XS';
  const withXs = `${code}\nconst TSN_XS: [f64; ${VALS.length}] = [${VALS.map(rsF64).join(', ')}];\n`;
  const X = () => Float64Array.from(VALS);
  const ys = [3.5, -129, 1e10];
  const a = (v: unknown) => v as ArrayLike<number>;
  for (const [T] of TYPES) {
    const f = (n: string) => js[`${n}_${T}`];
    for (const s of IDX) {
      for (const e of IDX) {
        cases.push({ rs: `fill_${T}(&${xs}, ${rsF64(2.5)}, ${s}, ${e})`, js: a(f('fill')(X(), 2.5, s, e)), ty: 'arr' });
        cases.push({ rs: `slice_${T}(&${xs}, ${s}, ${e})`, js: a(f('slice')(X(), s, e)), ty: 'arr' });
        cases.push({ rs: `sub_${T}(&${xs}, ${s}, ${e}, ${rsF64(-7)})`, js: a(f('sub')(X(), s, e, -7)), ty: 'arr' });
        cases.push({ rs: `subLen_${T}(&${xs}, ${s}, ${e})`, js: f('subLen')(X(), s, e) as number, ty: 'i32' });
        cases.push({ rs: `subArg_${T}(&${xs}, ${s}, ${e})`, js: a(f('subArg')(X(), s, e)), ty: 'arr' });
        cases.push({ rs: `cw_${T}(&${xs}, ${s}, ${e}, -3)`, js: a(f('cw')(X(), s, e, -3)), ty: 'arr' });
      }
      cases.push({ rs: `slice1_${T}(&${xs}, ${s})`, js: a(f('slice1')(X(), s)), ty: 'arr' });
      for (const v of [0, -0, 1, 255, NaN, 128, 2.5, -1, Infinity]) {
        cases.push({ rs: `idx_${T}(&${xs}, ${rsF64(v)}, ${s})`, js: f('idx')(X(), v, s) as number, ty: 'i32' });
      }
    }
    for (const v of [0, -0, 1, 255, NaN, 128, 2.5, -1, Infinity, -Infinity, 4294967295]) {
      cases.push({ rs: `idx0_${T}(&${xs}, ${rsF64(v)})`, js: f('idx0')(X(), v) as number, ty: 'i32' });
      cases.push({ rs: `fillNew_${T}(5, ${rsF64(v)})`, js: a(f('fillNew')(5, v)), ty: 'arr' });
    }
    for (const off of [0, 10, 45]) {
      cases.push({ rs: `set_${T}(&${xs}, &${rsVec('f64', ys)}, ${off})`, js: a(f('set')(X(), Float64Array.from(ys), off)), ty: 'arr' });
      cases.push({ rs: `setLit_${T}(&${xs}, ${off})`, js: a(f('setLit')(X(), off)), ty: 'arr' });
    }
    for (const [s, e, off] of [[0, 10, 5], [10, 20, 0], [5, 48, 0], [-3, 48, 2], [0, 0, 48], [20, 30, 25]]) {
      cases.push({ rs: `setSame_${T}(&${xs}, ${s}, ${e}, ${off})`, js: a(f('setSame')(X(), s, e, off)), ty: 'arr' });
    }
    cases.push({ rs: `rev_${T}(&${xs})`, js: a(f('rev')(X())), ty: 'arr' });
    cases.push({ rs: `sort_${T}(&${xs})`, js: a(f('sort')(X())), ty: 'arr' });
    for (const i of [-48, -1, 0, 5, 47]) cases.push({ rs: `at_${T}(&${xs}, ${i})`, js: f('at')(X(), i) as number, ty: 'f64' });
    cases.push({ rs: `iter_${T}(&${xs})`, js: f('iter')(X()) as number, ty: 'f64' });
  }
  assert.deepEqual(compareWithRust(withXs, cases), []);
});

test('Float64Array sort(): -0 before +0 and every NaN last (negative NaNs too), as the spec says', () => {
  const { code, diagnostics } = emit('export function s(a: Float64Array): void { a.sort(); }');
  assert.deepEqual(diagnostics, []);
  const out = runRust(code, 'let mut v = vec![f64::NAN, 0.0, -f64::NAN, -0.0, -1.0, f64::INFINITY, f64::NEG_INFINITY]; s(&mut v); println!("{:?}", v.iter().map(|x| if x.is_nan() { "NaN".to_string() } else { format!("{:?}", x) }).collect::<Vec<_>>());');
  assert.equal(out.trim(), '["-inf", "-1.0", "-0.0", "0.0", "inf", "NaN", "NaN"]');
});

test('out of range: at() is undefined (with `!`, the XTR TypeError); set() throws RangeError, as in JS', () => {
  const { code, diagnostics } = emit(`
export function at(a: Int8Array, i: i32): i32 { return a.at(i)!; }
export function put(a: Uint16Array, k: i32): void { a.set([1, 2], k); }`);
  assert.deepEqual(diagnostics, []);
  for (const i of [2, -3]) assert.equal(runRust(code, `let e = at(&[1, 2], ${i}).unwrap_err(); println!("{} {}", e.name(), e.message().unwrap());`).trim(), 'TypeError XTR: non-null assertion failed: a.at(i)! is undefined (prog.ts:2)');
  const e = (k: number) => runRust(code, `let mut v = vec![0_u16; 3]; let e = put(&mut v, ${k}).unwrap_err(); println!("{} {} {:?}", e.name(), e.message().unwrap(), v);`).trim();
  assert.equal(e(2), 'RangeError The sum of the length of the given object and the offset cannot be greater than the length of this TypedArray [0, 0, 0]');
  assert.match(e(-1), /^RangeError /);
  assert.throws(() => new Uint16Array(3).set([1, 2], 2), RangeError);
});

test('subarray is the same memory: a parameter written through a view becomes writable; TSN016 with the view and its array', () => {
  const ok = emit(`
function neg(b: Float32Array): void { for (let i: i32 = 0; i < b.length; i++) b[i] = -b[i]; }
export function f(a: Float32Array): void { neg(a.subarray(1)); }
export function g(a: Uint8Array): void { a.subarray(2, 4).fill(9); }`);
  assert.deepEqual(ok.diagnostics, []);
  assert.match(ok.code, /fn f\(mut a: &mut \[f32\]\)/);
  assert.match(ok.code, /fn g\(mut a: &mut \[u8\]\)/);
  assert.equal(runRust(ok.code, 'let mut v = vec![1.0_f32, 2.0, 3.0]; f(&mut v); let mut w = vec![1_u8; 5]; g(&mut w); println!("{:?} {:?}", v, w);').trim(), '[1.0, -2.0, -3.0] [1, 1, 9, 9, 1]');
  const d = emit(`
function cp(dst: Float64Array, src: Float64Array): void { dst[0] = src[0]; }
export function f(a: Float64Array): void { cp(a.subarray(0, 1), a); }`).diagnostics;
  assert.equal(d[0]?.code, 'TSN016');
});

test('errors: subarray as a value (TSN017), fill/sort of a variable as a value (TSN017), toSorted (TSN099), keys() outside for … of', () => {
  const codes = (src: string) => emit(src).diagnostics.map((d) => d.code);
  assert.ok(codes('export function f(a: Float64Array): f64 { const v = a.subarray(1); return v[0]; }').includes('TSN017'));
  assert.ok(codes('export function f(a: Float64Array): Float64Array { return a.subarray(1); }').includes('TSN017'));
  assert.ok(codes('export function f(a: Float64Array): Float64Array { const b = new Float64Array(a); return b.fill(1); }').includes('TSN017'));
  assert.ok(codes('export function f(a: Float64Array): Float64Array { return a.toSorted(); }').includes('TSN099'));
  assert.ok(codes('export function f(a: Float64Array): Float64Array { return a.toReversed(); }').includes('TSN099'));
  assert.ok(codes('export function f(a: Float64Array): f64 { const k = a.keys(); return 0; }').includes('TSN099'));
  assert.ok(codes('export function f(a: Float64Array): void { const x = a.set(a); }').length > 0);
  assert.deepEqual(codes('export function f(n: i32): Float64Array { return new Float64Array(n).fill(1).reverse(); }'), []);
});
