// The real bridge (packages/xtrjs/cpp/xtr_jsi.cpp) in Hermes on the host, for one fixture: its generated crate, the
// harness tests/c/boundary_jsi.cpp linked with both, and the module as the Release bundle sees it (the wrapper that calls
// global.__xtr) next to the plain JavaScript of the same file. Used by tests/boundary.test.ts and
// benchmarks/boundary-copies/bench.ts.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { compileCrate } from '../packages/xtrjs/src/compiler/project.ts';
import { loadProgram } from '../packages/xtrjs/src/compiler/frontend.ts';
import { analyze, fileHash, hashesWithImports, validate } from '../packages/xtrjs/src/compiler/xtr-file.ts';
import { transformSource } from '../packages/xtrjs/src/transform.ts';
import { hermes } from './hermes.ts';

const root = fileURLToPath(new URL('..', import.meta.url));

const crates = new Map<string, string>();

/** A hash of the fixtures' names and contents: the same path with other contents is another crate and another binary. */
function fixtureKey(fixture: string | string[]): string {
  const hash = createHash('sha256');
  for (const f of ([] as string[]).concat(fixture)) hash.update(`${f}\0${readFileSync(f, 'utf8')}\0`);
  return hash.digest('hex').slice(0, 16);
}

/**
 * The static library of the crate generated from `fixture` (release), built once per process. Several *.xtr.ts files
 * make one crate, each export with the fingerprint of its file including its imports.
 */
export function crate(fixture: string | string[]): string {
  const key = fixtureKey(fixture);
  const existing = crates.get(key);
  if (existing) return existing;
  const out = mkdtempSync(join(tmpdir(), 'xtr-bridge-'));
  const files = ([] as string[]).concat(fixture);
  const exports = validate(files, { jsi: true }).emitted!.exports;
  // One file (also one without the *.xtr.ts suffix): its own fingerprint (fileHash), the one the wrapper of `modules` checks.
  const text = readFileSync(files[0], 'utf8');
  const hashOf = Array.isArray(fixture) ? hashesWithImports(loadProgram(files).program) : new Map([[files[0], fileHash(text, analyze(files[0], text).stores.length > 0)]]);
  const r = compileCrate(files, out, { jsi: true, hashes: Object.fromEntries(exports.map((e) => [e.name, hashOf.get(Array.isArray(fixture) ? e.loc.file : files[0])!])) });
  if (r.diagnostics.length) throw new Error(JSON.stringify(r.diagnostics));
  const b = spawnSync('cargo', ['build', '--release', '--lib', '--quiet'], { cwd: out, encoding: 'utf8' });
  if (b.status !== 0) throw new Error(b.stderr);
  const lib = join(out, 'target/release/libxtr_out.a');
  crates.set(key, lib);
  return lib;
}

/**
 * The harness linked with the bridge and the crate, for Hermes `version` (optionally with a sanitizer). `files`: also the
 * files of persisted stores (cpp/xtr_files.cpp, in the folder $XTR_FILES_DIR when it runs) and their JS object, `files`.
 */
export function runner(fixture: string | string[], version: string, options: { san?: string; defines?: string[]; files?: boolean } = {}): string {
  const h = hermes(version);
  if (!h) throw new Error(`Hermes ${version} is not available`);
  const d = join(h.dir, 'destroot');
  const fw = join(d, 'Library/Frameworks/macosx');
  // One binary per set of fixtures and contents, and per text of the bridge and the harness, in the process's Hermes folder.
  const cpp = join(root, 'packages/xtrjs/cpp');
  const withFiles = options.files ? ['xtr_files.cpp', 'xtr_files_jsi.cpp'].map((f) => join(cpp, f)) : [];
  const sources = [join(root, 'tests/c/boundary_jsi.cpp'), ...['xtr_jsi.cpp', 'xtr_jsi.h', 'xtr_abi.h', 'xtr_async.h', 'xtr_writeback.h', ...(options.files ? ['xtr_files.h', 'xtr_files_jsi.h'] : [])].map((f) => join(cpp, f)), ...withFiles];
  const defines = [...(options.defines ?? []), ...(options.files ? ['XTR_FILES', 'XTR_FILES_TEST_HOOKS'] : [])];
  const bin = join(h.dir, `boundary_jsi_${fixtureKey(fixture)}_${fixtureKey(sources)}${options.san ? `_${options.san}` : ''}${defines.join('_')}`);
  if (existsSync(bin)) return bin;
  const { san } = options;
  const cc = spawnSync(
    'clang++',
    ['-std=c++20', san ? '-O1' : '-O2', ...(san ? ['-g', `-fsanitize=${san}`] : []), ...defines.map((x) => `-D${x}`), join(root, 'tests/c/boundary_jsi.cpp'), join(cpp, 'xtr_jsi.cpp'), ...withFiles, '-I', join(d, 'include'), '-I', cpp, '-F', fw, '-framework', 'hermesvm', `-Wl,-rpath,${fw}`, crate(fixture), '-o', bin],
    { encoding: 'utf8' },
  );
  if (cc.status !== 0) throw new Error(cc.stderr);
  return bin;
}

