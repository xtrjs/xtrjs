// `xtr build --android`: run by the Gradle task of the package's android/ library before
// CMake compiles and links libxtr.so.
//   - Without native code (Debug with XTR_BUILD=auto, or XTR_BUILD=never): it only writes xtr-mode.txt = stub; the
//     CMakeLists compiles the stub (xtr_registry() returns NULL). No Rust, no validation.
//   - With native code: it validates the *.xtr.ts files, generates the crate and compiles it with cargo-ndk for the
//     ABIs in reactNativeArchitectures; it leaves <libDir>/<abi>/libxtr_app.a and xtr-mode.txt = native.
// It only rewrites what changes: if nothing changed, CMake/ninja do not link again.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import type { Diagnostic } from './diagnostics.ts';
import type { ExportedFn } from './emit.ts';
import { buildProject, findXtr, execute, cargoEnv, targetInstalled, type Runner } from './project.ts';

/** Android ABI (as in reactNativeArchitectures) → Rust target. */
export const ANDROID_TARGETS: Record<string, string> = {
  'arm64-v8a': 'aarch64-linux-android',
  'armeabi-v7a': 'armv7-linux-androideabi',
  x86: 'i686-linux-android',
  x86_64: 'x86_64-linux-android',
};

export type AndroidMode = 'native' | 'stub';

/** XTR_BUILD (always | never | auto) and the Gradle variant name: auto = native except for *Debug*. */
export function androidMode(xtrBuild: string | undefined, variant: string): AndroidMode {
  const v = xtrBuild === undefined || xtrBuild === '' ? 'auto' : xtrBuild;
  if (v === 'always') return 'native';
  if (v === 'never') return 'stub';
  if (v === 'auto') return /debug/i.test(variant) ? 'stub' : 'native';
  throw new Error(`XTR_BUILD must be always, never or auto (it is '${xtrBuild}')`);
}

export type Tools = { cargo: string | null; cargoNdk: boolean };

/** cargo on the PATH or in ${CARGO_HOME:-~/.cargo}/bin (where rustup puts it), and whether cargo-ndk responds. */
export function findTools(): Tools {
  const bin = join(process.env.CARGO_HOME ?? join(homedir(), '.cargo'), 'bin');
  const dirs = [...(process.env.PATH ?? '').split(delimiter), bin].filter(Boolean);
  const cargo = dirs.map((d) => join(d, 'cargo')).find((f) => existsSync(f)) ?? null;
  if (!cargo) return { cargo: null, cargoNdk: false };
  const r = spawnSync(cargo, ['ndk', '--version'], { encoding: 'utf8', env: { ...process.env, PATH: `${dirname(cargo)}${delimiter}${process.env.PATH ?? ''}` } });
  return { cargo, cargoNdk: r.status === 0 };
}

export type AndroidOptions = {
  project: string;
  /** ABIs to compile (reactNativeArchitectures). */
  abis: string[];
  /** Where to put <abi>/libxtr_app.a and xtr-mode.txt (read by the library's CMakeLists). */
  libDir: string;
  /** minSdkVersion (cargo ndk --platform). */
  api: number | string;
  /** Name of the Gradle variant (debug, release, …). */
  variant: string;
  /** XTR_BUILD (by default, the one from the environment). */
  xtrBuild?: string;
  /** Gradle's android.ndkDirectory (ANDROID_NDK_HOME for cargo-ndk). */
  ndkHome?: string;
  run?: Runner;
  installed?: (target: string) => boolean;
  tools?: Tools;
};

export type AndroidResult = { mode: AndroidMode; message: string; files: string[]; exports: ExportedFn[]; diagnostics: Diagnostic[] };

const NEVER = 'to build without native code instead (every *.xtr.ts runs as JavaScript), set XTR_BUILD=never in the environment or in android/gradle.properties';

function writeIfChanged(file: string, content: string | Buffer): void {
  if (existsSync(file) && readFileSync(file).equals(Buffer.isBuffer(content) ? content : Buffer.from(content))) return;
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, content);
}

