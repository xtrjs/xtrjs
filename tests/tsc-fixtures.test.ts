// `npx tsc --noEmit` in the app checks the *.xtr.ts files with the prelude (docs/getting-started.md#typescript). The app
// does not use XTR's compiler options but its own: those of @react-native/typescript-config, whose `lib` lacks
// es2023.array. Everything XTR compiles has to pass that tsc: here, all the fixtures.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';
import { PRELUDE_PATH, toDiagnostic } from '../packages/xtrjs/src/compiler/frontend.ts';

const FIXTURES = join(import.meta.dirname, 'fixtures');

// The `lib` of @react-native/typescript-config (React Native 0.88/0.89), copied: the test does not depend on examples/.
// Without esnext.promise, which this repository's TypeScript 6 no longer ships (the template's does).
const LIB_RN = [
  'es2019', 'es2020.bigint', 'es2020.date', 'es2020.number', 'es2020.promise', 'es2020.string', 'es2020.symbol.wellknown',
  'es2021.promise', 'es2021.string', 'es2021.weakref', 'es2022.array', 'es2022.error', 'es2022.object', 'es2022.string',
  'es2024.promise',
].map((l) => `lib.${l}.d.ts`);

function fixtures(): string[] {
  const top = readdirSync(FIXTURES).filter((f) => f.endsWith('.ts')).map((f) => join(FIXTURES, f));
  const metro = readdirSync(join(FIXTURES, 'metro')).filter((f) => f.endsWith('.xtr.ts')).map((f) => join(FIXTURES, 'metro', f));
  // And those of the example app, which are checked on the device (examples/rn-bench/checks, calc).
  const app = ['checks', 'calc'].flatMap((d) => {
    const dir = join(import.meta.dirname, '..', 'examples', 'rn-bench', d);
    return readdirSync(dir).filter((f) => f.endsWith('.xtr.ts')).map((f) => join(dir, f));
  });
  return [...top, ...metro, ...app];
}

function errors(lib: string[]): string[] {
  const options: ts.CompilerOptions = {
    target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler,
    strict: true, noEmit: true, skipLibCheck: true, types: [], lib, isolatedModules: true,
  };
  const program = ts.createProgram([PRELUDE_PATH, ...fixtures()], options);
  return ts.getPreEmitDiagnostics(program).map(toDiagnostic).map((d) => `${d.file}:${d.line}:${d.col} ${d.code} ${d.message}`);
}

test('tsc with the React Native lib and the prelude: all the fixtures (and the rn-bench .xtr.ts files) pass', () => {
  assert.ok(fixtures().length > 30);
  assert.deepEqual(errors(LIB_RN), []);
});

test('tsc with the full es2023 lib and the prelude: also passes (the prelude merges with lib.es2023.array without clashes)', () => {
  assert.deepEqual(errors(['lib.es2023.d.ts']), []);
});
