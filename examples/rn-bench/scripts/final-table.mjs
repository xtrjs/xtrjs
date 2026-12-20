// The final table of section 9 of the store design for one phone (scripts/run-final.sh): the store benchmark's log
// (MODE=storebench, its `STORE {json}` line with each run's values) and the folder of a run-persist.sh run (its
// `PERSIST {json}` logs, one per launch). One row per budget: the XTR value (median), the reference's, the budget,
// whether the median meets it, and how many runs or launches went over it. Retries (retries.txt of either folder) are
// listed under the table.
//
//   node scripts/final-table.mjs <storebench log> <build-persist folder> [<folder with retries.txt>] [device|android|sim]
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const [storeLog, persistDir, finalDir, target] = process.argv.slice(2);
if (!storeLog || !persistDir) throw new Error('usage: node scripts/final-table.mjs <storebench log> <build-persist folder> [<folder>]');

// A `<TAG> {json}` line of a log, or its `<TAG>-PART i/n` pieces joined in order when the system log cut it (os_log on
// iOS, logcat at about 4,000 characters). A piece never ends in whitespace (store/model.ts, storeParts).
function jsonLine(text, tag) {
  let json = text.split('\n').map((l) => new RegExp(`${tag} (\\{.*\\})'?\\s*$`).exec(l)?.[1]).find((x) => x !== undefined);
  try {
    if (json) JSON.parse(json);
  } catch {
    json = undefined;
  }
  const parts = [...text.matchAll(new RegExp(`${tag}-PART (\\d+)/(\\d+) (.*)$`, 'gm'))];
  if (!json && parts.length) {
    const total = Number(parts[0][2]);
    const by = new Map(parts.map((m) => [Number(m[1]), m[3].replace(/\s+$/, '').replace(/'$/, '')]));
    const missing = Array.from({ length: total }, (_, i) => i + 1).filter((i) => !by.has(i));
    if (missing.length) throw new Error(`${tag}-PART ${missing.join(', ')} missing (of ${total})`);
    json = Array.from({ length: total }, (_, i) => by.get(i + 1)).join('');
  }
  if (!json) throw new Error(`no ${tag} line`);
  return JSON.parse(json);
}

const store = jsonLine(readFileSync(storeLog, 'utf8'), 'STORE');
const ios = store.platform === 'ios';
const phone = target === 'sim' ? 'iOS simulator (a check of the scripts, not a result)' : ios ? 'iPhone 16' : 'moto g8 plus';
const launches = readdirSync(persistDir)
  .filter((f) => f.endsWith('.log'))
  .sort()
  .map((f) => jsonLine(readFileSync(join(persistDir, f), 'utf8'), 'PERSIST'));
if (launches.some((l) => l.platform !== store.platform)) throw new Error('the logs come from different platforms');

const med = (xs) => {
  const s = xs.filter((x) => x != null && !Number.isNaN(x)).sort((a, b) => a - b);
  return s.length ? s[Math.floor(s.length / 2)] : undefined;
};
const storeRow = (op, impl) => {
  const i = store.rows.findIndex((x) => x[0] === op && x[1] === impl);
  return i < 0 ? undefined : { median: store.rows[i][2], each: store.each?.[i] ?? [store.rows[i][2]] };
};
// The values of one case over the launches of a phase (the implementation label starts with `implStart`).
const persistValues = (phase, c, implStart) =>
  launches.filter((l) => l.phase === phase).flatMap((l) => l.rows.filter((x) => x[0] === c && x[1].startsWith(implStart)).map((x) => x[2]));

const out = [];
// `atMost`: true when lower is better. `limit` null: no budget, shown for the record.
const add = (c, xtr, ref, limit, atMost, unit, how) => {
  const ok = (v) => (atMost ? v <= limit : v >= limit);
  const m = xtr?.median;
  const met = limit == null || m === undefined ? '' : ok(m) ? 'yes' : 'no';
  const over = limit == null || !xtr ? '' : `${xtr.each.filter((v) => v != null && !ok(v)).length} of ${xtr.each.length} ${how}`;
  const f = (v) => (v === undefined || v === null ? '' : unit === 'µs' ? `${Number((v * 1000).toPrecision(3))} µs` : `${Number(v.toPrecision(3))} ${unit}`);
  const budget = limit == null ? 'none' : `${atMost ? '≤' : '≥'} ${f(limit)}`;
  out.push(`| ${c} | ${f(m)} | ${f(ref)} | ${budget} | ${met} | ${over} |`);
};

// Section 9: [iPhone 16, moto g8 plus].
const B = (i, a) => (ios ? i : a);
const core = [
  ['tick (1,000 prices + top 20)', 'table', B(0.35, 2.9), 'ms'],
  ['sort by price', 'table', B(12, 70), 'ms'],
  ['change one price, no subscribers', 'table', B(0.0015, 0.008), 'µs'],
  ['remove one', 'table', B(0.05, 0.5), 'µs'],
  ['read a page of 50 again, unchanged', 'table (rows().slice)', B(0.004, 0.03), 'µs'],
  ['read a page of 50 again, unchanged', 'table (pick of a view)', B(0.004, 0.03), 'µs'],
];
for (const [op, impl, limit, unit] of core) {
  const x = storeRow(op, impl);
  if (!x) throw new Error(`no row "${op}" / "${impl}" in the store log`);
  add(`${op}${impl === 'table' ? '' : `, ${impl.slice(7, -1)}`}`, x, storeRow(op, 'hand')?.median, limit, true, unit, 'runs');
}
const R = 'React 60 ticks/s';
add(`${R}: ticks applied per second`, storeRow(`${R}: ticks applied per second`, 'table'), storeRow(`${R}: ticks applied per second`, 'hand')?.median, B(60, 59), false, '/s', 'runs');
const lag = `${R}: tick → commit, ticks that change the screen (median)`;
add(`${R}: tick → commit (median)`, storeRow(lag, 'table'), storeRow(lag, 'hand')?.median, B(7, 16), true, 'ms', 'runs');
const cells = (store.rows.find((x) => x[0].startsWith(`${R}, `) && x[0].endsWith(': ticks applied per second')) ?? [])[0];
if (cells) add(cells, storeRow(cells, 'table'), storeRow(cells, 'hand')?.median, null, false, '/s', 'runs');

// Saving: 4 fields, the rows of the budgets. The save is a median of 7 runs in one launch.
const xtr4 = 'XTR persist, 4 fields', ref4 = 'JSON + ';
const saveX = persistValues('save', 'save: JS thread busy', xtr4);
const saveR = launches.filter((l) => l.phase === 'save').flatMap((l) => l.rows.filter((x) => x[0] === 'save: JS thread busy' && x[1].startsWith(ref4) && x[1].includes('4 fields')).map((x) => x[2]));
add('save: JS thread busy, 4 fields', saveX.length ? { median: med(saveX), each: saveX } : undefined, med(saveR), B(5, 30), true, 'ms', 'launch (median of 7)');
const refOf = (phase, c) => launches.filter((l) => l.phase === phase).flatMap((l) => l.rows.filter((x) => x[0] === c && x[1].startsWith(ref4)).map((x) => x[2]));
const cold = persistValues('xtr4', 'cold load', xtr4);
add('cold load, 4 fields', { median: med(cold), each: cold }, med(refOf('zustand4', 'cold load')), B(10, 70), true, 'ms', 'launches');
const mem = 'memory: 3 s after loading, before the check (MB)';
const memX = persistValues('xtr4', mem, xtr4), memR = refOf('zustand4', mem);
add('memory 3 s after loading, 4 fields', { median: med(memX), each: memX }, med(memR), ios ? med(memR) : null, true, 'MB', 'launches');
const peak = 'memory: peak up to right after loading (MB)';
const peakX = persistValues('xtr4', peak, xtr4);
add('memory: peak up to right after loading, 4 fields', { median: med(peakX), each: peakX }, med(refOf('zustand4', peak)), null, true, 'MB', 'launches');
const before = persistValues('xtr4', 'memory: peak before loading (MB)', xtr4);
add('memory: peak before loading, 4 fields', { median: med(before), each: before }, med(refOf('zustand4', 'memory: peak before loading (MB)')), null, true, 'MB', 'launches');

console.log(`${phone}: the store benchmark (medians of ${store.runs} runs) and the persistence benchmark (${launches.length} launches)\n`);
console.log('| case | XTR | reference | budget | met | over |\n|---|---|---|---|---|---|');
for (const l of out) console.log(l);
console.log('\nThe reference is the hand-written class for the store cases and JSON + MMKV with Zustand for saving. The memory budget');
console.log("(iPhone only) is Zustand's memory at the same moment, in the same run.");
const retries = [storeLog && join(storeLog, '..'), persistDir, finalDir].filter(Boolean).map((d) => join(d, 'retries.txt')).filter((f, i, a) => a.indexOf(f) === i && existsSync(f));
const lines = retries.flatMap((f) => readFileSync(f, 'utf8').trim().split('\n'));
console.log(lines.length ? `\nRetries:\n${lines.map((l) => `- ${l}`).join('\n')}` : '\nRetries: none.');
