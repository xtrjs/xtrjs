// The boundary matrix on the host (docs/boundary.md): `node benchmarks/boundary/bench.ts [--out <log>]`.
// Compiles examples/rn-bench/checks/b8boundary.xtr.ts with the JSI registry (release), links it with the real bridge
// (packages/xtrjs/cpp/xtr_jsi.cpp) and the macOS Hermes of React Native's cache (the engine the app runs, see
// tests/hermes.ts), and runs examples/rn-bench/boundary.ts there: each export natively (global.__xtr) and as JS (the
// same text, interpreted by the same Hermes). Prints the ROW lines and the tables (benchmarks/boundary/table.ts).
// XTR_BENCH_SIZES=10,1000 limits the sizes of the matrix; XTR_BENCH_PATTERNS=0 skips the patterns.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { compileCrate } from '../../packages/xtrjs/src/compiler/project.ts';
import { sourceHash, validate } from '../../packages/xtrjs/src/compiler/xtr-file.ts';
import { transformSource } from '../../packages/xtrjs/src/transform.ts';
import { hermes, scriptOf } from '../../tests/hermes.ts';
import { rows, tables } from './table.ts';

const V = '260318099.0.9';
const root = fileURLToPath(new URL('../..', import.meta.url));
const kernel = join(root, 'examples/rn-bench/checks/b8boundary.xtr.ts');
const driver = join(root, 'examples/rn-bench/boundary.ts');

const out = mkdtempSync(join(tmpdir(), 'xtr-boundary-'));
// With the source hashes, as `xtr build` does: the Release wrapper of Metro checks them before using the native side.
const h0 = sourceHash(readFileSync(kernel, 'utf8'));
const exportedFns = validate([kernel], { jsi: true }).emitted!.exports;
const r = compileCrate([kernel], out, { jsi: true, hashes: Object.fromEntries(exportedFns.map((e) => [e.name, h0])) });
if (r.diagnostics.length) throw new Error(JSON.stringify(r.diagnostics));
const b = spawnSync('cargo', ['build', '--release', '--lib', '--quiet'], { cwd: out, encoding: 'utf8' });
if (b.status !== 0) throw new Error(b.stderr);
const h = hermes(V);
if (!h) throw new Error(`Hermes ${V} is not in React Native's cache (see tests/hermes.ts)`);
const d = join(h.dir, 'destroot');
const fw = join(d, 'Library/Frameworks/macosx');
const bin = join(out, 'boundary_runner');
const cpp = join(root, 'packages/xtrjs/cpp');
const cc = spawnSync('clang++', ['-std=c++20', '-O2', join(root, 'benchmarks/boundary/runner.cpp'), join(cpp, 'xtr_jsi.cpp'), '-I', join(d, 'include'), '-I', cpp, '-F', fw, '-framework', 'hermesvm', `-Wl,-rpath,${fw}`, join(out, 'target/release/libxtr_out.a'), '-o', bin], { encoding: 'utf8' });
if (cc.status !== 0) throw new Error(cc.stderr);

// The native module is what the app imports in Release: Metro's wrapper of the file (functions are the ones of
// global.__xtr, exported classes a JS class over the native methods). The JS module: the same file as plain JS (every
// export; a top-level class is not a property of the global object in a script).
const wrapped = transformSource('/app/b8boundary.xtr.ts', readFileSync(kernel, 'utf8'), { dev: false })!;
const native = ts.transpileModule(wrapped, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
const names = [...readFileSync(kernel, 'utf8').matchAll(/^export (?:async )?(?:function|class) (\w+)/gm)].map((m) => m[1]);
const sizes = process.env.XTR_BENCH_SIZES ? `[${process.env.XTR_BENCH_SIZES}]` : 'undefined';
const patterns = process.env.XTR_BENCH_PATTERNS !== '0';
const script = `var N = (function () { var exports = {}; var module = { exports }; ${native}\n return exports; })();
var J = (function () { ${scriptOf(kernel)}\n return { ${names.join(', ')} }; })();
${scriptOf(driver)}
globalThis.__wait = 1;
(async function () {
  frMatrix(N, J, function () { return performance.now(); }, print, ${sizes});
  ${patterns ? 'await frPatterns(N, J, function () { return performance.now(); }, print);' : ''}
  print('not the native function: ' + Object.keys(N).filter(function (k) { return typeof N[k] === 'function' && __xtr[k] !== N[k]; }).join(', '));
  print('END');
  globalThis.__done = 1;
})().catch(function (e) { print('ERROR ' + (e && e.stack || e)); globalThis.__done = 1; });
`;
const f = join(out, 'script.js');
writeFileSync(f, script);
const x = spawnSync(bin, [f], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
if (x.status !== 0 || /\nERROR /.test(`\n${x.stdout}`)) throw new Error(x.stdout + x.stderr);
const i = process.argv.indexOf('--out');
if (i > 0) writeFileSync(process.argv[i + 1], x.stdout);
console.log(tables(rows(x.stdout)));
