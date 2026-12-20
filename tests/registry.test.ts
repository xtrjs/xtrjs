// Generic registry: the generated Rust publishes its functions (name, signature, hash and a uniform call)
// through a fixed C ABI (packages/xtrjs/cpp/xtr_abi.h), and a fixed JSI installer walks them. That way the native
// sources of the package don't change when a .xtr.ts changes (nor does `pod install` need to be rerun).
import '../packages/xtrjs/types/runtime.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ema } from '../examples/kernels/ema.ts';
import { rsi } from '../examples/kernels/rsi.ts';
import * as A from './fixtures/ffi_lists.ts';
import { compileCrate } from '../packages/xtrjs/src/compiler/project.ts';

const root = fileURLToPath(new URL('..', import.meta.url));
const IOS = join(root, 'packages/xtrjs/ios');
/** C++ and ABI shared by iOS and Android. */
const CPP = join(root, 'packages/xtrjs/cpp');
const EMA = join(root, 'examples/kernels/ema.ts');
const RSI = join(root, 'examples/kernels/rsi.ts');
const PROBE = join(root, 'tests/fixtures/ffi_probe.ts');
const TYPES = join(root, 'tests/fixtures/ffi_types.ts');
const LISTS = join(root, 'tests/fixtures/ffi_lists.ts');
const MAPS = join(root, 'tests/fixtures/ffi_maps.ts');
const OPTIONALS = join(root, 'tests/fixtures/ffi_optionals.ts');
const HASHES = { ema: '0123456789abcdef', rsi: 'fedcba9876543210' };

function compileRegistry(): string {
  const out = mkdtempSync(join(tmpdir(), 'xtr-reg-'));
  const r = compileCrate([EMA, RSI, PROBE, TYPES, LISTS, MAPS, OPTIONALS], out, { jsi: true, hashes: HASHES });
  assert.deepEqual(r.diagnostics, []);
  const b = spawnSync('cargo', ['build', '--release', '--lib', '--quiet'], { cwd: out, encoding: 'utf8' });
  assert.equal(b.status, 0, b.stderr);
  const bin = join(out, 'registry_test');
  const cc = spawnSync('cc', ['-std=c11', '-Wall', '-Werror', '-O1', '-I', CPP, join(root, 'tests/c/registry_test.c'), join(out, 'target/release/libxtr_out.a'), '-o', bin], {
    encoding: 'utf8',
  });
  assert.equal(cc.status, 0, cc.stderr);
  return bin;
}

let binary: string | undefined;
const bin = () => (binary ??= compileRegistry());

const toHex = (x: number) => new DataView(new Float64Array([x]).buffer).getBigUint64(0, true).toString(16).padStart(16, '0');
const fromHex = (h: string) => {
  const dv = new DataView(new ArrayBuffer(8));
  dv.setBigUint64(0, BigInt('0x' + h), true);
  return dv.getFloat64(0, true);
};

