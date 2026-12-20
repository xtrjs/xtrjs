// Memory of kept and cyclic native objects (docs/language.md, *Exported classes* and *Cycles*).
//
// 1. Cycles through function values (tests/fixtures/cycles_closures.ts): a function value that keeps an instance, a
//    function or a shared cell, stored where that instance or cell reaches it. Natively each export gives the same number
//    as in Node, and every byte it allocated is freed when the exported call returns (a counting allocator in the Rust
//    test binary), unless an exported instance still reaches it.
import '../packages/xtrjs/types/runtime.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import * as f from './fixtures/cycles_closures.ts';
import { emitFile, runRust } from './support.ts';
import { compileCrate } from '../packages/xtrjs/src/compiler/project.ts';
import { validate, sourceHash } from '../packages/xtrjs/src/compiler/xtr-file.ts';
import { transformSource } from '../packages/xtrjs/src/transform.ts';
import { hermes } from './hermes.ts';

const root = fileURLToPath(new URL('..', import.meta.url));

const filePath = fileURLToPath(new URL('./fixtures/cycles_closures.ts', import.meta.url));

/** A global allocator that counts the bytes alive (`tsn_alive()`), appended to the generated code of a test binary. */
export const COUNTER = `
struct TsnCounter;
static TSN_ALIVE: ::std::sync::atomic::AtomicIsize = ::std::sync::atomic::AtomicIsize::new(0);
unsafe impl ::std::alloc::GlobalAlloc for TsnCounter {
    unsafe fn alloc(&self, l: ::std::alloc::Layout) -> *mut u8 { TSN_ALIVE.fetch_add(l.size() as isize, ::std::sync::atomic::Ordering::Relaxed); ::std::alloc::System.alloc(l) }
    unsafe fn dealloc(&self, p: *mut u8, l: ::std::alloc::Layout) { TSN_ALIVE.fetch_sub(l.size() as isize, ::std::sync::atomic::Ordering::Relaxed); ::std::alloc::System.dealloc(p, l) }
}
#[global_allocator]
static TSN_COUNTER: TsnCounter = TsnCounter;
fn tsn_alive() -> isize { TSN_ALIVE.load(::std::sync::atomic::Ordering::Relaxed) }
`;

test('closure cycles: the fixture compiles without diagnostics', () => {
  const r = emitFile(filePath);
  assert.deepEqual(r.diagnostics.map((d) => `${d.line} ${d.code} ${d.message}`), []);
});

const CASES: [string, () => number][] = [
  ['thisCycle(2.0)', () => f.thisCycle(2)],
  ['localCycle(2.0)', () => f.localCycle(2)],
  ['cellCycle(4.0).unwrap()', () => f.cellCycle(4)], // recursion through a function value: the call catches the stack error (recursion.ts)
  ['recordCycle().unwrap()', () => f.recordCycle()],
  ['cycleThrows(0.0).unwrap()', () => f.cycleThrows(0)],
  // Throws (an element that does not exist): -7 if it is the TypeError, on both sides; nothing stays alive after the error.
  ['(match cycleThrows(3.0) { Ok(v) => v, Err(e) => if e.is(TsnErrKind::TypeError) { -7.0 } else { -8.0 } })', () => { try { return f.cycleThrows(3); } catch (e) { return e instanceof TypeError ? -7 : -8; } }],
  ['optionalCycle()', () => f.optionalCycle()],
  ['threeCycle()', () => f.threeCycle()],
  ['cycleAndLive(50.0)', () => f.cycleAndLive(50)],
  ['stateInJs(5.0)', () => f.stateInJs(5)],
];

