// `cli.ts compile` and `cli.ts build`: from the .ts files to the Rust crate and, for a React Native app, to the
// libxtr_app.a staticlib that the package links.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { delimiter, dirname, join, resolve, sep } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import type { Diagnostic } from './diagnostics.ts';
import { emitRust, ident, type ExportedFn } from './emit.ts';
import { emitFfiRust, emitHeader } from './ffi.ts';
import { loadProgram } from './frontend.ts';
import { isXtr, hashesWithImports, validate } from './xtr-file.ts';
import { isArr } from './types.ts';

const RUNNER = fileURLToPath(new URL('../../templates/runner/main.rs', import.meta.url));

/** The package's fixed native sources (installer, ABI and Xcode scripts). */
const IOS_DIR = fileURLToPath(new URL('../../ios', import.meta.url));

export const IOS_TARGETS = ['aarch64-apple-ios', 'aarch64-apple-ios-sim'] as const;

function runnerSource(exports: ExportedFn[]): string {
  const arms = exports
    .filter((f) => f.params.length === 2 && f.params[0] && isArr(f.params[0]) && f.params[0].arr === 'f64' && !f.params[0].mut && f.params[1] === 'i32' && isArr(f.ret) && f.ret.arr === 'f64')
    .map((f) => `"${f.name}" => ${ident(f.name)}(&values, period),`);
  return readFileSync(RUNNER, 'utf8').replace('// DISPATCH', arms.join('\n        '));
}

function cargoToml(jsi: boolean): string {
  const lib = jsi
    ? // staticlib to link from C/C++ (the app); rlib for the src/main.rs test binary.
      '[lib]\ncrate-type = ["rlib", "staticlib"]\n\n'
    : '';
  // panic = "unwind" (the default) is required with --jsi: catch_unwind does not work with "abort".
  // debug = "line-tables-only": line tables for lib.rs (and for functions inlined into others) in the staticlib's
  // objects, for the app's dSYM (dsymutil reads them from the .a when linking) and for Android's unstripped .so: a native
  // frame gives its function and line, which `xtr symbolicate` maps back to the .xtr.ts (docs/crash-reporting.md). It
  // does not change the machine code (measured: the same instructions) or what gets installed: Apple's linker does not
  // copy the DWARF into the binary, and Gradle strips the symbols from the .so in the APK.
  const profile = jsi ? 'opt-level = 3\npanic = "unwind"\ndebug = "line-tables-only"\n' : 'opt-level = 3\n';
  return `[package]\nname = "xtr_out"\nversion = "0.0.0"\nedition = "2021"\n\n${lib}[profile.release]\n${profile}`;
}

/**
 * Validates the .ts files and writes the crate to `out`. Returns the diagnostics (if there are any, nothing is written)
 * and the exports. With `hashes`, the JSI bridge publishes global.__xtr.__hashes.
 */
export function compileCrate(
  files: string[],
  out: string,
  opts: { jsi: boolean; hashes?: Record<string, string>; root?: string },
): { diagnostics: Diagnostic[]; exports: ExportedFn[] } {
  // root: the app folder, for the .xtr.ts paths in error stacks (docs/crash-reporting.md).
  const v = validate(files.map((f) => resolve(f)), { jsi: opts.jsi, root: opts.root && resolve(opts.root) });
  if (v.diagnostics.length || !v.emitted) return { diagnostics: v.diagnostics, exports: [] };
  const r = v.emitted;

  // Only what changes is rewritten: cargo decides by file timestamps, so an Xcode build with no changes to the
  // .xtr.ts files recompiles nothing. target/ (incremental compilation) is kept.
  const fileMap: Record<string, string> = {
    'Cargo.toml': cargoToml(opts.jsi),
    'src/lib.rs': opts.jsi ? `${r.code}\npub mod ffi;\n` : r.code,
    'src/main.rs': runnerSource(r.exports),
  };
  if (opts.jsi) {
    // The registry (xtr_registry) goes in ffi.rs; the JSI installer that walks it is fixed (the package's ios/).
    fileMap['src/ffi.rs'] = emitFfiRust(r.exports, opts.hashes);
    fileMap['include/xtr.h'] = emitHeader(r.exports);
  }
  writeCrate(out, fileMap);
  return { diagnostics: [], exports: r.exports };
}

/** Manifest of what `compile`/`build` wrote to the output folder, with each file's fingerprint. */
const MANIFEST = '.xtr-generated.json';
/** src/main.rs (the test executable) is optional: if the user has their own, it is kept. */
const OPTIONALS = new Set(['src/main.rs']);
const fingerprint = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex').slice(0, 16);

