// `npm run charts`: the bar charts of the documentation, as SVG files in docs/charts/.
//
// Every number comes from the data block below, copied as written from the measurement note each chart names (the
// tables of the docs repeat the same numbers). Bars are placed from those numbers; the only text printed next to a bar
// is the source's own string, so nothing is rounded again. The SVGs are static (no scripts, no external fonts or CSS),
// carry their own background and switch to dark colors with `prefers-color-scheme`, so they read on GitHub and on the
// site in both themes. `node scripts/charts.ts --check` fails if a committed SVG differs from what the data gives.
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const OUT = join(root, 'docs', 'charts');

// ---- data ----

/** One row of a ratio chart: per series, either [native, Hermes] times or the source's own ratio (`35×`). */
type RatioRow = { label: string; values: ({ native: string; hermes: string } | { ratio: string })[] };
type RatioChart = {
  kind: 'ratio';
  file: string;
  title: string;
  subtitle: string;
  alt: string;
  source: string;
  series: string[];
  valueHeader: string;
  unit?: Record<string, string>;
  groups: { title: string; unit?: string[]; rows: RatioRow[] }[];
};
/** Panels of paired bars on a linear scale: JavaScript (Hermes) and native, per row. */
type PairChart = {
  kind: 'pair';
  file: string;
  title: string;
  subtitle: string;
  alt: string;
  source: string;
  unit: string;
  panels: { title: string; rows: { label: string; js: string; native: string }[] }[];
};
type Chart = RatioChart | PairChart;

const DEVICES = 'docs/measurements/devices-2026-12-13.md';
const PRACA = 'docs/measurements/praca-device-2026-12-13.md';

