// The fix for TSN090 (and for TSN061 on a constructor parameter with a modifier) for the xtrjs/subset rule: the
// field of an exported class becomes `#private`, along with all its uses inside the class.
//
// Uses are found with TypeScript's checker (the field's symbol), not by text. There is no fix if it cannot be
// complete: a use outside the class body, `obj['x']` or any string `'x'` that could name it (`in`, indexed
// types), a destructuring or an object literal with the class's type, `delete obj.x`, a `#x` that already
// exists in the class, `static`, decorators or other modifiers that `#x` does not allow.
//
// Automatic (`eslint --fix`) only for `private`: TypeScript already forbids using it outside the class, so the change
// inside it is everything. `protected` (a subclass in the app's JavaScript may read it) and public fields (the app's
// code, which is not in this program, may read them) are a suggestion: the editor offers it as a quick fix,
// and whoever applies it decides.
import { resolve } from 'node:path';
import ts from 'typescript';
import type { Diagnostic } from '../compiler/diagnostics.ts';
import { loadProgram } from '../compiler/frontend.ts';

const K = ts.SyntaxKind;

export type Change = { start: number; end: number; text: string };
export type Fix = {
  /** The quick fix title: "Make `x` a #private field". */
  title: string;
  /** Applied with `eslint --fix` (otherwise only as an editor suggestion). */
  automatic: boolean;
  changes: Change[];
};

const cache = new Map<string, { text: string; fixes: Map<string, Fix | null> }>();

/** Can this diagnostic have a fix? (TSN090, or TSN061 on a parameter with `private`/`public`/…). */
export function candidate(d: Diagnostic): boolean {
  return d.code === 'TSN090' || (d.code === 'TSN061' && d.message.startsWith('parameter properties'));
}

/** The fix for a diagnostic in `file` (with text `text`), or `undefined` if there is no complete and safe one. */
export function fix(file: string, text: string, d: Diagnostic): Fix | undefined {
  if (!candidate(d)) return undefined;
  const abs = resolve(file);
  let c = cache.get(abs);
  if (!c || c.text !== text) {
    c = { text: text, fixes: new Map() };
    cache.set(abs, c);
  }
  const key = `${d.code}:${d.line}:${d.col}`;
  if (!c.fixes.has(key)) {
    let r: Fix | null = null;
    try {
      r = calculate(abs, text, d) ?? null;
    } catch {
      r = null;
    }
    c.fixes.set(key, r);
  }
  return c.fixes.get(key) ?? undefined;
}

// The file's program, keyed by text: several diagnostics on the same text share it.
let last: { file: string; text: string; program: ts.Program; checker: ts.TypeChecker } | undefined;
function buildProgram(file: string, text: string) {
  if (!last || last.file !== file || last.text !== text) {
    const { program, checker } = loadProgram([file], new Map([[file, text]]));
    last = { file, text, program, checker };
  }
  return last;
}

function hasMod(n: ts.Node, k: ts.SyntaxKind): boolean {
  return ts.canHaveModifiers(n) && (ts.getModifiers(n) ?? []).some((m) => m.kind === k);
}

