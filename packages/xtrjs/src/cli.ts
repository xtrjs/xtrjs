#!/usr/bin/env node
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, relative, resolve } from 'node:path';
import { help } from './compiler/codes.ts';
import { formatDiagnostic, type Diagnostic } from './compiler/diagnostics.ts';
import { buildAndroid } from './compiler/android.ts';
import { buildProject, findCargo, findXtr, compileCrate, writeIosStub, type Sdk } from './compiler/project.ts';
import { doctor, report } from './doctor.ts';
import { isExpo, init } from './init.ts';
import { symbolicate } from './symbolicate.ts';

function fail(diags: Diagnostic[]): never {
  for (const d of diags) console.error(formatDiagnostic(d));
  process.exit(1);
}

const USAGE = `usage: xtr init [--project <app>] [--dry-run]
       xtr doctor [--project <app>]
       xtr build [--project <app>] [--ios] [--sdk iphoneos|iphonesimulator --archs "<archs>" --lib-out <file.a> [--configuration <name>]]
       xtr build [--project <app>] --android --variant <name> --abis <abi,…> --lib-dir <dir> [--android-api <n>]
       xtr compile <file.ts> [more.ts…] --out <dir> [--jsi]
       xtr symbolicate [--project <app> | --lib <lib.rs>] [<stack.txt>]

  init     set up a React Native app: babel.config.js, .gitignore and tsconfig.json (idempotent);
           the XTR ESLint plugin if the app uses ESLint; in an Expo app, also the 'xtrjs' config
           plugin in app.json
  doctor   check Node, Rust (cargo and the iOS targets), the iOS setup (CocoaPods or SwiftPM) and,
           if the app uses ESLint, the XTR ESLint plugin
  build    validate every *.xtr.ts of the app and generate the Rust crate in <app>/.xtr/
           (--project defaults to the current directory); with --ios, also compile it for iOS.
           Xcode runs it for you in Release builds (with --sdk, --archs and --lib-out), and Gradle
           in release variants (with --android: cargo-ndk, one libxtr_app.a per ABI in --lib-dir)
  compile  compile standalone files to a Rust crate in <dir> (--jsi adds the C ABI and the registry);
           only the files it generated are rewritten or removed, your own files there are kept
  symbolicate  read a symbolicated native stack trace (from <stack.txt> or stdin) and add, after each
           frame in the generated lib.rs, the *.xtr.ts function and line it comes from; lib.rs is
           <app>/.xtr/crate/src/lib.rs (the one of the build that crashed: see docs/crash-reporting.md)

  -h, --help     show this help
  -v, --version  show the version`;

function usage(msg?: string): never {
  console.error(msg ? `${msg}\n${USAGE}` : USAGE);
  process.exit(2);
}

function compile(rest: string[]) {
  const files: string[] = [];
  let out: string | undefined;
  let jsi = false;
  for (let i = 0; i < rest.length; i++) {
    if (rest[i] === '--out') out = rest[++i];
    else if (rest[i] === '--jsi') jsi = true;
    else if (rest[i].startsWith('--')) usage(`unknown option ${rest[i]}`);
    else files.push(rest[i]);
  }
  if (files.length === 0 || !out) usage();
  let r: ReturnType<typeof compileCrate>;
  try {
    r = compileCrate(files, out, { jsi });
  } catch (e) {
    console.error(`xtr compile: ${(e as Error).message}`);
    process.exit(1);
  }
  if (r.diagnostics.length) fail(r.diagnostics);
}

/** Messages for Xcode or Gradle: every line prefixed with "error: XTR: ". */
function errorIde(msg: string): never {
  for (const l of msg.split('\n')) console.log(`error: XTR: ${l}`);
  process.exit(1);
}

function ideDiagnostics(diags: Diagnostic[]): never {
  // "file:line:col: error: …": Xcode marks it in the code; Gradle and Android Studio link to it.
  for (const d of diags) {
    console.log(`${d.file}:${d.line}:${d.col}: error: ${d.code} ${d.message}`);
    const h = help(d.code);
    if (h) console.log(`${d.file}:${d.line}:${d.col}: note: help: ${h}`);
  }
  process.exit(1);
}

