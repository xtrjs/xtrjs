// The files of persisted stores: packages/xtrjs/cpp/xtr_files.cpp (the worker, the folder and the C function Rust
// will use) built on the Mac under AddressSanitizer and ThreadSanitizer (tests/c/files_test.cpp, with the test-only step
// hook), including processes killed with SIGKILL at each step of a write and processes writing the same file; its JS
// object (cpp/xtr_files_jsi.cpp) in Hermes; and the in-memory one of packages/xtrjs/store/files.cjs in Node, which must
// answer the same scenario with the same values and errors.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { hermes } from './hermes.ts';

const root = fileURLToPath(new URL('..', import.meta.url));
const CPP = join(root, 'packages/xtrjs/cpp');
const require = createRequire(import.meta.url);
const FILES = join(root, 'packages/xtrjs/store/files.cjs');
const mac = process.platform === 'darwin';
const skipSan = !mac || process.env.XTR_SKIP_SANITIZERS === '1';

const work = mkdtempSync(join(tmpdir(), 'xtr-files-'));
const bins = new Map<string, string>();

/** tests/c/files_test.cpp with xtr_files.cpp and the test hooks, under `san` (built once). */
function core(san: 'address' | 'thread'): string {
  const existing = bins.get(san);
  if (existing) return existing;
  const bin = join(work, `files_test_${san}`);
  const cc = spawnSync('xcrun', ['clang++', '-std=c++20', '-Wall', '-Werror', '-g', '-O1', `-fsanitize=${san}`, '-DXTR_FILES_TEST_HOOKS', '-I', CPP, join(root, 'tests/c/files_test.cpp'), join(CPP, 'xtr_files.cpp'), '-o', bin], { encoding: 'utf8' });
  assert.equal(cc.status, 0, cc.stderr);
  bins.set(san, bin);
  return bin;
}

let folders = 0;
function folder(): string {
  const d = join(work, `d${++folders}`);
  mkdirSync(d);
  return d;
}

function run(bin: string, dir: string, ...args: string[]): { status: number | null; signal: NodeJS.Signals | null; out: string[]; stderr: string } {
  const r = spawnSync(bin, [dir, ...args], { encoding: 'utf8', timeout: 120_000 });
  return { status: r.status, signal: r.signal, out: r.stdout.trim().split('\n'), stderr: r.stderr };
}

function clean(san: string, scenario: string, r: { status: number | null; out: string[]; stderr: string }): string[] {
  assert.equal(r.status, 0, `${san} ${scenario}: ${r.out.join('\n')}\n${r.stderr}`);
  assert.ok(!/WARNING: ThreadSanitizer|ERROR: AddressSanitizer|ERROR: LeakSanitizer/.test(r.stderr), `${san} ${scenario}: ${r.stderr}`);
  assert.equal(r.out.at(-1), 'ok', `${san} ${scenario}: ${r.out.join('\n')}`);
  return r.out.slice(0, -1);
}

const NAME_RULE = 'use 1 to 64 characters of A-Z, a-z, 0-9, "_", "." and "-", not starting with "." and not ending in ".tmp", ".old" or ".old-<n>"';

const EXPECTED: Record<string, string[]> = {
  crc: [],
  names: [
    `[xtr] invalid file name "a/b": ${NAME_RULE}`,
    `[xtr] invalid file name "a/b": ${NAME_RULE}`,
    `[xtr] invalid file name ".x": ${NAME_RULE}`,
    `[xtr] invalid file name "x.tmp": ${NAME_RULE}`,
    '[xtr] unknown write ticket 0',
    `[xtr] unknown write ticket ${5 * 65536 + 3}`,
  ],
  unconfigured: ['[xtr] this process has no folder for files', '[xtr] this process has no folder for files'],
  roundtrip: [],
  replace: [],
  stress: [],
  'producer-error': ['[xtr] could not write "x": its bytes could not be produced (code 7)', '[xtr] could not write "x": its bytes could not be produced (code 7)', '[xtr] invalid file name "x.tmp', '[xtr] could not write "x": the store file would be larger than 4 GiB'],
  throwing: ['[xtr] could not write "x": its producer threw: boom'],
  'folder-sync': ['[xtr] wrote "x" but could not sync its folder, so it may not survive a power cut: Input/output error (errno 5)'],
  nested: [],
  'big-tickets': [String(2 ** 36), `[xtr] unknown write ticket ${2 ** 36 + 65536}`],
  'keep-fault': ['[xtr] could not keep "x" aside: Input/output error (errno 5)', 'x.old-3'],
  permissions: [
    '[xtr] could not write "x": Permission denied (errno 13)',
    '[xtr] could not keep "x" aside: Permission denied (errno 13)',
    '[xtr] could not read "x": Permission denied (errno 13)',
  ],
  full: ['[xtr] could not write "x": File too large (errno 27)'],
  remove: ['[xtr] could not erase "x": Input/output error (errno 5)', 'later'],
  keep: ['[xtr] there is no file "x" to keep', 'x.old', 'x.old-2', 'x.old-3', 'x.old-3', 'x.old-3', 'v3 v4 v5'],
};

