import ts from 'typescript';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Diagnostic } from './diagnostics.ts';
import { STORE_MODULE, STORE_TYPES } from './store.ts';

// The prelude (i32, f64 and the f64()/i32() functions) lives in types/ of the same package.
export const PRELUDE_PATH = fileURLToPath(new URL('../../types/prelude.d.ts', import.meta.url));

/** Folder of TypeScript's lib.*.d.ts files, and a cache of their SourceFiles (and the prelude's), by file and version. */
const LIB_DIR = dirname(ts.getDefaultLibFilePath({}));
const LIBS = new Map<string, ts.SourceFile>();

export function toDiagnostic(d: ts.Diagnostic): Diagnostic {
  const message = ts.flattenDiagnosticMessageText(d.messageText, '\n');
  if (d.file && d.start !== undefined) {
    const { line, character } = d.file.getLineAndCharacterOfPosition(d.start);
    return { file: d.file.fileName, line: line + 1, col: character + 1, code: `TS${d.code}`, message };
  }
  return { file: '', line: 1, col: 1, code: `TS${d.code}`, message };
}

/**
 * `texts` replaces the on-disk content of some files (e.g. the text Metro passes, which may not be
 * saved yet, or may not exist on disk in tests).
 */
export function loadProgram(files: string[], texts?: Map<string, string>): {
  program: ts.Program;
  checker: ts.TypeChecker;
  diagnostics: Diagnostic[];
} {
  const options: ts.CompilerOptions = {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    strict: true,
    noImplicitAny: true,
    noEmit: true,
    // `import { f } from './geo.xtr.ts'` (with the extension, as Node requires) as well as `'./geo.xtr'` (Metro).
    allowImportingTsExtensions: true,
    skipLibCheck: true,
    types: [],
    // `xtrjs/store` (store.ts) is this package's, also for a file in a folder without node_modules (tests, Metro).
    paths: { [STORE_MODULE]: [STORE_TYPES] },
    // es2023.array: findLast/findLastIndex and, on Array, toReversed/toSpliced/with (Hermes has them). toSorted, and the
    // copying methods of typed arrays, pass TypeScript, but XTR rejects them: the Hermes in React Native 0.88/0.89 does
    // not implement them. es2024.collection (Map.groupBy), es2024.string (isWellFormed/toWellFormed) and
    // es2025.collection (union, intersection… on Set): XTR compiles them and Hermes has them. es2024.object
    // (Object.groupBy) and es2025.float16 (Math.f16round, Float16Array, get/setFloat16) are included only to reject them
    // with a TSN that says why (subset.ts, emit.ts): Object.groupBy produces an object with dynamic keys, and Hermes has
    // no Float16. The rest of ES2023–ES2025 stays undeclared (TS2550/TS2304).
    lib: ['lib.es2022.d.ts', 'lib.es2023.array.d.ts', 'lib.es2024.collection.d.ts', 'lib.es2024.string.d.ts', 'lib.es2025.collection.d.ts', 'lib.es2024.object.d.ts', 'lib.es2025.float16.d.ts'],
  };
  const host = ts.createCompilerHost(options);
  const { getSourceFile, fileExists, readFile } = host;
  if (texts?.size) {
    host.fileExists = (f) => texts.has(f) || fileExists.call(host, f);
    host.readFile = (f) => texts.get(f) ?? readFile.call(host, f);
  }
  host.getSourceFile = (f, lang, ...rest) => {
    const t = texts?.get(f);
    if (t !== undefined) return ts.createSourceFile(f, t, lang, true);
    // TypeScript's library .d.ts files, the prelude and the types of `xtrjs/store` do not change: they are parsed once
    // per process (without this, every call, one per file in Metro or per keystroke in the editor, read them again).
    if (!f.endsWith('.d.ts') || !(f === PRELUDE_PATH || f === STORE_TYPES || f.startsWith(LIB_DIR))) return getSourceFile.call(host, f, lang, ...rest);
    const key = `${f}\0${JSON.stringify(lang)}`;
    let sf = LIBS.get(key);
    if (!sf) {
      sf = getSourceFile.call(host, f, lang, ...rest);
      if (sf) LIBS.set(key, sf);
    }
    return sf;
  };
  const program = ts.createProgram([PRELUDE_PATH, ...files], options, host);
  const diagnostics = ts.getPreEmitDiagnostics(program).map(toDiagnostic);
  return { program, checker: program.getTypeChecker(), diagnostics };
}
