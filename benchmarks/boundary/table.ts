// Tables of the boundary matrix (docs/boundary.md) from the `ROW {json}` lines that examples/rn-bench/boundary.ts
// writes, on the host (benchmarks/boundary/bench.ts) or in the app (MODE=boundary, scripts/run-sim.sh / run-emu.sh):
//   node benchmarks/boundary/table.ts <log> [<log>…]
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export type Row = Record<string, string | number | boolean>;

export function rows(text: string): Row[] {
  const out: Row[] = [];
  for (const l of text.split('\n')) {
    const i = l.indexOf('ROW {');
    if (i < 0) continue;
    try {
      out.push(JSON.parse(l.slice(i + 4).replace(/'$/, '')));
    } catch {
      // A line cut by the log: skipped.
    }
  }
  return out;
}

const fmt = (x: number) => (x >= 100 ? x.toFixed(0) : x >= 10 ? x.toFixed(1) : x.toFixed(2));

export function tables(rows: Row[]): string {
  const m = rows.filter((r) => r.kind === 'matrix');
  const sizes = [...new Set(m.map((r) => Number(r.n)))].sort((a, b) => a - b);
  const works = [...new Set(m.map((r) => String(r.work)))];
  const shapes = [...new Set(m.map((r) => String(r.shape)))];
  const lines: string[] = [];
  lines.push('JS time / native time per call (> 1: native wins), and native ns per element at the largest size measured');
  lines.push('');
  lines.push(`| work | shape | ${sizes.map((n) => `n=${n}`).join(' | ')} | native ns/el | JS ns/el | same |`);
  lines.push(`|---|---|${sizes.map(() => '---').join('|')}|---|---|---|`);
  for (const w of works) {
    for (const s of shapes) {
      const matching = m.filter((r) => r.work === w && r.shape === s);
      if (matching.length === 0) continue;
      const cells = sizes.map((n) => {
        const r = matching.find((x) => Number(x.n) === n);
        return r ? `${fmt(Number(r.ratio))}×` : '—';
      });
      const big = matching.reduce((a, b) => (Number(b.n) > Number(a.n) ? b : a));
      const n = Number(big.n);
      lines.push(`| ${w} | ${s} | ${cells.join(' | ')} | ${fmt((Number(big.native_us) * 1000) / n)} | ${fmt((Number(big.js_us) * 1000) / n)} | ${matching.every((r) => r.same) ? 'yes' : 'NO'} |`);
    }
  }
  const p = rows.filter((r) => r.kind === 'pattern');
  if (p.length) {
    lines.push('');
    lines.push('| pattern | variant | ms |');
    lines.push('|---|---|---|');
    for (const r of p) lines.push(`| ${r.pattern} | ${r.variant} | ${'same' in r ? String(r.same) : fmt(Number(r.ms))} |`);
  }
  return lines.join('\n');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  for (const f of process.argv.slice(2)) {
    console.log(`\n${f}\n`);
    console.log(tables(rows(readFileSync(f, 'utf8'))));
  }
}
