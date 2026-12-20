// Transformation of *.xtr.ts files, shared by the Babel plugin (xtrjs/babel) and the Metro transformer
// (xtrjs/metro). Takes the file name and text and returns the TS text.
import { analyze, help, dependencies, isXtr, fileHash, formatDiagnostic, sourceHash, MIX_JS, type Diagnostic, type ExportedFn } from './compiler/index.ts';
import type { TableSite } from './compiler/xtr-file.ts';
import { STORE_MODULE } from './compiler/store.ts';
import { persistMeta, type StoreShape } from './compiler/shape.ts';
import type { StoreMeta } from '../store/index.d.cts';
import ts from 'typescript';

export { fileHash, isXtr, persistMeta, sourceHash };

/** Error that Metro shows as a TransformError: it uses `loc` for line and column, and `codeFrame` as the code frame. */
export class XtrSubsetError extends Error {
  type = 'XTR';
  loc: { line: number; column: number };
  codeFrame: string;
  diagnostics: Diagnostic[];
  /** How many errors there are, in one line (the message heading for a bundler). */
  summary: string;
  /** `title`: the heading (without the count); by default, the subset one. The prelude outside a *.xtr.ts gives its own. */
  constructor(diagnostics: Diagnostic[], src: string, title = 'the file is outside the XTR subset') {
    const n = diagnostics.length;
    const summary = `${title} (${n} ${n === 1 ? 'error' : 'errors'})`;
    super(`${summary}:\n${diagnostics.map(formatDiagnostic).join('\n')}`);
    this.summary = n > 5 ? `${summary}; the first 5:` : summary;
    this.name = 'XtrSubsetError';
    this.diagnostics = diagnostics;
    const d = diagnostics[0];
    this.loc = { line: d.line, column: d.col - 1 }; // Babel/Metro: 0-based column
    this.codeFrame = fragment(src, diagnostics);
  }
}

/**
 * For Metro and Expo: the message becomes the heading followed by the annotated errors, and `codeFrame` is
 * emptied. The terminal shows message and code frame (so each error appears once) and the phone's red
 * screen (LogBox) only the message, which it recognises by the format of a Babel error with a code frame
 * ("path: message\n> 14 | …") and shows with its code.
 */
export function forBundler(e: XtrSubsetError): XtrSubsetError {
  e.message = `${e.summary}\n${e.codeFrame}`;
  e.codeFrame = '';
  return e;
}

function fragment(src: string, diags: Diagnostic[]): string {
  const lines = src.split('\n');
  const width = String(Math.max(...diags.map((d) => d.line))).length;
  return diags
    .slice(0, 5)
    .map((d) => {
      const text = lines[d.line - 1] ?? '';
      const h = help(d.code);
      const margin = `  ${' '.repeat(width)} | `;
      return `> ${String(d.line).padStart(width)} | ${text}\n${margin}${' '.repeat(Math.max(0, d.col - 1))}^ ${d.code} ${d.message}${h ? `\n${margin}help: ${h}` : ''}`;
    })
    .join('\n');
}

/** Marker for already transformed text (if xtrjs/metro and xtrjs/babel are both used, only one transforms). */
export const MARK = '/*xtr:transformed*/';

// Module-local f64() and i32() (function declarations are hoisted): the same as types/runtime.ts.
const RUNTIME =
  MARK + ';function f64(x: number): number { return x; } function i32(x: number): number { return Number.isNaN(x) ? 0 : Math.max(-2147483648, Math.min(2147483647, Math.trunc(x))) + 0; }';

/**
 * Returns the TS text Babel should compile, or `null` if the file is not a .xtr.ts (left untouched).
 * With `dev` (Jest and other tools), the code as is (plus f64/i32 at the end); without it (Metro bundles,
 * Debug and Release), the wrapper with a JS fallback. In both, every `JSON.parse` checks the type the way native
 * code does (withCheckedJson).
 * Throws XtrSubsetError if the file does not conform to the subset (in both modes).
 */
