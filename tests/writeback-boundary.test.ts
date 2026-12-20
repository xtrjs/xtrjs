// Write-back at the boundary (XTR_PARAM_WRITEBACK): the Rust compiled for the registry returns the final value
// of each parameter that changes, and the installer's planner (cpp/xtr_writeback.h) turns it into operations on
// the same JS objects. Here those operations are applied to JS objects in Node and compared with the function's
// JavaScript version: the same final state, the same identity of the inner objects (those that were already there
// are still the same objects; added ones are new) and the same error, also when the function throws after
// changing its parameter.
import '../packages/xtrjs/types/runtime.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as N from './fixtures/writeback.ts';
import { compileCrate } from '../packages/xtrjs/src/compiler/project.ts';
import { loadProgram } from '../packages/xtrjs/src/compiler/frontend.ts';
import { emitRust, type ExportedFn } from '../packages/xtrjs/src/compiler/emit.ts';
import { ERROR_KIND, isList, isMap, isOpt, isRec, isSet, byRef, type Ty } from '../packages/xtrjs/src/compiler/types.ts';

const root = fileURLToPath(new URL('..', import.meta.url));
const CPP = join(root, 'packages/xtrjs/cpp');
const FIXTURE = join(root, 'tests/fixtures/writeback.ts');

function compile(): string {
  const out = mkdtempSync(join(tmpdir(), 'xtr-writeback-'));
  const r = compileCrate([FIXTURE], out, { jsi: true });
  assert.deepEqual(r.diagnostics, []);
  const b = spawnSync('cargo', ['build', '--release', '--lib', '--quiet'], { cwd: out, encoding: 'utf8' });
  assert.equal(b.status, 0, b.stderr);
  const bin = join(out, 'writeback_test');
  const cc = spawnSync('xcrun', ['clang++', '-std=c++20', '-Wall', '-Werror', '-O1', '-I', CPP, join(root, 'tests/c/writeback_test.cpp'), join(out, 'target/release/libxtr_out.a'), '-o', bin], { encoding: 'utf8' });
  assert.equal(cc.status, 0, cc.stderr);
  return bin;
}
let binary: string | undefined;
const bin = () => (binary ??= compile());

const exportsOf = (() => {
  let m: Map<string, ExportedFn> | undefined;
  return () => (m ??= new Map(emitRust(loadProgram([FIXTURE]).program).exports.map((f) => [f.name, f])));
})();

// ---- values ↔ tokens (the format of tests/c/writeback_test.cpp)

const hex = (x: number) => new DataView(new Float64Array([x]).buffer).getBigUint64(0, true).toString(16).padStart(16, '0');
const fromHex = (h: string) => {
  const dv = new DataView(new ArrayBuffer(8));
  dv.setBigUint64(0, BigInt('0x' + h), true);
  return dv.getFloat64(0, true);
};

function tokens(v: unknown, t: Ty): string[] {
  if (t === 'i32') return [String(v)];
  if (t === 'f64') return [hex(v as number)];
  if (t === 'bool') return [v ? '1' : '0'];
  if (t === 'str') {
    const s = v as string;
    return [String(s.length), ...Array.from({ length: s.length }, (_, i) => String(s.charCodeAt(i)))];
  }
  if (isOpt(t)) return v === undefined ? ['0'] : v === null ? ['1'] : ['2', ...tokens(v, t.opt)];
  if (isList(t)) return [String((v as unknown[]).length), ...(v as unknown[]).flatMap((x) => tokens(x, t.list))];
  if (isRec(t)) return t.fields.flatMap((f) => tokens((v as Record<string, unknown>)[f.name], f.ty));
  if (isMap(t)) return [String((v as Map<unknown, unknown>).size), ...[...(v as Map<unknown, unknown>)].flatMap(([k, x]) => [...tokens(k, t.map), ...tokens(x, t.val)])];
  if (isSet(t)) return [String((v as Set<unknown>).size), ...[...(v as Set<unknown>)].flatMap((x) => tokens(x, t.set))];
  throw new Error(`type ${JSON.stringify(t)}`);
}

