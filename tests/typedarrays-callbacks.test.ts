// Typed array methods with callbacks: map, filter, reduce, reduceRight, forEach, some, every, find,
// findIndex, findLast, findLastIndex, sort(cmp) and T.from(src, mapFn). The callback is written inline (arrow or
// function) or is a function of the file, and is compiled inside the loop. Rust versus Node.
import '../packages/xtrjs/types/runtime.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compareWithRust, emit, rsF64, rsVec, runRust, type Case } from './support.ts';
import { compileAndLoad, TYPES, VALS } from './typed-support.ts';

function source(): string {
  return TYPES.map(([T, , val]) => {
    const n = (x: string) => (val === 'f64' ? x : `f64(${x})`);
    const ent = val === 'i32';
    return `
export function map_${T}(xs: Float64Array, k: f64): ${T} { const a = new ${T}(xs); return a.map((v, i) => ${n('v')} * k + f64(i)); }
export function mapId_${T}(xs: Float64Array): ${T} { return new ${T}(xs).map((v) => v); }
export function mapWrite_${T}(xs: Float64Array): ${T} {
  const a = new ${T}(xs);
  return a.map((v, i) => {
    if (i < ((a.length - 1) | 0)) a[(i + 1) | 0] = v;
    return v;
  });
}
export function filter_${T}(xs: Float64Array, t: f64): ${T} { return new ${T}(xs).filter((v) => ${n('v')} > t); }
export function reduce_${T}(xs: Float64Array): f64 { return new ${T}(xs).reduce((s: f64, v, i) => s * 0.5 + ${n('v')} - f64(i), 0); }
export function reduceR_${T}(xs: Float64Array): f64 { return new ${T}(xs).reduceRight((s: f64, v, i) => s * 0.5 + ${n('v')} - f64(i), 1); }
export function reduce1_${T}(xs: Float64Array): f64 {
  const a = new ${T}(xs);
  return ${n(`a.reduce((s, v) => ${ent ? '(s ^ v) | 0' : 's * 0.5 + v'})`)} + ${n(`a.reduceRight((s, v) => ${ent ? '(Math.imul(s, 3) + v) | 0' : 's * 0.25 - v'})`)};
}
export function each_${T}(xs: Float64Array): f64 {
  let s: f64 = 0;
  let c: i32 = 0;
  new ${T}(xs).forEach((v, i) => {
    s = s * 0.9 + ${n('v')};
    c = (c + i) | 0;
  });
  return s + f64(c);
}
export function pred_${T}(xs: Float64Array, t: f64): i32 {
  const a = new ${T}(xs);
  let r: i32 = 0;
  if (a.some((v) => ${n('v')} > t)) r = r | 1;
  if (a.every((v) => ${n('v')} <= t)) r = r | 2;
  if (a.every(function (v: ${val}): boolean { return ${n('v')} === ${n('v')}; })) r = r | 4;
  return (r + Math.imul(a.findIndex((v) => ${n('v')} > t), 16) + Math.imul(a.findLastIndex((v) => ${n('v')} > t), 4096)) | 0;
}
export function find_${T}(xs: Float64Array, t: f64): f64 {
  const a = new ${T}(xs);
  return ${n(`a.find((v) => ${n('v')} > t)!`)} * 3 + ${n(`a.findLast((v) => ${n('v')} > t)!`)};
}
export function sortCmp_${T}(xs: Float64Array): ${T} { const a = new ${T}(xs); a.sort((x, y) => ${ent ? 'y - x' : 'y - x'}); return a; }
export function sortStable_${T}(xs: Float64Array): ${T} {
  const a = new ${T}(xs);
  a.sort((x, y) => Math.floor(${n('x')} / 100) - Math.floor(${n('y')} / 100));
  a.subarray(1, 6).sort((x, y) => (${n('x')} < ${n('y')} ? 1 : ${n('x')} > ${n('y')} ? -1 : 0));
  return a;
}
export function from_${T}(xs: Float64Array): ${T} { return ${T}.from(new Float64Array(xs), (v, i) => v * 2 + f64(i)); }
export function fromSelf_${T}(xs: Float64Array): ${T} { const a = new ${T}(xs); return ${T}.from(a, (v) => { a[0] = a[1]; return v; }); }
export function fromLit_${T}(k: f64): ${T} { return ${T}.from([1, 2.5, -3], (v) => v * k); }
export function nested_${T}(xs: Float64Array, ys: Float64Array): ${T} {
  const a = new ${T}(xs);
  return a.map((v) => ys.reduce((s, w) => s + w * ${n('v')}, 0));
}`;
  }).join('\n');
}

const NO_NAN = VALS.filter((x) => !Number.isNaN(x));

