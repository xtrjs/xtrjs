// `npm run pack:local`: the single package as one tarball in dist/, ready for
// `npm install /path/to/dist/xtrjs-<version>.tgz` in an app (no registry, no symlinks).
//
// The package is copied to build/pack/<name>/, its TypeScript is transpiled to JavaScript (Node does not
// strip types under node_modules), package.json is rewritten (local version, .ts → .js entry points)
// and `npm pack` writes the tarball. XTR_PACK_OUT changes the output folder (the tests use it).
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const root = fileURLToPath(new URL('..', import.meta.url));
const source = JSON.parse(readFileSync(join(root, 'packages', 'xtrjs', 'package.json'), 'utf8')) as { name: string; version: string };
const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
const version = process.env.XTR_PACK_VERSION ?? `${source.version}-local.${stamp}`;
const out = process.env.XTR_PACK_OUT;
const dist = out ? join(out, 'dist') : join(root, 'dist');
const staging = out ? join(out, 'staging') : join(root, 'build', 'pack');

/** Extra files copied into the package only when packing (they live elsewhere in the repo). */
const EXTRA: [string, string][] = [['docs/errors', 'docs/errors'], ['docs/boundary.md', 'docs/boundary.md']];

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
}

// Files that stay TypeScript: react-native.config.ts, which React Native's autolinking reads as it is (the community CLI's
// sync and async loaders and Expo's). As .js in this "type": "module" package it would be an ES module, which the
// CLI's sync loader skips.
const KEEP_TS = new Set(['react-native.config.ts']);

/** .ts → .js (types removed, relative `./x.ts` imports rewritten to `./x.js`); .d.ts files and KEEP_TS stay. */
function transpile(dir: string) {
  for (const f of walk(dir)) {
    if (!f.endsWith('.ts') || f.endsWith('.d.ts') || KEEP_TS.has(relative(dir, f))) continue;
    const out = ts.transpileModule(readFileSync(f, 'utf8'), {
      fileName: f,
      compilerOptions: {
        target: ts.ScriptTarget.ES2022,
        module: ts.ModuleKind.ESNext,
        rewriteRelativeImportExtensions: true,
        verbatimModuleSyntax: true,
      },
      reportDiagnostics: true,
    });
    if (out.diagnostics?.length) throw new Error(`${relative(root, f)}: ${ts.flattenDiagnosticMessageText(out.diagnostics[0].messageText, '\n')}`);
    writeFileSync(f.replace(/\.ts$/, '.js'), out.outputText);
    rmSync(f);
  }
}

const toJs = (v: unknown): unknown =>
  typeof v === 'string' ? (KEEP_TS.has(v) ? v : v.replace(/\.ts$/, '.js')) : v && typeof v === 'object' ? (Array.isArray(v) ? v.map(toJs) : Object.fromEntries(Object.entries(v).map(([k, x]) => [k, toJs(x)]))) : v;

rmSync(dist, { recursive: true, force: true });
rmSync(staging, { recursive: true, force: true });
mkdirSync(dist, { recursive: true });

{
  const src = join(root, 'packages', 'xtrjs');
  const dst = join(staging, source.name);
  const pkg = JSON.parse(readFileSync(join(src, 'package.json'), 'utf8'));
  mkdirSync(dst, { recursive: true });
  for (const f of pkg.files ?? []) {
    try {
      cpSync(join(src, f), join(dst, f), { recursive: true });
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
    }
  }
  for (const [from, to] of EXTRA) if (existsSync(join(root, from))) cpSync(join(root, from), join(dst, to), { recursive: true });
  transpile(dst);

  pkg.version = version;
  for (const field of ['bin', 'main', 'types', 'exports', 'files', 'swiftpmConfig']) if (pkg[field]) pkg[field] = toJs(pkg[field]);
  // toJs also turned prelude.d.ts into prelude.d.js: declaration files keep their name.
  const fixDts = (v: unknown): unknown =>
    typeof v === 'string' ? v.replace(/\.d\.js$/, '.d.ts') : v && typeof v === 'object' ? (Array.isArray(v) ? v.map(fixDts) : Object.fromEntries(Object.entries(v).map(([k, x]) => [k, fixDts(x)]))) : v;
  for (const field of ['types', 'exports', 'files']) if (pkg[field]) pkg[field] = fixDts(pkg[field]);
  writeFileSync(join(dst, 'package.json'), JSON.stringify(pkg, null, 2) + '\n');

  const r = spawnSync('npm', ['pack', '--pack-destination', dist, '--json'], { cwd: dst, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`npm pack ${pkg.name}: ${r.stderr}`);
  const [info] = JSON.parse(r.stdout) as { filename: string; files: unknown[] }[];
  // The file name keeps the version (dist/xtrjs-0.1.0-local.<date>.tgz): a new pack is a new path,
  // so `npm install /path/to/dist/*.tgz` in the app really updates (with the same path npm keeps the old copy).
  console.log(`${relative(root, join(dist, info.filename))}  ${pkg.name}@${version}  (${info.files.length} files)`);
}