const CHARTS: Chart[] = [
  {
    kind: 'ratio',
    file: 'phones.svg',
    title: 'Native against Hermes on two phones',
    subtitle: 'The same function, native (including the crossing) and in Hermes. Bars to the right: native is faster.',
    alt:
      'Bar chart, log scale, of how many times faster native code is than Hermes on a physical iPhone 16 and a physical moto g8 plus. ' +
      'The work itself is faster natively: ema and rsi over 1 M values, a number loop, Map.groupBy and a record update with spread, by about 23 to 94 times; JSON.stringify a little; typed JSON.parse is slower natively. ' +
      'Crossing is slower natively: an almost empty call, ema over 16 elements on the moto g8 plus, and number, record and string arrays copied in.',
    source: DEVICES,
    series: ['physical iPhone 16', 'physical moto g8 plus'],
    valueHeader: 'native / Hermes',
    groups: [
      {
        title: 'The work itself',
        rows: [
          { label: '`ema` over 1 M values (ms)', values: [{ native: '1.69', hermes: '42.5' }, { native: '9.44', hermes: '276' }] },
          { label: '`rsi` over 1 M values (ms)', values: [{ native: '4.59', hermes: '156' }, { native: '40.1', hermes: '944' }] },
          { label: 'number loop, `Float64Array` (ns/element)', values: [{ native: '0.6', hermes: '24.6' }, { native: '2.0', hermes: '187' }] },
          { label: '`Map.groupBy`, 16 groups (ns/element)', values: [{ native: '2.9', hermes: '136' }, { native: '42.6', hermes: '1,142' }] },
          { label: 'record update with spread (ns/element)', values: [{ native: '5.6', hermes: '220' }, { native: '17.3', hermes: '1,417' }] },
          { label: '`JSON.stringify`, 66,066 units (µs)', values: [{ native: '136', hermes: '204' }, { native: '767', hermes: '1,264' }] },
          { label: 'typed `JSON.parse`, 66,066 units (µs)', values: [{ native: '182', hermes: '173' }, { native: '1,527', hermes: '1,119' }] },
        ],
      },
      {
        title: 'Crossing the boundary',
        rows: [
          { label: 'a call that does almost nothing (µs)', values: [{ native: '0.121', hermes: '0.017' }, { native: '0.833', hermes: '0.078' }] },
          { label: '`ema` over 16 elements (µs/call)', values: [{ native: '0.74', hermes: '0.83' }, { native: '6.31', hermes: '5.14' }] },
          { label: '`f64[]` in (ns/element)', values: [{ native: '32.9', hermes: '7.7' }, { native: '237', hermes: '43.9' }] },
          { label: 'records `{x, y}[]` in (ns/element)', values: [{ native: '110', hermes: '10.4' }, { native: '923', hermes: '70.5' }] },
          { label: '`string[]` in (ns/element)', values: [{ native: '85', hermes: '9.0' }, { native: '787', hermes: '59.9' }] },
        ],
      },
    ],
  },
  {
    kind: 'ratio',
    file: 'boundary.svg',
    title: 'What crosses decides: one cheap pass against a sort',
    subtitle: 'JavaScript time ÷ native time, 100,000 elements. Bars to the right: the export is faster than JavaScript.',
    alt:
      'Bar chart, log scale, of JavaScript time divided by native time for 100,000 elements on the iOS simulator and the Android emulator. ' +
      'For one cheap pass (a sum), Float64Array, columns, a string and Map win, while number[], records and string[] lose, by up to 14 times on Android. ' +
      'For a sort, every kind of value wins.',
    source: 'docs/boundary.md',
    series: ['iOS simulator', 'Android emulator'],
    valueHeader: 'JS ÷ native',
    groups: [
      {
        title: 'Sum (one cheap pass)',
        rows: [
          { label: '`Float64Array`', values: [{ ratio: '35×' }, { ratio: '33×' }] },
          { label: '`number[]`', values: [{ ratio: '0.26×' }, { ratio: '0.07×' }] },
          { label: 'records', values: [{ ratio: '0.13×' }, { ratio: '0.07×' }] },
          { label: 'columns (two `Float64Array`)', values: [{ ratio: '41×' }, { ratio: '37×' }] },
          { label: '`Map`', values: [{ ratio: '2.5×' }, { ratio: '1.3×' }] },
          { label: '`string`', values: [{ ratio: '28×' }, { ratio: '31×' }] },
          { label: '`string[]`', values: [{ ratio: '0.17×' }, { ratio: '0.09×' }] },
        ],
      },
      {
        title: 'Sort (O(n log n))',
        rows: [
          { label: '`Float64Array`', values: [{ ratio: '3.8×' }, { ratio: '1.5×' }] },
          { label: '`number[]`', values: [{ ratio: '6.6×' }, { ratio: '5.4×' }] },
          { label: 'records', values: [{ ratio: '4.8×' }, { ratio: '3.2×' }] },
          { label: 'columns (two `Float64Array`)', values: [{ ratio: '5.6×' }, { ratio: '3.1×' }] },
          { label: '`Map`', values: [{ ratio: '6.2×' }, { ratio: '4.0×' }] },
          { label: '`string`', values: [{ ratio: '16×' }, { ratio: '16×' }] },
          { label: '`string[]`', values: [{ ratio: '3.3×' }, { ratio: '2.5×' }] },
        ],
      },
    ],
  },
  {
    kind: 'pair',
    file: 'praca.svg',
    title: 'Praça’s core: JavaScript against native',
    subtitle: 'Release builds, the app’s own benchmark screens, median of three launches. Shorter is faster.',
    alt:
      'Bar chart of Praça’s core in milliseconds. Walking ×200: 265 ms in JavaScript against 28.4 ms native on the iOS simulator, 191 against 26.6 on the Android emulator. ' +
      'Trip search, weekday, 120 calls: 2,345 against 266 ms on the iOS simulator, 2,043 against 225 on the Android emulator.',
    source: PRACA,
    unit: 'ms',
    panels: [
      {
        title: 'Walking ×200',
        rows: [
          { label: 'iOS simulator', js: '265', native: '28.4' },
          { label: 'Android emulator', js: '191', native: '26.6' },
        ],
      },
      {
        title: 'Trip search, weekday, 120 calls',
        rows: [
          { label: 'iOS simulator', js: '2,345', native: '266' },
          { label: 'Android emulator', js: '2,043', native: '225' },
        ],
      },
    ],
  },
  {
    kind: 'pair',
    file: 'ema.svg',
    title: '`ema` over 1 million values',
    subtitle: 'The same function in Hermes and natively (including the crossing), on two physical phones. Shorter is faster.',
    alt:
      'Bar chart of ema over 1 million values: 42.5 ms in Hermes against 1.69 ms native on a physical iPhone 16, and 276 ms against 9.44 ms on a physical moto g8 plus.',
    source: DEVICES,
    unit: 'ms',
    panels: [
      {
        title: '',
        rows: [
          { label: 'physical iPhone 16', js: '42.5', native: '1.69' },
          { label: 'physical moto g8 plus', js: '276', native: '9.44' },
        ],
      },
    ],
  },
];

