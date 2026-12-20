// The logs of scripts/run-persist.sh (or a file from `node benchmarks/store/persist.ts --json`) as one Markdown table:
// the save launch's medians as they are, and the median of the cold launches of each kind. Reads the `PERSIST {json}`
// line of each log, or its `PERSIST-PART i/n` pieces joined in order when the system log cut the whole line (os_log on
// iOS, logcat at about 4,000 characters on Android). A piece never ends in whitespace (store/persist.ts, persistParts).
// The budgets of section 9 of the store design are printed next to the rows they apply to: the four-field store's, the
// rows they were set for.
//
//   node scripts/persist-table.mjs <log>…
import { readFileSync } from 'node:fs';

function line(text) {
  let json = text.split('\n').map((l) => /PERSIST (\{.*\})'?\s*$/.exec(l)?.[1]).find((x) => x !== undefined);
  try {
    if (json) JSON.parse(json);
  } catch {
    json = undefined;
  }
  const parts = [...text.matchAll(/PERSIST-PART (\d+)\/(\d+) (.*)$/gm)];
  if (!json && parts.length) {
    const total = Number(parts[0][2]);
    const by = new Map(parts.map((m) => [Number(m[1]), m[3].replace(/\s+$/, '').replace(/'$/, '')]));
    const missing = Array.from({ length: total }, (_, i) => i + 1).filter((i) => !by.has(i));
    if (missing.length) throw new Error(`PERSIST-PART ${missing.join(', ')} missing (of ${total})`);
    json = Array.from({ length: total }, (_, i) => by.get(i + 1)).join('');
  }
  if (!json) throw new Error('no PERSIST line');
  return JSON.parse(json);
}

const runs = process.argv.slice(2).map((f) => {
  const t = readFileSync(f, 'utf8');
  return t.trimStart().startsWith('{') ? JSON.parse(t) : line(t);
});
if (runs.length === 0) throw new Error('usage: node scripts/persist-table.mjs <log>…');
const med = (xs) => xs.slice().sort((a, b) => a - b)[Math.floor(xs.length / 2)];
const order = [];
const acc = new Map();
for (const r of runs) {
  for (const [c, impl, v] of r.rows) {
    const k = JSON.stringify([c, impl]);
    if (!acc.has(k)) {
      acc.set(k, []);
      order.push(k);
    }
    acc.get(k).push(v);
  }
}
const platform = runs[0].platform;
// Section 9: the JS thread of a save and the cold load, [iPhone 16, moto g8 plus], in ms.
const BUDGETS = { 'save: JS thread busy': [5, 30], 'cold load': [10, 70] };
const budget = (c, impl) => {
  const b = BUDGETS[c];
  if (!b || !impl.startsWith('XTR persist, 4 fields')) return '';
  return platform === 'ios' ? `≤ ${b[0]} (iPhone 16)` : platform === 'android' ? `≤ ${b[1]} (moto g8 plus)` : `≤ ${b[0]} / ${b[1]}`;
};
console.log(`${platform}: ${runs.map((r) => r.phase).join(', ')}\n`);
console.log('Times in ms, memory in MB, sizes in KB.\n');
console.log('| case | implementation | median | launches | budget |\n|---|---|---|---|---|');
for (const k of order) {
  const [c, impl] = JSON.parse(k);
  const xs = acc.get(k);
  console.log(`| ${c} | ${impl} | ${Number(med(xs).toPrecision(4))} | ${xs.length} | ${budget(c, impl)} |`);
}