for (const san of ['address', 'thread'] as const) {
  test(`xtr_files.cpp under ${san === 'address' ? 'AddressSanitizer' : 'ThreadSanitizer'}: round trip, names, queue, errors with errno, keep`, { skip: skipSan }, () => {
    const bin = core(san);
    for (const [scenario, expected] of Object.entries(EXPECTED)) {
      const d = folder();
      try {
        assert.deepEqual(clean(san, scenario, run(bin, d, scenario)), expected, `${san} ${scenario}`);
      } finally {
        chmodSync(d, 0o700);
      }
    }
  });
}

// Each step of a write, the n-th time it happens: "chunk" is each piece the producer hands over (200 KB in 64 KB pieces).
const STEPS: [string, number, 'old' | 'new'][] = [
  ['open', 1, 'old'], ['chunk', 1, 'old'], ['chunk', 3, 'old'], ['written', 1, 'old'], ['synced', 1, 'old'], ['renamed', 1, 'new'], ['done', 1, 'new'],
];

test('SIGKILL at each step of a write: the next process finds the previous file or the new one, whole, and deletes the .tmp left', { skip: skipSan }, () => {
  const bin = core('address');
  for (const [step, nth, content] of STEPS) {
    const d = folder();
    const k = run(bin, d, 'kill', step, String(nth));
    assert.equal(k.signal, 'SIGKILL', `${step} ${nth}: ${k.out.join('\n')}\n${k.stderr}`);
    const tmpLeft = step !== 'renamed' && step !== 'done';
    assert.deepEqual(readdirSync(d).sort(), tmpLeft ? ['x', 'x.tmp'] : ['x'], `${step} ${nth}`);
    assert.deepEqual(clean('address', `after ${step}`, run(bin, d, 'after-kill')), [`tmp-before ${tmpLeft ? 1 : 0}`, `content ${content}`, 'tmp-after 0'], `${step} ${nth}`);
    assert.deepEqual(readdirSync(d), ['x']);
  }
});

// keep() killed between the renames of a rotation (x = v4, kept v1 v2 v3): only v1 goes, and the next keep() continues the order.
const KEEP_STEPS: [string, string, string[]][] = [
  ['rotate-1', 'v4 v2 - v3', ['x.old-3', '- v2 v3 v4']],
  ['rotate-2', 'v4 v2 v3 -', ['x.old-3', '- v2 v3 v4']],
  ['kept', '- v2 v3 v4', ['- v2 v3 v4']],
];

test('SIGKILL at each step of keep(): no kept file is lost before its replacement is in place, and the order goes on', { skip: skipSan }, () => {
  const bin = core('address');
  for (const [step, found, next] of KEEP_STEPS) {
    const d = folder();
    assert.equal(run(bin, d, 'keep-kill', step).signal, 'SIGKILL', step);
    assert.deepEqual(clean('address', `keep-after ${step}`, run(bin, d, 'keep-after')), [found, ...next], step);
  }
});

// What the folder holds after remove() was killed at each step (before the next start sweeps the .tmp).
const REMOVE_STEPS: [string, string][] = [
  ['removed', 'x.old x.old-2 x.old-3 x.tmp'],
  ['removed-tmp', 'x.old x.old-2 x.old-3'],
  ['removed-old', 'x.old-2 x.old-3'],
  ['removed-old-2', 'x.old-3'],
  ['removed-old-3', '-'],
  ['removed-synced', '-'],
];

