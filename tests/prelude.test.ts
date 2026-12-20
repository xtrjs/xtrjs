// The XTR prelude (i32, f64) outside *.xtr.ts (TSN150): tsconfig declares it for the whole app, so
// `i32(x)` in App.tsx passes tsc and throws `ReferenceError: i32 is not defined` at run time. xtrjs/babel (Metro, Jest),
// the xtrjs/metro transformer and xtrjs/vitest reject it at build time; as a type (`x: i32`) it is still fine.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import xtrVitest from '../packages/xtrjs/src/vitest.ts';
import { preludeUses } from '../packages/xtrjs/src/prelude.ts';
import { VALID, VALUES, EXPECTED_VALUES } from './prelude-cases.ts';

const root = fileURLToPath(new URL('..', import.meta.url));
const RN = join(root, 'examples/rn-bench');
const FIX = join(root, 'tests/fixtures/metro');
const PLUGIN = join(root, 'packages/xtrjs/src/babel.cjs');
const hasRN = existsSync(join(RN, 'node_modules/metro/package.json')) && existsSync(join(RN, 'node_modules/@babel/core/package.json'));
const req = createRequire(join(RN, 'package.json'));
const requireCjs = createRequire(import.meta.url);

type Caller = { name: string; [k: string]: unknown };
const METRO: Caller = { name: 'metro', bundler: 'metro', platform: 'ios' };
const JEST: Caller = { name: 'babel-jest' };

/** Babel with the React Native preset (or, with `syntaxOnly`, only the TypeScript parser: types are kept). */
function babel(src: string, filename: string, o: { caller?: Caller; envName?: string; syntaxOnly?: boolean } = {}): string {
  const core = req('@babel/core');
  return core.transformSync(src, {
    filename,
    babelrc: false,
    configFile: false,
    caller: o.caller ?? METRO,
    envName: o.envName ?? 'development',
    ...(o.syntaxOnly
      ? { plugins: [[req.resolve('@babel/plugin-syntax-typescript'), { isTSX: filename.endsWith('x') }], PLUGIN] }
      : { presets: [req.resolve('@react-native/babel-preset')], plugins: [PLUGIN] }),
  }).code as string;
}

type Err = { message: string; loc?: { line: number; column: number }; codeFrame?: string; diagnostics?: { line: number; col: number; code: string; message: string }[] };

