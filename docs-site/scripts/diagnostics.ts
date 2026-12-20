// Prints, as JSON, the diagnostics the compiler gives for each file named on the command line (the same analysis as the
// Babel plugin: `analyze`). Used by the site build to show the real messages of the "what to write instead" gallery.
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { analyze } from '../../packages/xtrjs/src/compiler/xtr-file.ts';

const out: Record<string, string[]> = {};
for (const f of process.argv.slice(2)) {
  out[f] = analyze(f, readFileSync(f, 'utf8')).diagnostics.map((d) => `${basename(d.file)}:${d.line}:${d.col} ${d.code} ${d.message}`);
}
process.stdout.write(JSON.stringify(out));