export function transformSource(filename: string, src: string, opts: { dev: boolean; imported?: (files: { file: string; text: string }[]) => void }): string | null {
  if (!isXtr(filename) || src.includes(MARK)) return null;
  const { diagnostics, exports, importedClasses, json, stores, storeFns, tables, imported } = analyze(filename, src);
  if (diagnostics.length) throw new XtrSubsetError(diagnostics, src);
  // The other *.xtr.ts files the text was made from (shapes, checked JSON, fingerprints): xtrjs/metro records them, so
  // that its cache does not serve this text once one of them changes (metro/imports.cjs).
  opts.imported?.(imported);
  // All keep every position: the tables are rewritten first, on the original text (their sites are its offsets); the
  // accessors of the stores go last, at the end of a line or after a class's last member.
  const withTables = tables.length ? withTableShapes(src, tables) : src;
  const withJson = json ? withCheckedJson(filename, withTables, json.sites) : withTables;
  const code = stores.length ? withAccessors(filename, withJson, stores) : withJson;
  const queue = (src.endsWith('\n') ? '' : '\n') + RUNTIME + (json ? '\n' + json.codeOf : '') + (tables.length ? '\n' + tableClasses(tables) : '');
  const wired: Wiring = { stores, storeFns };
  if (opts.dev) return code + queue + debugWiring(wired);
  return wrapper(filename, code, exports, importedClasses, fileHash(src, stores.length > 0), wired) + queue;
}

/** The stores the file declares (with what each member reads and writes, and what `persist` saves) and its exported functions that take stores. */
type StoreOfFile = { name: string; meta: StoreMeta; persist: StoreShape };
type Wiring = { stores: StoreOfFile[]; storeFns: { name: string; params: number[]; sure: (0 | 1)[]; copy?: 1 }[] };

/** The arguments of `__xtrSF` after the function: the positions of its stores, whether it surely changes each, and 1 if it returns a row as the plain record. */
const storeArgs = (f: { params: number[]; sure: (0 | 1)[]; copy?: 1 }) => `${JSON.stringify(f.params)}, ${JSON.stringify(f.sure)}${f.copy ? ', 1' : ''}`;

/**
 * The core of `xtrjs/store` (store/index.cjs), under names of its own. The app's code already imports `xtrjs/store` (the
 * file's `import { Store }`, or the file that declares the store it takes), so the bundler resolves it from the app.
 */
const STORE_IMPORT = `import { Store as __xtrStore, __storeClass as __xtrSC, __storeFunction as __xtrSF } from '${STORE_MODULE}';`;

/**
 * `__xtrSC(Cart, {…}, […]);`: wraps the members of the class in place (once: on the class the module exports), and gives
 * it what `persist` saves (`persistMeta`).
 */
const storeClass = (name: string, s: StoreOfFile) => `__xtrSC(${name}, ${JSON.stringify(s.meta)}, ${persistMeta(s.persist)});`;

/** The key of a store class's accessor (a static method): `Symbol.for`, so that store/index.cjs finds it without an import. */
const ACCESSOR = "static [Symbol.for('xtr.io')]";

/**
 * Each store class gets a static method that reads its saved fields (`#private` ones too: only code inside the class can)
 * in declaration order, or sets all of them from an array: `[s.#a, s.#b] = v` (store/index.cjs, `__storePersist`). It goes
 * at the end of the line that opens the class body when nothing else is on it, so nothing moves; otherwise (a class on
 * one line, a comment after its `{`) right after the last member and a `;`, where only what follows it on that line
 * moves (a comment after the member stays after the accessor).
 */
function withAccessors(filename: string, src: string, stores: StoreOfFile[]): string {
  const sf = ts.createSourceFile(filename, src, ts.ScriptTarget.ES2022, true);
  const changes: { at: number; text: string }[] = [];
  for (const s of sf.statements) {
    if (!ts.isClassDeclaration(s) || !s.name) continue;
    const store = stores.find((x) => x.name === s.name!.text);
    if (!store) continue;
    const list = store.persist.fields.map(([k]) => `s.${k}`).join(', ');
    const text = ` ${ACCESSOR}(s: any, v?: any): any { return v ? [${list}] = v : [${list}]; }`;
    const open = s.members.pos;
    const eol = /\r?\n|\r|$/.exec(src.slice(open))!;
    const rest = src.slice(open, open + eol.index);
    const last = s.members[s.members.length - 1];
    // After a member, a `;` first: a field may end without one (`#a: i32 = 0 }`), and an empty member is valid.
    if (/^[ \t]*$/.test(rest)) changes.push({ at: open + eol.index, text });
    else changes.push({ at: last ? last.end : open, text: last ? `;${text}` : text });
  }
  let out = src;
  for (const c of changes.sort((a, b) => b.at - a.at)) out = out.slice(0, c.at) + c.text + out.slice(c.at);
  return out;
}