test('SIGKILL at each step of remove(): the file goes first, the kept files keep their order, and the next remove() ends it', { skip: skipSan }, () => {
  const bin = core('address');
  for (const [step, found] of REMOVE_STEPS) {
    const d = folder();
    assert.equal(run(bin, d, 'remove-kill', step).signal, 'SIGKILL', step);
    assert.deepEqual(clean('address', `remove-after ${step}`, run(bin, d, 'remove-after')), [found], step);
    assert.deepEqual(readdirSync(d), [], step);
  }
});

test('SIGKILL at each step of the very first write of a name: nothing, or the whole file; no .tmp after the next start', { skip: skipSan }, () => {
  const bin = core('address');
  for (const step of ['open', 'chunk', 'written', 'synced', 'renamed', 'done']) {
    const d = folder();
    assert.equal(run(bin, d, 'first-kill', step).signal, 'SIGKILL', step);
    const content = step === 'renamed' || step === 'done' ? 'new' : 'none';
    assert.deepEqual(clean('address', `first-after ${step}`, run(bin, d, 'first-after')), [`content ${content}`], step);
    assert.deepEqual(readdirSync(d), content === 'new' ? ['x'] : []);
  }
});

test('three processes writing the same file at once: it is always whole, and one of them wins', { skip: skipSan }, async () => {
  const bin = core('address');
  const d = folder();
  const runs = ['a', 'b', 'c'].map(
    (id) =>
      new Promise<{ code: number | null; out: string; err: string }>((resolve) => {
        const p = spawn(bin, [d, 'many', id]);
        let out = '', err = '';
        p.stdout.on('data', (x) => (out += x));
        p.stderr.on('data', (x) => (err += x));
        p.on('close', (code) => resolve({ code, out, err }));
      }),
  );
  for (const r of await Promise.all(runs)) assert.equal(r.code, 0, r.out + r.err);
  clean('address', 'verify', run(bin, d, 'verify'));
});

// ---- the JS object: native (Hermes) and in memory (Node), the same scenario ----

