// A *.xtr.ts file of an app: how it is recognized, its fingerprint and its validation (the same as
// `xtr compile --jsi`). Used by the `build` command and the Metro integration.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import type { StoreMeta } from '../../store/index.d.cts';
import type { Diagnostic } from './diagnostics.ts';
import { storeEffects, storeParams, storeWrites } from './effects.ts';
import { checker as emittedChecker, emitRust, type ExportedFn } from './emit.ts';
import { jsonJsOf } from './json.ts';
import { checkFfi } from './ffi.ts';
import { loadProgram } from './frontend.ts';
import { xtrSources, importsClasses, importsOf, storeNames } from './modules.ts';
import { extendsStore, rowCopies } from './store.ts';
import { isNewTable } from './classes.ts';
import { isOpt, isTable, STORE_NAMES } from './types.ts';
import { checkSubset } from './subset.ts';
import { SHAPE_RULES, storeShape, type StoreShape } from './shape.ts';

export const SUFFIX = '.xtr.ts';

export function isXtr(filename: string): boolean {
  return filename.endsWith(SUFFIX) && filename.length > SUFFIX.length && !/[\\/]$/.test(filename.slice(0, -SUFFIX.length));
}

/** Fingerprint of a text (the SHA-256, shortened). */
export function sourceHash(src: string): string {
  return createHash('sha256').update(src, 'utf8').digest('hex').slice(0, 16);
}

/**
 * Fingerprint of a .xtr.ts file: `build` records it in the native code and the wrapper checks it. A function of the
 * file's text and the compiler only (Metro caches each file by its own text): that of its text; for a file that declares
 * stores, of its text and SHAPE_RULES, the version of the rules that give a store its shape (shape.ts). The rest of a
 * shape comes from the files it imports, whose fingerprints the wrapper and `build` mix in (closureHash).
 */
export function fileHash(src: string, withStores: boolean): string {
  return sourceHash(withStores ? `${src}\0shape ${SHAPE_RULES}` : src);
}

/** Does the file declare a store? `checker`: the program's. */
function declaresStore(checker: ts.TypeChecker, sf: ts.SourceFile): boolean {
  return sf.statements.some((s) => ts.isClassDeclaration(s) && !!s.name && extendsStore(checker, s));
}

/**
 * The fingerprint mix, in untyped JavaScript: the same function is used by the bundle wrapper (at run time, with the
 * fingerprints exported by the modules it imports) and by `build` (here). Two 32-bit FNV-1a hashes with different
 * seeds: not cryptographic, it only tells versions apart (each input fingerprint is already a SHA-256).
 */
export const MIX_JS =
  'function __xtrMix(s) { var a = 0x811c9dc5, b = 0x050c5d1f; for (var i = 0; i < s.length; i++) { var c = s.charCodeAt(i); a = Math.imul(a ^ c, 0x01000193); b = Math.imul(b ^ c, 0x01000193) ^ (b >>> 13); } ' +
  "return ('0000000' + (a >>> 0).toString(16)).slice(-8) + ('0000000' + (b >>> 0).toString(16)).slice(-8); }";
const mix = new Function(`${MIX_JS}; return __xtrMix;`)() as (s: string) => string;

/**
 * The fingerprint of a file together with what it imports: its own if it imports nothing (the usual one); otherwise,
 * the mix of its own with that of each imported file (also including that file's imports), in import order. So a
 * native function is used only if it was compiled from this version of the file and of everything it imports (which
 * also runs natively).
 */
export function closureHash(ownField: string, deps: string[]): string {
  return deps.length ? mix(`${ownField}:${deps.join(',')}`) : ownField;
}

/** The fingerprint with imports (`closureHash`) of each *.xtr.ts in the program, using the on-disk text (what Metro reads). */
export function hashesWithImports(program: ts.Program): Map<string, string> {
  const out = new Map<string, string>();
  const ignore: Diagnostic[] = [];
  const checker = program.getTypeChecker();
  const visit = (sf: ts.SourceFile, path: Set<ts.SourceFile>): string => {
    const ready = out.get(sf.fileName);
    if (ready !== undefined) return ready;
    let text = sf.text;
    try {
      text = readFileSync(sf.fileName, 'utf8');
    } catch {
      // a file that only exists in memory (tests): use its text
    }
    path.add(sf);
    // A cycle is already TSN100: its fingerprint does not matter (it is not compiled).
    const deps = importsOf(program, sf, ignore).map((i) => (i.target && !path.has(i.target) ? visit(i.target, path) : ''));
    path.delete(sf);
    const h = closureHash(fileHash(text, declaresStore(checker, sf)), deps);
    out.set(sf.fileName, h);
    return h;
  };
  for (const sf of xtrSources(program)) visit(sf, new Set());
  return out;
}

