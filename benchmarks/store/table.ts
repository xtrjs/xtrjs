// The rows of section 9 of the store design that run without React, on the Mac: the store written over Store and
// Table (examples/rn-bench/store/items.xtr.ts) against the hand-written class it is compared with
// (examples/rn-bench/store/hand.xtr.ts), with 100,000 items, through the real bridge (tests/bridge.ts: one crate for
// both files, the Release wrappers over global.__xtr and packages/xtrjs/store/index.cjs) in the macOS Hermes of React
// Native's cache. The cases are those of the device screen, the same code (examples/rn-bench/store/model.ts): the
// script is compiled with `hermesc -O` to bytecode, as a Release app ships it. Each run is a fresh process; the table
// gives the median of the runs, the table ÷ hand ratio and the ratio the budget allows on the iPhone and the moto.
//
//   node benchmarks/store/table.ts [--runs 3] [--source] [--top]
//
// `--top`: only the top-n experiment of tests/fixtures/market.xtr.ts (the top 20 by price of 10,000 and 100,000 rows,
// with prices that grow with the id, as tests/table-bridge.test.ts loads them, and with shuffled prices).
// Needs examples/rn-bench/node_modules (its hermes-compiler gives hermesc and the Hermes version), cargo and clang++.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { cpus, tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { linked, runner } from '../../tests/bridge.ts';

const root = fileURLToPath(new URL('../..', import.meta.url));
const STORE = join(root, 'examples/rn-bench/store');
const KERNELS = [join(STORE, 'hand.xtr.ts'), join(STORE, 'items.xtr.ts'), join(root, 'tests/fixtures/market.xtr.ts')];
const compiler = join(root, 'examples/rn-bench/node_modules/hermes-compiler');
const HERMESC = join(compiler, 'hermesc/osx-bin/hermesc');
if (!existsSync(HERMESC)) throw new Error('hermesc not found: run npm ci in examples/rn-bench');
const VERSION = JSON.parse(readFileSync(join(compiler, 'package.json'), 'utf8')).version as string;
const arg = (k: string) => process.argv.indexOf(k);
const source = arg('--source') >= 0;
const RUNS = arg('--runs') >= 0 ? Number(process.argv[arg('--runs') + 1]) : 3;

// The budgets of section 9 (ms) and the hand-written times they were set against, on each phone.
type Budget = { iphone: number; iphoneHand?: number; moto: number; motoHand?: number };
const BUDGETS: Record<string, Budget> = {
  'tick (1,000 prices + top 20)': { iphone: 0.35, iphoneHand: 0.28, moto: 2.9, motoHand: 2.3 },
  'sort by price': { iphone: 12, iphoneHand: 9.8, moto: 70, motoHand: 56 },
  'change one price, no subscribers': { iphone: 0.0015, iphoneHand: 0.00076, moto: 0.008, motoHand: 0.0043 },
  'remove one': { iphone: 0.05, moto: 0.5 },
  'read a page of 50 again, unchanged': { iphone: 0.004, iphoneHand: 0.0019, moto: 0.03, motoHand: 0.0147 },
};