function buildAndroidCli(o: { project: string; variant?: string; abis: string[]; libDir?: string; api?: string; ide: boolean }) {
  if (!o.variant || !o.libDir) usage('--android needs --variant and --lib-dir');
  let r: ReturnType<typeof buildAndroid>;
  try {
    r = buildAndroid({ project: o.project, abis: o.abis, libDir: o.libDir, api: o.api ?? '24', variant: o.variant, ndkHome: process.env.ANDROID_NDK_HOME });
  } catch (e) {
    if (o.ide) errorIde((e as Error).message);
    console.error(`xtr build: ${(e as Error).message}`);
    process.exit(1);
  }
  if (r.diagnostics.length) (o.ide ? ideDiagnostics : fail)(r.diagnostics);
  const name = o.ide ? 'XTR' : 'xtr build';
  if (r.mode === 'stub') {
    console.log(`${name}: ${r.message}`);
    return;
  }
  console.log(`${name}: ${r.files.length} ${r.files.length === 1 ? 'file' : 'files'} (${r.files.map((f) => relative(o.project, f)).join(', ')})`);
  console.log(`  exports in global.__xtr: ${r.exports.map((f) => f.name).join(', ')}`);
  console.log(`  ${r.message}`);
}

function build(rest: string[]) {
  let project = '.';
  let android = false;
  let variant: string | undefined;
  let abis: string[] = [];
  let libDir: string | undefined;
  let api: string | undefined;
  let ios = false;
  let sdk: Sdk | undefined;
  let archs: string[] | undefined;
  let libOut: string | undefined;
  let minIos: string | undefined;
  let configuration = 'Release';
  let xcode = false;
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a === '--project') project = rest[++i];
    else if (a === '--ios') ios = true;
    else if (a === '--sdk') {
      const v = rest[++i];
      if (v !== 'iphoneos' && v !== 'iphonesimulator') usage(`--sdk must be iphoneos or iphonesimulator`);
      sdk = v;
    } else if (a === '--archs') archs = (rest[++i] ?? '').split(/\s+/).filter(Boolean);
    else if (a === '--lib-out') libOut = rest[++i];
    else if (a === '--min-ios') minIos = rest[++i];
    else if (a === '--configuration') configuration = rest[++i] ?? configuration;
    else if (a === '--android') android = true;
    else if (a === '--variant') variant = rest[++i];
    else if (a === '--abis') abis = (rest[++i] ?? '').split(/[\s,]+/).filter(Boolean);
    else if (a === '--lib-dir') libDir = rest[++i];
    else if (a === '--android-api') api = rest[++i];
    else if (a === '--format') {
      const v = rest[++i];
      if (v !== 'xcode' && v !== 'gradle' && v !== 'text') usage('--format must be text, xcode or gradle');
      xcode = v !== 'text';
    } else usage(`unknown option ${a}`);
  }
  if (!project) usage();
  if (android) return buildAndroidCli({ project, variant, abis, libDir: libDir && resolve(libDir), api, ide: xcode });
  if (sdk) ios = true;
  const ideName = xcode ? 'XTR' : 'xtr build';
  if (sdk && libOut) {
    // Xcode build: with no *.xtr.ts there is nothing to compile (and Rust is not needed): the stub, and the app
    // installs nothing. With files, cargo has to be present.
    if (findXtr(project).length === 0) {
      const a = archs?.length ? archs : ['arm64'];
      try {
        writeIosStub(resolve(libOut), sdk, a, minIos ?? process.env.IPHONEOS_DEPLOYMENT_TARGET ?? '15.1');
      } catch (e) {
        console.error(`${xcode ? 'error: XTR' : 'xtr build'}: ${(e as Error).message}`);
        process.exit(1);
      }
      console.log(`${ideName}: no *.xtr.ts files in ${resolve(project)}: nothing to compile; the app installs no native code.`);
      return;
    }
    if (!findCargo()) {
      const lines = [
        `Rust (cargo) was not found, and this ${configuration} build compiles your *.xtr.ts files to native code.`,
        'install Rust with rustup (https://rustup.rs), then run `npx xtr doctor` in the app folder to check the iOS targets.',
        'to build without native code instead (every *.xtr.ts runs as JavaScript), set XTR_BUILD=never in ios/.xcode.env.local or in the environment.',
      ];
      if (xcode) errorIde(lines.join('\n'));
      console.error(lines.map((l) => `xtr build: ${l}`).join('\n'));
      process.exit(1);
    }
  }
  let r: ReturnType<typeof buildProject>;
  try {
    r = buildProject({ project, ios, sdk, archs, libOut: libOut && resolve(libOut), minIos });
  } catch (e) {
    console.error(`${xcode ? 'error: XTR' : 'xtr build'}: ${(e as Error).message}`);
    process.exit(1);
  }
  if (r.diagnostics.length) (xcode ? ideDiagnostics : fail)(r.diagnostics);
  for (const w of r.warnings) console.log(`${xcode ? 'warning: XTR' : 'xtr build: warning'}: ${w}`);
  const name = xcode ? 'XTR' : 'xtr build';
  console.log(`${name}: ${r.files.length} ${r.files.length === 1 ? 'file' : 'files'} (${r.files.map((f) => relative(project, f)).join(', ')})`);
  console.log(`  exports in global.__xtr: ${r.exports.map((f) => f.name).join(', ')}`);
  if (libOut) console.log(`  native library: ${libOut} (${sdk}: ${(archs ?? ['arm64']).join(' ')})`);
  else if (ios) console.log('  compiled for aarch64-apple-ios and aarch64-apple-ios-sim (check only: Xcode builds the library it needs)');
}