/**
 * Jest, Vitest and other tools (`dev`): the stores' members are wrapped in place and each exported function that takes a
 * store is replaced by its wrapper, so that, as in Release, one call notifies once at the end. Assigning the function's own
 * binding updates the export with ES modules (a live binding) and with Babel's and TypeScript's CommonJS (both rewrite the
 * assignment to also set `exports.<name>`). Nothing for a file without stores.
 * The output is not meant to be type-checked: it reassigns a function declaration (TS2630).
 */
function debugWiring({ stores, storeFns }: Wiring): string {
  if (!stores.length && !storeFns.length) return '';
  return ['', STORE_IMPORT, ...stores.map((s) => storeClass(s.name, s)), ...storeFns.map((f) => `${f.name} = __xtrSF(${f.name}, ${storeArgs(f)});`)].join('\n');
}

/**
 * Every `JSON.parse` in the file becomes the function that parses the text and checks the type the way native code
 * does (`__xtrP<k>`, generated in compiler/json.ts): `JSON.parse(s) as T` gives the same value or the same TypeError in
 * JavaScript as in native code. The name takes the same space as `JSON.parse` (padded with spaces), so lines and
 * columns do not change; only when it does not fit (more than a thousand sites in one file) does the rest of that line move.
 */
function withCheckedJson(filename: string, src: string, sites: { line: number; col: number; name: string }[]): string {
  const sf = ts.createSourceFile(filename, src, ts.ScriptTarget.ES2022, true);
  const changes: { ini: number; end: number; text: string }[] = [];
  const byPosition = new Map(sites.map((s) => [`${s.line}:${s.col}`, s.name]));
  const visit = (n: ts.Node): void => {
    if (ts.isPropertyAccessExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === 'JSON' && n.name.text === 'parse') {
      const ini = n.getStart(sf);
      const { line, character } = sf.getLineAndCharacterOfPosition(ini);
      const name = byPosition.get(`${line + 1}:${character + 1}`);
      if (name !== undefined) {
        const length = n.getEnd() - ini;
        const text = src.slice(ini, n.getEnd());
        changes.push({ ini, end: n.getEnd(), text: name.length <= length && !/[\r\n]/.test(text) ? name.padEnd(length) : name });
        byPosition.delete(`${line + 1}:${character + 1}`);
      }
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  if (byPosition.size) throw new Error(`xtr: JSON.parse not found in ${filename} at ${[...byPosition.keys()].join(', ')}`);
  let out = src;
  for (const c of changes.sort((a, b) => b.ini - a.ini)) out = out.slice(0, c.ini) + c.text + out.slice(c.end);
  return out;
}

/**
 * Each `new Table<Coin>('id')` becomes `__xT(k)`, a new table of the class of site k, with the shape of its rows
 * (`__storeTable` of xtrjs/store, made at the end of the module by `tableClasses`): the JavaScript twin cannot learn
 * the fields of a type at run time. The call takes the place of the whole `new` expression, whose type arguments and key
 * are erased (the rest becomes spaces and its line breaks stay), so lines and columns do not change: `__xT(k)` fits in
 * the shortest site, `new T('a')`, for k < 1000.
 */
function withTableShapes(src: string, sites: TableSite[]): string {
  let out = src;
  const named = sites.map((s, k) => ({ ...s, name: `__xT(${k})` }));
  for (const s of [...named].sort((a, b) => b.ini - a.ini)) {
    const blank = src.slice(s.ini, s.end).replace(/[^\r\n]/g, ' ');
    // The first stretch of the span without a line break that the call fits in (else at the start, moving that line).
    const at = Math.max(0, blank.search(new RegExp(` {${s.name.length}}`)));
    out = out.slice(0, s.ini) + blank.slice(0, at) + s.name + blank.slice(Math.min(blank.length, at + s.name.length)) + out.slice(s.end);
  }
  return out;
}

/** The classes of the table sites, one per `new Table` with its row shape, and `__xT(k)`, which makes a table of site k. */
function tableClasses(sites: TableSite[]): string {
  return [
    `import { __storeTable as __xtrST } from '${STORE_MODULE}';`,
    `const __xtrTables: any[] = [${sites.map((s) => `__xtrST(${JSON.stringify(s.fields)}, ${JSON.stringify(s.key)}, ${JSON.stringify(s.ints)})`).join(', ')}];`,
    'function __xT(k: number): any { return new __xtrTables[k](); }',
  ].join('\n');
}

/**
 * Custom error classes (`class E extends Error`) thrown by native code reach the bridge as XTR_CUSTOM_ERROR with
 * `{"c":"E","a":[arguments]}`; the bridge calls `globalThis.__xtrMakeError(payload)`, which creates
 * `new E(...arguments)` with the class from the .xtr.ts itself (the same one the JS version would throw: same
 * prototype, `instanceof`, `name`, `message` and fields). Each module registers its classes with `extends` by name
 * (type names are unique across all .xtr.ts files). An f64 arrives as its bits (NaN, -0).
 */
export const ERROR_FACTORY = [
  'function __xtrRegisterErrors(cs: any): void {',
  '  const g: any = globalThis;',
  '  const r: any = g.__xtrErrorClasses != null ? g.__xtrErrorClasses : (g.__xtrErrorClasses = {});',
  '  for (const k in cs) r[k] = cs[k];',
  '  if (g.__xtrMakeError != null) return;',
  '  g.__xtrMakeError = function (p: string): any {',
  '    const d: any = JSON.parse(p);',
  '    const C: any = r[d.c];',
  "    if (typeof C !== 'function') return new Error('[xtr] unknown error class ' + d.c);",
  '    const a: any[] = d.a.map(function (x: any): any {',
  "      if (x[0] === 'u') return undefined;",
  "      if (x[0] === 'n') return null;",
  "      if (x[0] === 'f') { const v = new DataView(new ArrayBuffer(8)); v.setUint32(0, parseInt(x[1].slice(0, 8), 16)); v.setUint32(4, parseInt(x[1].slice(8), 16)); return v.getFloat64(0); }",
  '      return x[1];',
  '    });',
  '    return new C(...a);',
  '  };',
  '}',
].join('\n');

/**
 * JS errors thrown by native code carry their XTR frames (docs/crash-reporting.md): the bridge (withStack in
 * cpp/xtr_jsi.cpp) calls `globalThis.__xtrStack(e, frames, ref)` with the error it is about to throw, the lines
 * `    at areaOf (src/geometry.xtr.ts:12:5)` (where it was created and every call it propagated through) and a
 * `new Error()` created in the native call (its frames: `at areaOf (native)` and its JavaScript caller). The `stack`
 * ends up like Hermes's and V8's (the `String(e)` heading, one line per frame), so Sentry, Crashlytics or Bugsnag read
 * it like any stack. The message, class and fields do not change. Frames of the custom-error factory do not appear.
 */
export const STACK_ERRORS = [
  'function __xtrRegisterStack(): void {',
  '  const g: any = globalThis;',
  '  if (g.__xtrStack != null) return;',
  '  g.__xtrStack = function (e: any, frames: string, ref: any): void {',
  '    const r: string = String(ref.stack);',
  "    const i: number = r.indexOf('\\n');",
  "    let header: string;",
  '    try { header = String(e); } catch (x) { header = String(e.name) + ": " + String(e.message); }',
  "    const stack: string = header + '\\n' + frames + (i < 0 ? '' : r.slice(i));",
  "    try { Object.defineProperty(e, 'stack', { value: stack, writable: true, enumerable: false, configurable: true }); } catch (x) {}",
  '  };',
  '}',
  '__xtrRegisterStack();',
].join('\n');

/** A constructor parameter of the wrapper class: the same name, and the same `length` as the JS class. */
function parameter(p: ts.ParameterDeclaration): string {
  const n = p.name.getText();
  return p.initializer ? `${n}: any = undefined` : p.questionToken ? `${n}?: any` : `${n}: any`;
}

/** The `length` of a JS function with these parameters: those before the first one with a default value. */
function length(ps: readonly ts.ParameterDeclaration[]): number {
  const i = ps.findIndex((p) => p.initializer !== undefined || p.dotDotDotToken !== undefined);
  return i < 0 ? ps.length : i;
}

/**
 * Puts a wrapper class's native methods and accessors on its prototype, the way `class` would: non-enumerable,
 * with the method's name (`path`, `get size`) and `length`. The registry functions receive the instance as
 * `this` (XTR_FN_METHOD).
 */
export const NATIVE_MEMBERS = [
  'function __xtrMembers(p: any, ms: any[]): void {',
  '  for (let i = 0; i < ms.length; i++) {',
  '    const typ: string = ms[i][0], key: string = ms[i][1], f: any = ms[i][2];',
  "    Object.defineProperty(f, 'name', { value: typ === 'm' ? key : typ + ' ' + key, configurable: true });",
  "    Object.defineProperty(f, 'length', { value: ms[i][3], configurable: true });",
  "    if (typ === 'm') {",
  '      Object.defineProperty(p, key, { value: f, writable: true, enumerable: false, configurable: true });',
  '    } else {',
  '      const d: any = Object.getOwnPropertyDescriptor(p, key) || { enumerable: false, configurable: true };',
  '      d[typ] = f;',
  '      Object.defineProperty(p, key, d);',
  '    }',
  '  }',
  '}',
].join('\n');

/**
 * The class the module exports in place of an exported class when native code is present (docs/language.md#exported-classes-state-across-calls): the same
 * name and the same public members (constructor, methods, accessors and static constants, in the same order and with
 * the same `length`). The constructor calls the registry's with the new object (the bridge attaches the Rust instance
 * as native state); the methods and accessors are the registry functions themselves (`this` is the instance).
 */
function nativeClass(sf: ts.SourceFile, c: ts.ClassDeclaration, fns: ExportedFn[], meta: StoreOfFile | undefined): string {
  const name = c.name!.text;
  const reg = (typ: string, key: string) => JSON.stringify(fns.find((f) => f.cls!.typ === typ && f.cls!.key === key)!.name);
  const ctor = c.members.find(ts.isConstructorDeclaration);
  const ps = ctor?.parameters ?? [];
  // A store's native class extends the same `Store` as its JavaScript class (its state, its notices, `instanceof`).
  const body = [`    constructor(${ps.map(parameter).join(', ')}) { ${meta ? 'super(); ' : ''}__c(this${ps.map((p) => `, ${p.name.getText()}`).join('')}); }`];
  const members: string[] = [];
  for (const m of c.members) {
    const isStatic = (ts.canHaveModifiers(m) ? ts.getModifiers(m) : undefined)?.some((x) => x.kind === ts.SyntaxKind.StaticKeyword) ?? false;
    if (ts.isPropertyDeclaration(m) && isStatic) {
      body.push(`    ${m.getText(sf)}`);
      continue;
    }
    if (isStatic || !(ts.isMethodDeclaration(m) || ts.isGetAccessorDeclaration(m) || ts.isSetAccessorDeclaration(m)) || !ts.isIdentifier(m.name)) continue;
    const typ = ts.isGetAccessorDeclaration(m) ? 'get' : ts.isSetAccessorDeclaration(m) ? 'set' : 'm';
    members.push(`[${JSON.stringify(typ)}, ${JSON.stringify(m.name.text)}, __xtrG[${reg(typ, m.name.text)}], ${length(m.parameters)}]`);
  }
  // A store's native save and load (persist-emit.ts), found by `persist` on the class itself: its name may be minified.
  const saves = meta !== undefined && fns.some((f) => f.cls!.typ === 'persist');
  return [
    `const __xtr_${name}: any = !__xtrNative ? ${name} : (function (): any {`,
    `  const __c: any = __xtrG[${reg('new', '')}];`,
    `  class ${name}${meta ? ' extends __xtrStore' : ''} {`,
    ...body,
    '  }',
    `  __xtrMembers(${name}.prototype, [${members.join(', ')}]);`,
    ...(saves ? [`  Object.defineProperty(${name}, Symbol.for('xtr.native'), { value: [__xtrG[${reg('persist', 'save')}], __xtrG[${reg('persist', 'load')}]] });`] : []),
    `  return ${name};`,
    `})(); export { __xtr_${name} as ${name} };`,
    // The members of the class chosen (native or JavaScript), once they are all on its prototype.
    ...(meta ? [storeClass(`__xtr_${name}`, meta)] : []),
  ].join('\n');
}

/** `fingerprint`: the fingerprint of the original file (fileHash; `src` may already contain the checked JSON.parse calls, with different text). */
function wrapper(filename: string, src: string, exports: ExportedFn[], importedClasses: boolean, fingerprint: string, wired: Wiring): string {
  // Removes `export` from every `export function` (and from every exported class that lives in native code) by
  // replacing it with spaces: no position moves.
  const sf = ts.createSourceFile(filename, src, ts.ScriptTarget.ES2022, true);
  const natives = new Set(exports.flatMap((f) => (f.cls ? [f.cls.name] : [])));
  let code = src;
  for (const s of sf.statements) {
    if (!ts.isFunctionDeclaration(s) && !(ts.isClassDeclaration(s) && s.name && natives.has(s.name.text))) continue;
    const m = s.modifiers?.find((x) => x.kind === ts.SyntaxKind.ExportKeyword);
    if (!m) continue;
    const a = m.getStart(sf);
    code = code.slice(0, a) + ' '.repeat(m.getEnd() - a) + code.slice(m.getEnd());
  }
  const name = JSON.stringify(filename.split(/[\\/]/).slice(-2).join('/'));
  // The *.xtr.ts files it imports or re-exports (they all are: the compiler checks it), in order: each one exports its
  // fingerprint including imports (__xtrH), and this file's is the mix of its own with those (closureHash in
  // xtr-file.ts, the same one `build` records). So if an imported file changed after the build, this one uses
  // JavaScript too: its native code would call the old version of the other. An `import type` also counts (the shape
  // of its records), and so does an `export … from` (whoever imports from the barrel depends on what it re-exports).
  const deps = dependencies(sf);
  const ownField = JSON.stringify(fingerprint);
  const storeMeta = new Map(wired.stores.map((s) => [s.name, s]));
  const storeParams = new Map(wired.storeFns.map((f) => [f.name, f]));
  // An exported function that takes stores: the function chosen (native or JavaScript) inside the wrapper that makes the call one action.
  const withStores = (name: string, fn: string): string => (storeParams.has(name) ? `__xtrSF(${fn}, ${storeArgs(storeParams.get(name)!)})` : fn);
  // __xtrN: the classes of this module (and of those it imports) use native code. A module with classes uses native
  // code or JavaScript as a whole (even if the fingerprints match, when the native side lacks a member); a module that
  // imports a class receives its instances in its native code, so it only uses native code if that module does too.
  const lines = [
    ...(storeMeta.size || storeParams.size ? [STORE_IMPORT] : []),
    ...deps.map((d, i) => `import { __xtrH as __xtrD${i} } from ${JSON.stringify(d)};`),
    ...deps.map((d, i) => `import { __xtrN as __xtrM${i} } from ${JSON.stringify(d)};`),
    deps.length ? `;const __xtrDepsN: boolean = [${deps.map((_, i) => `__xtrM${i}`).join(', ')}].every(function (x: any): boolean { return x !== false; });` : ';const __xtrDepsN: boolean = true;',
    deps.length
      ? `;const __xtrG: any = __xtrInstall(); const __xtrH: string = __xtrMix(${ownField} + ':' + [${deps.map((_, i) => `__xtrD${i}`).join(', ')}].join(','));`
      : `;const __xtrG: any = __xtrInstall(); const __xtrH: string = ${ownField};`,
    'export { __xtrH };',
    ...(deps.length ? [`// @ts-ignore\n${MIX_JS}`] : []),
    // global.__xtr is installed by the native module "Xtr" (C++ TurboModule, iOS and Android) with a synchronous
    // install(), the first time a .xtr.ts is evaluated. It is looked up like TurboModuleRegistry.get, without
    // importing react-native: __turboModuleProxy and, in bridgeless mode, nativeModuleProxy. With no module, or if
    // install() returns false (no native code, kill switch), JS. It is tried once per runtime
    // (__xtrInstallTried): the result does not change, and the native side logs a single message.
    'function __xtrInstall(): any {',
    '  const g: any = globalThis;',
    '  if (g.__xtr == null && g.__xtrInstallTried !== true) {',
    '    g.__xtrInstallTried = true;',
    '    try {',
    "      const m: any = typeof g.__turboModuleProxy === 'function' ? g.__turboModuleProxy('Xtr') : g.nativeModuleProxy != null ? g.nativeModuleProxy.Xtr : null;",
    "      if (m != null && typeof m.install === 'function') m.install();",
    '    } catch (e) {',
    `      console.warn("[xtr] " + ${name} + ": the native code could not be installed (" + String(e) + "); using JavaScript.");`,
    '    }',
    '  }',
    '  return g.__xtr;',
    '}',
    // Chosen once, when the module is evaluated. If the native code does not exist, or was compiled from another
    // version of this file, the original JS implementation stays.
    'function __xtrPick(n: string, js: any): any {',
    '  const f = __xtrG == null ? undefined : __xtrG[n];',
    "  if (typeof f !== 'function') return js;",
    ...(importedClasses
      ? [
          '  if (!__xtrDepsN) {',
          `    console.warn("[xtr] " + ${name} + ": a class it imports runs as JavaScript, so \\"" + n + "\\" uses JavaScript too (its native code would get JavaScript instances).");`,
          '    return js;',
          '  }',
        ]
      : []),
    '  if (__xtrG.__hashes == null || __xtrG.__hashes[n] !== __xtrH) {',
    `    console.warn("[xtr] " + ${name} + ": the native \\"" + n + "\\" was built from another version of the file${deps.length ? ' or of a file it imports' : ''}; using JavaScript. Rebuild the app (Xcode or Gradle).");`,
    '    return js;',
    '  }',
    '  return f;',
    '}',
  ];
  // A function with a rest parameter (`...xs: T[]`): the native side receives the Array in its place, so JavaScript
  // calls a function with the same parameters (the same `name` and `length`) that builds it, as the JS function would.
  const withRest = (name: string, native: string): string => {
    const d = sf.statements.find((s): s is ts.FunctionDeclaration => ts.isFunctionDeclaration(s) && s.name?.text === name);
    const ps = d?.parameters ?? [];
    if (!ps.length || !ps[ps.length - 1].dotDotDotToken) return native;
    const fixedOnes = ps.slice(0, -1);
    const rest = ps[ps.length - 1].name.getText(sf);
    const list = [...fixedOnes.map(parameter), `...${rest}: any[]`].join(', ');
    return `(function (__n: any): any { return __n === ${name} ? ${name} : function ${name}(${list}): any { return __n(${[...fixedOnes.map((p) => p.name.getText(sf)), rest].join(', ')}); }; })(${native})`;
  };
  if (natives.size === 0) {
    lines.push(...exports.map((f) => `const __xtr_${f.name} = ${withStores(f.name, withRest(f.name, `__xtrPick(${JSON.stringify(f.name)}, ${f.name})`))}; export { __xtr_${f.name} as ${f.name} };`));
  } else {
    // With exported classes, native code or JavaScript for the whole module: a native instance never reaches a
    // JavaScript method, nor the other way round (docs/language.md#exported-classes-state-across-calls).
    lines.push(
      `const __xtrNative: boolean = ${JSON.stringify(exports.map((f) => f.name))}.every(function (n: string): boolean { return __xtrPick(n, null) != null; });`,
      ...exports.filter((f) => !f.cls).map((f) => `const __xtr_${f.name} = ${withStores(f.name, `__xtrNative ? ${withRest(f.name, `__xtrG[${JSON.stringify(f.name)}]`)} : ${f.name}`)}; export { __xtr_${f.name} as ${f.name} };`),
      NATIVE_MEMBERS,
      ...sf.statements.filter((s): s is ts.ClassDeclaration => ts.isClassDeclaration(s) && !!s.name && natives.has(s.name.text)).map((c) => nativeClass(sf, c, exports.filter((f) => f.cls?.name === c.name!.text), storeMeta.get(c.name!.text))),
    );
  }
  lines.push(`const __xtrN: boolean = ${natives.size ? '__xtrNative && ' : ''}__xtrDepsN; export { __xtrN };`, STACK_ERRORS);
  // Error classes: those with `extends`, except stores.
  const withExtends = sf.statements.filter((s): s is ts.ClassDeclaration => ts.isClassDeclaration(s) && !!s.name && !storeMeta.has(s.name.text) && !!s.heritageClauses?.some((h) => h.token === ts.SyntaxKind.ExtendsKeyword));
  if (withExtends.length) lines.push(ERROR_FACTORY, `__xtrRegisterErrors({ ${withExtends.map((s) => `${JSON.stringify(s.name!.text)}: ${s.name!.text}`).join(', ')} });`);
  return code + (code.endsWith('\n') ? '' : '\n') + lines.join('\n') + '\n';
}