const SCENARIO = `
function show(v) {
  if (v === null || v === undefined) return String(v);
  if (v instanceof ArrayBuffer) return 'AB[' + Array.prototype.join.call(new Uint8Array(v), ',') + ']';
  if (Array.isArray(v)) return '[' + v.map(show).join('|') + ']';
  if (v instanceof Uint32Array || v instanceof Uint16Array) return v.constructor.name + '(' + Array.prototype.join.call(v, ',') + ')';
  if (typeof v === 'string') return 'S(' + Array.prototype.map.call(v, function (c) { return c.charCodeAt(0).toString(16); }).join(' ') + ')';
  if (typeof v === 'object') return '{' + Object.keys(v).map(function (k) { return k + ':' + show(v[k]); }).join(',') + '}';
  return typeof v + ' ' + String(v);
}
function attempt(label, f) {
  var r;
  try { r = 'ok ' + show(f()); } catch (e) { r = (e instanceof Error ? e.constructor.name : typeof e) + ' ' + e.message; }
  print(label + ': ' + r);
}
function ab(xs) { return new Uint8Array(xs).buffer; }
function ascii(s) { return ab(Array.prototype.map.call(s, function (c) { return c.charCodeAt(0); })); }

attempt('read missing', function () { return files.read('market'); });
['', '.a', 'a/b', 'x.tmp', 'x.OLD-3', 'x.old', 'caf\\u00e9', 'a\\u0001b', 'z'.repeat(65)].forEach(function (n) {
  attempt('write ' + JSON.stringify(n), function () { return files.write(n, ab([1])); });
});
attempt('name not a string', function () { return files.write(42, ab([1])); });
attempt('body not an ArrayBuffer', function () { return files.write('market', new Uint8Array([1])); });
attempt('read invalid', function () { return files.read('..'); });
attempt('name before body', function () { return files.write('.bad', 5); });

var body = ab([1, 2, 3]);
var t1 = files.write('market', body);
new Uint8Array(body)[0] = 99;  // the write took a copy
print('ticket', typeof t1, t1 > 0);
attempt('wait', function () { return files.wait(t1); });
attempt('wait again', function () { return files.wait(t1); });
attempt('read', function () { return files.read('market'); });
var a = files.read('market');
new Uint8Array(a)[0] = 7;
attempt('read is a copy', function () { return files.read('market'); });
var t2 = files.write('market', ab([4]));
var t3 = files.write('market', ab([5, 6]));
print('tickets grow', t2 > t1, t3 > t2);
attempt('read waits', function () { return files.read('market'); });
attempt('wait replaced', function () { return files.wait(t2); });
attempt('failed', function () { return files.failed('market'); });
attempt('failed never written', function () { return files.failed('never'); });
attempt('failed invalid', function () { return files.failed('x.tmp'); });
attempt('empty body', function () { files.wait(files.write('empty', new ArrayBuffer(0))); return files.read('empty'); });
[0, -1, 1.5, t3 + 65536 * 1000, 'x', undefined].forEach(function (t) { attempt('wait ' + String(t), function () { return files.wait(t); }); });

attempt('keep missing', function () { return files.keep('nope'); });
attempt('keep invalid', function () { return files.keep('x.old'); });
attempt('keep', function () { return files.keep('market'); });
attempt('read kept', function () { return files.read('market'); });
files.wait(files.write('market', ab([8])));
attempt('keep 2', function () { return files.keep('market'); });
files.wait(files.write('market', ab([9])));
attempt('keep 3', function () { return files.keep('market'); });
files.wait(files.write('market', ab([10])));
attempt('keep 4', function () { return files.keep('market'); });
files.wait(files.write('gone', ab([1])));
files.keep('gone');
files.wait(files.write('gone', ab([2])));
attempt('remove', function () { files.wait(files.remove('gone')); return files.read('gone'); });
attempt('remove missing', function () { files.wait(files.remove('nope')); return 'done'; });
attempt('remove invalid', function () { return files.remove('x.old'); });

var nine = ascii('123456789');
attempt('crc vector', function () { return files.crc32c(nine, 0, 9); });
attempt('crc range', function () { return files.crc32c(ascii('xx123456789y'), 2, 11); });
attempt('crc empty', function () { return files.crc32c(nine, 4, 4); });
[[-1, 3], [3, 2], [0, 10], [0.5, 3], ['0', 3]].forEach(function (r) {
  attempt('crc ' + JSON.stringify(r), function () { return files.crc32c(nine, r[0], r[1]); });
});
attempt('crc not a buffer', function () { return files.crc32c(new Uint8Array(4), 0, 4); });

var texts = ['', 'abc', '\\u00e9', '\\ud83d\\ude00', '\\ud800', 'x\\udc00y', '\\udc00\\ud800'];
var u = files.units(texts);
attempt('units', function () { return u; });
attempt('strings', function () { return files.strings(u.ends, u.units); });
attempt('strings round trip', function () { return files.strings(u.ends, u.units).every(function (s, i) { return s === texts[i]; }); });
attempt('strings latin1', function () { return files.strings(new Uint32Array([2, 3, 3]), new Uint8Array([104, 233, 0])); });
attempt('units empty', function () { return files.units([]); });
attempt('strings empty', function () { return files.strings(new Uint32Array(0), new Uint16Array(0)); });
attempt('units not strings', function () { return files.units(['a', 1]); });
attempt('units not an array', function () { return files.units('ab'); });
attempt('strings decreasing', function () { return files.strings(new Uint32Array([2, 1]), new Uint16Array(3)); });
attempt('strings past', function () { return files.strings(new Uint32Array([4]), new Uint16Array(3)); });
attempt('strings wrong ends', function () { return files.strings(new Int32Array([1]), new Uint16Array(3)); });
attempt('strings wrong units', function () { return files.strings(new Uint32Array([1]), new Uint32Array(3)); });
var lie = new Uint32Array([1, 2]);
Object.defineProperty(lie, 'length', { value: 1000000 });
attempt('strings lying length', function () { return files.strings(lie, new Uint16Array(3)); });
var shifted = new Uint16Array(4);
Object.defineProperty(shifted, 'byteOffset', { value: 1 << 30 });
attempt('strings lying offset', function () { return files.strings(new Uint32Array([1]), shifted); });
attempt('failed at the end', function () { return files.failed('market'); });
`;