/**
 * Writes the generated files to `out` without touching the user's: only what is listed in the manifest (written by xtr)
 * is rewritten or deleted. A file about to be generated that already exists and is not xtr's is an error (nothing is
 * touched), except src/main.rs, which is kept. A folder from an earlier version (no manifest, with the Cargo.toml that
 * xtr generates) is adopted: its generated files become xtr's and everything else is left alone.
 */
function writeCrate(out: string, fileMap: Record<string, string>): void {
  const previous = readManifest(out);
  const ours = (f: string, actual: string): boolean => {
    if (previous) return f in previous && (!OPTIONALS.has(f) || previous[f] === fingerprint(actual));
    // No manifest (an earlier version): the test executable is recognised by how it starts.
    return f !== 'src/main.rs' || actual.startsWith(readFileSync(RUNNER, 'utf8').split('\n').slice(0, 3).join('\n'));
  };
  const legacy = !previous && existsSync(join(out, 'Cargo.toml')) && [true, false].some((j) => readFileSync(join(out, 'Cargo.toml'), 'utf8') === cargoToml(j));
  const foreign: string[] = [];
  const keep = new Set<string>();
  for (const [f, text] of Object.entries(fileMap)) {
    const p = join(out, f);
    if (!existsSync(p)) continue;
    const actual = readFileSync(p, 'utf8');
    if (actual === text || (previous ? ours(f, actual) : legacy && ours(f, actual))) continue;
    if (OPTIONALS.has(f)) keep.add(f);
    else foreign.push(f);
  }
  if (foreign.length) {
    throw new Error(`${foreign.map((f) => join(out, f)).join(', ')} ${foreign.length === 1 ? 'was' : 'were'} not written by xtr: compile into an empty or new directory (or delete ${foreign.length === 1 ? 'it' : 'them'})`);
  }
  // What xtr wrote before and no longer generates (ffi.rs without --jsi…), unless the user changed it.
  const before = previous ?? (legacy ? Object.fromEntries(['src/ffi.rs', 'include/xtr.h'].map((f) => [f, ''])) : {});
  // The generated JSI bridge from even older versions (it is now fixed, in the package).
  if (legacy) rmSync(join(out, 'jsi'), { recursive: true, force: true });
  for (const f of Object.keys(before)) {
    if (f in fileMap || !existsSync(join(out, f))) continue;
    if (previous && previous[f] !== fingerprint(readFileSync(join(out, f), 'utf8'))) continue;
    rmSync(join(out, f), { force: true });
  }
  const manifest: Record<string, string> = {};
  for (const [f, text] of Object.entries(fileMap)) {
    if (keep.has(f)) continue;
    writeIfChanged(join(out, f), text);
    manifest[f] = fingerprint(text);
  }
  writeIfChanged(join(out, MANIFEST), JSON.stringify(manifest, null, 2) + '\n');
}

function readManifest(out: string): Record<string, string> | undefined {
  try {
    const m = JSON.parse(readFileSync(join(out, MANIFEST), 'utf8'));
    return m && typeof m === 'object' ? m : undefined;
  } catch {
    return undefined;
  }
}

function writeIfChanged(file: string, text: string): void {
  if (existsSync(file) && readFileSync(file, 'utf8') === text) return;
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
}

// Folders that are not app code (or are native/generated) and are not traversed.
const SKIP = new Set(['node_modules', 'ios', 'android', 'Pods', 'build', 'dist', 'target']);