function value(ts_: string[], t: Ty): unknown {
  const n = () => ts_.shift()!;
  if (t === 'i32') return Number(n());
  if (t === 'f64') return fromHex(n());
  if (t === 'bool') return n() === '1';
  if (t === 'str') return String.fromCharCode(...Array.from({ length: Number(n()) }, () => Number(n())));
  if (isOpt(t)) {
    const e = n();
    return e === '0' ? undefined : e === '1' ? null : value(ts_, t.opt);
  }
  if (isList(t)) return Array.from({ length: Number(n()) }, () => value(ts_, t.list));
  if (isRec(t)) return Object.fromEntries(t.fields.map((f) => [f.name, value(ts_, f.ty)]));
  if (isMap(t)) {
    const len = Number(n());
    const m = new Map();
    for (let i = 0; i < len; i++) {
      const k = value(ts_, t.map);
      m.set(k, value(ts_, t.val));
    }
    return m;
  }
  if (isSet(t)) return new Set(Array.from({ length: Number(n()) }, () => value(ts_, t.set)));
  throw new Error(`type ${JSON.stringify(t)}`);
}

/** The objects of a value in preorder (the value, and inside it elements, fields and Map values in order), with their type. */
function preorder(v: unknown, t: Ty, out: { obj: object; ty: Ty }[] = []): { obj: object; ty: Ty }[] {
  if (isOpt(t)) return v === undefined || v === null ? out : preorder(v, t.opt, out);
  if (!(isList(t) || isRec(t) || isMap(t) || isSet(t))) return out;
  out.push({ obj: v as object, ty: t });
  if (isList(t)) for (const x of v as unknown[]) preorder(x, t.list, out);
  else if (isRec(t)) for (const f of t.fields) preorder((v as Record<string, unknown>)[f.name], f.ty, out);
  else if (isMap(t)) for (const x of (v as Map<unknown, unknown>).values()) preorder(x, t.val, out);
  return out;
}

/** Applies the operations the harness prints to the objects (by preorder number). */
function applyFix(ops: string[], objects: { obj: object; ty: Ty }[]) {
  for (const line of ops) {
    const ts_ = line.split(' ').slice(1);
    const op = ts_.shift()!;
    const { obj, ty } = objects[Number(ts_.shift())];
    if (op === 'len') (obj as unknown[]).length = Number(ts_.shift());
    else if (op === 'idx') {
      const i = Number(ts_.shift());
      (obj as unknown[])[i] = value(ts_, (ty as { list: Ty }).list);
    } else if (op === 'fld') {
      const f = (ty as { fields: { name: string; ty: Ty }[] }).fields[Number(ts_.shift())];
      (obj as Record<string, unknown>)[f.name] = value(ts_, f.ty);
    } else if (op === 'del') {
      const k = value(ts_, isMap(ty) ? ty.map : (ty as { set: Ty }).set);
      (obj as Map<unknown, unknown>).delete(k);
    } else if (op === 'put') {
      if (isMap(ty)) {
        const k = value(ts_, ty.map);
        (obj as Map<unknown, unknown>).set(k, value(ts_, ty.val));
      } else (obj as Set<unknown>).add(value(ts_, (ty as { set: Ty }).set));
    } else throw new Error(`operation ${line}`);
    assert.equal(ts_.length, 0, `extra tokens in «${line}»`);
  }
}

/** Same state (Object.is on numbers) and same identity: the object at each position has the same origin number. */
function compareCases(a: unknown, b: unknown, t: Ty, idA: Map<object, number>, idB: Map<object, number>, path: string) {
  if (isOpt(t)) {
    if (a === undefined || a === null || b === undefined || b === null) assert.ok(Object.is(a, b), `${path}: js=${String(a)} native=${String(b)}`);
    else compareCases(a, b, t.opt, idA, idB, path);
    return;
  }
  if (!(isList(t) || isRec(t) || isMap(t) || isSet(t))) {
    assert.ok(Object.is(a, b), `${path}: js=${String(a)} native=${String(b)}`);
    return;
  }
  assert.equal(idB.get(b as object), idA.get(a as object), `${path}: identity (origin number; undefined = new object)`);
  if (isList(t)) {
    const x = a as unknown[];
    const y = b as unknown[];
    assert.equal(y.length, x.length, `${path}.length`);
    x.forEach((v, i) => compareCases(v, y[i], t.list, idA, idB, `${path}[${i}]`));
  } else if (isRec(t)) {
    assert.deepEqual(Object.keys(b as object), Object.keys(a as object), `${path}: keys`);
    for (const f of t.fields) compareCases((a as Record<string, unknown>)[f.name], (b as Record<string, unknown>)[f.name], f.ty, idA, idB, `${path}.${f.name}`);
  } else if (isMap(t)) {
    const x = [...(a as Map<unknown, unknown>)];
    const y = [...(b as Map<unknown, unknown>)];
    assert.equal(y.length, x.length, `${path}.size`);
    x.forEach(([k, v], i) => {
      assert.ok(Object.is(k, y[i][0]), `${path}: key ${i}: js=${String(k)} native=${String(y[i][0])}`);
      compareCases(v, y[i][1], t.val, idA, idB, `${path}.get(${String(k)})`);
    });
  } else {
    assert.deepEqual([...(b as Set<unknown>)], [...(a as Set<unknown>)], `${path}: elements in order`);
  }
}

