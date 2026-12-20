// Real Hermes on the host: the macOS hermesvm.framework that React Native downloads into its cache
// (~/Library/Caches/ReactNative/hermes-ios-<version>-release.tar.gz) is the same engine that runs in the app (same version,
// same Date, Math… code). With it, tests/c/hermes_run.cpp evaluates a script and writes what it prints with print(…).
// Without the cache (another machine, Linux) the tests that use it compare against the stored Hermes values.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const root = fileURLToPath(new URL('..', import.meta.url));

/** The Hermes version of the example's React Native version, if installed. */
export function exampleVersion(): string | undefined {
  const props = join(root, 'examples/rn-bench/node_modules/react-native/sdks/hermes-engine/version.properties');
  return existsSync(props) ? /HERMES_VERSION_NAME=(\S+)/.exec(readFileSync(props, 'utf8'))?.[1] : undefined;
}

/** The Hermes tarball for `version` (by default, the example's, or the most recent in the cache), or undefined. */
export function tarballHermes(version = exampleVersion()): string | undefined {
  if (process.env.XTR_HERMES_TARBALL && !version) return existsSync(process.env.XTR_HERMES_TARBALL) ? process.env.XTR_HERMES_TARBALL : undefined;
  if (process.platform !== 'darwin') return undefined;
  const cache = join(homedir(), 'Library/Caches/ReactNative');
  if (!existsSync(cache)) return undefined;
  const all = readdirSync(cache).filter((f) => /^hermes-ios-.*-release\.tar\.gz$/.test(f));
  const picked = version ? all.find((f) => f === `hermes-ios-${version}-release.tar.gz`) : all.sort((a, b) => statSync(join(cache, b)).mtimeMs - statSync(join(cache, a)).mtimeMs)[0];
  return picked ? join(cache, picked) : undefined;
}

const runners = new Map<string, { bin: string; dir: string } | null>();

/**
 * Hermes extracted and tests/c/hermes_run.cpp compiled, shared by every process that uses this TMPDIR (one per
 * `npm test`): each test file is a process of its own. Built aside and renamed into place, so no process sees half of it.
 */
function shared(tar: string): string | undefined {
  const source = join(root, 'tests/c/hermes_run.cpp');
  const key = createHash('sha1').update(`${tar} ${statSync(tar).size} ${statSync(tar).mtimeMs}\n`).update(readFileSync(source)).digest('hex').slice(0, 12);
  const dir = join(tmpdir(), `xtr-hermes-shared-${key}`);
  if (existsSync(join(dir, 'hermes_run'))) return dir;
  const staging = mkdtempSync(join(tmpdir(), 'xtr-hermes-build-'));
  const x = spawnSync('tar', ['xzf', tar, '-C', staging, './destroot/Library/Frameworks/macosx', './destroot/include'], { encoding: 'utf8' });
  if (x.status !== 0) return undefined;
  const d = join(staging, 'destroot');
  const fw = join(d, 'Library/Frameworks/macosx');
  // The rpath is the folder's final place, not the one it is built in.
  const rpath = join(dir, 'destroot/Library/Frameworks/macosx');
  const cc = spawnSync('clang++', ['-std=c++20', '-O1', source, '-I', join(d, 'include'), '-F', fw, '-framework', 'hermesvm', `-Wl,-rpath,${rpath}`, '-o', join(staging, 'hermes_run')], { encoding: 'utf8' });
  if (cc.status !== 0) return undefined;
  try {
    renameSync(staging, dir);
  } catch {
    // Another process put it there first.
    rmSync(staging, { recursive: true, force: true });
  }
  return existsSync(join(dir, 'hermes_run')) ? dir : undefined;
}

/**
 * The runner for `version` and a folder of this process's own, with `destroot` in it, for the binaries a test builds.
 * undefined if that Hermes or clang++ is missing.
 */
export function hermes(version?: string): { bin: string; dir: string } | undefined {
  const key = version ?? '';
  if (runners.has(key)) return runners.get(key) ?? undefined;
  runners.set(key, null);
  const tar = tarballHermes(version);
  if (!tar) return undefined;
  const from = shared(tar);
  if (!from) return undefined;
  const dir = mkdtempSync(join(tmpdir(), 'xtr-hermes-'));
  symlinkSync(join(from, 'destroot'), join(dir, 'destroot'));
  const runner = { bin: join(from, 'hermes_run'), dir };
  runners.set(key, runner);
  return runner;
}

/** JavaScript of a .xtr.ts for a Hermes script: no modules, with f64/i32 from the XTR runtime. */
export function scriptOf(file: string): string {
  const js = ts.transpile(readFileSync(file, 'utf8'), { module: ts.ModuleKind.None, target: ts.ScriptTarget.ES2022 });
  const clean = js.replace(/^export /gm, '').replace(/^Object\.defineProperty\(exports.*$/m, '').replace(/^exports\.\S+ = .*$/gm, '');
  return `var exports = {};\nglobalThis.f64 = (x) => x;\nglobalThis.i32 = (x) => Number.isNaN(x) ? 0 : Math.max(-2147483648, Math.min(2147483647, Math.trunc(x))) + 0;\n${clean}\n`;
}

/** Runs `script` in Hermes with the environment variables `env` (TZ…); returns its output. */
export function inHermes(script: string, env: Record<string, string> = {}, version?: string): string {
  const h = hermes(version);
  if (!h) throw new Error('Hermes is not available');
  const dir = mkdtempSync(join(tmpdir(), 'xtr-hjs-'));
  mkdirSync(dir, { recursive: true });
  const f = join(dir, 'script.js');
  writeFileSync(f, script);
  const r = spawnSync(h.bin, [f], { encoding: 'utf8', env: { ...process.env, ...env } });
  if (r.status !== 0) throw new Error(`hermes: ${r.stdout}\n${r.stderr}`);
  return r.stdout;
}

/**
 * Hermes's message for the error that V8 (Node) throws from a built-in, where the two word it differently; any
 * other message, as is. Native code throws the Hermes text (tests/messages-hermes.test.ts checks it with both
 * Hermes versions), so a comparison with Node goes through here first.
 */
export function hermesMessage(message: string): string {
  if (/^Invalid typed array length: /.test(message)) return 'A negative value cannot be an index';
  const fixedOnes: Record<string, string> = {
    'Reduce of empty array with no initial value': 'Array.prototype.reduce() requires an initial value with empty array',
    'toFixed() digits argument must be between 0 and 100': 'toFixed argument must be between 0 and 100',
    'toExponential() argument must be between 0 and 100': 'toExponential argument must be between 0 and 100',
    'toPrecision() argument must be between 1 and 100': 'toPrecision argument must be between 1 and 100',
    'toString() radix argument must be between 2 and 36': 'Invalid radix value',
  };
  return fixedOnes[message] ?? message;
}
