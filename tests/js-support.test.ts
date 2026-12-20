// docs/js-support.md: the *Summary* table counts the rows of each section's tables by status (the first ✅, 🟡
// or ⛔ in the Status column). This test counts them again, so the table does not fall behind when a row changes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const DOC = fileURLToPath(new URL('../docs/js-support.md', import.meta.url));
const STATES = ['✅', '🟡', '⛔'] as const;
/** Summary rows that group several sections of the document. */
const GROUPS: Record<string, string[]> = {
  TypedArrays: ['Element types and constructors', '`%TypedArray%.prototype`', 'ArrayBuffer and DataView'],
  String: ['String', 'RegExp'],
};
/** Sections with tables that are not about APIs. */
const OUTSIDE = new Set(['Legend', 'Summary', 'Scope decisions']);

const cells = (l: string) => l.split(/(?<!\\)\|/).slice(1, -1).map((x) => x.trim());

test('js-support.md: the summary matches the rows of each section', () => {
  const lines = readFileSync(DOC, 'utf8').split('\n');
  let section: string | undefined;
  const count = new Map<string, number[]>();
  const summary = new Map<string, number[]>();
  for (const l of lines) {
    const h = /^##+ (.*)/.exec(l);
    if (h) {
      section = h[1];
      continue;
    }
    if (!section || !l.startsWith('|')) continue;
    const c = cells(l);
    if (section === 'Summary') {
      if (c.length === 5 && /^\d+$/.test(c[1].replace(/\*/g, ''))) summary.set(c[0].replace(/\*/g, ''), c.slice(1).map((x) => Number(x.replace(/\*/g, ''))));
      continue;
    }
    if (OUTSIDE.has(section) || c.length < 3 || c[0] === 'API') continue;
    const e = STATES.map((x) => [x, c[1].indexOf(x)] as const).filter(([, i]) => i >= 0).sort((a, b) => a[1] - b[1])[0];
    if (!e) continue;
    const v = count.get(section) ?? [0, 0, 0];
    v[STATES.indexOf(e[0])]++;
    count.set(section, v);
  }
  const total = [0, 0, 0, 0];
  const differences: string[] = [];
  for (const [row, nums] of summary) {
    if (row === 'Total') continue;
    const v = (GROUPS[row] ?? [row]).map((s) => count.get(s) ?? [0, 0, 0]).reduce((a, b) => a.map((x, i) => x + b[i]));
    const expected = [...v, v[0] + v[1] + v[2]];
    expected.forEach((x, i) => (total[i] += x));
    if (expected.join() !== nums.join()) differences.push(`${row}: says ${nums.join('/')}, the rows give ${expected.join('/')}`);
  }
  if (summary.get('Total')?.join() !== total.join()) differences.push(`Total: says ${summary.get('Total')?.join('/')}, the rows give ${total.join('/')}`);
  // Every section with rows is in the summary (directly or in a group).
  const covered = new Set([...summary.keys()].flatMap((f) => GROUPS[f] ?? [f]));
  for (const s of count.keys()) if (!covered.has(s)) differences.push(`section «${s}» is not in the summary`);
  assert.deepEqual(differences, []);
});
