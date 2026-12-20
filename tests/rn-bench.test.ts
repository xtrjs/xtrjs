// The rn-bench JS-vs-native comparison is fair only if the app code (calc/*.xtr.ts) is the
// same as the JS reference (examples/*.ts) and as the FFI layer probe.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { analyze } from '../packages/xtrjs/src/compiler/index.ts';
import { preludeUses } from '../packages/xtrjs/src/prelude.ts';

const root = fileURLToPath(new URL('..', import.meta.url));
const evens: [string, string][] = [
  ['examples/rn-bench/calc/ema.xtr.ts', 'examples/kernels/ema.ts'],
  ['examples/rn-bench/calc/rsi.xtr.ts', 'examples/kernels/rsi.ts'],
  ['examples/rn-bench/calc/probe.xtr.ts', 'tests/fixtures/ffi_probe.ts'],
  // The JS reference the app bundles (bench.ts): the same as examples/kernels, with the prelude import.
  ['examples/rn-bench/calc/ema.xtr.ts', 'examples/rn-bench/calc/js/ema.ts'],
  ['examples/rn-bench/calc/rsi.xtr.ts', 'examples/rn-bench/calc/js/rsi.ts'],
  // The on-device checks (checks/run.ts) compare each native function with its JS copy.
  ...['collections', 'strings', 'asynchronous', 'optionals', 'writeback', 'texts4', 'leftovers', 'classes', 'dates', 'classes3', 'intl', 'leftovers4', 'state', 'geo5', 'routes5', 'conveniences', 'n6number', 'n6truthiness', 'n6unions', 'u6unions', 'u6boundary', 'u6tuples', 'k6closures', 'p6platform', 'p6cache', 'j6json', 'j6uses', 'j6closures', 'x6extra', 'm7memory', 'b8boundary'].map((n): [string, string] => [`examples/rn-bench/checks/${n}.xtr.ts`, `examples/rn-bench/checks/js/${n}.ts`]),
];

for (const [app, ref] of evens) {
  test(`${app} has the same text as ${ref}`, () => {
    // The JS copy imports its JS neighbors ('./geo5' instead of './geo5.xtr') and, if it belongs to the app (calc/js/, checks/js/) and
    // uses i32()/f64() as a value, imports them from xtrjs/runtime on a last line (outside a *.xtr.ts they do not exist:
    // TSN150): everything else, identical.
    const copy = readFileSync(join(root, ref), 'utf8');
    const noImport = copy.replace(/\nimport \{ (f64|i32|f64, i32) \} from '(\.\.\/)+packages\/xtrjs\/types\/runtime\.ts';\n$/, '\n');
    const uses = preludeUses(join(root, ref), noImport).length > 0;
    if (ref.includes('/js/')) assert.equal(noImport !== copy, uses, `${ref}: ${uses ? 'missing' : 'unnecessary'} prelude import`);
    assert.equal(readFileSync(join(root, app), 'utf8').replaceAll(".xtr';", "';"), noImport);
  });
}

// What the app compiles in Release (Xcode/Gradle run `xtr build`) must keep compiling: a compiler change
// that rejects something in checks/ or calc/ would break the app without any other test noticing.
for (const dir of ['examples/rn-bench/checks', 'examples/rn-bench/calc']) {
  for (const f of readdirSync(join(root, dir)).filter((n) => n.endsWith('.xtr.ts'))) {
    test(`${dir}/${f} compiles without diagnostics`, () => {
      const file = join(root, dir, f);
      assert.deepEqual(analyze(file, readFileSync(file, 'utf8')).diagnostics, []);
    });
  }
}

// The store benchmark's tick → commit (store/screen.tsx): a commit that merges several ticks gives each of them its own
// latency, from its own send time, so that merging ticks does not flatter a slow implementation.
test('store benchmark: every tick a commit includes gets its latency, and only a lone tick has its own commit', async () => {
  const { CommitProbe, median, pct } = await import('../examples/rn-bench/store/model.ts');
  let t = 0;
  const p = new CommitProbe(() => t);
  p.sent(0); // tick 1
  t = 5;
  p.commit(); // tick 1 alone: 5 ms
  p.commit(); // nothing new
  p.sent(10); // tick 2
  p.sent(20); // tick 3
  p.sent(30); // tick 4
  t = 34;
  p.commit(); // ticks 2, 3 and 4 in one commit: 24, 14 and 4 ms
  p.sent(40); // tick 5, never committed
  assert.deepEqual(p.lat, [5, 24, 14, 4]);
  assert.equal(p.own, 1);
  assert.equal(median(p.lat), 14);
  assert.equal(pct(p.lat, 0.95), 24);
  p.reset();
  assert.deepEqual([p.lat, p.own, p.seq, p.committed], [[], 0, 0, 0]);
});