test('xtr_registry publishes each export with its arity, types, hash and parameter names', () => {
  const r = spawnSync(bin(), ['list'], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const lines = r.stdout.trim().split('\n');
  assert.equal(lines[0], 'abi 10 count 35');
  assert.equal(lines.length, 36);
  // Types: 0 void, 1 i32, 2 f64, 3 bool, 4 Float64Array, 5 Int32Array, 6/7 the same writable in place, 8 record;
  // 9 Float32Array, 10 Int8Array, 11 Int16Array, 12 Uint8Array, 13 Uint8ClampedArray, 14 Uint16Array, 15 Uint32Array (+16 writable).
  const byName = Object.fromEntries(lines.slice(1).map((l) => [l.split(' ')[0], l]));
  assert.equal(byName.ema, 'ema 2 4,1 4 0123456789abcdef values period');
  assert.equal(byName.rsi, 'rsi 2 4,1 4 fedcba9876543210 values period');
  assert.equal(byName.at, 'at 2 4,1 2 - values i');
  assert.equal(byName.zeros, 'zeros 1 1 4 - n');
  assert.equal(byName.sum, 'sum 2 1,1 1 - a b');
  assert.equal(byName.positive, 'positive 1 2 3 - x');
  assert.equal(byName.twice, 'twice 1 5 5 - values');
  assert.equal(byName.nothing, 'nothing 1 2 0 - x');
  assert.equal(byName.copy, 'copy 3 6,4,2 0 - dst src k');
  assert.equal(byName.moves, 'moves 2 8,2 8 - p dx');
  assert.equal(byName.aInt8, 'aInt8 1 12 10 - src');
  assert.equal(byName.scale, 'scale 2 29,2 0 - dst k');
  assert.equal(byName.doubleF32, 'doubleF32 1 9 9 - a');
  assert.equal(byName.words, 'words 2 14,11 15 - hi lo');
  assert.equal(byName.mix, 'mix 2 28,9 0 - dst src');
  assert.equal(byName.throws, 'throws 1 1 2 - k');
  assert.equal(byName.throwsVoid, 'throwsVoid 2 6,2 0 - dst x');
  // 33 Array<T> (the full shape in param_types / ret_type).
  assert.equal(byName.center, 'center 2 33,33 8 - xs ys');
  assert.equal(byName.shift, 'shift 2 33,2 33 - ps dx');
  assert.equal(byName.rows, 'rows 1 1 33 - n');
  // 34 Map, 35 Set.
  assert.equal(byName.reverse, 'reverse 1 34 34 - m');
  assert.equal(byName.uniques, 'uniques 1 33 35 - xs');
  // 37 T | undefined (also x?: T and x = d), 38 T | null, 39 T | null | undefined.
  assert.equal(byName.half, 'half 2 37,37 37 - x k');
  assert.equal(byName.label, 'label 1 39 36 - s');
  assert.equal(byName.nulls, 'nulls 1 33 34 - xs');
  assert.equal(byName.halfAsync, 'halfAsync 1 37 38 - x');
});

test('undefined and null through the registry: [state, value] in parameters, results, fields, elements and Map values', () => {
  const r = spawnSync(bin(), ['optionals'], { encoding: 'utf8' });
  assert.equal(r.status, 0, `exited with ${r.status} / ${r.signal}: ${r.stderr}`);
  const l = Object.fromEntries(r.stdout.trim().split('\n').map((x) => [x.split(' ')[0], x.slice(x.indexOf(' ') + 1)]));
  // half: x?: f64 and k = 2 (XTR_OPTIONAL, elem f64); label: string | null | undefined; Note { id, value?, loc: Pt | null, ps?: f64[] }.
  assert.equal(l.shape, '37,37 2 37 39 36 8 4 1,37,38,37 8 33');
  assert.equal(l.half, '0 1.5 0.75 undefined');
  assert.equal(l.half_arena, 'no-null empty');
  assert.equal(l.label, '0 u 0 n 0 hola!');
  assert.equal(l.note, '0 8 undefined 2 2 1 2 2 1.5 2.5');
  assert.equal(l.note_none, '0 8 2.5 1 0');
  assert.equal(l.nulls, '0 3 0: 1.5 1: undefined 2: -0');
  assert.equal(l.halfAsync, '0 2.5 null');
});

test('Map and Set through the registry: pairs in insertion order, SameValueZero and the output arena', () => {
  const r = spawnSync(bin(), ['maps'], { encoding: 'utf8' });
  assert.equal(r.status, 0, `exited with ${r.status} / ${r.signal}: ${r.stderr}`);
  const l = Object.fromEntries(r.stdout.trim().split('\n').map((x) => [x.split(' ')[0], x.slice(x.indexOf(' ') + 1)]));
  assert.equal(l.shape, '34 34 1 2 34 2');
  assert.equal(l.sumValues, '0 12');
  // {3 → 1.5, -1 → -0, 9 → 1.5} inverted: 1.5 → 9 (the key keeps its place), 0 → -1 (-0 is stored as +0).
  assert.equal(l.reverse, '0 2 1.5:9 0:-1');
  assert.equal(l.reverse_arena, 'no-null empty');
  // new Set(array) keeps -0 as is, like Hermes (see tests/es2025.test.ts and tests/zeros-jsi.test.ts).
  assert.equal(l.uniques, '0 3 2 nan -0-');
  assert.equal(l.truthy, '0 2');
});

test('Array<T> through the registry: input XtrValue trees, the output arena and the errors', () => {
  const r = spawnSync(bin(), ['lists'], { encoding: 'utf8' });
  assert.equal(r.status, 0, `exited with ${r.status} / ${r.signal}: ${r.stderr}`);
  const l = Object.fromEntries(r.stdout.trim().split('\n').map((x) => [x.split(' ')[0], x.slice(x.indexOf(' ') + 1)]));
  // Array<Coordinate>: the element is a record with its shape; the fields carry the full type.
  assert.equal(l.shape, '33 33 8 Coordinate 2 x 2 2 2 33 same');
  // The user's case: center([2, 3], [4, 5]) is { x: 2.5, y: 4.5 }, as in JS.
  const c = A.center([2, 3], [4, 5]);
  assert.equal(l.center, `0 ${c.x} ${c.y}`);
  assert.equal(l.center_arena, 'null empty'); // the fields go in the caller's slot: no arena
  assert.equal(l.shift, '0 2 1.5 -0 3 7 1');
  assert.equal(l.shift_arena, 'no-null empty');
  assert.equal(l.shift_empty, '0 0');
  assert.equal(l.rows, '0 4 [0] [0,1] [0,1,2] [0,1,2,3]');
  assert.equal(l.rows_arena, 'no-null empty');
  assert.equal(l.count, '0 2');
  assert.equal(l.length, '0 1 1');
  assert.equal(l.negative_length, '4 Invalid array length');
  assert.equal(l.negative_length_arena, 'null empty');
  // Lengthening would leave holes: a catchable RangeError (4), not a panic.
  assert.match(l.length_grows, /^4 XTR: a\.length = 5 on an array of length 3/);
  assert.equal(l.length_grows_arena, 'null empty');
  assert.match(l.count_null, /^1 null pointer with length 2/);
  // Records with an Array inside (XtrRecordType.fields carries the full type) and nested records.
  assert.equal(l.lengthen_shape, '8 Leg 2 1 33 8 Coordinate');
  assert.equal(l.lengthen, '0 8 2 1 2 -3 4.5');
  assert.equal(l.lengthen_arena, 'no-null empty');
  assert.equal(l.lineLen, '8 0 5');
  assert.equal(l.still_alive, '1');
  // Array<string>: 33 of 36 (XTR_STRING16); the strings come back in the arena, unite's with free_array.
  assert.equal(l.chunks_shape, '36 33 33 36');
  assert.equal(l.chunks, '0 4 [61] [d800] [] [62]');
  assert.equal(l.chunks_arena, 'no-null empty');
  assert.equal(l.unite, '0 68.69.2b.2b.dc00');
  assert.equal(l.unite_arena, 'null empty');
});

test('calling through the registry gives the same as the .ts in Node (ema and rsi, with NaN, ±Infinity and -0)', () => {
  const cases: { period: number; values: number[] }[] = [
    { period: 3, values: [1, 2, 4] },
    { period: 14, values: [] },
    { period: 2, values: [NaN, 1, 2, 3] },
    { period: 1, values: [-0, -0, Infinity, -Infinity] },
    { period: 5, values: Array.from({ length: 300 }, (_, i) => Math.sin(i) * 100) },
  ];
  for (const [name, fn] of [['ema', ema], ['rsi', rsi]] as const) {
    for (const c of cases) {
      const r = spawnSync(bin(), ['calc'], { input: `${name} ${c.period}\n${c.values.map(toHex).join(' ')}\n`, encoding: 'utf8' });
      assert.equal(r.status, 0, r.stderr);
      const real = r.stdout.split('\n').filter(Boolean).map(fromHex);
      const js = Array.from(fn(Float64Array.from(c.values), c.period));
      assert.equal(real.length, js.length);
      for (let i = 0; i < js.length; i++) assert.ok(Object.is(js[i], real[i]) || (Number.isNaN(js[i]) && Number.isNaN(real[i])), `${name}[${i}]: js=${js[i]} native=${real[i]}`);
    }
  }
});

test('through the registry: every boundary type, and errors (also `x!` without a value) come back as errors', () => {
  const r = spawnSync(bin(), ['probe'], { encoding: 'utf8' });
  assert.equal(r.status, 0, `exited with ${r.status} / ${r.signal}: ${r.stderr}`);
  const l = Object.fromEntries(r.stdout.trim().split('\n').map((x) => [x.split(' ')[0], x.slice(x.indexOf(' ') + 1)]));
  assert.equal(l.at_ok, '0 -2');
  assert.equal(l.at_outside, '7 XTR: non-null assertion failed: values.at(i)! is undefined (ffi_probe.ts:4)');
  assert.equal(l.zeros_neg_ptr, 'null 0');
  assert.equal(l.zeros_neg, '4 A negative value cannot be an index');
  assert.equal(l.zeros_ok, '0 4 0');
  assert.equal(l.sum, '0 -2147483648');
  assert.equal(l.positive, '0 0 1');
  assert.equal(l.twice, '0 3 2 -6 -2147483648');
  assert.equal(l.nothing, '0');
  // Writable in place: Rust writes to the caller's memory; with shared memory, an error and nothing written.
  assert.equal(l.copy, '0 3 -4 9');
  assert.match(l.copy_alias, /^1 "dst" is written in place and shares memory with "src"/);
  assert.equal(l.copy_alias_intact, '3 -4 9');
  assert.equal(l.copy_empty, '0');
  // Record: the shape (field names and types) and the call with the fields as consecutive XtrValues.
  assert.equal(l.moves_shape, 'Point 4 x 2 y 2 n 1 ok 3 null same');
  assert.equal(l.moves, '0 3.5 -0 -2147483648 0 1');
  // The other typed arrays, with JS's conversion on store (ToInt8, ToUint8Clamp with ties to even, f32, Uint32).
  assert.equal(l.aInt8, '0 4 0 127 -128 -1');
  assert.equal(l.scale, '0 12 125 255');
  assert.equal(l.doubleF32, '0 3 3 -0 inf');
  assert.equal(l.words, '0 4294901759 65538');
  assert.match(l.mix_alias, /^1 "dst" is written in place and shares memory with "src"/);
  assert.equal(l.mix_intact, '7 9');
  // Errors thrown with throw: XtrAbiError.code is their class (4 RangeError, 7 TypeError, 8 URIError), message their text or NULL.
  assert.equal(l.throws_range, '4 out of range: ñ ✓');
  assert.equal(l.throws_type, '7 (null)');
  assert.equal(l.throws_ok, '0 1.5');
  assert.equal(l.throws_void_written, '-1');
  assert.equal(l.throws_void, '8 after the write');
  assert.equal(l.still_alive, '1');
});

test('a non-hexadecimal hash is rejected (it goes into a Rust literal)', () => {
  const out = mkdtempSync(join(tmpdir(), 'xtr-reg-'));
  assert.throws(() => compileCrate([EMA], out, { jsi: true, hashes: { ema: 'a"b' } }), /hash/);
});

test('the JSI installer is fixed: it only includes jsi.h, xtr_abi.h and its own headers, and names no app function', () => {
  const src = readFileSync(join(CPP, 'xtr_jsi.cpp'), 'utf8');
  const includes = [...src.matchAll(/#include [<"]([^>"]+)[>"]/g)].map((m) => m[1]);
  assert.ok(includes.includes('jsi/jsi.h'));
  assert.ok(includes.includes('xtr_abi.h'));
  for (const i of includes) assert.ok(/^(jsi\/jsi\.h|xtr_abi\.h|xtr_jsi\.h|xtr_async\.h|xtr_writeback\.h|[a-z_]+)$/.test(i), `unexpected include: ${i}`);
  for (const s of ['xtr_registry', '__xtr', '__hashes', 'setExternalMemoryPressure', 'byteOffset', 'XTR_ABI_VERSION']) assert.ok(src.includes(s), s);
  assert.ok(!/\bema\b|\brsi\b/.test(src));
});

test('iOS registers the C++ TurboModule "Xtr" in +load (the same path as Android), without swizzling; XTRDisabled flag', () => {
  const mm = readFileSync(join(IOS, 'XtrInstaller.mm'), 'utf8');
  assert.match(mm, /\+ ?\(void\)load/);
  assert.match(mm, /registerCxxModuleToGlobalModuleMap\(\s*"Xtr"/);
  assert.match(mm, /xtr::XtrModule/);
  assert.match(mm, /XTRDisabled/);
  for (const s of ['RCTReactNativeFactory', 'didInitializeRuntime', 'method_setImplementation', 'objc/runtime.h']) assert.ok(!mm.includes(s), `no swizzle: ${s}`);
});

test('XtrLink.m links libxtr_app.a by name (LC_LINKER_OPTION, without flags or header paths in the project)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'xtr-link-'));
  const obj = join(dir, 'XtrLink.o');
  const sdk = spawnSync('xcrun', ['--sdk', 'iphonesimulator', '--show-sdk-path'], { encoding: 'utf8' }).stdout.trim();
  const r = spawnSync(
    'xcrun',
    ['clang', '-target', 'arm64-apple-ios15.1-simulator', '-isysroot', sdk, '-fno-modules', '-c', join(IOS, 'XtrLink.m'), '-o', obj],
    { encoding: 'utf8' },
  );
  assert.equal(r.status, 0, r.stderr);
  const l = spawnSync('otool', ['-l', obj], { encoding: 'utf8' }).stdout;
  assert.match(l, /LC_LINKER_OPTION[\s\S]*?string #1 -lxtr_app/);
});

// Real JSI headers (the React Native ones in examples/rn-bench), if installed.
const JSI = join(root, 'examples/rn-bench/node_modules/react-native/ReactCommon/jsi');
test('the JSI installer compiles against the real JSI headers', { skip: !existsSync(join(JSI, 'jsi/jsi.h')) }, () => {
  const r = spawnSync('xcrun', ['clang++', '-std=c++20', '-fsyntax-only', '-Wall', '-Werror', '-I', JSI, '-I', CPP, join(CPP, 'xtr_jsi.cpp')], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
});

test('user-facing messages are in English: code (not comments) of the C++ bridge, the Rust registry, the wrapper and the build phases', async () => {
  const withoutComments = (t: string) =>
    t
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .split('\n')
      .filter((l) => !/^\s*(\/\/|#)/.test(l))
      .map((l) => l.replace(/\s\/\/.*$/, ''))
      .join('\n');
  const PKG = join(root, 'packages/xtrjs');
  const sources = [
    'cpp/xtr_jsi.cpp',
    'cpp/XtrModule.cpp',
    'ios/XtrInstaller.mm',
    'ios/xtr-build-phase.sh',
    'ios/xtr-stub.sh',
    'android/src/main/cpp/OnLoad.cpp',
    'android/src/main/java/dev/xtrjs/XtrPackage.java',
    'android/build.gradle',
    'src/transform.ts',
    'src/cli.ts',
  ];
  for (const f of sources) assert.doesNotMatch(withoutComments(readFileSync(join(PKG, f), 'utf8')), /[áéíóúñ¿«»]/, f);
  const { transformSource } = await import('../packages/xtrjs/src/transform.ts');
  const wrapper = transformSource('/a/ema.xtr.ts', readFileSync(EMA, 'utf8'), { dev: false })!;
  assert.doesNotMatch(withoutComments(wrapper.slice(readFileSync(EMA, 'utf8').length)), /[áéíóúñ¿«»]/);
  const out = mkdtempSync(join(tmpdir(), 'xtr-reg-'));
  compileCrate([EMA], out, { jsi: true });
  assert.doesNotMatch(withoutComments(readFileSync(join(out, 'src/ffi.rs'), 'utf8')), /[áéíóúñ¿«»]/);
});
