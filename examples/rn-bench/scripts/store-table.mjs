// The medians of the store benchmark (MODE=storebench, store/README.md) as a Markdown table, from a log of
// scripts/run-sim.sh, run-device.sh or run-emu.sh: the `STORE {json}` line, or its `STORE-PART i/n` pieces joined in
// order when the system log cut the whole line (os_log on iOS, logcat at about 4,000 characters on Android; run-sim.sh
// and run-emu.sh keep each line quoted: 'STORE {…}'). A piece never ends in whitespace (store/model.ts, storeParts),
// so trimming the end of a line is safe. Times in µs (ms for React); the ratio to the hand-written class where the run
// has it, and the budget of section 9 of the store design for the platform of the log (iPhone 16 / moto g8 plus), for
// every table implementation of the case.
//
//   node scripts/store-table.mjs <log>
import { readFileSync } from 'node:fs';

const text = readFileSync(process.argv[2], 'utf8');
let json = text.split('\n').map((l) => /STORE (\{.*\})'?\s*$/.exec(l)?.[1]).find((x) => x !== undefined);
const parts = [...text.matchAll(/STORE-PART (\d+)\/(\d+) (.*)$/gm)];
if (parts.length) {
  const total = Number(parts[0][2]);
  const byIndex = new Map(parts.map((m) => [Number(m[1]), m[3].replace(/\s+$/, '').replace(/'$/, '')]));
  const missing = Array.from({ length: total }, (_, i) => i + 1).filter((i) => !byIndex.has(i));
  if (missing.length === 0) {
    const joined = Array.from({ length: total }, (_, i) => byIndex.get(i + 1)).join('');
    try {
      JSON.parse(joined);
      json = joined;
    } catch {
      // The whole line, if it was not cut.
    }
  } else if (!json) {
    const first = missing[0], last = missing[missing.length - 1];
    const which = missing.length === last - first + 1 ? (first === last ? `piece ${first} is` : `pieces ${first} to ${last} are`) : `pieces ${missing.join(', ')} are`;
    throw new Error(`no whole STORE line in the log, and STORE-PART ${which} missing (of ${total})`);
  }
}
if (!json) throw new Error('no STORE line in the log');
const r = JSON.parse(json);
const ios = r.platform === 'ios';
// Budgets (ms) and the hand-written times they were set against: [iPhone, its hand, moto, its hand].
const BUDGETS = {
  'tick (1,000 prices + top 20)': [0.35, 0.28, 2.9, 2.3],
  'sort by price': [12, 9.8, 70, 56],
  'change one price, no subscribers': [0.0015, 0.00076, 0.008, 0.0043],
  'remove one': [0.05, undefined, 0.5, undefined],
  'read a page of 50 again, unchanged': [0.004, 0.0019, 0.03, 0.0147],
  'React 60 ticks/s: ticks applied per second': [60, undefined, 59, undefined],
  'React 60 ticks/s: tick → commit, ticks that change the screen (median)': [7, 5.6, 16, 12.6],
};
const value = (op, impl) => r.rows.find((x) => x[0] === op && x[1] === impl)?.[2];
const react = (op) => op.startsWith('React');
// React rows that are rates, shares or counts, not times (`without a commit` is a whole number of ticks).
const count = (op) => /per second|per tick|%|without a commit/.test(op);
const fmt = (op, v) => {
  if (v === undefined) return '';
  if (v === null) return 'none';
  if (react(op)) return /without a commit/.test(op) ? String(v) : count(op) ? v.toFixed(1) : `${v.toFixed(2)} ms`;
  const us = v * 1000;
  return `${us >= 100 ? us.toFixed(0) : us >= 10 ? us.toFixed(1) : us.toFixed(2)} µs`;
};
console.log(`${r.platform}, n = ${r.n}, medians of ${r.runs} runs\n`);
console.log('| case | implementation | median | ÷ hand | budget (÷ hand allowed) |');
console.log('|---|---|---|---|---|');
for (const [op, impl, v] of r.rows) {
  const hand = impl !== 'hand' ? value(op, 'hand') : undefined;
  const ratio = hand != null && v != null && !/per second|%|without a commit/.test(op) ? `${(v / hand).toFixed(2)}×` : '';
  const b = BUDGETS[op];
  let budget = '';
  // `table`, and its variants of the same case: `table (rows().slice)`, `table (pick of a view)`…
  if (b && (impl === 'table' || impl.startsWith('table '))) {
    const [lim, ref] = ios ? [b[0], b[1]] : [b[2], b[3]];
    budget = `${/per second/.test(op) ? `≥ ${lim}` : `≤ ${fmt(op, lim)}`}${ref ? ` (${(lim / ref).toFixed(2)}×)` : ''}`;
  }
  console.log(`| ${op} | ${impl} | ${fmt(op, v)} | ${ratio} | ${budget} |`);
}