const cjs = (s: string) => ts.transpileModule(s, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
const model = `const M = (function () { var exports = {}; var module = { exports }; ${cjs(readFileSync(join(STORE, 'model.ts'), 'utf8'))}\n return module.exports; })();`;

function script(body: string): string {
  return `${linked(KERNELS)}\n${model}\nif (N.hand.__xtrN !== true || N.items.__xtrN !== true) throw new Error('the modules did not use the native code');\n${body}\ndone();\n`;
}

const core = `
const info = [];
const rows = M.runCore({ H: N.hand, T: N.items, store, now: function () { return now() / 1000; }, log: function (s) { if (s.indexOf('INFO') === 0) info.push(s); } });
print('RESULT ' + JSON.stringify({ rows: rows, info: info }));
`;

// Top 20 by price of the design's Market (fused top-n), on prices that grow with the id (every row enters the kept
// 20, the case a sorted buffer handled worst) and on shuffled prices; µs per call, median of 7 batches.
const top = `
function load(s, n, shuffledPrices) {
  const p = M.shuffled(n, 11);
  const a = [];
  for (let i = 1; i <= n; i++) a.push({ id: i, name: 'c' + i, price: shuffledPrices ? p[i - 1] + 1 : i });
  s.load(JSON.stringify(a));
}
const out = [];
for (const n of [10000, 100000]) {
  for (const sh of [false, true]) {
    const s = new N.market.Market();
    load(s, n, sh);
    const us = 1000 * M.perOp(function () { return now() / 1000; }, 20, function () { return s.top(20); }, 7);
    out.push({ n: n, prices: sh ? 'shuffled' : 'growing with the id', us: us });
  }
}
print('RESULT ' + JSON.stringify(out));
`;

function runOnce(bin: string, text: string, dir: string, i: number): string {
  const js = join(dir, `run${i}.js`);
  writeFileSync(js, text);
  let file = js;
  if (!source) {
    file = join(dir, `run${i}.hbc`);
    const h = spawnSync(HERMESC, ['-O', '-emit-binary', '-out', file, js], { encoding: 'utf8' });
    if (h.status !== 0) throw new Error(`hermesc: ${h.stderr}`);
  }
  const r = spawnSync(bin, [file], { encoding: 'utf8', maxBuffer: 1 << 26 });
  if (r.status !== 0) throw new Error(`${r.stdout}${r.stderr}`);
  const line = r.stdout.split('\n').find((l) => l.startsWith('RESULT '));
  if (!line) throw new Error(`no result: ${r.stdout}`);
  return line.slice(7);
}

const bin = runner(KERNELS, VERSION);
const dir = mkdtempSync(join(tmpdir(), 'xtr-table-bench-'));
console.log(`Hermes ${VERSION} (macOS hermesvm.framework from React Native's cache), ${source ? 'source text' : '`hermesc -O` bytecode'}, ${cpus()[0].model}`);

if (arg('--top') >= 0) {
  const all = Array.from({ length: RUNS }, (_, i) => JSON.parse(runOnce(bin, script(top), dir, i)) as { n: number; prices: string; us: number }[]);
  console.log('Market.top(20) (filter + sort by price descending + slice(0, 20), fused into tsn_top_keys), µs per call\n');
  console.log(`| rows | prices | ${all.map((_, i) => `run ${i + 1}`).join(' | ')} | median |`);
  console.log(`|---|---|${all.map(() => '---|').join('')}---|`);
  all[0].forEach((r, k) => {
    const xs = all.map((a) => a[k].us).sort((a, b) => a - b);
    console.log(`| ${r.n} | ${r.prices} | ${all.map((a) => a[k].us.toFixed(1)).join(' | ')} | ${xs[Math.floor(xs.length / 2)].toFixed(1)} |`);
  });
} else {
  type Row = { op: string; impl: string; ms: number };
  const all = Array.from({ length: RUNS }, (_, i) => JSON.parse(runOnce(bin, script(core), dir, i)) as { rows: Row[]; info: string[] });
  for (const a of all) for (const s of a.info) console.log(s);
  console.log('\nNative code through the JSI bridge, 100,000 items; µs per operation, one process per run.\n');
  const med = (xs: number[]) => xs.slice().sort((a, b) => a - b)[Math.floor(xs.length / 2)];
  const us = (ms: number) => {
    const u = ms * 1000;
    return u >= 100 ? u.toFixed(0) : u >= 10 ? u.toFixed(1) : u.toFixed(2);
  };
  console.log(`| case | implementation | ${all.map((_, i) => `run ${i + 1}`).join(' | ')} | median | ÷ hand | budget allows (iPhone / moto) |`);
  console.log(`|---|---|${all.map(() => '---|').join('')}---|---|---|`);
  const value = (op: string, impl: string) => med(all.map((a) => a.rows.find((r) => r.op === op && r.impl === impl)!.ms));
  for (const r of all[0].rows) {
    const m = value(r.op, r.impl);
    const b = BUDGETS[r.op];
    const hand = r.impl !== 'hand' && all[0].rows.some((x) => x.op === r.op && x.impl === 'hand') ? value(r.op, 'hand') : undefined;
    const ratio = hand !== undefined ? `${(m / hand).toFixed(2)}×` : '';
    let allows = '';
    if (b && r.impl !== 'hand') {
      allows = b.iphoneHand ? `${(b.iphone / b.iphoneHand).toFixed(2)}× / ${(b.moto / b.motoHand!).toFixed(2)}×` : `≤ ${us(b.iphone)} / ${us(b.moto)} µs on the phone`;
    }
    console.log(`| ${r.op} | ${r.impl} | ${all.map((a) => us(a.rows.find((x) => x.op === r.op && x.impl === r.impl)!.ms)).join(' | ')} | ${us(m)} | ${ratio} | ${allows} |`);
  }
}
