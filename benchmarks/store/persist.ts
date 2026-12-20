// The persistence benchmark on the Mac (examples/rn-bench/store/README.md, "Saving and loading"): the cases of
// examples/rn-bench/store/persist.ts, the same code as the app's MODE=persist-*, in Hermes over the real bridge
// (tests/bridge.ts) with the native files of cpp/xtr_files.cpp in a folder of its own, and `persist`, `flush` and the
// rest of packages/xtrjs/store as a Release app loads them (its lazy requires included). The script is compiled with
// `hermesc -O` to bytecode, as a Release app ships it. One process saves (RUNS runs inside) and writes the files; then
// RUNS fresh processes of each kind load them cold, interleaved. Prints one table of medians.
//
//   node benchmarks/store/persist.ts [--runs 7] [--n 100000] [--json out.json]
//
// On the Mac the reference keeps its JSON in a string in memory, written by the same process before its load (there is
// no MMKV), and Zustand is zustand/vanilla's createStore; memory is the bytes malloc has in use (mallocBytes of the
// harness), which leaves out the Hermes heap, given apart. Needs examples/rn-bench/node_modules (`npm ci` there: its
// hermes-compiler gives hermesc and the Hermes version, and its zustand), cargo and clang++.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { cpus, tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { linked, runner } from '../../tests/bridge.ts';

const root = fileURLToPath(new URL('../..', import.meta.url));
const APP = join(root, 'examples/rn-bench');
const KERNELS = [join(APP, 'store/items.xtr.ts'), join(APP, 'store/items4.xtr.ts')];
const CORE = join(root, 'packages/xtrjs/store');
const compiler = join(APP, 'node_modules/hermes-compiler');
const HERMESC = join(compiler, 'hermesc/osx-bin/hermesc');
if (!existsSync(HERMESC)) throw new Error('hermesc not found: run npm ci in examples/rn-bench');
const VERSION = JSON.parse(readFileSync(join(compiler, 'package.json'), 'utf8')).version as string;
const arg = (k: string) => process.argv.indexOf(k);
const RUNS = arg('--runs') >= 0 ? Number(process.argv[arg('--runs') + 1]) : 7;
const N = arg('--n') >= 0 ? Number(process.argv[arg('--n') + 1]) : 100000;

