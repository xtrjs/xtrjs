// A reporter for `node --test` that makes the run fail if a test was skipped. CI has every tool, so a skipped test
// there means a missing tool or a test on the wrong system (scripts/test-files.mjs), not something to ignore.
export default async function* noSkips(source) {
  for await (const { type, data } of source) {
    if ((type !== 'test:pass' && type !== 'test:fail') || data.skip === undefined || data.skip === false) continue;
    process.exitCode = 1;
    const why = typeof data.skip === 'string' && data.skip ? `: ${data.skip}` : '';
    yield `::error::skipped in CI: ${data.name}${why}. If it needs a Mac, see scripts/test-files.mjs\n`;
  }
}