/**
 * The validation phases for a set of .xtr.ts files, in order, stopping at the first one with errors:
 * TypeScript and the subset, Rust generation and (with `jsi`) the C/JSI boundary. Used by `compile`/`build`
 * (all the app's files) and by `analyze` (one file). `emitted` only if there were no errors before the boundary.
 */
export function validate(
  files: string[],
  opts: { jsi: boolean; texts?: Map<string, string>; root?: string },
): { diagnostics: Diagnostic[]; program: ts.Program; emitted?: ReturnType<typeof emitRust> } {
  const { program, diagnostics } = loadProgram(files, opts.texts);
  const prevPre = [...diagnostics, ...checkSubset(program)];
  if (prevPre.length) return { diagnostics: prevPre, program };
  const r = emitRust(program, { root: opts.root });
  if (r.diagnostics.length) return { diagnostics: r.diagnostics, program };
  return { diagnostics: opts.jsi ? checkFfi(r.exports) : [], program, emitted: r };
}

/**
 * Validates a .xtr.ts with the same rules as `cli.ts compile --jsi` (plus TSN044, which is Babel/Metro only).
 * `stores`: the stores the file declares (and so exports), with what each public member reads and writes (effects.ts)
 * and what `persist` saves (shape.ts); a store imported from another file is wired in its own file. `storeFns`: the exported functions of the file that take
 * a store (also one imported, or renamed), with the positions of those parameters and, for each, 1 if the function
 * surely changes that store (a selector that calls it is an error).
 */
export function analyze(filename: string, src: string): {
  diagnostics: Diagnostic[];
  exports: ExportedFn[];
  importedClasses: boolean;
  json?: ReturnType<typeof jsonJsOf>;
  stores: { name: string; meta: StoreMeta; persist: StoreShape }[];
  storeFns: { name: string; params: number[]; sure: (0 | 1)[]; copy?: 1 }[];
  tables: TableSite[];
  /** The other *.xtr.ts files of its program (what it imports, transitively), with the text read: the output depends on them. */
  imported: { file: string; text: string }[];
} {
  const v = validate([filename], { jsi: true, texts: new Map([[filename, src]]) });
  const self = v.program.getSourceFile(filename);
  const imported = v.program.getSourceFiles().filter((f) => f !== self && isXtr(f.fileName)).map((f) => ({ file: f.fileName, text: f.text }));
  // The *.xtr.ts files it imports join the program: their own analysis reports their errors; here, one per import.
  const diagnostics = fromThisFile(v.program, filename, v.diagnostics);
  if (!v.emitted) return { diagnostics, exports: [], importedClasses: false, stores: [], storeFns: [], tables: [], imported };
  const sf = v.program.getSourceFile(filename);
  const exports = v.emitted.exports.filter((f) => f.loc.file === filename);
  const { classes } = v.emitted;
  // By the names of the file's own declarations (the emitted program may be a rewritten copy of it: generics.ts).
  const checker = v.program.getTypeChecker();
  const stores: { name: string; meta: StoreMeta; persist: StoreShape }[] = [];
  const copies = sf ? rowCopies(checker, sf) : undefined;
  for (const s of sf?.statements ?? []) {
    if (!ts.isClassDeclaration(s) || !s.name || !extendsStore(checker, s)) continue;
    const c = classes.get(s.name.text);
    if (!c?.isStore) continue;
    const meta = storeEffects(c, classes);
    // A member that returns a row of a table as the plain record: its result is a copy in JavaScript too (store.ts).
    for (const k of copies?.members.get(c.name) ?? []) if (meta[k]) meta[k] = [meta[k][0], meta[k][1], meta[k][2], 1];
    // What `persist` saves (shape.ts), with the checker of the program the classes were compiled from.
    stores.push({ name: c.name, meta, persist: storeShape(c, emittedChecker()) });
  }
  return {
    diagnostics: [...diagnostics, ...exportDefault(v.program, filename)],
    exports,
    importedClasses: !!sf && importsClasses(v.program, sf),
    // The check for each JSON.parse in the JavaScript version of the file (json.ts).
    json: jsonJsOf(v.emitted.json, filename),
    stores,
    // The members of a class (`cls`) are not functions: those of a store are in `stores`.
    storeFns: exports.flatMap((f) => {
      const params = f.cls ? [] : storeParams(f, classes);
      if (!params.length || !sf) return [];
      const fn = { name: f.name, params, sure: storeWrites(sf, f.name, params, classes, checker) };
      return [copies?.fns.has(f.name) ? { ...fn, copy: 1 as const } : fn];
    }),
    tables: sf ? tableSites(sf, classes) : [],
    imported,
  };
}

