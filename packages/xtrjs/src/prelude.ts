// The XTR prelude outside *.xtr.ts files (TSN150, docs/errors/TSN150.md). types/prelude.d.ts declares i32 and f64
// (types and functions) for the whole app, so `i32(x)` in App.tsx passes tsc; but only *.xtr.ts files get the
// functions (xtrjs/babel and xtrjs/vitest append them to the module), and in a regular file it throws
// `ReferenceError: i32 is not defined` at run time. Types are erased, so `x: i32` is fine in any file.
//
// Shared by the three checks, with the same message and the same locations:
//   - xtrjs/babel (Metro in Debug and Release, Jest) and the xtrjs/metro transformer: with Babel's scope (../babel.cjs);
//   - xtrjs/vitest: with TypeScript (preludeUses, here);
//   - the ESLint rule xtrjs/no-prelude-outside: with ESLint's scope (./eslint/index.cjs).
import ts from 'typescript';
import { isXtr, type Diagnostic } from './compiler/index.ts';

/** The prelude's value names that only exist in a *.xtr.ts (console and setTimeout exist everywhere). */
export const PRELUDE_VALUES: readonly string[] = ['i32', 'f64'];

export const PRELUDE_CODE = 'TSN150';

/** The error heading for a bundler or Jest: XtrSubsetError appends "… (2 errors)". */
export const PRELUDE_TITLE = 'the XTR prelude is used outside a *.xtr.ts file';

const ALTERNATIVE: Record<string, string> = { i32: 'Math.trunc(x) or `x | 0`', f64: 'Number(x) (or the number itself)' };

/** The message for a value use: `callCode` for `i32(x)`, otherwise a bare `i32` (`const f = i32`, `typeof i32`). */
export function preludeMessage(name: string, callCode: boolean): string {
  return (
    `\`${name}${callCode ? '()' : ''}\` exists only in *.xtr.ts files (XTR prelude): in this file it throws ` +
    `\`ReferenceError: ${name} is not defined\` at run time. Use ${ALTERNATIVE[name]}, ` +
    `import { ${name} } from 'xtrjs/runtime', or move this code into a *.xtr.ts file (as a type, \`${name}\` is fine here)`
  );
}

/** Should this file be checked? Regular JS/TS files; not *.xtr.ts, .d.ts or node_modules files. */
export function checkFile(filename: string | undefined): boolean {
  if (filename == null) return true;
  return !isXtr(filename) && !/\.d\.[cm]?ts$/.test(filename) && !/[\\/]node_modules[\\/]/.test(filename);
}

const NAMES = new Set(PRELUDE_VALUES);

/** For xtrjs/vitest (no Babel): value uses of i32/f64 that reach the global, found with TypeScript. */
export function preludeUses(filename: string, code: string): Diagnostic[] {
  if (!checkFile(filename) || !/\b(?:i32|f64)\b/.test(code)) return [];
  const kind = /\.tsx$/.test(filename) ? ts.ScriptKind.TSX : /\.[cm]?ts$/.test(filename) ? ts.ScriptKind.TS : /\.jsx$/.test(filename) ? ts.ScriptKind.JSX : ts.ScriptKind.JS;
  const sf = ts.createSourceFile(filename, code, ts.ScriptTarget.Latest, true, kind);
  let checker: ts.TypeChecker | undefined;
  const out: Diagnostic[] = [];
  const visit = (n: ts.Node): void => {
    // Types and `declare` declarations are erased: whatever is inside does not run.
    if (isType(n) || withDeclare(n)) return;
    if (ts.isImportDeclaration(n) || (ts.isExportDeclaration(n) && (n.moduleSpecifier || n.isTypeOnly))) return;
    if (ts.isIdentifier(n) && NAMES.has(n.text) && isReference(n)) {
      checker ??= buildProgram(sf).getTypeChecker();
      if (!declared(checker, n)) {
        const { line, character } = sf.getLineAndCharacterOfPosition(n.getStart(sf));
        const callCode = (ts.isCallExpression(n.parent) || ts.isNewExpression(n.parent)) && n.parent.expression === n;
        out.push({ file: filename, line: line + 1, col: character + 1, code: PRELUDE_CODE, message: preludeMessage(n.text, callCode) });
      }
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return out;
}

/** A type node (or a declaration that is types only); `class A extends B` is a value. */
function isType(n: ts.Node): boolean {
  if (ts.isInterfaceDeclaration(n) || ts.isTypeAliasDeclaration(n)) return true;
  if (ts.isHeritageClause(n)) return n.token === ts.SyntaxKind.ImplementsKeyword || ts.isInterfaceDeclaration(n.parent);
  if (ts.isExpressionWithTypeArguments(n)) return false;
  return ts.isTypeNode(n);
}

/** Is the identifier a read of a variable (and not a property, declaration or label name)? */
function isReference(id: ts.Identifier): boolean {
  const p = id.parent;
  if (ts.isPropertyAccessExpression(p)) return p.expression === id;
  if (ts.isQualifiedName(p) || ts.isMetaProperty(p)) return false;
  if (ts.isShorthandPropertyAssignment(p)) return true;
  if (ts.isExportSpecifier(p)) return !p.isTypeOnly && (p.propertyName ?? p.name) === id;
  if (ts.isJsxAttribute(p)) return false;
  if (ts.isJsxOpeningElement(p) || ts.isJsxSelfClosingElement(p) || ts.isJsxClosingElement(p)) return false; // <i32 /> is a tag
  if (ts.isBindingElement(p)) return p.initializer === id;
  if (ts.isLabeledStatement(p) || ts.isBreakOrContinueStatement(p)) return false;
  // The name of a declaration (variable, function, class, parameter, member, property, import…): the nodes whose
  // `name` is a read (`o.x`, `export { x }`, JSX attributes) are already handled above.
  if ((p as { name?: ts.Node }).name === id || (p as { propertyName?: ts.Node }).propertyName === id) return false;
  return true;
}

/** Does the file declare it (import, function, variable, parameter…), not counting `declare` declarations? */
function declared(checker: ts.TypeChecker, id: ts.Identifier): boolean {
  return checker
    .getSymbolsInScope(id, ts.SymbolFlags.Value | ts.SymbolFlags.Alias)
    .some((s) => s.name === id.text && (s.declarations ?? []).some((d) => !ambient(d)));
}

/** Does the node have the `declare` modifier? */
function withDeclare(n: ts.Node): boolean {
  return ts.canHaveModifiers(n) && (ts.getModifiers(n)?.some((m) => m.kind === ts.SyntaxKind.DeclareKeyword) ?? false);
}

/** Is the declaration in a `declare` context (itself, its variable list or a `declare global/namespace`)? */
function ambient(d: ts.Node): boolean {
  for (let q: ts.Node | undefined = d; q; q = q.parent) if (withDeclare(q)) return true;
  return false;
}

/** A program with only this file (no lib, no imports): its scopes, to know what it declares. */
function buildProgram(sf: ts.SourceFile): ts.Program {
  const host: ts.CompilerHost = {
    getSourceFile: (f) => (f === sf.fileName ? sf : undefined),
    getDefaultLibFileName: () => 'lib.d.ts',
    writeFile: () => {},
    getCurrentDirectory: () => '/',
    getCanonicalFileName: (f) => f,
    useCaseSensitiveFileNames: () => true,
    getNewLine: () => '\n',
    fileExists: (f) => f === sf.fileName,
    readFile: () => undefined,
  };
  return ts.createProgram({ rootNames: [sf.fileName], options: { noLib: true, noResolve: true, allowJs: true, types: [], jsx: ts.JsxEmit.Preserve }, host });
}