export function buildAndroid(opts: AndroidOptions): AndroidResult {
  const project = resolve(opts.project);
  const libDir = resolve(opts.libDir);
  const xtrBuild = 'xtrBuild' in opts ? opts.xtrBuild : process.env.XTR_BUILD;
  const mode = androidMode(xtrBuild, opts.variant);
  const stub = (message: string): AndroidResult => {
    writeIfChanged(join(libDir, 'xtr-mode.txt'), 'stub\n');
    return { mode: 'stub', message, files: [], exports: [], diagnostics: [] };
  };
  if (mode === 'stub') {
    return stub(
      `${opts.variant} build without native code (XTR_BUILD=${xtrBuild || 'auto'}); *.xtr.ts files run as JavaScript. Set XTR_BUILD=always to compile them in this variant.`,
    );
  }
  if (findXtr(project).length === 0) return stub(`no *.xtr.ts files in ${project}: nothing to compile`);

  const abis = opts.abis.length ? opts.abis : ['arm64-v8a'];
  const unknowns = abis.filter((a) => !(a in ANDROID_TARGETS));
  if (unknowns.length) throw new Error(`unknown Android ABI ${unknowns.join(', ')} (expected ${Object.keys(ANDROID_TARGETS).join(', ')})`);

  const r = buildProject({ project, ios: false });
  if (r.diagnostics.length) return { mode: 'native', message: '', files: r.files, exports: [], diagnostics: r.diagnostics };

  const h = opts.tools ?? findTools();
  if (!h.cargo) {
    throw new Error(
      [
        `Rust (cargo) was not found, and this ${opts.variant} build compiles your *.xtr.ts files to native code.`,
        'install Rust with rustup (https://rustup.rs), then run `npx xtr doctor` in the app folder to check the Android setup.',
        NEVER,
      ].join('\n'),
    );
  }
  if (!h.cargoNdk) {
    throw new Error(
      [`cargo-ndk is not installed, and this ${opts.variant} build compiles your *.xtr.ts files for Android.`, 'install it with `cargo install cargo-ndk` (`npx xtr doctor` checks the Android setup).', NEVER].join('\n'),
    );
  }
  const installed = opts.installed ?? targetInstalled;
  const missingOnes = abis.filter((a) => !installed(ANDROID_TARGETS[a]));
  if (missingOnes.length) {
    throw new Error(
      [
        `the Rust ${missingOnes.length === 1 ? 'target' : 'targets'} ${missingOnes.map((a) => `${ANDROID_TARGETS[a]} (${a})`).join(', ')} ${missingOnes.length === 1 ? 'is' : 'are'} not installed, and this ${opts.variant} build compiles your *.xtr.ts files for ${abis.join(', ')} (reactNativeArchitectures).`,
        `fix: rustup target add ${missingOnes.map((a) => ANDROID_TARGETS[a]).join(' ')}   (\`npx xtr doctor\` checks the Android setup)`,
        'or build fewer ABIs: set reactNativeArchitectures in android/gradle.properties (or use `npx react-native run-android --active-arch-only`)',
        `or ${NEVER}`,
      ].join('\n'),
    );
  }

  const crate = join(r.dir, 'crate');
  const manifest = join(crate, 'Cargo.toml');
  const args = ['ndk', ...abis.flatMap((a) => ['-t', a]), '--platform', String(opts.api), '--manifest-path', manifest, 'build', '--release', '--lib'];
  const env: Record<string, string | undefined> = { ...cargoEnv(), PATH: `${dirname(h.cargo)}${delimiter}${process.env.PATH ?? ''}` };
  if (opts.ndkHome) env.ANDROID_NDK_HOME = opts.ndkHome;
  // cargo-ndk reads the project with `cargo metadata` in the current directory, so it runs inside the crate.
  (opts.run ?? execute)(h.cargo, args, env, crate);

  for (const a of abis) {
    const lib = join(crate, 'target', ANDROID_TARGETS[a], 'release', 'libxtr_out.a');
    writeIfChanged(join(libDir, a, 'libxtr_app.a'), readFileSync(lib));
  }
  writeIfChanged(join(libDir, 'xtr-mode.txt'), 'native\n');
  return { mode: 'native', message: `native libraries: ${join(libDir, '<abi>', 'libxtr_app.a')} (${abis.join(' ')})`, files: r.files, exports: r.exports, diagnostics: [] };
}