test('closure cycles: the same result as JavaScript, and no memory left when each exported call returns', () => {
  const { code } = emitFile(filePath);
  // A warm-up round first: the thread-local tables of the runtime (the node list, the release stack) grow once.
  const main = [
    `for _ in 0..2 { let _m = tsn_cycles_mark(); ${CASES.map(([rs]) => `let _ = ${rs};`).join(' ')} }`,
    // The first println! allocates stdout's buffer.
    'println!("-");',
    'let base = tsn_alive();',
    ...CASES.map(([rs]) => `{ let r; { let _m = tsn_cycles_mark(); r = ${rs}; } println!("{} {} {}", r, tsn_alive() - base, tsn_cycles_alive()); }`),
    // Many calls: nothing accumulates.
    `for _ in 0..1000 { let _m = tsn_cycles_mark(); ${CASES.map(([rs]) => `let _ = ${rs};`).join(' ')} }`,
    'println!("thousand {} {}", tsn_alive() - base, tsn_cycles_alive());',
  ].join('\n');
  const out = runRust(code + COUNTER, main).trim().split('\n').slice(1);
  assert.deepEqual(
    out,
    [...CASES.map(([, js]) => `${js()} 0 0`), 'thousand 0 0'],
  );
});

test('closure cycles: what an exported instance reaches stays alive between calls; releasing it frees it', () => {
  const { code } = emitFile(filePath);
  // The exported class as the bridge uses it: each member call inside its own mark, which receives or creates the
  // instance (tsn_cycles_state, as ffi.rs does), the instance kept in between (the Rc of the JavaScript object's native
  // state), then released (as free_handle does) and the next call collects.
  const scenario = (see: boolean) => {
    const p = (fmt: string, args: string) => (see ? `println!("${fmt}", ${args});` : `let _ = (${args});`);
    const m = 'let _m = tsn_cycles_mark(); tsn_cycles_state();';
    return [
      `{ let e; { ${m} e = tsn_k_State__new(5.0); }`,
      `{ ${m} ${p('reads {}', 'tsn_k_State__m_reads(&e)')} }`,
      `{ ${m} tsn_k_State__m_bind(&e); }`,
      // A method that throws (a write past the end): the instance is unchanged and still kept.
      `{ ${m} ${p('put {}', 'tsn_k_State__m_put(&e, 99.0, 1.0).is_err()')} }`,
      `for _ in 0..3 { ${m} ${p('g {} reads {}', 'tsn_k_State__m_g(&e), tsn_k_State__m_reads(&e)')} }`,
      // A full collection with the instance held: nothing it reaches is freed.
      'tsn_cycles_collect();',
      `{ ${m} ${p('g {} reads {}', 'tsn_k_State__m_g(&e), tsn_k_State__m_reads(&e)')} }`,
      // `loose` drops the function that kept the list cycle: the next full collection frees it.
      `{ ${m} tsn_k_State__m_loose(&e); }`,
      'tsn_cycles_collect();',
      `${p('reads {}', 'tsn_k_State__m_reads(&e)')}`,
      // Released: the instance and its own cycle (`this` kept by #g) go at the next collection.
      'drop(e); }',
      'tsn_cycles_collect();',
    ].join('\n');
  };
  const main = [
    scenario(false),
    'println!("-");',
    'let base = tsn_alive();',
    scenario(true),
    'println!("loose {} {}", tsn_alive() - base, tsn_cycles_alive());',
    // Without the collection the instance and the list stay (the bridge asks for one when it releases an instance).
    // (Counted from a new base: the node list may keep a larger capacity.)
    '{ let e = tsn_k_State__new(5.0); tsn_k_State__m_bind(&e); } tsn_cycles_collect();',
    'let base = tsn_alive();',
    '{ let e = tsn_k_State__new(5.0); tsn_k_State__m_bind(&e); }',
    'println!("not collected {}", tsn_alive() - base > 0);',
    'tsn_cycles_collect();',
    'for _ in 0..100 { { let e = tsn_k_State__new(5.0); tsn_k_State__m_bind(&e); } tsn_cycles_collect(); }',
    'println!("collected {} {}", tsn_alive() - base, tsn_cycles_alive());',
  ].join('\n');
  assert.deepEqual(runRust(code + COUNTER, main).trim().split('\n').slice(1), ['reads 5', 'put true', 'g 6 reads 5', 'g 6 reads 5', 'g 6 reads 5', 'g 6 reads 5', 'reads 0', 'loose 0 0', 'not collected true', 'collected 0 0']);
});