// ---- drawing ----

const W = 880;
const PAD = 28;
const SANS = 'system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Helvetica, Arial, sans-serif';
const MONO = 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';

// Colors (light / dark), the dataviz reference palette: slots 1 and 2 for the two platforms, slot 7 for native
// against a neutral JavaScript. Validated with its validator for both surfaces.
const STYLE = `
.bg{fill:#ffffff;stroke:rgba(11,11,11,0.10)}
.t1{fill:#191919}.t2{fill:#666666}
.grid{stroke:#e7e7e7}.axis{stroke:#c2c2c2}
.s0{fill:#257de0}.s1{fill:#f47230}
.js{fill:#9a9a9a}.nat{fill:#6a4ce2}
text{font-family:${SANS}}
.code{font-family:${MONO};font-size:0.94em}
@media (prefers-color-scheme:dark){
.bg{fill:#191919;stroke:rgba(255,255,255,0.10)}
.t1{fill:#efefef}.t2{fill:#9c9c9c}
.grid{stroke:#303030}.axis{stroke:#474747}
.s0{fill:#338ced}.s1{fill:#e76624}
.js{fill:#6e6e6e}.nat{fill:#9887ef}
}`;

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const num = (s: string) => Number(s.replace(/,/g, '').replace(/×$/, ''));
const r1 = (n: number) => Math.round(n * 10) / 10;

/** Text with `code` spans in monospace. */
function rich(s: string): string {
  return s
    .split('`')
    .map((part, i) => (i % 2 ? `<tspan class="code">${esc(part)}</tspan>` : esc(part)))
    .join('');
}
const plain = (s: string) => s.replace(/`/g, '');

/** An approximate width, to check that labels fit (system fonts differ a little). */
function width(s: string, size: number): number {
  return s.split('`').reduce((w, part, i) => w + part.length * size * (i % 2 ? 0.6 : 0.56), 0);
}

function text(x: number, y: number, s: string, cls: string, size: number, extra = ''): string {
  return `<text x="${r1(x)}" y="${r1(y)}" class="${cls}" font-size="${size}"${extra}>${rich(s)}</text>`;
}

/** A horizontal bar from x0 (square, on the baseline) to x1 (rounded data end, either direction). */
function bar(x0: number, x1: number, y: number, h: number, cls: string): string {
  const w = Math.abs(x1 - x0);
  const r = Math.min(4, w / 2, h / 2);
  const d = x1 >= x0 ? 1 : -1;
  const e = x1 - d * r;
  const p = [
    `M${r1(x0)},${r1(y)}`,
    `H${r1(e)}`,
    `A${r},${r} 0 0 ${d > 0 ? 1 : 0} ${r1(x1)},${r1(y + r)}`,
    `V${r1(y + h - r)}`,
    `A${r},${r} 0 0 ${d > 0 ? 1 : 0} ${r1(e)},${r1(y + h)}`,
    `H${r1(x0)}`,
    'Z',
  ];
  return `<path d="${p.join('')}" class="${cls}"/>`;
}

