// Compares JS in Hermes (-O bytecode, no JIT, as in React Native), XTR (the Rust the compiler generates),
// handwritten Rust (benchmarks/handwritten/lib.rs) and, as a reference, Node (V8).
// Usage: HERMES_BIN=<dir with hermes and hermesc> node benchmarks/hermes.ts
import '../packages/xtrjs/types/runtime.ts';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ema } from '../examples/kernels/ema.ts';
import { rsi } from '../examples/kernels/rsi.ts';
import { buildCrate, runBin } from '../packages/xtrjs/src/compiler/build.ts';

const root = fileURLToPath(new URL('..', import.meta.url));
const HERMES_BIN = process.env.HERMES_BIN;
if (!HERMES_BIN) throw new Error('set HERMES_BIN to the directory that contains hermes and hermesc');

const N = 1_000_000;
const RUNS = 5;
const PERIOD = 14;

// Same series as benchmarks/bench.ts (LCG with seed 42).
let seed = 42;
const rand = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
const values = new Float64Array(N);
let v = 100;
for (let i = 0; i < N; i++) values[i] = v += (rand() - 0.5) * 2;

const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
const sum = (xs: ArrayLike<number>) => Array.from(xs).reduce((s, x) => (Number.isFinite(x) ? s + x : s), 0);

// ---- JS for Hermes: the same .ts files without types and without `export` (Hermes does not run ES modules) ----
const sources = ['ema', 'rsi']
  .map((n) => stripTypeScriptTypes(readFileSync(join(root, 'examples', 'kernels', `${n}.ts`), 'utf8')).replace(/^export /gm, ''))
  .join('\n');

const harness = `
var f64 = function (x) { return x; };
var i32 = function (x) {
  return (x !== x ? 0 : Math.max(-2147483648, Math.min(2147483647, Math.trunc(x))) + 0);
};
${sources}
var seed = 42;
function rand() { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296; }
var N = ${N}, RUNS = ${RUNS}, PERIOD = ${PERIOD};
var values = new Float64Array(N); var v = 100;
for (var i = 0; i < N; i++) { v += (rand() - 0.5) * 2; values[i] = v; }
function now() { return typeof performance !== 'undefined' ? performance.now() : Date.now(); }
function median(xs) { return xs.slice().sort(function (a, b) { return a - b; })[Math.floor(xs.length / 2)]; }
function bench(name, fn) {
  for (var w = 0; w < 2; w++) fn(values, PERIOD);
  var ts = [], last;
  for (var r = 0; r < RUNS; r++) { var t = now(); last = fn(values, PERIOD); ts.push(now() - t); }
  var s = 0;
  for (var k = 0; k < last.length; k++) if (isFinite(last[k])) s += last[k];
  print(JSON.stringify({ name: name, ms: median(ts), checksum: s }));
}
bench('ema', ema);
bench('rsi', rsi);
`;

const dir = join(root, 'build', 'hermes');
mkdirSync(dir, { recursive: true });
writeFileSync(join(dir, 'bench.js'), harness);

const c = spawnSync(join(HERMES_BIN, 'hermesc'), ['-O', '-emit-binary', '-out', join(dir, 'bench.hbc'), join(dir, 'bench.js')], { encoding: 'utf8' });
if (c.status !== 0) throw new Error(`hermesc failed: ${c.stderr}`);
const h = spawnSync(join(HERMES_BIN, 'hermes'), [join(dir, 'bench.hbc')], { encoding: 'utf8', maxBuffer: 1 << 26 });
if (h.status !== 0) throw new Error(`hermes failed: ${h.stderr}`);
const hermes = Object.fromEntries(
  h.stdout.split('\n').filter((l) => l.startsWith('{')).map((l) => JSON.parse(l)).map((r) => [r.name, r]),
);

// ---- Handwritten Rust: same crate and same runner as the generated one, with a handwritten lib.rs ----
const handDir = join(root, 'build', 'handwritten');
mkdirSync(join(handDir, 'src'), { recursive: true });
writeFileSync(join(handDir, 'Cargo.toml'), '[package]\nname = "xtr_out"\nversion = "0.0.0"\nedition = "2021"\n\n[profile.release]\nopt-level = 3\n');
copyFileSync(join(root, 'benchmarks/handwritten/lib.rs'), join(handDir, 'src/lib.rs'));
writeFileSync(
  join(handDir, 'src/main.rs'),
  readFileSync(join(root, 'packages/xtrjs/templates/runner/main.rs'), 'utf8').replace('// DISPATCH', '"ema" => ema(&values, period),\n        "rsi" => rsi(&values, period),'),
);
const b = spawnSync('cargo', ['build', '--release', '--quiet'], { cwd: handDir, encoding: 'utf8' });
if (b.status !== 0) throw new Error(b.stderr);
const handBin = join(handDir, 'target/release/xtr_out');

const identical = (a: ArrayLike<number>, b: ArrayLike<number>) =>
  a.length === b.length && Array.from(a).every((x, i) => (Number.isNaN(x) && Number.isNaN(b[i])) || Object.is(x, b[i]));

console.log(`Hermes: tag hermes-v260318099.0.5 (the one in RN 0.88.1's hermes-compiler), compiled from source in Release`);
console.log('| function | JS in Hermes | XTR (generated Rust) | hand-written Rust | XTR vs Hermes | by hand vs Hermes | XTR vs by hand | Node (V8) | results identical |');
console.log('|---|---|---|---|---|---|---|---|---|');

for (const [name, fn] of [['ema', ema], ['rsi', rsi]] as const) {
  const { bin } = buildCrate(join(root, 'examples', 'kernels', `${name}.ts`), join(root, 'build', name));
  for (let i = 0; i < 2; i++) fn(values, PERIOD);
  const js: number[] = [];
  let last: ArrayLike<number> = [];
  for (let i = 0; i < RUNS; i++) {
    const t = performance.now();
    last = fn(values, PERIOD);
    js.push(performance.now() - t);
  }
  const gen: number[] = [];
  const hand: number[] = [];
  let genOut: number[] = [];
  let handOut: number[] = [];
  for (let i = 0; i < RUNS; i++) {
    const g = runBin(bin, name, PERIOD, values);
    gen.push(g.ns / 1e6);
    genOut = g.values;
    const m = runBin(handBin, name, PERIOD, values);
    hand.push(m.ns / 1e6);
    handOut = m.values;
  }

  const hm = hermes[name];
  const n = median(js);
  const tg = median(gen);
  const tm = median(hand);
  const ok = identical(last, genOut) && identical(last, handOut) && hm.checksum === sum(last);
  console.log(
    `| ${name} (${N.toLocaleString('en')} candles) | ${hm.ms.toFixed(1)} ms | ${tg.toFixed(1)} ms | ${tm.toFixed(1)} ms | ${(hm.ms / tg).toFixed(1)}× | ${(hm.ms / tm).toFixed(1)}× | ${(tm / tg).toFixed(2)}× | ${n.toFixed(1)} ms | ${ok ? 'sí' : 'NO'} |`,
  );
}