function calculate(file: string, text: string, d: Diagnostic): Fix | undefined {
  const { program, checker } = buildProgram(file, text);
  const sf = program.getSourceFile(file);
  if (!sf) return undefined;
  const lines = sf.getLineStarts();
  if (d.line < 1 || d.line > lines.length) return undefined;
  const pos = lines[d.line - 1] + d.col - 1;
  // The diagnostic's node: the field declaration or the parameter that starts there.
  let decl: ts.PropertyDeclaration | ts.ParameterDeclaration | undefined;
  (function search(n: ts.Node) {
    if (decl || pos < n.pos || pos >= n.end) return;
    if ((ts.isPropertyDeclaration(n) || ts.isParameter(n)) && n.getStart(sf) === pos) {
      decl = n;
      return;
    }
    ts.forEachChild(n, search);
  })(sf);
  if (!decl || !ts.isIdentifier(decl.name)) return undefined;
  const parameter = ts.isParameter(decl);
  const cls = parameter ? decl.parent.parent : decl.parent;
  if (parameter && !ts.isConstructorDeclaration(decl.parent)) return undefined;
  if (!ts.isClassDeclaration(cls) || !hasMod(cls, K.ExportKeyword) || cls.heritageClauses?.length) return undefined;
  if (ts.getDecorators(decl)?.length) return undefined;
  // Only modifiers that `#x` allows (or that get removed): no static, declare, abstract, accessor or override.
  const mods = ts.getModifiers(decl) ?? [];
  if (mods.some((m) => ![K.PrivateKeyword, K.ProtectedKeyword, K.PublicKeyword, K.ReadonlyKeyword].includes(m.kind))) return undefined;
  if (parameter && ((decl as ts.ParameterDeclaration).dotDotDotToken || !mods.length)) return undefined;
  if (!parameter && (decl as ts.PropertyDeclaration).exclamationToken) return undefined;
  const name = decl.name.text;
  const privName = `#${name}`;
  // A #x that already exists in the class (field, method or accessor).
  if (cls.members.some((m) => m.name && ts.isPrivateIdentifier(m.name) && m.name.text === privName)) return undefined;
  const symbol = parameter
    ? checker.getSymbolsOfParameterPropertyDeclaration(decl as ts.ParameterDeclaration, name).find((s) => s.flags & ts.SymbolFlags.Property)
    : checker.getSymbolAtLocation(decl.name);
  if (!symbol) return undefined;
  // By declaration: the checker may give another (transient) symbol for the same field, e.g. in `another.x`. The
  // parameter of `constructor(private x: T)` shares the declaration with the field, but is not a property.
  const isTarget = (s: ts.Symbol | undefined) => s !== undefined && (s === symbol || (!!(s.flags & ts.SymbolFlags.Property) && (s.declarations ?? []).includes(decl!)));
  const hasTheField = (t: ts.Type | undefined) => !!t && (t.isUnionOrIntersection() ? t.types : [t]).some((x) => isTarget(x.getProperty(name)));
  const inside = (n: ts.Node) => n.getStart(sf) >= cls.members.pos && n.getEnd() <= cls.members.end;

  const changes: Change[] = [];
  // Every occurrence of the name in the program's files (the file and what it imports; not .d.ts files).
  for (const f of program.getSourceFiles()) {
    if (f.isDeclarationFile) continue;
    let ok = true;
    (function visit(n: ts.Node) {
      if (!ok) return;
      if ((ts.isIdentifier(n) || ts.isStringLiteralLike(n)) && n.text === name && !(f === sf && n === decl!.name)) {
        if (ts.isStringLiteralLike(n)) {
          // `obj['x']`, `'x' in obj`, `C['x']`…: rejected, unless the string is a module name.
          if (!(ts.isImportDeclaration(n.parent) || ts.isExportDeclaration(n.parent) || ts.isExternalModuleReference(n.parent))) ok = false;
        } else if (!usage(n, f)) ok = false;
      }
      ts.forEachChild(n, visit);
    })(f);
    if (!ok) return undefined;
  }

  /** Is this occurrence acceptable? If it is a use of the field inside the class, adds its edit. */
  function usage(id: ts.Identifier, f: ts.SourceFile): boolean {
    const p = id.parent;
    if (ts.isPropertyAccessExpression(p) && p.name === id) {
      if (!isTarget(checker.getSymbolAtLocation(id))) return !hasTheField(checker.getTypeAtLocation(p.expression));
      // `delete obj.#x` and `obj?.#x` are not valid.
      if (f !== sf || !inside(p) || ts.isDeleteExpression(p.parent) || ts.isOptionalChain(p)) return false;
      changes.push({ start: id.getStart(sf), end: id.getEnd(), text: privName });
      return true;
    }
    // Destructuring (`const { x } = this`, `{ x: a } = obj`) of the class's type.
    if (ts.isBindingElement(p) && (p.propertyName === id || (!p.propertyName && p.name === id))) {
      return !hasTheField(checker.getTypeAtLocation(p.parent));
    }
    // An object literal used as the class (`const c: C = { x: 1, … }`) or that destructures it (`({ x } = obj)`).
    if ((ts.isPropertyAssignment(p) || ts.isShorthandPropertyAssignment(p)) && p.name === id) {
      const lit = p.parent;
      const assigns = ts.isBinaryExpression(lit.parent) && lit.parent.operatorToken.kind === K.EqualsToken && lit.parent.left === lit;
      return !hasTheField(checker.getContextualType(lit)) && !hasTheField(checker.getTypeAtLocation(lit)) && !(assigns && hasTheField(checker.getTypeAtLocation(lit.parent.right)));
    }
    // Anywhere else (a variable, a parameter, `typeof c.x`, `import { x }`…): only if it is a different symbol.
    return !isTarget(checker.getSymbolAtLocation(id));
  }

  // The declaration.
  const ro = mods.some((m) => m.kind === K.ReadonlyKeyword) ? 'readonly ' : '';
  if (parameter) {
    const p = decl as ts.ParameterDeclaration;
    const ctor = p.parent as ts.ConstructorDeclaration;
    if (!ctor.body) return undefined;
    // `private x: T` → `x: T` in the parameters; `#x: T;` before the constructor; `this.#x = x;` at the start of the body.
    changes.push({ start: p.getStart(sf), end: p.name.getStart(sf), text: '' });
    if (!p.type) return undefined;
    const fieldType = p.questionToken ? `${inParens(p.type, sf)} | undefined` : p.type.getText(sf);
    const ini = ctor.getStart(sf);
    const indent = lineStarts(text, ini) ? indentOf(text, ini) : '';
    changes.push({ start: ini - indent.length, end: ini - indent.length, text: `${indent}${ro}${privName}: ${fieldType};${lineStarts(text, ini) ? '\n' : ' '}` });
    const assignment = `this.${privName} = ${name};`;
    const first = ctor.body.statements[0];
    if (first && lineStarts(text, first.getStart(sf))) {
      const s = indentOf(text, first.getStart(sf));
      const i = first.getStart(sf) - s.length;
      changes.push({ start: i, end: i, text: `${s}${assignment}\n` });
    } else {
      const i = ctor.body.getStart(sf) + 1;
      changes.push({ start: i, end: i, text: ` ${assignment}${first ? '' : ' '}` });
    }
  } else {
    const pd = decl as ts.PropertyDeclaration;
    const end = pd.questionToken ? pd.questionToken.getEnd() : pd.name.getEnd();
    changes.push({ start: pd.getStart(sf), end, text: `${ro}${privName}` });
    if (pd.questionToken) {
      if (!pd.type) return undefined;
      changes.push({ start: pd.type.getStart(sf), end: pd.type.getEnd(), text: `${inParens(pd.type, sf)} | undefined` });
    }
  }
  changes.sort((a, b) => a.start - b.start);
  for (let i = 1; i < changes.length; i++) if (changes[i].start < changes[i - 1].end) return undefined;
  const automatic = mods.some((m) => m.kind === K.PrivateKeyword);
  return { title: `Make \`${name}\` a #private field`, automatic, changes };
}

/** The type, in parentheses if `T | undefined` would change it (`() => T`, `A extends B ? C : D`…). */
function inParens(t: ts.TypeNode, sf: ts.SourceFile): string {
  const s = t.getText(sf);
  return ts.isFunctionTypeNode(t) || ts.isConstructorTypeNode(t) || ts.isConditionalTypeNode(t) ? `(${s})` : s;
}

/** The spaces and tabs right before `pos`. */
function indentOf(text: string, pos: number): string {
  let i = pos;
  while (i > 0 && (text[i - 1] === ' ' || text[i - 1] === '\t')) i--;
  return text.slice(i, pos);
}

/** Is there only indentation between the start of the line and `pos`? */
function lineStarts(text: string, pos: number): boolean {
  let i = pos;
  while (i > 0 && (text[i - 1] === ' ' || text[i - 1] === '\t')) i--;
  return i === 0 || text[i - 1] === '\n';
}