/**
 * Calls `name` in JS (with the arguments from `make()`) and through the registry (with another copy), applies the
 * write-back operations to a third copy and compares.
 */
function testCase(name: string, make: () => unknown[]) {
  const f = exportsOf().get(name)!;
  const fn = (N as unknown as Record<string, (...a: unknown[]) => unknown>)[name];
  // JS
  const js = make();
  const originJs = new Map<object, number>();
  let id = 0;
  f.params.forEach((t, k) => {
    if (byRef(t)) for (const o of preorder(js[k], t)) originJs.set(o.obj, id++);
  });
  let retJs: unknown;
  let errJs: Error | undefined;
  try {
    retJs = fn(...js);
  } catch (e) {
    errJs = e as Error;
  }
  // Native: the arguments as tokens; the operations, on another copy.
  const entry = [name, ...f.params.flatMap((t, k) => tokens(make()[k], t))].join(' ');
  const r = spawnSync(bin(), ['call'], { input: entry, encoding: 'utf8' });
  assert.equal(r.status, 0, `${name}: ${r.stderr}`);
  const lines = r.stdout.trim().split('\n');
  const native = make();
  const objects: { obj: object; ty: Ty }[] = [];
  f.params.forEach((t, k) => {
    if (byRef(t)) preorder(native[k], t, objects);
  });
  const originNat = new Map(objects.map((o, i) => [o.obj, i]));
  applyFix(lines.filter((l) => l.startsWith('op ')), objects);
  // The error: the same class and the same message.
  const [, code, ...msg] = lines[0].split(' ');
  if (errJs) {
    assert.equal(Number(code), ERROR_KIND[errJs.name], `${name}: error class (${errJs.name})`);
    assert.equal(msg.join(' '), errJs.message, `${name}: message`);
  } else {
    assert.equal(code, '0', `${name}: unexpected native error ${lines[0]}`);
    if (f.ret !== 'void') compareCases(retJs, value(lines[1].split(' ').slice(1), f.ret), f.ret, new Map(), new Map(), `${name}()`);
  }
  f.params.forEach((t, k) => compareCases(js[k], native[k], t, originJs, originNat, `${name}: ${f.paramNames[k]}`));
  return lines.filter((l) => l.startsWith('op '));
}