// 2. Through the real bridge (cpp/xtr_jsi.cpp) in Hermes (tests/fixtures/memory.ts): the garbage collector learns the
//    native size of each exported instance (problem 1), and an exported instance that keeps a function that keeps it is
//    freed once JavaScript drops it (problem 2).

const FIXTURE_JSI = join(root, 'tests/fixtures/memory.ts');
const VERSIONS = ['260318099.0.5', '260318099.0.9'];

let lib: string | undefined;
function crate(): string {
  if (lib) return lib;
  const out = mkdtempSync(join(tmpdir(), 'xtr-memory-jsi-'));
  const h = sourceHash(readFileSync(FIXTURE_JSI, 'utf8'));
  const exports = validate([FIXTURE_JSI], { jsi: true }).emitted!.exports;
  const r = compileCrate([FIXTURE_JSI], out, { jsi: true, hashes: Object.fromEntries(exports.map((e) => [e.name, h])) });
  assert.deepEqual(r.diagnostics, []);
  const b = spawnSync('cargo', ['build', '--release', '--lib', '--quiet'], { cwd: out, encoding: 'utf8' });
  assert.equal(b.status, 0, b.stderr);
  lib = join(out, 'target/release/libxtr_out.a');
  return lib;
}

function runner(version: string, san?: string): string {
  const h = hermes(version);
  assert.ok(h);
  const d = join(h.dir, 'destroot');
  const fw = join(d, 'Library/Frameworks/macosx');
  const bin = join(h.dir, `memory_jsi${san ? `_${san}` : ''}`);
  const cpp = join(root, 'packages/xtrjs/cpp');
  const cc = spawnSync('clang++', ['-std=c++20', san ? '-O1' : '-O2', ...(san ? ['-g', `-fsanitize=${san}`] : []), join(root, 'tests/c/state_jsi.cpp'), join(cpp, 'xtr_jsi.cpp'), '-I', join(d, 'include'), '-I', cpp, '-F', fw, '-framework', 'hermesvm', `-Wl,-rpath,${fw}`, crate(), '-o', bin], { encoding: 'utf8' });
  assert.equal(cc.status, 0, cc.stderr);
  return bin;
}