const SAME = [
  'read missing: ok null',
  ...['""', '".a"', '"a/b"', '"x.tmp"', '"x.OLD-3"', '"x.old"', '"café"', '"a\\u0001b"', JSON.stringify('z'.repeat(65))].map((n, i) => {
    const shown = ['', '.a', 'a/b', 'x.tmp', 'x.OLD-3', 'x.old', 'caf?', 'a?b', 'z'.repeat(65)][i];
    return `write ${n}: Error [xtr] invalid file name "${shown}": ${NAME_RULE}`;
  }),
  'name not a string: Error [xtr] the file name must be a string',
  'body not an ArrayBuffer: Error [xtr] files.write: the body must be an ArrayBuffer',
  `read invalid: Error [xtr] invalid file name "..": ${NAME_RULE}`,
  `name before body: Error [xtr] invalid file name ".bad": ${NAME_RULE}`,
  'ticket number true',
  'wait: ok undefined',
  'wait again: ok undefined',
  'read: ok AB[1,2,3]',
  'read is a copy: ok AB[1,2,3]',
  'tickets grow true true',
  'read waits: ok AB[5,6]',
  'wait replaced: ok undefined',
  'failed: ok null',
  'failed never written: ok null',
  `failed invalid: Error [xtr] invalid file name "x.tmp": ${NAME_RULE}`,
  'empty body: ok AB[]',
  '__TICKETS__',
  'keep missing: Error [xtr] there is no file "nope" to keep',
  `keep invalid: Error [xtr] invalid file name "x.old": ${NAME_RULE}`,
  'keep: ok S(6d 61 72 6b 65 74 2e 6f 6c 64)',
  'read kept: ok null',
  'keep 2: ok S(6d 61 72 6b 65 74 2e 6f 6c 64 2d 32)',
  'keep 3: ok S(6d 61 72 6b 65 74 2e 6f 6c 64 2d 33)',
  'keep 4: ok S(6d 61 72 6b 65 74 2e 6f 6c 64 2d 33)',
  'remove: ok null',
  'remove missing: ok S(64 6f 6e 65)',
  `remove invalid: Error [xtr] invalid file name "x.old": ${NAME_RULE}`,
  'crc vector: ok number 3808858755',
  'crc range: ok number 3808858755',
  'crc empty: ok number 0',
  ...['[-1,3]', '[3,2]', '[0,10]', '[0.5,3]', '["0",3]'].map((r) => `crc ${r}: Error [xtr] files.crc32c: from and to must be integers with 0 <= from <= to <= byteLength`),
  'crc not a buffer: Error [xtr] files.crc32c: the buffer must be an ArrayBuffer',
  'units: ok {ends:Uint32Array(0,3,4,6,7,10,12),units:Uint16Array(97,98,99,233,55357,56832,55296,120,56320,121,56320,55296)}',
  'strings: ok [S()|S(61 62 63)|S(e9)|S(d83d de00)|S(d800)|S(78 dc00 79)|S(dc00 d800)]',
  'strings round trip: ok boolean true',
  'strings latin1: ok [S(68 e9)|S(0)|S()]',
  'units empty: ok {ends:Uint32Array(),units:Uint16Array()}',
  'strings empty: ok []',
  'units not strings: Error [xtr] files.units: the argument must be an array of strings',
  'units not an array: Error [xtr] files.units: the argument must be an array of strings',
  'strings decreasing: Error [xtr] files.strings: the ends must not decrease nor pass the units',
  'strings past: Error [xtr] files.strings: the ends must not decrease nor pass the units',
  'strings wrong ends: Error [xtr] files.strings: ends must be a Uint32Array and units a Uint16Array or a Uint8Array',
  'strings wrong units: Error [xtr] files.strings: ends must be a Uint32Array and units a Uint16Array or a Uint8Array',
  ...['strings lying length', 'strings lying offset'].map((l) => `${l}: Error [xtr] files.strings: ends must be a Uint32Array and units a Uint16Array or a Uint8Array`),
  'failed at the end: ok null',
];