/** The project's *.xtr.ts files, in a stable order. */
export function findXtr(dir: string): string[] {
  const out: string[] = [];
  const visit = (d: string) => {
    for (const e of readdirSync(d, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (e.name.startsWith('.')) continue;
      const p = join(d, e.name);
      if (e.isDirectory()) {
        if (!SKIP.has(e.name)) visit(p);
      } else if (e.isFile() && isXtr(e.name)) out.push(p);
    }
  };
  for (const root of repoPackages(resolve(dir))) visit(root);
  // A package inside the app folder (or inside another package) was already traversed along with it.
  return [...new Set(out)];
}

/**
 * The app folder and the folders of the packages from the same repository it depends on (monorepo: pnpm, npm or yarn
 * workspaces, `file:`), following their `dependencies` (not `devDependencies`: those are not in the bundle). A package
 * from the repository is one that node_modules links to a folder outside any node_modules; Metro compiles its sources
 * like the app's, so its *.xtr.ts files belong to the app too. Order: the app, then each package as it appears.
 */
function repoPackages(app: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  // The app with its path as given (diagnostics name it that way); packages with their real path.
  const appReal = realpathSync(app);
  seen.add(appReal);
  const pendingItems = [app];
  while (pendingItems.length) {
    const d = pendingItems.shift()!;
    if (d !== app && seen.has(d)) continue;
    seen.add(d);
    out.push(d);
    let deps: Record<string, unknown> = {};
    try {
      deps = JSON.parse(readFileSync(join(d, 'package.json'), 'utf8')).dependencies ?? {};
    } catch {
      continue; // no package.json (or unreadable): just its folder
    }
    for (const name of Object.keys(deps).sort()) {
      const real = resolvePackage(d, name);
      // A package that contains the app (the repository root as a dependency) would pull in the whole repository: skip it.
      if (real && !real.split(sep).includes('node_modules') && !appReal.startsWith(real + sep) && !seen.has(real)) pendingItems.push(real);
    }
  }
  return out;
}

/** The real folder of `name` as seen from `from`, resolved the way Node does (node_modules upwards), or null. */
function resolvePackage(from: string, name: string): string | null {
  for (let d = from; ; d = dirname(d)) {
    const p = join(d, 'node_modules', name);
    if (existsSync(p)) {
      try {
        return realpathSync(p);
      } catch {
        return null;
      }
    }
    if (dirname(d) === d) return null;
  }
}

/**
 * The cargo environment for the app's crate: the bridge turns a panic into a JavaScript error with catch_unwind, which
 * does not work with panic = "abort". The Cargo.toml says "unwind", but an environment variable (CARGO_PROFILE_RELEASE_PANIC,
 * from a CI or a .zshrc) would silently change it: it is pinned here, and a RUSTFLAGS with `panic=abort` is an error.
 */
export function cargoEnv(env: Record<string, string | undefined> = process.env): Record<string, string> {
  for (const k of ['RUSTFLAGS', 'CARGO_ENCODED_RUSTFLAGS', 'CARGO_BUILD_RUSTFLAGS']) {
    if (/panic\s*=\s*abort/.test(env[k] ?? '')) throw new Error(`${k} contains panic=abort: XTR turns a Rust panic into a JavaScript error with catch_unwind, which needs panic = "unwind" (with abort a panic would close the app); remove it for this build`);
  }
  return { CARGO_PROFILE_RELEASE_PANIC: 'unwind' };
}

export type Runner = (cmd: string, args: string[], env?: Record<string, string | undefined>, cwd?: string) => void;

export const execute: Runner = (cmd, args, env, cwd) => {
  const r = spawnSync(cmd, args, { stdio: 'inherit', env: { ...process.env, ...env }, cwd });
  if (r.status !== 0) throw new Error(`${cmd} ${args.join(' ')} exited with ${r.status ?? r.signal}`);
};

export type Sdk = 'iphoneos' | 'iphonesimulator';

/** cargo on the PATH or in ${CARGO_HOME:-~/.cargo}/bin (where rustup puts it), or null. */
export function findCargo(): string | null {
  const bin = join(process.env.CARGO_HOME ?? join(homedir(), '.cargo'), 'bin');
  const dirs = [...(process.env.PATH ?? '').split(delimiter), bin].filter(Boolean);
  return dirs.map((d) => join(d, 'cargo')).find((f) => existsSync(f)) ?? null;
}

/** libxtr_app.a without Rust (xtr_registry() returns NULL) for Xcode's SDK and architectures. */
export function writeIosStub(libOut: string, sdk: Sdk, archs: string[], minIos: string, run: Runner = execute): void {
  mkdirSync(dirname(libOut), { recursive: true });
  run('bash', [join(IOS_DIR, 'xtr-stub.sh'), libOut, sdk, minIos, ...archs]);
}

/** The Rust target for each Xcode architecture, per SDK. */
const TARGETS: Record<Sdk, Record<string, string>> = {
  iphoneos: { arm64: 'aarch64-apple-ios' },
  iphonesimulator: { arm64: 'aarch64-apple-ios-sim', x86_64: 'x86_64-apple-ios' },
};

/** Does rustc have the standard library for this target? (rustup target add …). */
export function targetInstalled(target: string): boolean {
  const r = spawnSync('rustc', ['--print', 'sysroot'], { encoding: 'utf8' });
  if (r.status !== 0) return false;
  return existsSync(join(r.stdout.trim(), 'lib', 'rustlib', target, 'lib'));
}

export type BuildOptions = {
  project: string;
  /** Compile the staticlib for iOS (without `sdk`: both targets, only as a check). */
  ios: boolean;
  /** The Xcode build's SDK (PLATFORM_NAME) and its architectures (ARCHS). */
  sdk?: Sdk;
  archs?: string[];
  /** Where to put libxtr_app.a (with all the requested architectures). */
  libOut?: string;
  /** IPHONEOS_DEPLOYMENT_TARGET. */
  minIos?: string;
  run?: Runner;
  installed?: (target: string) => boolean;
};

/**
 * `cli.ts build`: validates the *.xtr.ts files and generates <app>/.xtr/crate (a registry with each file's fingerprint).
 * With `ios` it compiles the staticlib: with `sdk`, only the requested architectures (the Xcode build phase), merged
 * into `libOut`; without `sdk`, both iOS targets, as a check.
 */
export function buildProject(opts: BuildOptions): {
  files: string[];
  exports: ExportedFn[];
  diagnostics: Diagnostic[];
  dir: string;
  warnings: string[];
} {
  const run = opts.run ?? execute;
  const installed = opts.installed ?? targetInstalled;
  const project = resolve(opts.project);
  const files = findXtr(project);
  if (files.length === 0) throw new Error(`no *.xtr.ts files in ${project}`);
  const dir = join(project, '.xtr');
  const crate = join(dir, 'crate');
  const warnings: string[] = [];

  // Each export's hash is that of its file plus what it imports: the same one the bundle wrapper computes.
  const previous = loadProgram(files);
  const hashOf = hashesWithImports(previous.program);
  const previousExports = previous.diagnostics.length ? [] : emitRust(previous.program).exports;
  const hashes = Object.fromEntries(previousExports.map((f) => [f.name, hashOf.get(f.loc.file) ?? hashOf.get(resolve(f.loc.file)) ?? '']));

  const r = compileCrate(files, crate, { jsi: true, hashes, root: project });
  if (r.diagnostics.length) return { files, exports: [], diagnostics: r.diagnostics, dir, warnings };
  // Leftovers from the old flow (pod generated in .xtr/): no longer used.
  for (const old of ['Xtr.podspec', 'Xtr.xcframework', 'ios']) rmSync(join(dir, old), { recursive: true, force: true });

  if (opts.ios) {
    const manifest = join(crate, 'Cargo.toml');
    // The same minimum version as React Native (min_ios_version_supported), unless Xcode says otherwise.
    const minIos = opts.minIos ?? process.env.IPHONEOS_DEPLOYMENT_TARGET ?? '15.1';
    const env = { ...cargoEnv(), IPHONEOS_DEPLOYMENT_TARGET: minIos };
    const cargo = (t: string) => {
      run('cargo', ['build', '--manifest-path', manifest, '--release', '--lib', '--target', t], env);
      return join(crate, `target/${t}/release/libxtr_out.a`);
    };
    if (!opts.sdk) {
      if (opts.libOut) throw new Error('--lib-out needs --sdk');
      for (const t of IOS_TARGETS) cargo(t);
    } else {
      const archs = opts.archs?.length ? opts.archs : ['arm64'];
      const libs: string[] = [];
      for (const arch of archs) {
        const t = TARGETS[opts.sdk]?.[arch];
        if (t && installed(t)) {
          libs.push(cargo(t));
        } else if (arch === 'arm64') {
          // The main architecture does not silently fall back to JS: an installation step is missing.
          throw new Error(`the Rust target ${t} is not installed: run \`rustup target add ${t}\` (or \`npx xtr doctor\`)`);
        } else {
          // Secondary slices (x86_64 in a simulator on an Apple silicon Mac): a stub, the app uses JS there.
          const stub = join(dir, 'stubs', `${opts.sdk}-${arch}.a`);
          mkdirSync(dirname(stub), { recursive: true });
          run('bash', [join(IOS_DIR, 'xtr-stub.sh'), stub, opts.sdk, minIos, arch]);
          libs.push(stub);
          warnings.push(
            t
              ? `the Rust target ${t} is not installed: the ${arch} slice runs JavaScript (\`rustup target add ${t}\` to compile it)`
              : `no Rust target for ${arch} on ${opts.sdk}: that slice runs JavaScript`,
          );
        }
      }
      if (opts.libOut) {
        mkdirSync(dirname(opts.libOut), { recursive: true });
        run('xcrun', ['lipo', '-create', ...libs, '-output', opts.libOut]);
      }
    }
  }
  return { files, exports: r.exports, diagnostics: [], dir, warnings };
}