function frame(c: Chart, height: number, body: string[]): string {
  const id = c.file.replace(/\.svg$/, '');
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${height}" viewBox="0 0 ${W} ${height}" role="img" aria-labelledby="${id}-title ${id}-desc">`,
    `<title id="${id}-title">${esc(plain(c.title))}</title>`,
    `<desc id="${id}-desc">${esc(c.alt)} Source: ${esc(c.source)}.</desc>`,
    `<style>${STYLE}</style>`,
    `<rect class="bg" x="0.5" y="0.5" width="${W - 1}" height="${height - 1}" rx="10"/>`,
    text(PAD, PAD + 16, c.title, 't1', 17, ' font-weight="600"'),
    text(PAD, PAD + 38, c.subtitle, 't2', 13),
    ...body,
    text(PAD, height - PAD + 6, `Source: ${c.source}`, 't2', 11),
    '</svg>',
    '',
  ].join('\n');
}

function legend(items: [string, string][], y: number): string[] {
  const out: string[] = [];
  let x = PAD;
  for (const [cls, label] of items) {
    out.push(`<rect x="${x}" y="${y - 9}" width="10" height="10" rx="2" class="${cls}"/>`);
    out.push(text(x + 16, y, label, 't1', 13));
    x += 16 + width(label, 13) + 24;
  }
  return out;
}

const fits: string[] = [];
function fit(chart: string, s: string, size: number, room: number) {
  if (width(s, size) > room) fits.push(`${chart}: "${plain(s)}" is about ${Math.round(width(s, size))}px for ${room}px`);
}

function ratioChart(c: RatioChart): string {
  const labelW = 300;
  const valueW = 140;
  const x0 = PAD + labelW;
  const x1 = W - PAD - valueW;
  const lo = Math.log10(1 / 20);
  const hi = Math.log10(150);
  const x = (ratio: number) => x0 + ((Math.log10(ratio) - lo) / (hi - lo)) * (x1 - x0);
  const BAR = 11;
  const GAP = 3;
  const ROW = 2 * BAR + GAP + 14;
  const body: string[] = [];
  let y = PAD + 66;
  body.push(...legend(c.series.map((s, i) => [`s${i}`, s]), y));
  y += 24;
  const top = y;
  // Direction hints above the plot.
  body.push(text(x(1) - 8, y + 4, '← native slower', 't2', 12, ' text-anchor="end"'));
  body.push(text(x(1) + 8, y + 4, 'native faster →', 't2', 12));
  body.push(text(W - PAD - valueW + 34, y + 4, c.valueHeader, 't2', 12));
  y += 18;
  const marks: string[] = [];
  for (const g of c.groups) {
    y += 14;
    body.push(text(PAD, y + 4, g.title, 't1', 13, ' font-weight="600"'));
    y += 12;
    for (const row of g.rows) {
      fit(c.file, row.label, 13, labelW - 12);
      body.push(text(PAD, y + BAR + GAP / 2 + 4.5, row.label, 't1', 13));
      row.values.forEach((v, i) => {
        const ratio = 'ratio' in v ? num(v.ratio) : num(v.hermes) / num(v.native);
        const by = y + i * (BAR + GAP);
        marks.push(bar(x(1), x(ratio), by, BAR, `s${i}`));
        const label = 'ratio' in v ? v.ratio : `${v.native} / ${v.hermes}`;
        fit(c.file, label, 12, valueW - 34);
        body.push(`<rect x="${W - PAD - valueW + 20}" y="${r1(by + 2)}" width="7" height="7" rx="1.5" class="s${i}"/>`);
        body.push(text(W - PAD - valueW + 34, by + BAR - 1.5, label, 't2', 12));
      });
      y += ROW;
    }
  }
  const bottom = y;
  // Grid and the baseline at "even", under the bars.
  const ticks: [number, string][] = [
    [1 / 10, '10× slower'],
    [1, 'even'],
    [10, '10× faster'],
    [100, '100× faster'],
  ];
  const grid: string[] = [];
  for (const [t] of ticks) if (t !== 1) grid.push(`<line x1="${r1(x(t))}" y1="${top + 12}" x2="${r1(x(t))}" y2="${bottom}" class="grid" stroke-width="1"/>`);
  grid.push(`<line x1="${r1(x(1))}" y1="${top + 12}" x2="${r1(x(1))}" y2="${bottom}" class="axis" stroke-width="1"/>`);
  for (const [t, label] of ticks) body.push(text(x(t), bottom + 16, label, 't2', 12, ' text-anchor="middle"'));
  const height = bottom + 16 + 22 + PAD;
  return frame(c, height, [...grid, ...marks, ...body]);
}