/** The lines SAME expects, with the ticket-dependent ones filled in from the output itself. */
function expectedFor(out: string[]): string[] {
  const i = SAME.indexOf('__TICKETS__');
  const waits = out.filter((l) => l.startsWith('wait ') && !l.startsWith('wait again') && !l.startsWith('wait replaced'));
  assert.equal(waits.length, 6, out.join('\n'));
  const tickets = waits.map((l) => /^wait (\S+):/.exec(l)![1]);
  const unknown = tickets.map((t) => `wait ${t}: Error [xtr] unknown write ticket ${t}`);
  return [...SAME.slice(0, i), ...unknown, ...SAME.slice(i + 1)];
}

function inMemory(): string[] {
  const { memoryFiles } = require(FILES);
  const lines: string[] = [];
  const print = (...xs: unknown[]) => lines.push(xs.map(String).join(' '));
  new Function('files', 'print', SCENARIO)(memoryFiles(), print);
  return lines;
}

test('in memory (Node, Jest, Vitest): the scenario', () => {
  const out = inMemory();
  assert.deepEqual(out, expectedFor(out));
});

/** tests/c/files_jsi.cpp in Hermes under ASan, with the test hooks (built once); undefined without Hermes. */
function jsiBin(): string | undefined {
  const existing = bins.get('jsi');
  if (existing) return existing;
  const h = hermes();
  if (!h) return undefined;
  const d = join(h.dir, 'destroot');
  const fw = join(d, 'Library/Frameworks/macosx');
  const bin = join(work, 'files_jsi');
  const cc = spawnSync(
    'xcrun',
    ['clang++', '-std=c++20', '-Wall', '-Werror', '-g', '-O1', '-fsanitize=address', '-DXTR_FILES_TEST_HOOKS', join(root, 'tests/c/files_jsi.cpp'), join(CPP, 'xtr_files.cpp'), join(CPP, 'xtr_files_jsi.cpp'), '-I', join(d, 'include'), '-I', CPP, '-F', fw, '-framework', 'hermesvm', `-Wl,-rpath,${fw}`, '-o', bin],
    { encoding: 'utf8' },
  );
  assert.equal(cc.status, 0, cc.stderr);
  bins.set('jsi', bin);
  return bin;
}

const BIG = `
var t = files.write('x', new Uint8Array([1]).buffer);
print('above 2^32', t > 4294967296, t);
files.wait(t);
print('read', new Uint8Array(files.read('x'))[0]);
try { files.wait(t + 65536); } catch (e) { print(e.message); }
var t2 = files.write('y', new Uint8Array([2]).buffer);
files.wait(t2);
print('next', t2 - t, 'failed', files.failed('y'));
`;