/**
 * A `new Table…(…)` of the file (the initializer of a table field of a store) and the shape of its rows, for the
 * JavaScript twin (`__storeTable(fields, key, ints)`, store/index.cjs): the fields in declaration order, the key, and the
 * fields that are i32 (their -0 is stored as 0, as natively). `ini`/`end`: the whole `new` expression, which
 * transform.ts replaces.
 */
export type TableSite = { ini: number; end: number; fields: string[]; key: string; ints: string[] };

function tableSites(sf: ts.SourceFile, classes: ReturnType<typeof emitRust>['classes']): TableSite[] {
  const out: TableSite[] = [];
  const before = STORE_NAMES.types;
  STORE_NAMES.types = storeNames(sf);
  try {
    for (const s of sf.statements) {
      if (!ts.isClassDeclaration(s) || !s.name) continue;
      const c = classes.get(s.name.text);
      for (const m of s.members) {
        if (!ts.isPropertyDeclaration(m) || !m.initializer) continue;
        let ini = m.initializer;
        while (ts.isParenthesizedExpression(ini)) ini = ini.expression;
        if (!isNewTable(ini)) continue;
        const t = c?.fields.find((f) => f.key === m.name.getText(sf))?.ty;
        if (!isTable(t)) continue;
        const fields = t.table.fields.map((f) => f.name);
        const ints = t.table.fields.filter((f) => (isOpt(f.ty) ? f.ty.opt : f.ty) === 'i32').map((f) => f.name);
        out.push({ ini: ini.getStart(sf), end: ini.getEnd(), fields, key: t.key, ints });
      }
    }
  } finally {
    STORE_NAMES.types = before;
  }
  return out;
}

/**
 * The diagnostics of `filename` and, for each of its imports of a *.xtr.ts with errors (or that imports one with errors),
 * a TSN100 on the import.
 */
function fromThisFile(program: ts.Program, filename: string, diags: Diagnostic[]): Diagnostic[] {
  const ownList = diags.filter((d) => d.file === filename || d.file === '');
  const foreign = diags.filter((d) => d.file !== filename && d.file !== '');
  if (!foreign.length) return ownList;
  const sf = program.getSourceFile(filename);
  if (!sf) return diags;
  const withErrors = new Set(foreign.map((d) => d.file));
  const ignore: Diagnostic[] = [];
  // A file with errors, or one that imports (also indirectly) a file with errors.
  const broken = (f: ts.SourceFile, seen = new Set<ts.SourceFile>()): string | undefined => {
    if (seen.has(f)) return undefined;
    seen.add(f);
    if (withErrors.has(f.fileName)) return f.fileName;
    for (const i of importsOf(program, f, ignore)) {
      const r = i.target && broken(i.target, seen);
      if (r) return r;
    }
    return undefined;
  };
  const extra: Diagnostic[] = [];
  for (const i of importsOf(program, sf, ignore)) {
    const r = i.target && broken(i.target);
    if (!r) continue;
    const { line, character } = sf.getLineAndCharacterOfPosition(i.decl.moduleSpecifier!.getStart(sf));
    const n = foreign.filter((d) => d.file === r).length;
    extra.push({ file: filename, line: line + 1, col: character + 1, code: 'TSN100', message: `${r === i.target!.fileName ? `"${i.spec}"` : `"${i.spec}" imports ${r}, which`} has ${n} ${n === 1 ? 'error' : 'errors'} of its own: fix ${n === 1 ? 'it' : 'them'} first` });
  }
  return [...ownList, ...extra];
}

function exportDefault(program: ts.Program, filename: string): Diagnostic[] {
  const sf = program.getSourceFile(filename);
  if (!sf) return [];
  return sf.statements
    .filter((s) => ts.isFunctionDeclaration(s) && s.modifiers?.some((m) => m.kind === ts.SyntaxKind.DefaultKeyword))
    .map((s) => {
      const { line, character } = sf.getLineAndCharacterOfPosition(s.getStart(sf));
      return { file: filename, line: line + 1, col: character + 1, code: 'TSN044', message: '`export default` is not supported in a .xtr.ts file: use a named export (it is the name in global.__xtr)' };
    });
}