/** [line, 1-based column, name] of each TSN150 Babel reports (empty if it does not throw). */
function rejections(src: string, filename = '/app/src/App.tsx', o: Parameters<typeof babel>[2] = {}): [number, number, string][] {
  try {
    babel(src, filename, o);
    return [];
  } catch (e) {
    const d = (e as Err).diagnostics;
    assert.ok(d, `not an XTR error: ${(e as Err).message}`);
    return d.map((x) => {
      assert.equal(x.code, 'TSN150');
      return [x.line, x.col, /`(\w+)/.exec(x.message)![1]];
    });
  }
}

test('Babel (Metro, Jest): each use of i32/f64 as a value in a plain file is TSN150 at its line and column', { skip: !hasRN }, () => {
  for (const [caller, envName] of [[METRO, 'development'], [METRO, 'production'], [JEST, 'test']] as const) {
    assert.deepEqual(rejections(VALUES, '/app/src/App.tsx', { caller, envName }), EXPECTED_VALUES, `${caller.name} ${envName}`);
    assert.deepEqual(rejections(VALUES, '/app/src/util.ts', { caller, envName }), EXPECTED_VALUES);
  }
  // A .js too (no types there).
  assert.deepEqual(rejections('export const z = i32(3);\n', '/app/src/flat.js'), [[1, 18, 'i32']]);
});

test('Babel: types and the file\'s own names (function, parameter, local, key, member) report nothing', { skip: !hasRN }, () => {
  assert.deepEqual(rejections(VALID, '/app/src/App.tsx'), []);
  assert.deepEqual(rejections(VALID, '/app/src/App.ts'), []);
  // Without the preset (only the TypeScript parser): the types stay in the tree and do not count either.
  assert.deepEqual(rejections(VALID, '/app/src/App.ts', { syntaxOnly: true }), []);
  assert.deepEqual(rejections(VALUES, '/app/src/App.ts', { syntaxOnly: true }), EXPECTED_VALUES);
});

test('Babel: with import { i32, f64 } from "xtrjs/runtime" (or another import) they belong to the file and are fine; a `declare` defines nothing', { skip: !hasRN }, () => {
  assert.deepEqual(rejections("import { f64, i32 } from 'xtrjs/runtime';\nexport const a = i32(2.5) + f64(1);\n"), []);
  assert.deepEqual(rejections("import * as m from './m';\nconst { i32 } = m as any;\nexport const a = i32(2.5);\n"), []);
  assert.deepEqual(rejections('declare function i32(x: number): number;\nexport const a = i32(2.5);\n', '/app/src/a.ts'), [[2, 18, 'i32']]);
  assert.deepEqual(rejections('declare function i32(x: number): number;\nexport const a = i32(2.5);\n', '/app/src/a.ts', { syntaxOnly: true }), [[2, 18, 'i32']]);
});

test('Babel: *.xtr.ts, .d.ts and node_modules are not checked by this rule', { skip: !hasRN }, () => {
  assert.deepEqual(rejections('export function g(x: f64): i32 { return i32(x); }\n', '/app/src/ok.xtr.ts'), []);
  assert.deepEqual(rejections('export const z = i32(3);\n', '/app/node_modules/lib/index.js'), []);
  assert.deepEqual(rejections('export const z = i32(3);\n', '/app/src/types.d.ts', { syntaxOnly: true }), []);
});

test('Babel: the error has a header, file:line:col, the message with what to use and the page; with Metro, the annotated frame', { skip: !hasRN }, () => {
  const src = readFileSync(join(FIX, 'prelude-bad.ts'), 'utf8');
  for (const envName of ['development', 'production']) {
    assert.throws(
      () => babel(src, '/app/src/prelude-bad.ts', { caller: METRO, envName }),
      (e: Err) => {
        assert.match(e.message, /prelude-bad\.ts: the XTR prelude is used outside a \*\.xtr\.ts file \(1 error\)\n> 3 \|   return i32\(x\);/);
        assert.match(e.message, /\^ TSN150 `i32\(\)` exists only in \*\.xtr\.ts files/);
        assert.match(e.message, /ReferenceError: i32 is not defined/);
        assert.match(e.message, /Math\.trunc\(x\) or `x \| 0`/);
        assert.match(e.message, /import \{ i32 \} from 'xtrjs\/runtime'/);
        assert.match(e.message, /help: see \/\S*\/docs\/errors\/TSN150\.md/);
        assert.deepEqual(e.loc, { line: 3, column: 9 });
        assert.ok(!e.codeFrame);
        return true;
      },
    );
  }
  // Jest (no bundler): the list with file:line:col in the message and the frame separately (Jest shows it below).
  assert.throws(
    () => babel(src, '/app/src/prelude-bad.ts', { caller: JEST, envName: 'test' }),
    (e: Err) => {
      assert.match(e.message, /\/app\/src\/prelude-bad\.ts:3:10 TSN150 `i32\(\)` exists only/);
      assert.match(e.message, /help: see /);
      assert.match(e.codeFrame ?? '', /> 3 \|   return i32\(x\);\n.*\^ TSN150/);
      return true;
    },
  );
  // Several at once: all in the message (the first five annotated).
  assert.throws(() => babel(VALUES, '/app/src/App.tsx'), (e: Err) => /\(8 errors\); the first 5:/.test(e.message));
});

test('Babel: f64 suggests the number as is', { skip: !hasRN }, () => {
  assert.throws(() => babel('export const a = f64(2);\n', '/app/src/a.ts', { caller: JEST, envName: 'test' }), (e: Err) => {
    assert.match(e.message, /`f64\(\)` exists only in \*\.xtr\.ts files/);
    assert.match(e.message, /Number\(x\)/);
    assert.match(e.message, /import \{ f64 \} from 'xtrjs\/runtime'/);
    return true;
  });
});

// ---- Real Metro: with babel.config.js (xtrjs/babel) and with withXtr (xtrjs/metro) without the plugin ----

const metroOpts = (project: string) => ({
  projectRoot: project,
  watchFolders: [project],
  cacheStores: [],
  resetCache: true,
  maxWorkers: 2,
  reporter: { update() {} },
  resolver: { useWatchman: false },
  serializer: { getModulesRunBeforeMainModule: () => [], getPolyfills: () => [] },
  transformer: { babelTransformerPath: req.resolve('@react-native/metro-babel-transformer') },
});

async function bundle(entry: string, dev: boolean, via: 'babel' | 'metro'): Promise<string> {
  const project = mkdtempSync(join(tmpdir(), 'xtr-prelude-app-'));
  cpSync(FIX, project, { recursive: true });
  const plugins = via === 'babel' ? `, plugins: [${JSON.stringify(PLUGIN)}]` : '';
  writeFileSync(join(project, 'babel.config.js'), `module.exports = { presets: [${JSON.stringify(req.resolve('@react-native/babel-preset'))}]${plugins} };\n`);
  const Metro = req('metro');
  const { getDefaultConfig, mergeConfig } = req('@react-native/metro-config');
  let config = mergeConfig(getDefaultConfig(RN), metroOpts(project));
  if (via === 'metro') config = requireCjs('../packages/xtrjs/src/metro/index.cjs').withXtr(config);
  const out = join(project, 'bundle.js');
  await Metro.runBuild(config, { entry: join(project, entry), dev, minify: false, platform: 'ios', out });
  return readFileSync(out, 'utf8');
}

function regexLogBox(): RegExp {
  const src = readFileSync(join(RN, 'node_modules/react-native/Libraries/LogBox/Data/parseLogBoxLog.js'), 'utf8');
  const m = src.match(/const RE_BABEL_CODE_FRAME_ERROR_FORMAT =(?:\s*\/\/[^\n]*)*\s*\/(.+)\/([a-z]*);/);
  assert.ok(m);
  return new RegExp(m[1], m[2]);
}

for (const via of ['babel', 'metro'] as const) {
  test(`real Metro (${via === 'babel' ? 'babel.config.js with xtrjs/babel' : 'withXtr, without the plugin in babel.config.js'}): i32() in a plain file stops the Debug and Release bundle, at its file and line`, { skip: !hasRN, timeout: 180_000 }, async () => {
    for (const dev of [true, false]) {
      await assert.rejects(bundle('entry-prelude.ts', dev, via), (e: { message: string; snippet?: string; lineNumber?: number; column?: number; filename?: string }) => {
        const everything = `${e.message}\n${e.snippet ?? ''}`;
        assert.equal(everything.match(/\^ TSN150/g)?.length, 1, everything);
        assert.match(e.message, /prelude-bad\.ts: the XTR prelude is used outside a \*\.xtr\.ts file \(1 error\)\n/);
        assert.match(e.message, /> 3 \| +return i32\(x\);/);
        assert.match(e.message, /help: see \/\S*\/docs\/errors\/TSN150\.md/);
        assert.equal(e.lineNumber, 3);
        assert.match(e.filename ?? '', /prelude-bad\.ts$/);
        const logbox = e.message.match(regexLogBox());
        assert.ok(logbox, `LogBox does not recognize the message:\n${e.message}`);
        assert.match(logbox[1], /\/prelude-bad\.ts$/);
        return true;
      });
    }
    // The rest of the fixture still builds.
    const ok = await bundle('entry.ts', false, via);
    const ctx: Record<string, unknown> = { console: { warn() {}, log() {}, error() {} } };
    vm.createContext(ctx);
    vm.runInContext(ok, ctx);
    assert.equal(vm.runInContext('globalThis.result.greeting', ctx), 'hola from flat.ts');
  });
}

// ---- xtrjs/vitest ----

test('xtrjs/vitest: i32()/f64() as a value in a plain file fails with TSN150 at its line; types and own names do not', () => {
  const p = xtrVitest();
  assert.throws(
    () => p.transform(readFileSync(join(FIX, 'prelude-bad.ts'), 'utf8'), '/app/src/prelude-bad.ts?v=1'),
    (e: Err) => {
      assert.match(e.message, /the XTR prelude is used outside a \*\.xtr\.ts file \(1 error\)/);
      assert.match(e.message, /\/app\/src\/prelude-bad\.ts:3:10 TSN150 `i32\(\)` exists only/);
      assert.match(e.codeFrame ?? '', /> 3 \|   return i32\(x\);/);
      return true;
    },
  );
  assert.equal(p.transform(VALID, '/app/src/App.tsx'), null);
  assert.equal(p.transform("import { i32 } from 'xtrjs/runtime';\nexport const a = i32(2.5);\n", '/app/src/a.ts'), null);
  assert.equal(p.transform('export const z = i32(3);\n', '/app/node_modules/lib/index.js'), null);
  assert.equal(p.transform('export const z = 1;\n', '/app/src/a.ts'), null);
});

test('xtrjs/vitest and Babel report the same places (preludeUses, with TypeScript)', () => {
  const lc = (f: string, s: string) => preludeUses(f, s).map((d) => [d.line, d.col, /`(\w+)/.exec(d.message)![1]]);
  assert.deepEqual(lc('/app/src/App.tsx', VALUES), EXPECTED_VALUES);
  assert.deepEqual(lc('/app/src/App.tsx', VALID), []);
  assert.deepEqual(lc('/app/src/a.ts', 'declare function i32(x: number): number;\nexport const a = i32(2.5);\n'), [[2, 18, 'i32']]);
  assert.deepEqual(lc('/app/src/a.ts', "import * as m from './m';\nconst { i32 } = m as any;\nexport const a = i32(2.5);\n"), []);
  assert.deepEqual(lc('/app/src/flat.js', 'export const z = i32(3);\n'), [[1, 18, 'i32']]);
});

// ---- xtrjs/runtime as an import ----

test("xtrjs/runtime exports f64 and i32 (ESM and CommonJS): `import { i32 } from 'xtrjs/runtime'` in a plain file", async () => {
  const esm = await import('../packages/xtrjs/types/runtime.ts');
  const cjs = requireCjs('../packages/xtrjs/types/runtime.cjs');
  for (const m of [esm, cjs]) {
    assert.equal(m.i32(-2.7), -2);
    assert.equal(m.i32(1e12), 2147483647);
    assert.ok(Object.is(m.i32(-0.5), 0));
    assert.equal(m.i32(NaN), 0);
    assert.equal(m.f64(2.5), 2.5);
  }
});

// ---- The repository examples: no plain file that Metro bundles uses the prelude as a value ----

function fileMap(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const f = join(dir, n);
    if (['node_modules', 'ios', 'android', '.xtr', 'build'].includes(n)) return [];
    if (statSync(f).isDirectory()) return fileMap(f);
    return /\.(ts|tsx|js)$/.test(n) && !n.endsWith('.xtr.ts') && !n.endsWith('.d.ts') ? [f] : [];
  });
}

test('examples/rn-bench: plain files pass xtrjs/babel (no i32()/f64() as a value)', { skip: !hasRN }, () => {
  const bad: string[] = [];
  for (const f of fileMap(RN)) {
    if (/\.config\.js$/.test(f)) continue;
    try {
      babel(readFileSync(f, 'utf8'), f);
    } catch (e) {
      bad.push(`${relative(root, f)}: ${(e as Err).message.split('\n').slice(0, 3).join(' | ')}`);
    }
  }
  assert.deepEqual(bad, []);
});