/** `N`: the module's exports through the bridge (the Release wrapper); `J`: the same file as plain JavaScript. */
export function modules(fixture: string): string {
  const src = readFileSync(fixture, 'utf8');
  const t = transformSource('/app/boundary.xtr.ts', src, { dev: false })!;
  const cjs = (s: string) => ts.transpileModule(s, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const wrap = (js: string) => `(function () { var exports = {}; var module = { exports }; ${js}\n return exports; })()`;
  return `const N = ${wrap(cjs(t))};\nconst J = ${wrap(cjs(src))};\n`;
}

/**
 * The modules of `files` (*.xtr.ts files that import each other) as both builds of an app load them, for a Hermes script:
 * `J`, Debug (`dev: true`: the file's JavaScript, with its stores connected) and `N`, Release (the wrapper over
 * global.__xtr). Each maps a file's base name without `.xtr.ts` to its exports. Both require the same `xtrjs/store`
 * (store/index.cjs, also the global `store`). `release`: other texts for Release (another fingerprint). `ownCores`: each
 * build requires its own copy of the core, `storeJ` and `storeN` (`store` is N's, evaluated last), as two apps would.
 */
export function linked(files: string[], release: Record<string, string> = {}, options: { ownCores?: boolean } = {}): string {
  const cjs = (s: string) => ts.transpileModule(s, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const world = (dev: boolean) =>
    `link({ ${files
      .map((f) => {
        const src = dev ? readFileSync(f, 'utf8') : (release[f] ?? readFileSync(f, 'utf8'));
        return `${JSON.stringify(basename(f, '.xtr.ts'))}: function (module, exports, require) {\n${cjs(transformSource(f, src, { dev })!)}\n}`;
      })
      .join(',\n')} }, ${options.ownCores ? (dev ? 'storeJ' : 'storeN') : 'store'})`;
  const core = `(function () { var module = { exports: {} }; var exports = module.exports; ${readFileSync(join(root, 'packages/xtrjs/store/index.cjs'), 'utf8')}\n return module.exports; })()`;
  return [
    ...(options.ownCores ? [`const storeJ = ${core};`, `const storeN = ${core};`, 'const store = storeN;'] : [`const store = ${core};`]),
    'function link(defs, store) {',
    '  const done = {};',
    '  function load(k) {',
    '    if (done[k]) return done[k].exports;',
    '    const module = { exports: {} };',
    '    done[k] = module;',
    "    defs[k](module, module.exports, function (s) { return s === 'xtrjs/store' ? store : load(s.replace(/^\\.\\//, '').replace(/\\.xtr(\\.ts)?$/, '')); });",
    '    return module.exports;',
    '  }',
    '  const out = {};',
    '  for (const k in defs) out[k] = load(k);',
    '  return out;',
    '}',
    `const J = ${world(true)};`,
    `const N = ${world(false)};`,
    '',
  ].join('\n');
}

/** Runs the script `text` with the harness `bin`; what it printed. */
export function runScript(bin: string, text: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'xtr-bridge-js-'));
  const f = join(dir, 'script.js');
  writeFileSync(f, text);
  const r = spawnSync(bin, [f], { encoding: 'utf8', env: { ...process.env, ASAN_OPTIONS: 'detect_container_overflow=0' }, maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0) throw new Error(r.stdout + r.stderr);
  return r.stdout;
}

/** Runs `script` after the modules; its printed lines, keyed by their first word. */
export function run(bin: string, fixture: string, script: string): Record<string, string[]> {
  const out = runScript(bin, modules(fixture) + script);
  return Object.fromEntries(out.trimEnd().split('\n').map((x) => [x.split(' ')[0], x.split(' ').slice(1)]));
}