/** Round axis steps: 1, 2 or 5 times a power of ten, about four ticks. */
function niceStep(max: number): number {
  const raw = max / 4;
  const p = 10 ** Math.floor(Math.log10(raw));
  return [1, 2, 5, 10].map((m) => m * p).find((s) => s >= raw)!;
}
const fmt = (n: number) => n.toLocaleString('en-US');

function pairChart(c: PairChart): string {
  const labelW = Math.max(...c.panels.flatMap((p) => p.rows.map((r) => width(r.label, 13)))) + 20;
  const x0 = PAD + labelW;
  const x1 = W - PAD - 90;
  const BAR = 14;
  const GAP = 2;
  const body: string[] = [];
  const marks: string[] = [];
  const grid: string[] = [];
  let y = PAD + 66;
  body.push(...legend([['js', 'JavaScript (Hermes)'], ['nat', 'native (XTR)']], y));
  y += 16;
  for (const p of c.panels) {
    if (p.title) {
      y += 24;
      body.push(text(PAD, y, p.title, 't1', 13, ' font-weight="600"'));
      y += 12;
    } else y += 20;
    const max = Math.max(...p.rows.map((r) => num(r.js)));
    const step = niceStep(max);
    const end = Math.ceil(max / step) * step;
    const x = (v: number) => x0 + (v / end) * (x1 - x0);
    const top = y;
    for (const row of p.rows) {
      if (row.label) body.push(text(PAD, y + BAR + GAP / 2 + 4.5, row.label, 't1', 13));
      for (const [i, [cls, v]] of ([['js', row.js], ['nat', row.native]] as const).entries()) {
        const by = y + i * (BAR + GAP);
        marks.push(bar(x0, Math.max(x(num(v)), x0 + 2), by, BAR, cls));
        body.push(text(Math.max(x(num(v)), x0 + 2) + 6, by + BAR - 3, `${v} ${c.unit}`, 't2', 12));
      }
      y += 2 * BAR + GAP + 12;
    }
    const bottom = y - 8;
    for (let t = 0; t <= end + 1e-9; t += step) {
      grid.push(`<line x1="${r1(x(t))}" y1="${top - 4}" x2="${r1(x(t))}" y2="${bottom}" class="${t === 0 ? 'axis' : 'grid'}" stroke-width="1"/>`);
      body.push(text(x(t), bottom + 15, `${fmt(t)}${t === end ? ` ${c.unit}` : ''}`, 't2', 12, ' text-anchor="middle"'));
    }
    y = bottom + 16;
  }
  const height = y + 22 + PAD;
  return frame(c, height, [...grid, ...marks, ...body]);
}

const check = process.argv.includes('--check');
const stale: string[] = [];
mkdirSync(OUT, { recursive: true });
for (const c of CHARTS) {
  const svg = c.kind === 'ratio' ? ratioChart(c) : pairChart(c);
  const file = join(OUT, c.file);
  if (check) {
    if (!existsSync(file) || readFileSync(file, 'utf8') !== svg) stale.push(`docs/charts/${c.file}`);
  } else writeFileSync(file, svg);
}
if (fits.length) {
  console.error(`charts: labels that may not fit:\n  ${fits.join('\n  ')}`);
  process.exit(1);
}
if (stale.length) {
  console.error(`charts: out of date (run npm run charts): ${stale.join(', ')}`);
  process.exit(1);
}
console.log(check ? `charts: ${CHARTS.length} up to date` : `charts: wrote ${CHARTS.length} files to docs/charts/`);