test('tickets above 2^32 cross as 64-bit numbers (size_t is 32 bits on armeabi-v7a and x86): native = in memory', { skip: skipSan }, () => {
  const bin = jsiBin();
  if (!bin) return;
  const first = 2 ** 20; // ticket = seq * 65536 + slot: 2^36
  const script = join(work, 'big.js');
  writeFileSync(script, BIG);
  const r = spawnSync(bin, [script, folder(), String(first)], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const lines: string[] = [];
  const { memoryFiles } = require(FILES);
  new Function('files', 'print', BIG)(memoryFiles({ firstSeq: first }), (...xs: unknown[]) => lines.push(xs.map(String).join(' ')));
  const want = [`above 2^32 true ${2 ** 36}`, 'read 1', `[xtr] unknown write ticket ${2 ** 36 + 65536}`, 'next 65537 failed null'];
  assert.deepEqual(r.stdout.trim().split('\n'), want);
  assert.deepEqual(lines, want);
});

test('native object in Hermes (cpp/xtr_files_jsi.cpp under ASan): the same lines as in memory, and the files on disk', { skip: skipSan }, () => {
  const bin = jsiBin();
  if (!bin) return;
  const script = join(work, 'scenario.js');
  writeFileSync(script, `print('kind', files.kind);\n${SCENARIO}`);
  const dir = folder();
  const r = spawnSync(bin, [script, dir], { encoding: 'utf8', timeout: 60_000 });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.ok(!/ERROR: AddressSanitizer/.test(r.stderr), r.stderr);
  const out = r.stdout.trim().split('\n');
  assert.equal(out[0], 'kind native');
  assert.deepEqual(out.slice(1), inMemory(), 'native and in memory differ');
  assert.deepEqual(out.slice(1), expectedFor(out.slice(1)));
  assert.deepEqual(readdirSync(dir).sort(), ['empty', 'market.old', 'market.old-2', 'market.old-3']);
  // Without a folder: Xtr.files() gives null.
  const bare = join(work, 'bare.js');
  writeFileSync(bare, 'print(String(files));\n');
  const none = spawnSync(bin, [bare, '-'], { encoding: 'utf8' });
  assert.equal(none.stdout, 'null\n', none.stderr);
});

// ---- files(): which one, without react-native ----

function fresh(): { files: () => unknown; memoryFiles: () => unknown; unavailable: () => string | null } {
  delete require.cache[require.resolve(FILES)];
  return require(FILES);
}

test('files(): in memory in Node (no React Native globals), the same object every time; it loads without react-native', () => {
  const g = globalThis as Record<string, unknown>;
  assert.equal(g.__turboModuleProxy, undefined);
  const m = fresh();
  const f = m.files() as { kind: string };
  assert.equal(f.kind, 'memory');
  assert.equal(m.files(), f);
  assert.equal(m.unavailable(), null);
  assert.ok(!Object.keys(require.cache).some((k) => k.includes('react-native')));
});

test('files(): native when the Xtr module has files(), null with a reason when the build predates it or lacks the module', () => {
  const g = globalThis as Record<string, unknown>;
  const native = { kind: 'native' };
  const cases: [unknown, unknown, RegExp | null][] = [
    [{ install() {}, files: () => native }, native, null],
    [{ install() {} }, null, /was built with an older version of xtrjs/],
    [{ install() {}, files: () => null }, null, /no folder for files/],
    [null, null, /no native module "Xtr"/],
  ];
  try {
    for (const [module, want, why] of cases) {
      for (const proxy of ['__turboModuleProxy', 'nativeModuleProxy'] as const) {
        delete g.__turboModuleProxy;
        delete g.nativeModuleProxy;
        if (proxy === '__turboModuleProxy') g.__turboModuleProxy = (name: string) => (name === 'Xtr' ? module : null);
        else g.nativeModuleProxy = { Xtr: module ?? undefined };
        const m = fresh();
        assert.equal(m.files(), want, proxy);
        const reason = m.unavailable();
        if (why) assert.match(String(reason), why, proxy);
        else assert.equal(reason, null, proxy);
      }
    }
  } finally {
    delete g.__turboModuleProxy;
    delete g.nativeModuleProxy;
    fresh();
  }
});

test('memoryFiles(): failWrites makes each write fail like the native one, until cleared; failed(name) is per name, once, cleared by a later success', () => {
  const { memoryFiles } = fresh() as unknown as { memoryFiles: () => Record<string, (...a: unknown[]) => unknown> };
  const m = memoryFiles();
  m.wait(m.write('x', new Uint8Array([1]).buffer));
  m.failWrites('No space left on device (errno 28)');
  const t = m.write('x', new Uint8Array([2]).buffer) as number;
  assert.throws(() => m.wait(t), { message: '[xtr] could not write "x": No space left on device (errno 28)' });
  m.failWrites(null);
  m.wait(m.write('other', new Uint8Array([9]).buffer)); // another name's success does not hide it
  assert.equal(m.failed('other'), null);
  assert.equal(m.failed('x'), '[xtr] could not write "x": No space left on device (errno 28)');
  assert.equal(m.failed('x'), null); // once
  assert.deepEqual([...new Uint8Array(m.read('x') as ArrayBuffer)], [1]);
  m.wait(m.write('x', new Uint8Array([3]).buffer));
  m.wait(t);
  assert.deepEqual([...new Uint8Array(m.read('x') as ArrayBuffer)], [3]);
  // A failure, then a success of the same name before anyone asked: the success clears it.
  m.failWrites('No space left on device (errno 28)');
  m.write('x', new Uint8Array([4]).buffer);
  m.failWrites(null);
  m.wait(m.write('x', new Uint8Array([5]).buffer));
  assert.equal(m.failed('x'), null);
});