/** The bundle module (the Release wrapper) as a script: N = its exports. */
function nativeModule(): string {
  const src = readFileSync(FIXTURE_JSI, 'utf8');
  const t = transformSource('/app/memory.xtr.ts', src, { dev: false })!;
  const js = ts.transpileModule(t, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  return `const N = (function () { var exports = {}; var module = { exports }; ${js}\n return exports; })();\n`;
}

const SCENARIO_JSI = `
const ext = () => heapInfo('hermes_externalBytes');
// 1. The size each instance reports, as it grows and shrinks.
const e0 = ext();
const b = new N.Block(100000);
const sizes = [ext() - e0];
b.grows(200000);
sizes.push(ext() - e0);
b.sum(1);
sizes.push(ext() - e0);
b.empty();
sizes.push(ext() - e0);
b.mentions(10000, 'a string of a few letters');
sizes.push(ext() - e0);
print('sizes', sizes.join(' '));
// A small instance is not reported (setExternalMemoryPressure costs a few hundred ns; below 1 KB the JavaScript object
// itself is a fair share of what it keeps alive).
const e1 = ext();
const smallA = new N.Block(10);
smallA.sum(1);
print('smallA', ext() - e1, smallA.size);
// 2. Many big instances and no other JavaScript garbage (the fifth device round): the collector runs because of their
//    native size, so at no point are many of them alive.
const h0 = liveHandles();
let peak = 0;
const gc0 = heapInfo('hermes_numCollections');
(function () {
  for (let i = 0; i < 300; i++) {
    new N.Block(250000);
    peak = Math.max(peak, liveHandles() - h0);
  }
})();
print('peak', peak, heapInfo('hermes_numCollections') - gc0);
// 3. An instance that keeps a function that keeps it, and a ring of instances it keeps: alive while JavaScript holds it,
//    freed after.
const k = new N.Listener(10);
k.arm();
k.ring(5);
let stable = -1;
for (let i = 0; i < 100 && liveHandles() !== stable; i++) { stable = liveHandles(); gc(); N.nothing(1); }
const n0 = liveNodes(), v0 = liveHandles();
(function () {
  for (let i = 0; i < 500; i++) {
    const o = new N.Listener(1000);
    o.arm();
    o.fire();
    o.ring(10);
  }
})();
const createdCount = liveNodes() - n0;
let rounds = 0;
do { gc(); N.nothing(1); rounds++; } while ((liveNodes() > n0 || liveHandles() > v0) && rounds < 100);
print('cycles', createdCount > 0, liveNodes() - n0, liveHandles() - v0);
print('alive', k.fire(), k.fire(), k.ringLen());
// 4. Cost of a method call that changes nothing (the size is estimated after every call) and of an exported function.
const R = 300000;
function measures(f) { f(); const t = now(); f(); return ((now() - t) * 1000 / R).toFixed(1); }
const smallB = new N.Block(10);
let acc = 0;
print('ns', measures(() => { for (let i = 0; i < R; i++) acc = N.nothing(acc); }), measures(() => { for (let i = 0; i < R; i++) acc = smallB.sum(1); }), measures(() => { for (let i = 0; i < R; i++) acc = b.sum(1); }));
done();
`;

function run(bin: string): Record<string, string[]> {
  const dir = mkdtempSync(join(tmpdir(), 'xtr-memory-js-'));
  const f = join(dir, 'script.js');
  writeFileSync(f, nativeModule() + SCENARIO_JSI);
  const r = spawnSync(bin, [f], { encoding: 'utf8', env: { ...process.env, ASAN_OPTIONS: 'detect_container_overflow=0' } });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  return Object.fromEntries(r.stdout.trimEnd().split('\n').map((x) => [x.split(' ')[0], x.split(' ').slice(1)]));
}

for (const v of VERSIONS) {
  test(`memory (Hermes ${v}): the GC knows the native size of each exported instance, and cycles through functions are freed`, { skip: hermes(v) === undefined && `no Hermes ${v} on the host (see tests/hermes.ts)` }, () => {
    const l = run(runner(v));
    const sizes = l.sizes.map(Number);
    // 100,000 numbers: a vector of capacity 131,072 (8 bytes each), plus the instance.
    assert.ok(sizes[0] >= 131072 * 8 && sizes[0] < 131072 * 8 + 1024, `sizes ${sizes}`);
    assert.ok(sizes[1] >= 524288 * 8 && sizes[1] < 524288 * 8 + 1024, `sizes ${sizes}`);
    assert.equal(sizes[2], sizes[1]);
    assert.ok(sizes[3] < 1024, `sizes ${sizes}`);
    assert.ok(sizes[4] >= 10000 * 8, `sizes ${sizes}`);
    assert.deepEqual(l.smallA, ['0', '10']);
    const [peak, collections] = l.peak.map(Number);
    assert.ok(peak < 60, `${peak} of 300 instances alive at once`);
    assert.ok(collections > 0);
    assert.deepEqual(l.cycles.slice(0, 2), ['true', '0']);
    assert.ok(Number(l.cycles[2]) <= 0, `handles ${l.cycles[2]}`);
    assert.deepEqual(l.alive, ['11', '12', '6']);
    console.log(`Hermes ${v}: sizes ${sizes.join(', ')}; at most ${peak} of 300 2 MB blocks alive (${collections} collections); ns per call (function, method on a small instance, on a 4 MB one): ${l.ns.join(', ')}`);
  });
}

test('memory: the bridge runs clean under AddressSanitizer', { skip: hermes(VERSIONS[1]) === undefined && 'no Hermes on the host' }, () => {
  const l = run(runner(VERSIONS[1], 'address'));
  assert.deepEqual(l.cycles.slice(0, 2), ['true', '0']);
  assert.deepEqual(l.alive, ['11', '12', '6']);
});
