// The cost of `extends Store` on the host (docs/store.md#cost): one action and one getter of the same class, plain and
// extending Store, and a selector over 50 records run again after each action, through the real bridge (tests/bridge.ts: the crate of benchmarks/store/counter.xtr.ts, the Release
// wrapper over global.__xtr and packages/xtrjs/store/index.cjs) in the macOS Hermes of React Native's cache. The script
// is compiled with `hermesc -O` to bytecode, as a Release app ships it; `--source` runs the source text instead.
// Time per call: median of 5 batches. Over the cap (on bytecode), the exit code is 1.
//
//   node benchmarks/store/bench.ts [--source]
//
// Needs examples/rn-bench/node_modules (its hermes-compiler gives hermesc and the Hermes version), cargo and clang++.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { cpus, tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { linked, runner } from '../../tests/bridge.ts';

const root = fileURLToPath(new URL('../..', import.meta.url));
const KERNEL = join(root, 'benchmarks/store/counter.xtr.ts');
const compiler = join(root, 'examples/rn-bench/node_modules/hermes-compiler');
const HERMESC = join(compiler, 'hermesc/osx-bin/hermesc');
if (!existsSync(HERMESC)) throw new Error('hermesc not found: run npm ci in examples/rn-bench');
// The runtime must be the hermesc's version: bytecode only runs in the Hermes that compiled it.
const VERSION = JSON.parse(readFileSync(join(compiler, 'package.json'), 'utf8')).version as string;
const source = process.argv.includes('--source');
const CAP = 0.3; // µs that `extends Store` may add to an action without subscribers

// `base`: the row of the plain class doing the same, whose time `extends Store` adds to. `select`: the subscribers' selector.
type Case = { label: string; cls: 'PlainCounter' | 'StoreCounter' | 'Table'; subs: number; call: string; calls: number; base?: string; select?: string };
const cases: Case[] = [
  { label: 'action, plain class', cls: 'PlainCounter', subs: 0, call: 'c.inc()', calls: 2_000_000 },
  { label: 'action, store, 0 subscribers', cls: 'StoreCounter', subs: 0, call: 'c.inc()', calls: 2_000_000, base: 'action, plain class' },
  { label: 'action, store, 1 subscriber', cls: 'StoreCounter', subs: 1, call: 'c.inc()', calls: 500_000, base: 'action, plain class' },
  { label: 'action, store, 30 subscribers', cls: 'StoreCounter', subs: 30, call: 'c.inc()', calls: 100_000, base: 'action, plain class' },
  { label: 'action on another field, plain class', cls: 'PlainCounter', subs: 0, call: 'c.bump()', calls: 2_000_000 },
  { label: 'action on another field, store, 30 subscribers', cls: 'StoreCounter', subs: 30, call: 'c.bump()', calls: 100_000, base: 'action on another field, plain class' },
  { label: 'getter, plain class', cls: 'PlainCounter', subs: 0, call: 'c.n', calls: 2_000_000 },
  { label: 'getter, store', cls: 'StoreCounter', subs: 0, call: 'c.n', calls: 2_000_000, base: 'getter, plain class' },
  { label: 'selector of 50 records (4 fields), run again: equal result', cls: 'Table', subs: 1, call: 'c.rewrite()', calls: 20_000, select: 's.rows()' },
  { label: 'selector of 50 records (4 fields), run again: one record changed', cls: 'Table', subs: 1, call: 'c.change()', calls: 20_000, select: 's.rows()' },
];

// Each case in a fresh runtime. Subscribers use a selector defined once (`n` by default), and count their notices.
function script(c: Case): string {
  return `${linked([KERNEL])}
const m = N.counter;
const native = m.__xtrN === true && Object.getOwnPropertyDescriptor(m.PlainCounter.prototype, 'inc').value === __xtr.PlainCounter__inc;
const c = new m.${c.cls}();
let notices = 0;
const select = function (s) { return ${c.select ?? 's.n'}; };
for (let k = 0; k < ${c.subs}; k++) store.subscribe(c, select, function () { notices++; });
let sink = 0;
function batch(r) {
  for (let i = 0; i < r; i++) { const x = ${c.call}; sink += x === undefined ? 0 : 1; }
}
batch(${Math.min(c.calls, 100_000)});
const us = [];
for (let l = 0; l < 5; l++) {
  const t = now();
  batch(${c.calls});
  us.push((now() - t) / ${c.calls});
}
us.sort(function (a, b) { return a - b; });
print(JSON.stringify({ us: us[2], native: native, notices: notices / (${Math.min(c.calls, 100_000)} + 5 * ${c.calls}), sink: sink }));
done();
`;
}

const bin = runner(KERNEL, VERSION);
const dir = mkdtempSync(join(tmpdir(), 'xtr-store-bench-'));
const results = cases.map((c, i) => {
  const js = join(dir, `case${i}.js`);
  writeFileSync(js, script(c));
  let file = js;
  if (!source) {
    file = join(dir, `case${i}.hbc`);
    const h = spawnSync(HERMESC, ['-O', '-emit-binary', '-out', file, js], { encoding: 'utf8' });
    if (h.status !== 0) throw new Error(`hermesc: ${h.stderr}`);
  }
  const r = spawnSync(bin, [file], { encoding: 'utf8', maxBuffer: 1 << 24 });
  if (r.status !== 0) throw new Error(`${c.label}: ${r.stdout}${r.stderr}`);
  const out = JSON.parse(r.stdout.trim().split('\n').pop()!) as { us: number; native: boolean; notices: number };
  if (!out.native) throw new Error(`${c.label}: the module did not use the native code`);
  return { ...c, ...out };
});

const us = (label: string) => results.find((r) => r.label === label)!.us;
const plainAction = us('action, plain class');
const f = (x: number) => (x >= 10 ? x.toFixed(1) : x.toFixed(3));
console.log(`Hermes ${VERSION} (macOS hermesvm.framework from React Native's cache), ${source ? 'source text' : '`hermesc -O` bytecode'}, ${cpus()[0].model}`);
console.log('Native code through the JSI bridge; µs per call, median of 5 batches.\n');
console.log('| case | µs per call | added by `extends Store` | notices per action |');
console.log('|---|---|---|---|');
for (const r of results) {
  const added = r.base ? f(r.us - us(r.base)) : '';
  console.log(`| ${r.label} | ${f(r.us)} | ${added} | ${r.subs ? r.notices : ''} |`);
}
const added = us('action, store, 0 subscribers') - plainAction;
console.log(`\nCap: an action without subscribers may add at most ${CAP} µs (measured on bytecode): ${f(added)} µs, ${added <= CAP ? 'within' : 'OVER'} the cap${source ? ' (this run is source text, not bytecode)' : ''}.`);
// Only bytecode is held to the cap: it is what a Release app runs.
if (!source && added > CAP) process.exitCode = 1;