const cjs = (s: string) => ts.transpileModule(s, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
const def = (k: string, text: string) => `${JSON.stringify(k)}: function (module, exports, require) {\n${text}\n}`;

// What a Release app has that the harness does not: console, timers (persist's never fire here: the cases save with
// the background save and flush), the native module `Xtr` with its files (globalThis.files of the harness), and the
// lazy requires of store/index.cjs, each module evaluated at its first require, as Metro's bundle does.
const prelude = `
globalThis.console = { log: function () {}, warn: function (m) { print('WARN ' + m); }, error: function (m) { print('ERROR ' + m); } };
let timers = 0;
globalThis.setTimeout = function () { return ++timers; };
globalThis.clearTimeout = function () {};
globalThis.nativeModuleProxy = { Xtr: { files: function () { return files; } } };
const MODS = {
  ${def('xtrjs/store/persist', readFileSync(join(CORE, 'persist.cjs'), 'utf8'))},
  ${def('./files.cjs', readFileSync(join(APP, 'store/timed-files.cjs'), 'utf8'))},
  ${def('./files.real.cjs', readFileSync(join(CORE, 'files.cjs'), 'utf8'))},
  ${def('./bytes.cjs', readFileSync(join(CORE, 'bytes.cjs'), 'utf8'))},
  ${def('./format.cjs', readFileSync(join(CORE, 'format.cjs'), 'utf8'))},
  ${def('xtrjs/store/lifecycle', readFileSync(join(CORE, 'lifecycle.cjs'), 'utf8'))},
  ${def('zustand/vanilla', readFileSync(join(APP, 'node_modules/zustand/vanilla.js'), 'utf8'))},
  ${def('./model', cjs(readFileSync(join(APP, 'store/model.ts'), 'utf8')))},
  ${def('./persist', cjs(readFileSync(join(APP, 'store/persist.ts'), 'utf8')))},
};
const LOADED = {};
globalThis.require = function req(k) {
  if (k === 'xtrjs/store' || k === './index.cjs') return store;
  if (LOADED[k]) return LOADED[k].exports;
  if (!MODS[k]) throw new Error('no module ' + k);
  const m = { exports: {} };
  LOADED[k] = m;
  MODS[k](m, m.exports, req);
  return m.exports;
};
`;

const deps = (n: number) => `
const P = require('./persist');
const mem = new Map();
const D = {
  T: N.items, T4: N.items4, store: store, persist: require('xtrjs/store/persist'), now: function () { return now() / 1000; }, log: function (s) { print('LOG ' + s); }, n: ${n}, runs: ${RUNS},
  memory: function () { return mallocBytes(); },
  heap: function () { return HermesInternal.getInstrumentedStats().js_allocatedBytes; },
  peak: function () { return peakRss(); },
  readFile: function (name) { return files.read(name); },
  ref: {
    label: 'a string in memory',
    open: function () { return { put: function (k, v) { mem.set(k, v); }, get: function (k) { return mem.get(k); } }; },
    zustand: function (items) { return require('zustand/vanilla').createStore(function () { return { items: items }; }); },
  },
};
if (N.items.__xtrN !== true || N.items4.__xtrN !== true) throw new Error('the module did not use the native code');
`;

function script(body: string): string {
  return `const T0 = now() / 1000;\n${prelude}\n${linked(KERNELS)}\n${deps(N)}\n${body}\ndone();\n`;
}
const SAVE = `const r = P.runSave(D); print('RESULT ' + JSON.stringify(r));`;
// The reference's string is made before its load, in the same process: on the Mac nothing else keeps it across processes.
// Its "process start to load start" counts from after the string is made (T1), so the time to build the 100 000 rows and
// the string is left out. Its memory and Hermes heap "before loading" still hold the string and the rows built for it
// (nothing frees them first): compare the reference's memory by the difference before → after, not by its values.
const PHASES = ['xtr4', 'zustand4', 'xtr6', 'zustand6'];
const LOAD = (phase: string) => {
  const kind = phase.slice(0, -1), key = phase.slice(-1);
  const out = `r.later(); print('RESULT ' + JSON.stringify({ rows: r.rows, info: r.info }));`;
  return kind === 'zustand'
    ? `const V = P.VARIANTS[${JSON.stringify(key)}]; D.ref.open().put(V.jsonKey, JSON.stringify(V.expected(${N}).rows)); const T1 = now() / 1000; const r = P.runLoad(D, 'zustand', ${JSON.stringify(key)}, T1); ${out}`
    : `const r = P.runLoad(D, 'xtr', ${JSON.stringify(key)}, T0); ${out}`;
};

const bin = runner(KERNELS, VERSION, { files: true });
const dir = mkdtempSync(join(tmpdir(), 'xtr-persist-bench-'));
const filesDir = join(dir, 'files');

function runOnce(text: string, name: string): { rows: [string, string, number][]; info: string[] } {
  const js = join(dir, `${name}.js`);
  writeFileSync(js, text);
  const hbc = join(dir, `${name}.hbc`);
  const h = spawnSync(HERMESC, ['-O', '-emit-binary', '-out', hbc, js], { encoding: 'utf8' });
  if (h.status !== 0) throw new Error(`hermesc: ${h.stderr}`);
  const r = spawnSync(bin, [hbc], { encoding: 'utf8', maxBuffer: 1 << 26, env: { ...process.env, XTR_FILES_DIR: filesDir } });
  if (r.status !== 0) throw new Error(`${r.stdout}${r.stderr}`);
  for (const l of r.stdout.split('\n')) if (/^(WARN|ERROR) /.test(l)) console.log(l);
  const line = r.stdout.split('\n').find((l) => l.startsWith('RESULT '));
  if (!line) throw new Error(`no result: ${r.stdout}`);
  return JSON.parse(line.slice(7));
}

console.log(`Hermes ${VERSION} (macOS hermesvm.framework from React Native's cache), \`hermesc -O\` bytecode, ${cpus()[0].model}; ${N} rows; files in ${filesDir}`);
const save = runOnce(script(SAVE), 'save');
for (const s of save.info) console.log(`INFO ${s}`);
const loads: Record<string, [string, string, number][][]> = Object.fromEntries(PHASES.map((k) => [k, []]));
for (let i = 0; i < RUNS; i++) for (const k of PHASES) loads[k].push(runOnce(script(LOAD(k)), `load-${k}-${i}`).rows);
const med = (xs: number[]) => xs.slice().sort((a, b) => a - b)[Math.floor(xs.length / 2)];
const cold = Object.values(loads).flatMap((runs) => runs[0].map((r, j) => [r[0], r[1], med(runs.map((x) => x[j][2]))] as [string, string, number]));
const all = [...save.rows, ...cold];
if (arg('--json') >= 0) writeFileSync(process.argv[arg('--json') + 1], JSON.stringify({ platform: 'mac', phase: 'mac', rows: all }));
console.log('\nTimes in ms, memory in MB (malloc in use; the Hermes heap apart), sizes in KB.');
console.log("The reference's memory and heap before loading include the rows and the string made for it in the same process; its time from process start does not.");
console.log('Here "3 s after loading" is taken at once (the app waits 3 s), and the peak is the resident size of the whole process.\n');
console.log('| case | implementation | median |\n|---|---|---|');
for (const r of all) console.log(`| ${r[0]} | ${r[1]} | ${r[2]} |`);
