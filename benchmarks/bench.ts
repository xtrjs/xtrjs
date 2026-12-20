import '../packages/xtrjs/types/runtime.ts';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ema } from '../examples/kernels/ema.ts';
import { rsi } from '../examples/kernels/rsi.ts';
import { buildCrate, runBin } from '../packages/xtrjs/src/compiler/build.ts';

const root = fileURLToPath(new URL('..', import.meta.url));
const N = 1_000_000;
const RUNS = 5;
const PERIOD = 14;

let seed = 42;
const rand = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
const values = new Float64Array(N);
let v = 100;
for (let i = 0; i < N; i++) values[i] = v += (rand() - 0.5) * 2;

const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];

console.log(`| function | compile .ts→Rust | cargo build --release | Node (V8) | Rust native | speedup |`);
console.log(`|---|---|---|---|---|---|`);

for (const [name, fn] of [['ema', ema], ['rsi', rsi]] as const) {
  const dir = join(root, 'build', name);
  mkdirSync(dir, { recursive: true });
  const { bin, compileMs, buildMs } = buildCrate(join(root, 'examples', 'kernels', `${name}.ts`), dir);

  for (let i = 0; i < 2; i++) fn(values, PERIOD); // V8 warm-up
  const js: number[] = [];
  for (let i = 0; i < RUNS; i++) {
    const t = performance.now();
    fn(values, PERIOD);
    js.push(performance.now() - t);
  }
  const rust: number[] = [];
  for (let i = 0; i < RUNS; i++) rust.push(runBin(bin, name, PERIOD, values).ns / 1e6);

  const j = median(js);
  const r = median(rust);
  console.log(
    `| ${name} (${N.toLocaleString('en')} candles) | ${compileMs.toFixed(0)} ms | ${(buildMs / 1000).toFixed(1)} s | ${j.toFixed(1)} ms | ${r.toFixed(1)} ms | ${(j / r).toFixed(1)}× |`,
  );
}
