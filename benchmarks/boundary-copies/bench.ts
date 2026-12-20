// Boundary copies on the host: string parameters (passed through, `length`, `toUpperCase`, `split`) and typed arrays
// returned to JavaScript, through the real bridge in Hermes (tests/bridge.ts, fixture tests/fixtures/boundary.ts).
// Each case runs in its own process: time per call (median of 5 batches) and the growth of the process's peak resident
// memory from just before the first call (getrusage), next to the same function as plain JavaScript in the same Hermes.
//
//   node benchmarks/boundary-copies/bench.ts [hermes version] [--md] [--only=<case name part>]
import { fileURLToPath } from 'node:url';
import { run, runner } from '../../tests/bridge.ts';

const FIXTURE = fileURLToPath(new URL('../../tests/fixtures/boundary.ts', import.meta.url));
const version = process.argv.slice(2).find((a) => !a.startsWith('--')) ?? '260318099.0.9';
const md = process.argv.includes('--md');
// --only=<text>: only the cases whose name contains it.
const only = process.argv.find((a) => a.startsWith('--only='))?.slice(7);

const SIZES = [1_000, 100_000, 2_200_000];
const ELEMENTS = [1_000, 100_000, 1_000_000];

/** The script of one case: `callCode` is the JavaScript expression of one call (f is N or J). */
function script(prep: string, callCode: string, n: number): string {
  const R = Math.max(8, Math.floor(1e8 / n));
  return `
${prep}
const f = IMPL === 'N' ? N : J;
let sink = 0;
const one = () => { const r = ${callCode}; sink += typeof r === 'number' ? r : r === undefined ? 0 : 1; };
gc();
const m0 = peakRss();
one(); one();
const batches = [];
for (let l = 0; l < 5; l++) {
  const t = now();
  for (let i = 0; i < ${R}; i++) one();
  batches.push((now() - t) / ${R});
}
batches.sort((a, b) => a - b);
print('us', batches[2]);
print('peak', (peakRss() - m0) / 1048576);
print('sink', sink);
done();
`;
}

type Case = { group: string; op: string; n: number; prep: string; callCode: string };
const cases: Case[] = [];
for (const n of SIZES) {
  // 'abcdefghi,' repeated: ASCII, and stored as UTF-16 by Hermes (as every string this large); split gives n / 10 pieces.
  const prep = `const s = 'abcdefghi,'.repeat(${n / 10});`;
  cases.push(
    { group: 'string', op: 'passed through (`pass`)', n, prep, callCode: 'f.pass(s)' },
    { group: 'string', op: '`length` (`length`)', n, prep, callCode: 'f.length(s)' },
    { group: 'string', op: '`toUpperCase` (`upper`)', n, prep, callCode: 'f.upper(s)' },
    { group: 'string', op: '`split(",").length` (`chunks`)', n, prep, callCode: "f.chunks(s, ',')" },
    { group: 'string', op: '`split(",")` returned (`parts`)', n, prep, callCode: "f.parts(s, ',')" },
  );
}
for (const n of ELEMENTS) {
  cases.push(
    { group: 'typed', op: '`Float64Array` returned (`fillF64`)', n, prep: '', callCode: `f.fillF64(${n})` },
    { group: 'typed', op: '`{ xs: Float64Array, ks: Int32Array }` returned (`series`)', n, prep: '', callCode: `f.series(${n})` },
  );
}

const bin = runner(FIXTURE, version);
const rows: string[] = [];
for (const c of cases.filter((x) => !only || x.op.includes(only))) {
  const r = (impl: string) => run(bin, FIXTURE, `const IMPL = '${impl}';\n` + script(c.prep, c.callCode, c.n));
  const nat = r('N');
  const js = r('J');
  const us = (x: Record<string, string[]>) => Number(x.us[0]);
  const mb = (x: Record<string, string[]>) => Number(x.peak[0]);
  const row = [c.op, c.n.toLocaleString('en-US'), us(nat).toFixed(us(nat) < 10 ? 3 : 1), mb(nat).toFixed(1), us(js).toFixed(us(js) < 10 ? 3 : 1), mb(js).toFixed(1)];
  rows.push(md ? `| ${row.join(' | ')} |` : row.join('\t'));
  if (!md) console.log(rows[rows.length - 1]);
}
if (md) {
  console.log(`Hermes ${version}\n\n| case | size | native µs/call | native peak MB | JS µs/call | JS peak MB |\n|---|---|---|---|---|---|\n${rows.join('\n')}`);
}