test('param_flags: XTR_PARAM_WRITEBACK (1) on the parameters that change; NULL if none', () => {
  const r = spawnSync(bin(), ['flags'], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const l = Object.fromEntries(r.stdout.trim().split('\n').map((x) => x.split(' ')));
  assert.equal(l.push, '1,0');
  assert.equal(l.pass, '1,1');
  assert.equal(l.copyInto, '1,0');
  assert.equal(l.sum, '-');
  assert.equal(l.local, '-');
  assert.equal(l.moves, '1,0');
  assert.equal(l.grows, '1,0');
  assert.equal(l.prune, '1,0');
});

test('Array of scalars: grow, shrink, reorder, write and strings; the same state as in JS', () => {
  for (const xs of [[], [3, -0, 1.5], [NaN, 2, -Infinity, 2]]) {
    testCase('push', () => [xs.slice(), 4.5]);
    testCase('sorts', () => [xs.slice()]);
    testCase('remove', () => [xs.slice()]);
    testCase('doubleUp2', () => [xs.slice()]);
    testCase('trims', () => [xs.slice(), Math.min(1, xs.length)]);
    testCase('writes', () => [xs.slice(), xs.length, -0]);
    testCase('caught', () => [xs.slice()]);
    testCase('sum', () => [xs.slice()]);
  }
  testCase('trims', () => [[1, 2], -1]); // RangeError before changing anything
  testCase('reverse', () => [[1, 2, 3]]);
  testCase('splice', () => [[1, 2, 3], 1]);
  testCase('greet', () => [['a', '\uD800']]);
  testCase('greet', () => [[]]);
  testCase('negates', () => [[true, false, true]]);
  testCase('pass', () => [[1, 2, 3], [9]]);
  testCase('copyInto', () => [[7], [1, 2]]);
  testCase('rows', () => [[[3, 1], [], [0]]]);
  testCase('rows', () => [[]]);
});

test('only the differences are written: nothing if unchanged, one index if one changes, length when growing or shrinking', () => {
  assert.deepEqual(testCase('doubleUp2', () => [[0, -0, NaN]]), []);
  assert.deepEqual(testCase('writes', () => [[1, 2, 3], 1, 5]), ['op idx 0 1 4014000000000000']);
  assert.deepEqual(testCase('writes', () => [[1], 1, 5]), ['op len 0 2', 'op idx 0 1 4014000000000000']);
  assert.deepEqual(testCase('trims', () => [[1, 2, 3], 1]), ['op len 0 1']);
  // -0 where there was 0 is a change (Object.is tells them apart).
  assert.deepEqual(testCase('writes', () => [[0], 0, -0]), ['op idx 0 0 8000000000000000']);
});

test('throws after changing: the change is written back and the error is the same', () => {
  assert.deepEqual(testCase('pushAndThrow', () => [[1], -2]), ['op len 0 2', 'op idx 0 1 c000000000000000']);
  testCase('pushAndThrow', () => [[], 3]);
});

test('records: the fields that change, on the same object; inner objects keep their identity', () => {
  testCase('moves', () => [{ x: 1, y: 2 }, 0.5]);
  testCase('moveAll', () => [[{ x: 1, y: 2 }, { x: -0, y: 3 }], 2]);
  testCase('moveAll', () => [[], 2]);
  testCase('raiseFirst', () => [[{ x: 1, y: 2 }, { x: 5, y: 6 }, { x: 7, y: 8 }]]);
  testCase('grows', () => [{ id: 7, pts: [{ x: 1, y: 1 }], marks: new Set([3]) }, 2.5]);
  testCase('grows', () => [{ id: 0, pts: [], marks: new Set<number>() }, -1]);
  testCase('widen', () => [{ min: { x: 0, y: 0 }, max: { x: 1, y: 1 }, n: 0 }, 0.25]);
  testCase('raiseBox', () => [{ min: { x: 0, y: 0 }, max: { x: 1, y: 1 }, n: 0 }]);
  // Only the field that changes.
  assert.deepEqual(testCase('moves', () => [{ x: 1, y: 2 }, 1]), ['op fld 0 0 4000000000000000']);
});

test('Map and Set: same entries and same insertion order as in JS, with the minimum of operations', () => {
  for (const x of [1, 2, NaN, -0]) testCase('count', () => [new Map([[1, 5], [NaN, 1], [0, 2]]), x]);
  for (const k of [1, 3, 4, 9]) {
    testCase('atEnd', () => [new Map([[1, 0.5], [3, -1], [4, 2]]), k]);
    testCase('empty', () => [new Map([[1, 0.5], [3, -1]]), k]);
    testCase('rotate', () => [new Set([1, 3, 4]), k]);
    testCase('prune', () => [new Map([[1, { x: 1, y: 1 }], [3, { x: 3, y: 3 }], [4, { x: 4, y: 4 }]]), k]);
  }
  testCase('empty', () => [new Map()]);
  // Changing the value of an existing key does not move it: a set on it; a new key, at the end.
  assert.deepEqual(testCase('count', () => [new Map([[1, 5], [2, 1]]), 1]), ['op put 0 3ff0000000000000 6']);
  // Deleting and re-adding the last key does not change the order: nothing to do.
  assert.deepEqual(testCase('atEnd', () => [new Map([[1, 0.5], [4, 2]]), 4]), ['op put 0 4 4008000000000000']);
  // The first one to the end: deleted and added.
  assert.deepEqual(testCase('atEnd', () => [new Map([[1, 0.5], [4, 2]]), 1]), ['op del 0 1', 'op put 0 1 3ff8000000000000']);
});

test('undefined/null inside a parameter that changes: optional fields, elements and Map values', () => {
  const r = spawnSync(bin(), ['flags'], { encoding: 'utf8' });
  const l = Object.fromEntries(r.stdout.trim().split('\n').map((x) => x.split(' ')));
  assert.equal(l.refill, '1,0');
  assert.equal(l.nullify, '1,1,0');
  // An optional or default-valued parameter is never written back.
  assert.equal(l.withDefault, '1,0,0');
  const o = (n: number | undefined, k: number | null, q: N.Point | undefined, xs: (number | undefined)[]): N.Optionals => ({ n, k, q, xs });
  for (const v of [2, -0, -3]) {
    testCase('refill', () => [o(undefined, 4, undefined, []), v]);
    testCase('refill', () => [o(1.5, null, { x: 1, y: 2 }, [5, 6, 7]), v]);
    testCase('refill', () => [o(undefined, null, undefined, [undefined, 3]), v]);
    testCase('nullify', () => [new Map<number, number | null>([[1, 5], [2, null], [3, 0]]), [1, 2], v | 0]);
    testCase('addTo', () => [[undefined, { x: 1, y: 1 }], v]);
    testCase('withDefault', () => [[1], [2, 3], v]);
    testCase('withDefault', () => [[], [2]]);
    testCase('withDefault', () => [[4]]);
  }
  testCase('nullify', () => [new Map<number, number | null>(), [], 0]);
  // An object present before and after without changes is not touched (o is 0, q is 1, xs is 2): only the added element.
  assert.deepEqual(testCase('countOptional', () => [o(2, null, { x: 1, y: 2 }, [undefined])]), ['op len 2 2', 'op idx 2 1 2 4000000000000000']);
  // From undefined to a new object: the whole field; from a number to null: the field.
  assert.deepEqual(testCase('refill', () => [o(1, 3, undefined, []), 1]), ['op fld 0 1 1', 'op fld 0 2 2 3ff0000000000000 bff0000000000000', 'op len 1 1', 'op idx 1 0 0']);
});

test('strings: text keys and values in Map and Set, text fields in records (also optional)', () => {
  for (const k of ['a', '', 'zz', '\uD800', 'é']) {
    testCase('label', () => [new Map([['a', '1'], ['', 'empty'], ['é', 'é']]), k]);
    testCase('rotateStrings', () => [new Set(['a', '\uD800', 'b']), k]);
    testCase('retitle', () => [{ title: 'tít', n: 1, author: undefined }, k]);
    testCase('retitle', () => [{ title: '', n: -0, author: 'that' }, k]);
    testCase('notes', () => [[{ title: 'x', n: 1, author: 'a' }, { title: 'y', n: 2, author: undefined }], k]);
    testCase('byTitle', () => [new Map([['a', { title: 'a', n: 1, author: undefined }], ['b', { title: 'b', n: 2, author: 'q' }]]), k]);
  }
  for (const s of ['', 'a b a', 'a a a c', 'b']) testCase('countWords', () => [new Map([['a', 1], ['b', 2]]), s]);
  // A text key that does not move: only a set with the new value.
  assert.deepEqual(testCase('countWords', () => [new Map([['a', 1], ['b', 2]]), 'b']), ['op put 0 1 98 3']);
});

test('strings in results and read-only parameters through the registry: Map<string, i32>, Note[], Set<string>', () => {
  for (const ws of [[], ['a'], ['a', 'b', 'a', '', '\uD800', 'b', '']]) testCase('index', () => [ws]);
  testCase('cards', () => [['x', 'y', '😀'], new Map<string, string | undefined>([['x', 'X'], ['😀', undefined]])]);
  testCase('cards', () => [[], new Map()]);
  for (const s of ['', 'abca', 'a😀\uD800b\uDC00😀']) testCase('letters', () => [s]);
});
