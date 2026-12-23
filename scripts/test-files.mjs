// Prints the test files that CI runs on each system: `node scripts/test-files.mjs linux|macos`.
// macOS runners are scarce, so only what needs a Mac runs there: the tests that use the real Hermes engine
// (tests/hermes.ts, found by their imports) and the ones in APPLE. Everything else runs on Linux.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const TESTS = fileURLToPath(new URL('../tests', import.meta.url));

/** Tests that use Xcode's tools, CocoaPods, the macOS build of the NDK or Apple's libm (the one of iOS). */
const APPLE = ['android-build', 'android-lib', 'async', 'podspec', 'registry', 'spm', 'symbolicate', 'transcendental', 'writeback-boundary', 'xcode-phase'];
/** Tests with a part for each system. */
const BOTH = ['strings-ffi'];

/** The files of tests/ that `file` imports, directly or through another one. */
function imports(file, seen = new Set()) {
  for (const [, name] of readFileSync(join(TESTS, file), 'utf8').matchAll(/from '\.\/([\w.-]+\.ts)'/g)) {
    // A test's own source text can hold imports of files that do not exist.
    if (seen.has(name) || !existsSync(join(TESTS, name))) continue;
    seen.add(name);
    imports(name, seen);
  }
  return seen;
}

const all = readdirSync(TESTS).filter((f) => f.endsWith('.test.ts')).sort();
const named = [...APPLE, ...BOTH].map((n) => `${n}.test.ts`);
const missing = named.filter((f) => !all.includes(f));
if (missing.length) throw new Error(`scripts/test-files.mjs names tests that do not exist: ${missing.join(', ')}`);

const both = (f) => BOTH.includes(f.slice(0, -'.test.ts'.length));
const mac = (f) => APPLE.includes(f.slice(0, -'.test.ts'.length)) || imports(f).has('hermes.ts');
const system = process.argv[2];
if (system !== 'linux' && system !== 'macos') throw new Error('usage: node scripts/test-files.mjs linux|macos');
console.log(all.filter((f) => both(f) || mac(f) === (system === 'macos')).map((f) => `tests/${f}`).join('\n'));