function projectOptions(rest: string[], extra: string[] = []): { project: string; flags: Set<string> } {
  let project = '.';
  const flags = new Set<string>();
  for (let i = 0; i < rest.length; i++) {
    if (rest[i] === '--project') project = rest[++i];
    else if (extra.includes(rest[i])) flags.add(rest[i]);
    else usage(`unknown option ${rest[i]}`);
  }
  if (!project) usage();
  return { project, flags };
}

function cmdInit(rest: string[]) {
  const { project, flags } = projectOptions(rest, ['--dry-run']);
  const dryRun = flags.has('--dry-run');
  let changes: ReturnType<typeof init>;
  try {
    changes = init({ project, dryRun });
  } catch (e) {
    console.error(`xtr init: ${(e as Error).message}`);
    process.exit(1);
  }
  if (dryRun) console.log('xtr init (dry run: nothing is written)');
  const verb: Record<string, string> = dryRun
    ? { created: 'would create', updated: 'would update', unchanged: 'unchanged', manual: 'needs a manual change', ran: 'would run', skipped: 'skipped' }
    : { created: 'created', updated: 'updated', unchanged: 'unchanged', manual: 'needs a manual change', ran: 'ran', skipped: 'skipped' };
  for (const c of changes) console.log(`  ${c.file}: ${verb[c.status]} (${c.detail})`);
  const manual = changes.filter((c) => c.status === 'manual');
  if (!dryRun && isExpo(project)) {
    console.log(
      '\nNext: run `npx expo prebuild` (or `npx expo run:ios` / `npx expo run:android`, which run it) so the native projects pick up XTR, start Metro once with `npx expo start --clear`, add a *.xtr.ts file, and build in Release (`npx expo run:ios --configuration Release`, `npx expo run:android --variant release`) to run it natively (`npx xtr doctor` checks the setup).' +
        '\nExpo Go cannot load native code: there every *.xtr.ts runs as JavaScript. Use a development build.',
    );
  } else if (!dryRun) {
    console.log('\nNext: restart Metro with `npx react-native start --reset-cache`, add a *.xtr.ts file, and build the app in Release to run it natively (`npx xtr doctor` checks the setup).');
  }
  if (manual.length) process.exit(1);
}

function cmdDoctor(rest: string[]) {
  const { project } = projectOptions(rest);
  const checks = doctor({ project });
  console.log(report(checks));
  if (checks.some((c) => !c.ok)) process.exit(1);
}

function cmdSymbolicate(rest: string[]) {
  let project = '.';
  let lib: string | undefined;
  let filePath: string | undefined;
  for (let i = 0; i < rest.length; i++) {
    if (rest[i] === '--project') project = rest[++i];
    else if (rest[i] === '--lib') lib = rest[++i];
    else if (rest[i].startsWith('--')) usage(`unknown option ${rest[i]}`);
    else if (filePath === undefined) filePath = rest[i];
    else usage();
  }
  const librs = resolve(lib ?? join(project, '.xtr/crate/src/lib.rs'));
  if (!existsSync(librs)) {
    console.error(`xtr symbolicate: ${librs} not found: run it in the app folder (or pass --project), with the .xtr/ of the build that crashed, or pass --lib`);
    process.exit(1);
  }
  const text = readFileSync(filePath ?? 0, 'utf8');
  process.stdout.write(symbolicate(text.replace(/\n$/, ''), readFileSync(librs, 'utf8')) + '\n');
}

const [cmd, ...rest] = process.argv.slice(2);
if (cmd === 'init') cmdInit(rest);
else if (cmd === 'doctor') cmdDoctor(rest);
else if (cmd === 'compile') compile(rest);
else if (cmd === 'build') build(rest);
else if (cmd === 'symbolicate') cmdSymbolicate(rest);
else if (cmd === '-h' || cmd === '--help' || cmd === 'help') console.log(USAGE);
else if (cmd === '-v' || cmd === '--version') console.log(createRequire(import.meta.url)('../package.json').version);
else usage();