test('map, filter, reduce, reduceRight, forEach, some, every, find*, sort(cmp) and from(src, mapFn) give the same as Node', async () => {
  const { code, js } = await compileAndLoad(source());
  const cases: Case[] = [];
  const withXs = `${code}\nconst TSN_XS: [f64; ${VALS.length}] = [${VALS.map(rsF64).join(', ')}];\nconst TSN_SN: [f64; ${NO_NAN.length}] = [${NO_NAN.map(rsF64).join(', ')}];\n`;
  const X = () => Float64Array.from(VALS);
  const a = (v: unknown) => v as ArrayLike<number>;
  for (const [T] of TYPES) {
    const f = (n: string) => js[`${n}_${T}`];
    for (const k of [2, -0.5, NaN]) cases.push({ rs: `map_${T}(&TSN_XS, ${rsF64(k)})`, js: a(f('map')(X(), k)), ty: 'arr' });
    cases.push({ rs: `mapId_${T}(&TSN_XS)`, js: a(f('mapId')(X())), ty: 'arr' });
    cases.push({ rs: `mapWrite_${T}(&TSN_XS)`, js: a(f('mapWrite')(X())), ty: 'arr' });
    for (const t of [-1, 0, 100, 1e9, Infinity, -Infinity]) {
      cases.push({ rs: `filter_${T}(&TSN_XS, ${rsF64(t)})`, js: a(f('filter')(X(), t)), ty: 'arr' });
      cases.push({ rs: `pred_${T}(&TSN_XS, ${rsF64(t)})`, js: f('pred')(X(), t) as number, ty: 'i32' });
    }
    for (const t of [-1, 0, 100]) cases.push({ rs: `find_${T}(&TSN_XS, ${rsF64(t)})`, js: f('find')(X(), t) as number, ty: 'f64' });
    cases.push({ rs: `reduce_${T}(&TSN_XS)`, js: f('reduce')(X()) as number, ty: 'f64' });
    cases.push({ rs: `reduceR_${T}(&TSN_XS)`, js: f('reduceR')(X()) as number, ty: 'f64' });
    cases.push({ rs: `reduce1_${T}(&TSN_XS)`, js: f('reduce1')(X()) as number, ty: 'f64' });
    cases.push({ rs: `each_${T}(&TSN_XS)`, js: f('each')(X()) as number, ty: 'f64' });
    // Consistent comparators (no NaN): with any stable sort the result is the same.
    cases.push({ rs: `sortCmp_${T}(&TSN_SN)`, js: a(f('sortCmp')(Float64Array.from(NO_NAN))), ty: 'arr' });
    cases.push({ rs: `sortStable_${T}(&TSN_SN)`, js: a(f('sortStable')(Float64Array.from(NO_NAN))), ty: 'arr' });
    cases.push({ rs: `from_${T}(&TSN_XS)`, js: a(f('from')(X())), ty: 'arr' });
    cases.push({ rs: `fromSelf_${T}(&TSN_XS)`, js: a(f('fromSelf')(X())), ty: 'arr' });
    for (const k of [3, -0.5]) cases.push({ rs: `fromLit_${T}(${rsF64(k)})`, js: a(f('fromLit')(k)), ty: 'arr' });
    const ys = [0.5, -2, 3];
    cases.push({ rs: `nested_${T}(&TSN_XS, &${rsVec('f64', ys)})`, js: a(f('nested')(X(), Float64Array.from(ys))), ty: 'arr' });
  }
  assert.deepEqual(compareWithRust(withXs, cases), []);
});

test('callbacks: a file function by name, return inside loops, its own break, a record as the accumulator', async () => {
  const { code, js } = await compileAndLoad(`
type MinMax = { min: f64; max: f64 };
function twice(v: f64): f64 { return v * 2; }
function pos(v: f64, i: i32): boolean { return v > 0 && i > 0; }
export function named(xs: Float64Array): Float64Array { return xs.map(twice).filter(pos); }
export function loops(xs: Int32Array): i32 {
  return xs.findIndex((v) => {
    for (let j: i32 = 0; j < 10; j++) {
      if (j === 5) break;
      if (v === j) return true;
    }
    return false;
  });
}
export function mm(xs: Float64Array): f64 {
  const r: MinMax = xs.reduce((acc: MinMax, v) => {
    acc.min = Math.min(acc.min, v);
    return { min: acc.min, max: Math.max(acc.max, v) };
  }, { min: Infinity, max: -Infinity });
  return r.max - r.min;
}
export function sum(xs: Float64Array): f64 { let s: f64 = 0; for (const v of xs) s += v; xs.forEach((v) => s += v); return s; }
export function count(xs: Uint8Array): i32 { return xs.reduce((n, v) => (v > 127 ? (n + 1) | 0 : n), 0); }`);
  const xs = [3, -1, 0.5, 7, -0, NaN, 2];
  const cases: Case[] = [
    { rs: `named(&${rsVec('f64', xs)})`, js: js.named(Float64Array.from(xs)) as ArrayLike<number>, ty: 'arr' },
    { rs: 'loops(&[9, 8, 7, 3, 6])', js: js.loops(Int32Array.of(9, 8, 7, 3, 6)) as number, ty: 'i32' },
    { rs: 'loops(&[9, 8, 7, 6])', js: js.loops(Int32Array.of(9, 8, 7, 6)) as number, ty: 'i32' },
    { rs: `mm(&${rsVec('f64', [3, -1, 0.5, 7])})`, js: js.mm(Float64Array.of(3, -1, 0.5, 7)) as number, ty: 'f64' },
    { rs: `sum(&${rsVec('f64', [3, -1, 0.5])})`, js: js.sum(Float64Array.of(3, -1, 0.5)) as number, ty: 'f64' },
    { rs: 'count(&[1, 200, 128, 127])', js: js.count(Uint8Array.of(1, 200, 128, 127)) as number, ty: 'i32' },
  ];
  assert.deepEqual(compareWithRust(code, cases), []);
});

test('find with no match is undefined (with `!`, the XTR TypeError); reduce of an empty array without an initial value throws TypeError, like JS', () => {
  const { code, diagnostics } = emit(`
export function f(a: Float64Array): f64 { return a.find((v) => v > 10)!; }
export function g(a: Int16Array): i32 { return a.reduce((s, v) => (s + v) | 0); }`);
  assert.deepEqual(diagnostics, []);
  assert.equal(runRust(code, 'let e = f(&[1.0]).unwrap_err(); println!("{} {}", e.name(), e.message().unwrap());').trim(), 'TypeError XTR: non-null assertion failed: a.find((v) => v > 10)! is undefined (prog.ts:2)');
  assert.equal(runRust(code, 'let e = g(&[]).unwrap_err(); println!("{} {}", e.name(), e.message().unwrap());').trim(), 'TypeError reduce needs to provide an initial value for an empty TypedArray');
  assert.throws(() => new Int16Array(0).reduce((s, v) => s + v), TypeError);
});

test('sort(cmp) with an inconsistent comparator finishes without a panic (the order is left unspecified)', () => {
  const { code, diagnostics } = emit('export function s(a: Float64Array): void { a.sort((x, y) => (x > y ? -1 : 1)); a.sort((x, y) => NaN); }');
  assert.deepEqual(diagnostics, []);
  const out = runRust(code, 'let mut v: Vec<f64> = (0..200).map(|i| ((i * 37) % 101) as f64).collect(); s(&mut v); println!("{}", v.len());');
  assert.equal(out.trim(), '200');
});

test('errors: a comparator that writes outside (TSN034), a third parameter', () => {
  const codes = (src: string) => emit(src).diagnostics.map((d) => d.code);
  assert.ok(codes('export function f(a: Float64Array): i32 { let c: i32 = 0; a.sort((x, y) => { c++; return x - y; }); return c; }').includes('TSN034'));
  assert.ok(codes('export function f(a: Float64Array, b: Float64Array): void { a.sort((x, y) => { b[0] = x; return x - y; }); }').includes('TSN034'));
  assert.deepEqual(codes('export function f(a: Float64Array): void { a.sort((x, y) => { let d: f64 = x - y; d = d * 2; return d; }); }'), []);
  // A function stored in a variable now compiles (closures, tests/closures.test.ts).
  assert.deepEqual(codes('export function f(): f64 { const g = (x: f64): f64 => x; return g(1); }'), []);
  assert.ok(codes('export function f(a: Float64Array): Float64Array { return a.map((v, i, arr) => v); }').includes('TSN099'));
  assert.ok(codes('export function f(a: Float32Array): Float32Array { return a.map((v) => i32(v)); }').includes('TSN013'));
  assert.ok(codes('export function f(a: Int32Array): void { const x = a.forEach((v) => v); }').length > 0);
  // A comparator over Int32Array: `y - x` is computed in f64 (exact as in JS; in i32 it would overflow).
  const { code, diagnostics } = emit('export function f(a: Int32Array): void { a.sort((x, y) => y - x); }');
  assert.deepEqual(diagnostics, []);
  assert.equal(runRust(code, 'let mut v = vec![-2147483648, 2147483647, 0]; f(&mut v); println!("{:?}", v);').trim(), '[2147483647, 0, -2147483648]');
});

test('filter with a number as the condition: JS ToBoolean (0, -0 and NaN are dropped), the same in Node and in Rust', () => {
  const src = 'export function f(a: Float64Array): Float64Array { return a.filter((v) => v); }\nexport function g(a: Int32Array): f64 { return a.filter((v) => v).length; }';
  const { code, diagnostics } = emit(src);
  assert.deepEqual(diagnostics, []);
  const xs = [0, -0, NaN, 1, -2.5, Infinity, 0, 3];
  const js = Float64Array.from(xs).filter((v) => v);
  const cases: Case[] = [
    { rs: `f(&${rsVec('f64', xs)})`, js: Array.from(js), ty: 'arr' },
    { rs: 'g(&[0, 1, -1, 0, 5])', js: Int32Array.from([0, 1, -1, 0, 5]).filter((v) => v).length, ty: 'f64' },
  ];
  assert.deepEqual(compareWithRust(code, cases), []);
});
