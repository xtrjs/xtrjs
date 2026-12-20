// Stores (`export class Cart extends Store`, with `Store` from `xtrjs/store`): what one is for the compiler.
//
// `xtrjs/store` is the only module a *.xtr.ts file imports that is not another *.xtr.ts file, and only for `Store`, `Table`,
// `Row` and `Rows` (tables: below):
// `loadProgram` resolves it to store/index.d.cts of this package wherever the file lives, and the imports and the
// fingerprint skip it (modules.ts). A store is emitted in Rust as an ordinary exported class without a parent (`super()`
// makes no code); in JavaScript it keeps its `extends Store`, which is what notifies its subscribers.
//
// TSN151 (by design): a store is created and kept by JavaScript. JavaScript is what notifies, so a store must only
// change through a call that comes from JavaScript to one of its own members, or to an exported function that takes it.
import ts from 'typescript';
import { fileURLToPath } from 'node:url';
import type { Classes } from './classes.ts';
import type { Diagnostic } from './diagnostics.ts';
import { storeNames, xtrSources } from './modules.ts';
import { isExported } from './state.ts';
import { diagAt, isCls, isList, isMap, isOpt, isRec, isSet, isTup, isUni, type Ty } from './types.ts';

export const STORE_MODULE = 'xtrjs/store';

/** The types of `xtrjs/store`, in store/ of the same package (the repository, or the installed package with .js files). */
export const STORE_TYPES = fileURLToPath(new URL('../../store/index.d.cts', import.meta.url));

/** The end of each TSN151 message. */
const KEPT = 'a store is created and kept by JavaScript, which notifies its subscribers when one of its members, called from JavaScript, changes it';

/** `e` is the `Store` imported from `xtrjs/store` (also renamed: `import { Store as Base }`); a class of the file named `Store` is not. */
export function isStoreBase(checker: ts.TypeChecker, e: ts.Expression): boolean {
  if (!ts.isIdentifier(e)) return false;
  const d = checker.getSymbolAtLocation(e)?.declarations?.[0];
  if (!d || !ts.isImportSpecifier(d)) return false;
  const decl = d.parent.parent.parent;
  return ts.isStringLiteral(decl.moduleSpecifier) && decl.moduleSpecifier.text === STORE_MODULE && (d.propertyName ?? d.name).text === 'Store';
}

/** The class declaration extends the `Store` of `xtrjs/store`. */
export function extendsStore(checker: ts.TypeChecker, c: ts.ClassDeclaration): boolean {
  const h = c.heritageClauses?.find((x) => x.token === ts.SyntaxKind.ExtendsKeyword)?.types[0];
  return !!h && isStoreBase(checker, h.expression);
}

/** The type is an instance of a store. */
function isStoreType(checker: ts.TypeChecker, t: ts.Type): boolean {
  return !!t.getSymbol()?.declarations?.some((d) => ts.isClassDeclaration(d) && extendsStore(checker, d));
}

/**
 * Where a type holds a store: itself (`self`), or inside a union (an optional), an array, a tuple, a Map, a Set or
 * another generic type (`inside`). With `deep`, also in the properties of an object literal's type (an inferred local).
 */
function storeIn(checker: ts.TypeChecker, t: ts.Type, deep: boolean, seen: Set<ts.Type> = new Set()): 'self' | 'inside' | undefined {
  if (seen.has(t)) return undefined;
  seen.add(t);
  if (isStoreType(checker, t)) return 'self';
  const any = (xs: readonly ts.Type[]) => (xs.some((x) => storeIn(checker, x, deep, seen)) ? 'inside' : undefined);
  if (t.isUnionOrIntersection()) return any(t.types);
  if (!(t.flags & ts.TypeFlags.Object)) return undefined;
  const o = t as ts.ObjectType;
  if (o.objectFlags & ts.ObjectFlags.Reference) return any(checker.getTypeArguments(o as ts.TypeReference));
  if (deep && o.objectFlags & ts.ObjectFlags.Anonymous && !t.getCallSignatures().length) {
    return any(t.getProperties().map((p) => checker.getTypeOfSymbol(p)));
  }
  return undefined;
}

/** The classes whose instances a value of type `t` may hold: itself, its elements, keys and values, record fields, tuple items and variants. */
function instancesIn(t: Ty, seen: Set<Ty> = new Set()): string[] {
  if (seen.has(t)) return [];
  seen.add(t);
  if (isCls(t)) return [t.cls];
  const inner: Ty[] = isOpt(t) ? [t.opt] : isList(t) ? [t.list] : isSet(t) ? [t.set] : isMap(t) ? [t.map, t.val] : isRec(t) ? t.fields.map((f) => f.ty) : isTup(t) ? t.tup : isUni(t) ? t.vars : [];
  return inner.flatMap((x) => instancesIn(x, seen));
}

/** TSN151: the rules of the stores among `classes` (those of every file) and of their uses in the program. */
export function validateStores(classes: Classes, program: ts.Program, diags: Diagnostic[]): void {
  const checker = program.getTypeChecker();
  const report = (n: ts.Node, message: string) => diags.push(diagAt(n, 'TSN151', `${message}: ${KEPT}`));
  for (const c of new Set(classes.values())) {
    if (c.isStore) {
      const name = c.decl.name ?? c.decl;
      if (!isExported(c)) report(name, `"${c.name}" extends Store without \`export\`: JavaScript could not reach it`);
      if (c.ctor) {
        const supers: ts.CallExpression[] = [];
        (function search(n: ts.Node) {
          if (ts.isCallExpression(n) && n.expression.kind === ts.SyntaxKind.SuperKeyword) supers.push(n);
          ts.forEachChild(n, search);
        })(c.ctor.body!);
        const first = c.ctor.body!.statements[0];
        const ok = !!first && ts.isExpressionStatement(first) && supers.length === 1 && first.expression === supers[0] && supers[0].arguments.length === 0;
        if (!ok) report(supers.find((s) => s !== (first as ts.ExpressionStatement | undefined)?.expression) ?? first ?? c.ctor, `the constructor of the store "${c.name}" must start with \`super()\`, without arguments, and call it only there`);
      }
    }
    // A store as a parameter of an exported class (stores too): natively, a call from that class would change it
    // without going through JavaScript, so nobody would be notified.
    if (!isExported(c)) continue;
    const members = [{ what: `the constructor of "${c.name}"`, params: c.init.params, decl: c.ctor as ts.FunctionLikeDeclaration | undefined }];
    for (const m of c.methods) {
      if (m.key.startsWith('#') || m.typ === 'static') continue;
      members.push({ what: `${m.typ === 'set' ? 'the setter' : 'the method'} "${c.name}.${m.key}"`, params: m.sig.params, decl: m.decl as ts.FunctionLikeDeclaration });
    }
    for (const m of members) {
      for (const [i, p] of m.params.entries()) {
        const at = m.decl?.parameters[i] ?? c.decl.name ?? c.decl;
        const k = isCls(p.ty) ? classes.get(p.ty.cls) : undefined;
        if (k?.isStore) {
          report(at, `${m.what} takes the store "${k.name}": a store is a parameter only of an exported function, or of a #private member or a function of the file that is not exported, because natively a public member of an exported class would change it without JavaScript seeing it`);
          continue;
        }
        // A store owns its state: an instance JavaScript also holds could change outside the store's members.
        const held = c.isStore ? instancesIn(p.ty).find((n) => { const h = classes.get(n); return !!h && !h.isStore && isExported(h); }) : undefined;
        if (held !== undefined) {
          report(at, `${m.what} takes an instance of "${held}", an exported class: JavaScript or another store could change that instance without this store's subscribers knowing; a store owns its state, so pass the instance's data, or take both in an exported function`);
        }
      }
    }
  }
  for (const sf of xtrSources(program)) {
    /** `e` names a store (also one imported from another file). */
    const store = (e: ts.Expression) => {
      let sym = checker.getSymbolAtLocation(e);
      if (sym && sym.flags & ts.SymbolFlags.Alias) sym = checker.getAliasedSymbol(sym);
      return !!sym?.declarations?.some((d) => ts.isClassDeclaration(d) && extendsStore(checker, d));
    };
    const visit = (n: ts.Node) => {
      if (ts.isNewExpression(n) && store(n.expression)) report(n, `\`new ${n.expression.getText(sf)}\` in a *.xtr.ts file: create the store in JavaScript and pass it to an exported function`);
      const h = ts.isClassDeclaration(n) ? n.heritageClauses?.find((x) => x.token === ts.SyntaxKind.ExtendsKeyword)?.types[0] : undefined;
      if (h && store(h.expression)) report(h, `"${(n as ts.ClassDeclaration).name?.text}" extends the store "${h.expression.getText(sf)}": only \`export class X extends Store\` makes a store, and JavaScript would not know which members of the subclass change it`);
      // An annotation (the outermost type node), or the inferred type of a local without one.
      const t = ts.isTypeNode(n) && !ts.isTypeNode(n.parent) && !ts.isHeritageClause(n.parent) ? checker.getTypeFromTypeNode(n) : ts.isVariableDeclaration(n) && !n.type ? checker.getTypeAtLocation(n.name) : undefined;
      if (t) {
        const where = storeIn(checker, t, !ts.isTypeNode(n));
        const owner = ts.isTypeNode(n) ? n.parent : n;
        const field = ts.isPropertyDeclaration(owner) || ts.isPropertySignature(owner);
        const optional = ts.isParameter(owner) && (!!owner.questionToken || !!owner.initializer);
        if (where === 'inside' || (where === 'self' && (field || optional))) {
          report(n, `${field ? 'a field' : 'a value'} of type ${checker.typeToString(t)} holds a store${optional ? ' (an optional parameter)' : ''}: a store is only kept as itself, in a parameter or a local, never inside a field, an array, a map, a record or an optional`);
        }
      }
      ts.forEachChild(n, visit);
    };
    visit(sf);
  }
}

// ---- `Transient<T>` of `xtrjs/store` ----
//
// TSN155 (by design): `Transient<T>` marks a field of a store that `persist` does not save. It is T everywhere else in
// the compiler (types.ts) and leaves nothing in Rust, so it only means something as the whole type of an instance field
// of a store: anywhere else it would look like a promise that nothing keeps.

/**
 * TSN155: every `Transient<…>` of the program is the whole annotation of an instance field of a store (parentheses
 * aside). Returns where a type alias that holds one is used (`file:line`): what the emitter reports there (TSN011 for
 * the alias) follows from that TSN155.
 */
export function validateTransient(program: ts.Program, diags: Diagnostic[]): Set<string> {
  const uses = new Set<string>();
  const sources = xtrSources(program).filter((sf) => [...storeNames(sf).values()].includes('Transient'));
  if (!sources.length) return uses;
  const checker = program.getTypeChecker();
  const aliases = new Set<ts.Symbol>();
  for (const sf of sources) {
    const visit = (n: ts.Node): void => {
      if (ts.isTypeReferenceNode(n) && refKind(checker, n.typeName) === 'Transient') {
        let c: ts.Node = n;
        while (ts.isParenthesizedTypeNode(c.parent)) c = c.parent;
        const p = c.parent;
        const ok = ts.isPropertyDeclaration(p) && p.type === c && !p.modifiers?.some((m) => m.kind === ts.SyntaxKind.StaticKeyword) && ts.isClassDeclaration(p.parent) && extendsStore(checker, p.parent);
        if (!ok) diags.push(diagAt(n, 'TSN155', `\`${n.getText(sf)}\` ${transientPlace(p, c, checker)}: Transient<T> only marks an instance field of a store that \`persist\` does not save, as the field's whole type (\`#cache: Transient<Map<string, f64>> = new Map()\`); anywhere else nothing would keep that promise. Write T`));
        const alias = ts.findAncestor(n, ts.isTypeAliasDeclaration);
        const sym = alias && checker.getSymbolAtLocation(alias.name);
        if (sym) aliases.add(sym);
      }
      ts.forEachChild(n, visit);
    };
    visit(sf);
  }
  if (!aliases.size) return uses;
  for (const sf of xtrSources(program)) {
    const visit = (n: ts.Node): void => {
      if (ts.isTypeReferenceNode(n)) {
        const sym = checker.getSymbolAtLocation(n.typeName);
        const target = sym && sym.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(sym) : sym;
        if (target && aliases.has(target)) uses.add(`${sf.fileName}:${sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1}`);
      }
      ts.forEachChild(n, visit);
    };
    visit(sf);
  }
  return uses;
}

/** Where a misplaced `Transient<…>` is, for TSN155. */
function transientPlace(p: ts.Node, n: ts.Node, checker: ts.TypeChecker): string {
  const alias = ts.findAncestor(n, ts.isTypeAliasDeclaration);
  if (alias) return `in the type alias \`${alias.name.text}\` (write it on the field itself)`;
  if (ts.isPropertyDeclaration(p) && p.type === n) {
    if (p.modifiers?.some((m) => m.kind === ts.SyntaxKind.StaticKeyword)) return 'on a static field, which is a constant, not state';
    return 'on a field of a class that is not a store';
  }
  const field = ts.findAncestor(p, (x) => ts.isPropertyDeclaration(x) || ts.isStatement(x) || ts.isFunctionLike(x) || ts.isTypeAliasDeclaration(x) || ts.isInterfaceDeclaration(x));
  if (field && ts.isPropertyDeclaration(field) && ts.isClassDeclaration(field.parent) && extendsStore(checker, field.parent)) return 'inside the type of a field: it marks the whole field';
  if (ts.isParameter(p)) return 'on a parameter';
  if (ts.isPropertySignature(p)) return 'on a field of a record';
  if (ts.isVariableDeclaration(p)) return 'on a variable';
  if (ts.isFunctionLike(p) && p.type === n) return 'on the result of a function, a method or a getter';
  if (ts.isTypeNode(p) || ts.isExpressionWithTypeArguments(p) || ts.isCallExpression(p) || ts.isNewExpression(p)) return 'inside another type';
  return 'outside the type of a field of a store';
}

// ---- Tables (`Table<T>`, `Row<T>`, `Rows<T>` of `xtrjs/store`) ----
//
// TSN152 (by design): a table is a `#private` field of a store, created in its declaration with `new Table<Coin>('id')`
// (the key: a string literal naming a required i32 or string field), and it is never a value: its methods are called on
// the field. `patch` takes an object literal of the fields to change, without the key; a field that may be undefined is
// only cleared by writing `undefined`. TypeScript checks the key's type and leaves the key out of `patch` only with
// `Table<Coin, 'id'>`, so the compiler checks both in every form.
// TSN153 (pending): a row is a flat record (types.ts, `rowRecord`).
// TSN154 (by design): a Row or Rows is a snapshot that lives in a local, a parameter of a function or member that
// JavaScript does not call, or a result; never inside a field, an array, a map, a record or a tuple (the twin finishes
// a Rows only at the top level of a result), never written, and Rows has only length, an index, for…of, filter, sort,
// slice, map and reduce (sort, filter and slice give a new Rows: as a statement they would do nothing).

type TableKind = 'Table' | 'Row' | 'Rows';

const inStoreTypes = (d: ts.Node) => d.getSourceFile().fileName === STORE_TYPES;

/** The name refers to `Table`, `Row`, `Rows` or `Transient` of `xtrjs/store` (also renamed). */
function refKind(checker: ts.TypeChecker, n: ts.Node): TableKind | 'Transient' | undefined {
  let sym = checker.getSymbolAtLocation(n);
  if (sym && sym.flags & ts.SymbolFlags.Alias) sym = checker.getAliasedSymbol(sym);
  if (!sym?.declarations?.some(inStoreTypes)) return undefined;
  return sym.name === 'Table' || sym.name === 'Row' || sym.name === 'Rows' || sym.name === 'Transient' ? sym.name : undefined;
}

/** The type is a table, a row or rows (also `| undefined`). */
function typeKind(t: ts.Type): TableKind | undefined {
  if (t.isUnion()) {
    const rest = t.types.filter((x) => !(x.flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Null)));
    return rest.length === 1 ? typeKind(rest[0]) : undefined;
  }
  const a = t.aliasSymbol;
  if (a && (a.name === 'Row' || a.name === 'Rows') && a.declarations?.some(inStoreTypes)) return a.name;
  if (t.isIntersection() && t.types.some((x) => x.symbol?.name === 'RowsMethods' && x.symbol.declarations?.some(inStoreTypes))) return 'Rows';
  const s = t.getSymbol();
  if (!s?.declarations?.some(inStoreTypes)) return undefined;
  if (s.name === 'Table') return 'Table';
  // Row<T> = { readonly [K in keyof T]: T[K] }.
  if (s.declarations.some(ts.isMappedTypeNode)) return 'Row';
  return undefined;
}

/** `t` is a Rows of `xtrjs/store`: the intersection of its RowsMethods with ReadonlyArray. */
export function isRowsType(t: ts.Type): boolean {
  return t.isIntersection() && typeKind(t) === 'Rows';
}

/** What `e` is by its TypeScript type: a table, a row or rows of `xtrjs/store` (also `| undefined`), or undefined. */
export function tableKindOf(checker: ts.TypeChecker, e: ts.Expression): TableKind | undefined {
  return typeKind(checker.getTypeAtLocation(e));
}

/** A Row or Rows inside `t` (in an element, a key, a value, a property or an item), not `t` itself. */
function rowsInside(checker: ts.TypeChecker, t: ts.Type, seen: Set<ts.Type> = new Set()): boolean {
  if (seen.has(t)) return false;
  seen.add(t);
  if (typeKind(t)) return false;
  const holds = (x: ts.Type) => {
    const k = typeKind(x);
    return k === 'Row' || k === 'Rows' || rowsInside(checker, x, seen);
  };
  if (t.isUnionOrIntersection()) return t.types.some((x) => rowsInside(checker, x, seen));
  if (!(t.flags & ts.TypeFlags.Object)) return false;
  const o = t as ts.ObjectType;
  if (o.objectFlags & ts.ObjectFlags.Reference) return checker.getTypeArguments(o as ts.TypeReference).some(holds);
  if (o.objectFlags & ts.ObjectFlags.Anonymous && !t.getCallSignatures().length) return t.getProperties().some((p) => holds(checker.getTypeOfSymbol(p)));
  return false;
}

const unparen = (e: ts.Expression): ts.Expression => {
  while (ts.isParenthesizedExpression(e)) e = e.expression;
  return e;
};

/** A `#private` instance field of a store: the only place for a table. */
function storeField(checker: ts.TypeChecker, p: ts.Node): p is ts.PropertyDeclaration {
  return ts.isPropertyDeclaration(p) && ts.isPrivateIdentifier(p.name) && !p.modifiers?.some((m) => m.kind === ts.SyntaxKind.StaticKeyword) && ts.isClassDeclaration(p.parent) && extendsStore(checker, p.parent);
}

/** An identifier read as a value (not a name in an import, an export or a type). */
function valuePosition(n: ts.Identifier): boolean {
  const p = n.parent;
  return !(ts.isImportSpecifier(p) || ts.isExportSpecifier(p) || ts.isTypeReferenceNode(p) || ts.isExpressionWithTypeArguments(p) || ts.isTypeQueryNode(p) || ts.isQualifiedName(p) || (ts.isPropertyAccessExpression(p) && p.name === n));
}

/** `n` is written: the target of an assignment, `++`/`--` or `delete`. */
function written(n: ts.Node): boolean {
  const p = n.parent;
  if (ts.isBinaryExpression(p)) return p.left === n && p.operatorToken.kind >= ts.SyntaxKind.FirstAssignment && p.operatorToken.kind <= ts.SyntaxKind.LastAssignment;
  if (ts.isPrefixUnaryExpression(p) || ts.isPostfixUnaryExpression(p)) return p.operator === ts.SyntaxKind.PlusPlusToken || p.operator === ts.SyntaxKind.MinusMinusToken;
  return ts.isDeleteExpression(p);
}

const TABLE_METHODS = new Set(['set', 'patch', 'remove', 'clear', 'replaceAll', 'get', 'has', 'rows', 'pick']);
const ROWS_METHODS = new Set(['filter', 'sort', 'slice', 'map', 'reduce']);
const ROWS_HAS = 'Rows has length, an index, for…of, filter, sort, slice, map and reduce';
const A_TABLE = 'a table is a `#private` field of a store, created in its declaration (`#coins = new Table<Coin>(\'id\')`)';

/** Some *.xtr.ts file of the program imports `Table`, `Row` or `Rows`: only then are tables looked for. */
export function usesTables(program: ts.Program): boolean {
  return xtrSources(program).some((sf) => [...storeNames(sf).values()].some((n) => n === 'Table' || n === 'Row' || n === 'Rows'));
}

/** TSN152 and TSN154: the rules of tables and of their rows in every file of the program (TSN153 is in types.ts). */
export function validateTables(program: ts.Program, diags: Diagnostic[]): void {
  if (!usesTables(program)) return;
  const checker = program.getTypeChecker();
  const seen = new Set<string>();
  const report = (n: ts.Node, code: 'TSN152' | 'TSN154', message: string) => {
    const d = diagAt(n, code, message);
    const k = `${d.file}:${d.line}:${d.col}:${code}`;
    if (!seen.has(k)) diags.push(d), seen.add(k);
  };
  const typeOf = (n: ts.Node) => checker.getTypeAtLocation(n);
  for (const sf of xtrSources(program)) {
    const visit = (n: ts.Node): void => {
      if (ts.isTypeReferenceNode(n)) typeReference(n);
      else if (ts.isNewExpression(n) && refKind(checker, n.expression) === 'Table') {
        const p = ts.findAncestor(n.parent, (x) => !ts.isParenthesizedExpression(x));
        if (!(p && storeField(checker, p) && p.initializer && unparen(p.initializer) === n)) report(n, 'TSN152', `\`new Table\` outside the declaration of a \`#private\` field of a store: ${A_TABLE}, and it lives as long as the store`);
        // In JavaScript the expression becomes `__xT(k)` in its own place (transform.ts), without moving a column: one of
        // its lines must have room for it (9 characters: a store's tables are fewer than 1000).
        else if (Math.max(...n.getText(sf).split(/\r\n|\r|\n/).map((l) => l.length)) < 9) report(n, 'TSN152', `this \`new Table\` is split over lines too short to hold the JavaScript that replaces it without moving the rest of the line: write it on one line (\`new Table<Coin>('id')\`)`);
      } else if (ts.isIdentifier(n) && valuePosition(n) && refKind(checker, n) === 'Table' && !(ts.isNewExpression(n.parent) && n.parent.expression === n)) {
        report(n, 'TSN152', `the class Table is only used in \`new Table<Coin>('id')\`: ${A_TABLE}`);
      }
      if (ts.isPropertyDeclaration(n)) field(n);
      if (ts.isVariableDeclaration(n) && !n.type && rowsInside(checker, typeOf(n.name))) {
        report(n.name, 'TSN154', `"${n.name.getText()}" holds a Row or Rows inside another value (${checker.typeToString(typeOf(n.name))}): a row is a snapshot kept on its own, in a local or a parameter, or returned; keep its key, or copy the fields you need into a record`);
      }
      if (ts.isArrayLiteralExpression(n)) {
        for (const e of n.elements) {
          const k = typeKind(typeOf(ts.isSpreadElement(e) ? e.expression : e));
          if (k === 'Rows' && ts.isSpreadElement(e)) report(e, 'TSN154', `a spread of Rows makes an array of rows: ${ROWS_HAS}; keep the Rows, or map it to the values you need`);
          else if (k === 'Row' || k === 'Rows') report(e, 'TSN154', `a ${k} inside an array: a row is a snapshot kept on its own, in a local or a parameter, or returned (an array of rows is a Rows: \`filter\`, \`slice\`, \`pick\`)`);
        }
      }
      if (ts.isPropertyAccessExpression(n) || ts.isElementAccessExpression(n)) access(n);
      if (flowCandidate(n)) flow(n);
      if ((ts.isPropertyAccessExpression(n) || ts.isCallExpression(n)) && typeKind(typeOf(n)) === 'Table' && !(ts.isPropertyAccessExpression(n.parent) && n.parent.expression === n) && !intoTableType(n)) {
        report(n, 'TSN152', `${written(n) ? 'a table field is assigned' : 'a table used as a value'} (\`${n.getText().slice(0, 40)}\`): ${A_TABLE} and is never assigned, passed, returned or kept in a variable; call its methods on the field (\`this.#coins.get(id)\`)`);
      }
      ts.forEachChild(n, visit);
    };

    /**
     * The table `n` is passed to a parameter, or returned from a function, declared `Table<…>`: that annotation is
     * already reported (outside a store field), and it is the one mistake.
     */
    const intoTableType = (n: ts.Expression): boolean => {
      let e: ts.Node = n;
      while (ts.isParenthesizedExpression(e.parent) || ts.isNonNullExpression(e.parent)) e = e.parent;
      const p = e.parent;
      const isTableRef = (t: ts.TypeNode | undefined) => !!t && ts.isTypeReferenceNode(t) && refKind(checker, t.typeName) === 'Table';
      if (ts.isReturnStatement(p)) {
        const f = ts.findAncestor(p, ts.isFunctionLike);
        return !!f && isTableRef(f.type);
      }
      if (ts.isCallExpression(p) && p.arguments.includes(e as ts.Expression)) {
        const d = checker.getResolvedSignature(p)?.declaration;
        const k = p.arguments.indexOf(e as ts.Expression);
        return !!d && !ts.isJSDocSignature(d) && isTableRef(d.parameters[k]?.type);
      }
      return false;
    };

    /** An annotation `Table<…>`, `Row<…>` or `Rows<…>`: where it is. */
    const typeReference = (n: ts.TypeReferenceNode) => {
      const k = refKind(checker, n.typeName);
      if (!k) return;
      if (k === 'Transient') return;
      if (k === 'Table') {
        let c: ts.Node = n;
        while (ts.isParenthesizedTypeNode(c.parent)) c = c.parent;
        // `#seen: Transient<Table<Coin>>`: a table the store does not save (TSN155 checks where Transient is).
        if (ts.isTypeReferenceNode(c.parent) && refKind(checker, c.parent.typeName) === 'Transient') {
          c = c.parent;
          while (ts.isParenthesizedTypeNode(c.parent)) c = c.parent;
        }
        const p = c.parent;
        if (!(storeField(checker, p) && p.type === c)) report(n, 'TSN152', `a table outside a \`#private\` field of a store (${where(p, c)}): ${A_TABLE}; pass or return the rows (Row, Rows) or the values you need, not the table`);
        return;
      }
      let c: ts.Node = n;
      while (ts.isParenthesizedTypeNode(c.parent) || ts.isUnionTypeNode(c.parent)) c = c.parent;
      const p = c.parent;
      if (ts.isParameter(p) && p.type === c) {
        const f = p.parent;
        const exported = (x: ts.Node) => !!(ts.canHaveModifiers(x) && ts.getModifiers(x)?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword));
        const fromJs =
          (ts.isFunctionDeclaration(f) && exported(f)) ||
          ((ts.isMethodDeclaration(f) || ts.isSetAccessorDeclaration(f) || ts.isConstructorDeclaration(f)) && ts.isClassDeclaration(f.parent) && exported(f.parent) && !(f.name && ts.isPrivateIdentifier(f.name)) && !f.modifiers?.some((m) => m.kind === ts.SyntaxKind.StaticKeyword));
        if (fromJs) report(n, 'TSN154', `a ${k} as a parameter that JavaScript passes (of an exported function, or of a public member of an exported class): a ${k} only comes from a table of the store; take the key, or the values, and read the row inside`);
        return;
      }
      const ok = (ts.isVariableDeclaration(p) && p.type === c) || (ts.isFunctionLike(p) && (p as ts.SignatureDeclaration).type === c) || ts.isAsExpression(p) || ts.isSatisfiesExpression(p) || ts.isTypeAssertionExpression(p);
      if (!ok) report(n, 'TSN154', `a ${k} inside ${where(p, c)}: a row is a snapshot kept on its own, in a local or a parameter, or returned; keep its key, or copy the fields you need into a record`);
    };

    /** What holds the type node `c` (for the messages). */
    const where = (p: ts.Node, _c: ts.Node): string => {
      if (ts.isPropertyDeclaration(p)) return storeField(checker, p) ? 'an optional field' : 'a field';
      if (ts.isPropertySignature(p)) return 'a record';
      if (ts.isArrayTypeNode(p) || ts.isTypeOperatorNode(p)) return 'an array';
      if (ts.isTupleTypeNode(p) || ts.isNamedTupleMember(p)) return 'a tuple';
      if (ts.isTypeReferenceNode(p)) return /^(Map|ReadonlyMap|Set|ReadonlySet)$/.test(p.typeName.getText()) ? 'a map or a set' : /Array$/.test(p.typeName.getText()) ? 'an array' : `a ${p.typeName.getText()}`;
      if (ts.isParameter(p)) return 'a parameter';
      if (ts.isVariableDeclaration(p)) return 'a variable';
      if (ts.isFunctionLike(p)) return 'a result';
      if (ts.isTypeAliasDeclaration(p)) return `the type alias "${p.name.text}"`;
      return 'another type';
    };

    /** A field: a table only as a `#private` field of a store, with its `new Table` in the declaration; never a row. */
    const field = (p: ts.PropertyDeclaration) => {
      const ini = p.initializer && unparen(p.initializer);
      const isTable = (ini && ts.isNewExpression(ini) && refKind(checker, ini.expression) === 'Table') || (p.type && ts.isTypeReferenceNode(p.type) && refKind(checker, p.type.typeName) === 'Table');
      if (isTable && storeField(checker, p)) {
        if (p.questionToken) report(p.name, 'TSN152', `an optional table: ${A_TABLE}; an empty table is \`clear()\``);
        else if (!(ini && ts.isNewExpression(ini) && refKind(checker, ini.expression) === 'Table')) report(p.name, 'TSN152', `the table "${p.name.getText()}" gets its \`new Table\` outside its declaration: ${A_TABLE}`);
        return;
      }
      if (isTable && !p.type) report(p.name, 'TSN152', `a table in ${ts.isPrivateIdentifier(p.name) ? 'a field of a class that is not a store' : 'a public field'}: ${A_TABLE}`);
      if (p.type) return;
      const t = typeOf(p);
      const k = typeKind(t);
      if (k === 'Row' || k === 'Rows' || rowsInside(checker, t)) report(p.name, 'TSN154', `the field "${p.name.getText()}" holds a Row or Rows (${checker.typeToString(t)}): a row is a snapshot that would outlive the changes to its table; keep its key in the field, and read the row when needed`);
    };

    /** `x.m` and `x[i]` on a table, a Row or Rows. */
    const access = (n: ts.PropertyAccessExpression | ts.ElementAccessExpression) => {
      const k = typeKind(typeOf(n.expression));
      if (!k) return;
      if (k === 'Row') {
        if (written(n)) report(n, 'TSN154', 'a row is read-only: it is a snapshot of the table; change the table with `patch` or `set`');
        return;
      }
      if (k === 'Rows') {
        if (ts.isElementAccessExpression(n)) {
          if (written(n)) report(n, 'TSN154', 'Rows is read-only: it is a snapshot of the table; change the table with `patch`, `set` or `remove`');
          else if (!(typeOf(n.argumentExpression).flags & ts.TypeFlags.NumberLike)) report(n, 'TSN154', `Rows is indexed only by a number (\`rows[i]\`), not by \`${n.argumentExpression.getText()}\`: ${ROWS_HAS}`);
          return;
        }
        const m = n.name.text;
        if (m === 'length') {
          if (written(n)) report(n, 'TSN154', 'Rows is read-only: its length does not change');
          return;
        }
        if (!ROWS_METHODS.has(m)) return report(n.name, 'TSN154', `"${m}" on Rows: ${ROWS_HAS} (the other array methods are not part of a Rows)`);
        const call = n.parent;
        if (!ts.isCallExpression(call) || call.expression !== n) return report(n, 'TSN154', `"${m}" of a Rows is only called (\`rows.${m}(…)\`)`);
        const sig = checker.getResolvedSignature(call);
        if (!sig?.declaration || !inStoreTypes(sig.declaration)) {
          report(call, 'TSN154', `this "${m}" is the one of arrays, not of Rows: ${m === 'reduce' ? 'reduce takes the callback `(acc, row, i)` and an initial value' : m === 'sort' ? 'sort takes a comparator `(a, b)`' : m === 'slice' ? 'slice takes a start and an end' : `${m} takes a callback \`(row, i)\` and nothing else`}`);
        }
        if (ts.isExpressionStatement(call.parent) && (m === 'sort' || m === 'filter' || m === 'slice')) {
          report(call, 'TSN154', `\`${m}\` gives a new Rows and does not change its receiver (unlike an array's sort): as a statement it does nothing; use its result (\`const top = rows.${m}(…)\`)`);
        }
        return;
      }
      // A table.
      if (ts.isElementAccessExpression(n)) return report(n, 'TSN152', `a table is not indexed: ${A_TABLE}; read a row with \`get(id)\``);
      const m = n.name.text;
      if (m === 'size') return;
      if (!TABLE_METHODS.has(m)) return;
      const call = n.parent;
      if (!ts.isCallExpression(call) || call.expression !== n) return report(n, 'TSN152', `the method "${m}" of a table is only called (\`this.#coins.${m}(…)\`): ${A_TABLE} and is never a value`);
      operation(n, m, call);
    };

    /** The key and the patch of a table operation. */
    const operation = (n: ts.PropertyAccessExpression, m: string, call: ts.CallExpression) => {
      const key = keyOf(n.expression);
      const row = checker.getTypeArguments(typeOf(n.expression) as ts.TypeReference)[0];
      const kp = key !== undefined && row ? row.getProperty(key) : undefined;
      if (!kp || key === undefined) return;
      const kt = checker.getTypeOfSymbol(kp);
      const numeric = !!(kt.flags & ts.TypeFlags.NumberLike);
      if (!numeric && !(kt.flags & ts.TypeFlags.StringLike)) return;
      const fits = (t: ts.Type): boolean => (t.isUnion() ? t.types.every(fits) : !!(t.flags & (numeric ? ts.TypeFlags.NumberLike : ts.TypeFlags.StringLike)) || !!(t.flags & ts.TypeFlags.Any));
      const what = `the key of this table is ${numeric ? 'an i32' : 'a string'} ("${key}")`;
      const a = call.arguments[0];
      if (a && (m === 'get' || m === 'has' || m === 'remove' || m === 'patch')) {
        if (!fits(typeOf(a))) report(a, 'TSN152', `${what}: \`${a.getText()}\` is ${checker.typeToString(typeOf(a))}; TypeScript only checks the key's type with \`Table<${checker.typeToString(row)}, '${key}'>\``);
        else if (numeric && isF64(checker, a)) report(a, 'TSN152', `${what}: \`${a.getText()}\` is an f64: convert it with \`i32(x)\`, or keep the key in an i32`);
      }
      if (a && m === 'pick') {
        const e = checker.getIndexTypeOfType(typeOf(a), ts.IndexKind.Number);
        if (e && !fits(e)) report(a, 'TSN152', `${what}: \`pick\` takes the keys, and these are ${checker.typeToString(e)}`);
        else if (numeric && f64List(checker, a)) report(a, 'TSN152', `${what}: \`pick\` takes i32 keys (an \`i32[]\` or an Int32Array), and \`${a.getText()}\` holds f64 numbers`);
      }
      if (m !== 'patch' || call.arguments.length < 2) return;
      const lit = unparen(call.arguments[1]);
      if (!ts.isObjectLiteralExpression(lit)) return report(lit, 'TSN152', `\`patch\` takes an object literal with the fields to change (\`{ price }\`, \`{ price: p, name: n }\`): natively each one becomes a write; to replace the whole row, use \`set\``);
      for (const p of lit.properties) {
        if (ts.isSpreadAssignment(p) || (!ts.isPropertyAssignment(p) && !ts.isShorthandPropertyAssignment(p)) || ts.isComputedPropertyName(p.name)) {
          report(p, 'TSN152', 'the fields of a `patch` are written one by one (`{ price: p }` or `{ price }`): no spread, computed name, method or accessor');
          continue;
        }
        const name = p.name.text;
        if (name === key) {
          report(p, 'TSN152', `"${key}" is the key of the table: \`patch\` changes the other fields of the row it finds by its key; to change the key, \`remove\` the row and \`set\` it again`);
          continue;
        }
        const v = ts.isPropertyAssignment(p) ? unparen(p.initializer) : p.name;
        const vt = typeOf(v);
        const mayBeUndefined = (vt.flags & ts.TypeFlags.Undefined) !== 0 || (vt.isUnion() && vt.types.some((x) => x.flags & ts.TypeFlags.Undefined));
        if (!mayBeUndefined) continue;
        const fp = row.getProperty(name);
        const optional = !!fp && (fp.flags & ts.SymbolFlags.Optional) !== 0;
        const explicit = ts.isIdentifier(v) && v.text === 'undefined' && ts.isPropertyAssignment(p);
        if (!optional) report(p, 'TSN152', `"${name}" is a required field of the row: it cannot be undefined (a row keeps every required field)`);
        else if (!explicit) report(p, 'TSN152', `"${name}" may be undefined here (${checker.typeToString(vt)}): \`patch\` clears an optional field only when written \`{ ${name}: undefined }\`, so that an absent value is never written by accident; check it first, or write \`undefined\` in its own \`patch\``);
      }
    };

    /**
     * A Row (or Rows) that goes where something else is expected: an argument, an annotated initializer, a property or
     * element of a literal, a returned value, an assigned one, a callback's result. TypeScript lets a readonly row go
     * where the plain record is expected, but in JavaScript it is the table's frozen object (a later write throws) and
     * natively a writable copy. Allowed: a member of an exported class or an exported function that returns a row as its
     * declared plain record (JavaScript gets a copy: `rowCopies`), `set(row)` and `replaceAll(rows)` (the table copies
     * their fields), a destructured row (`const { price } = r`) and a function of the file that only reads the fields of
     * the record it receives.
     */
    const flow = (e: ts.Expression) => {
      const k = valueKind(checker, e);
      if (k !== 'Row' && k !== 'Rows') return;
      // An assertion (`r as Coin`) that casts the row away is the target itself, wherever the value then goes.
      const own = typeOf(e);
      const cast = typeKind(own) !== k;
      const p = e.parent;
      if (ts.isSpreadAssignment(p) || ts.isSpreadElement(p)) return; // `{ ...r }` is a copy; `[...rows]` is reported above
      const target = (t: ts.Type | undefined) => (t ? typeKind(t) : k);
      const bad = (t: ts.Type | undefined) => {
        const what = k === 'Row' ? 'a Row' : 'Rows';
        const copy = k === 'Row' ? 'copy its fields (`{ id: r.id, price: r.price }`)' : 'map it to new records (`rows.map((r) => ({ id: r.id, price: r.price }))`)';
        report(e, 'TSN154', `${what} goes where ${t ? checker.typeToString(t) : 'another type'} is expected: in JavaScript it is the table's frozen ${k === 'Row' ? 'object' : 'array'}, so a later write to it would throw, while natively it would be a writable copy; ${copy}, or keep it a ${k}`);
      };
      // A returned value, or the body of an arrow function.
      const fn = ts.isReturnStatement(p) ? ts.findAncestor(p, ts.isFunctionLike) : ts.isArrowFunction(p) && p.body === e ? p : undefined;
      if (fn) {
        // `rows.map((r) => r)`: U is inferred as the row, so the result is a plain array that holds the table's rows.
        const owner = fn.parent;
        if (!fn.type && ts.isCallExpression(owner) && owner.arguments.includes(fn as ts.Expression)) {
          const d = checker.getResolvedSignature(owner)?.declaration;
          if (d && inStoreTypes(d) && ts.isMethodSignature(d) && d.name.getText() === 'map') return bad(checker.getTypeAtLocation(owner));
        }
        const declared = fn.type ? checker.getTypeFromTypeNode(fn.type) : checker.getContextualType(e);
        if (target(declared) === k) return;
        if (k === 'Row' && rowAsRecord(fn)) return;
        return bad(declared);
      }
      if (cast) return bad(own);
      // `const { price } = r`: each name is a copy of a field, as when it is read (`r.price`).
      if (k === 'Row' && ts.isVariableDeclaration(p) && p.initializer === e && ts.isObjectBindingPattern(p.name)) return;
      const ctx = checker.getContextualType(e);
      if (!ctx || ctx.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown) || target(ctx) === k) return;
      const call = ts.isCallExpression(p) && p.arguments.includes(e) ? p : undefined;
      if (call) {
        const d = checker.getResolvedSignature(call)?.declaration;
        if (k === 'Row' && d && inStoreTypes(d) && ts.isMethodDeclaration(d) && d.name.getText() === 'set') return;
        // `t.replaceAll(rows)`: the table copies the fields of each row, as `set` does.
        if (k === 'Rows' && d && inStoreTypes(d) && ts.isMethodDeclaration(d) && d.name.getText() === 'replaceAll') return;
        if (k === 'Row' && d && readsOnly(checker, d, call.arguments.indexOf(e))) return;
      }
      bad(ctx);
    };

    /** The key of the table `e` (`this.#coins`): from the `new Table` of its field, or from its type `Table<Coin, 'id'>`. */
    const keyOf = (e: ts.Expression): string | undefined => {
      const x = unparen(e);
      if (!ts.isPropertyAccessExpression(x)) return undefined;
      const d = checker.getSymbolAtLocation(x.name)?.valueDeclaration;
      if (!d || !ts.isPropertyDeclaration(d)) return undefined;
      const ini = d.initializer && unparen(d.initializer);
      const a = ini && ts.isNewExpression(ini) ? ini.arguments?.[0] : undefined;
      const arg = a && unparen(a);
      if (arg && ts.isStringLiteralLike(arg)) return arg.text;
      const ta = d.type && ts.isTypeReferenceNode(d.type) ? d.type.typeArguments?.[1] : undefined;
      return ta && ts.isLiteralTypeNode(ta) && ts.isStringLiteral(ta.literal) ? ta.literal.text : undefined;
    };

    visit(sf);
  }
}



/** Where a value can flow to another type: the outermost of the parentheses, `!`, assertions, `?:`, `??` and `||` around it. */
function flowCandidate(n: ts.Node): n is ts.Expression {
  if (!(ts.isIdentifier(n) || ts.isPropertyAccessExpression(n) || ts.isElementAccessExpression(n) || ts.isCallExpression(n) || assertion(n) || ts.isConditionalExpression(n) || (ts.isBinaryExpression(n) && passes(n)))) return false;
  if (ts.isIdentifier(n) && !valuePosition(n)) return false;
  // The name of `x.f` and the callee of a call are not values that flow.
  const p = n.parent;
  if ((ts.isPropertyAccessExpression(p) || ts.isElementAccessExpression(p)) && p.expression === n) return false;
  if ((ts.isCallExpression(p) || ts.isNewExpression(p)) && p.expression === n) return false;
  if (assertion(p) || (ts.isConditionalExpression(p) && p.condition !== n) || (ts.isBinaryExpression(p) && passes(p))) return false;
  return true;
}

/** Parentheses, `!` and the assertions: the value inside is the value outside. */
function assertion(n: ts.Node): n is ts.ParenthesizedExpression | ts.NonNullExpression | ts.AsExpression | ts.TypeAssertion | ts.SatisfiesExpression {
  return ts.isParenthesizedExpression(n) || ts.isNonNullExpression(n) || ts.isAsExpression(n) || ts.isTypeAssertionExpression(n) || ts.isSatisfiesExpression(n);
}

/**
 * Row or Rows when the value of `e` is one: its own type, or under the assertions that would cast it away (`r as Coin`,
 * `<Coin>r`, `r satisfies Coin`, through parentheses and `!`), also in a branch of `?:`, `??` and `||` (and the right of `&&`).
 */
function valueKind(checker: ts.TypeChecker, e: ts.Expression): 'Row' | 'Rows' | undefined {
  const k = typeKind(checker.getTypeAtLocation(e));
  if (k === 'Row' || k === 'Rows') return k;
  if (ts.isParenthesizedExpression(e) || ts.isNonNullExpression(e) || ts.isAsExpression(e) || ts.isTypeAssertionExpression(e) || ts.isSatisfiesExpression(e)) return valueKind(checker, e.expression);
  if (ts.isConditionalExpression(e)) return valueKind(checker, e.whenTrue) ?? valueKind(checker, e.whenFalse);
  // `r && x` gives the row only if it is falsy, which a row never is.
  if (ts.isBinaryExpression(e) && passes(e)) return valueKind(checker, e.right) ?? (e.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken ? undefined : valueKind(checker, e.left));
  return undefined;
}

/** `a ?? b`, `a || b`, `a && b`: the result is one of the operands. */
function passes(b: ts.BinaryExpression): boolean {
  const k = b.operatorToken.kind;
  return k === ts.SyntaxKind.QuestionQuestionToken || k === ts.SyntaxKind.BarBarToken || k === ts.SyntaxKind.AmpersandAmpersandToken;
}

const exportedDecl = (x: ts.Node) => !!(ts.canHaveModifiers(x) && ts.getModifiers(x)?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword));

/**
 * `fn` gives JavaScript a row as its declared plain record: an exported function, or a public method or getter of an
 * exported class. The bridge builds a new object from the record natively; the twin copies the frozen row (`rowCopies`).
 */
function rowAsRecord(fn: ts.SignatureDeclaration): boolean {
  if (!fn.type) return false;
  if (ts.isFunctionDeclaration(fn)) return exportedDecl(fn);
  if (!(ts.isMethodDeclaration(fn) || ts.isGetAccessorDeclaration(fn)) || ts.isPrivateIdentifier(fn.name) || fn.modifiers?.some((m) => m.kind === ts.SyntaxKind.StaticKeyword)) return false;
  return ts.isClassDeclaration(fn.parent) && exportedDecl(fn.parent);
}

/**
 * The parameter `i` of `d` (a function of the file that is not exported, or a `#private` method) is only read field by
 * field (`c.price`, `const { price } = c`): no write, no call that receives it, not kept or returned. Then a row can be
 * passed as the record.
 */
function readsOnly(checker: ts.TypeChecker, d: ts.Declaration, i: number): boolean {
  const ok = (ts.isFunctionDeclaration(d) && !exportedDecl(d)) || (ts.isMethodDeclaration(d) && ts.isPrivateIdentifier(d.name));
  if (!ok || !d.body) return false;
  const p = d.parameters[i];
  if (!p || p.dotDotDotToken || !ts.isIdentifier(p.name)) return false;
  const sym = checker.getSymbolAtLocation(p.name);
  let only = true;
  const visit = (n: ts.Node): void => {
    if (!only) return;
    if (ts.isIdentifier(n) && n !== p.name && checker.getSymbolAtLocation(n) === sym) {
      const pa = n.parent;
      const field = ts.isPropertyAccessExpression(pa) && pa.expression === n && !written(pa) && !(ts.isCallExpression(pa.parent) && pa.parent.expression === pa);
      // `const { price } = c` reads fields too (they are scalars or strings: the names get copies).
      const destructured = ts.isVariableDeclaration(pa) && pa.initializer === n && ts.isObjectBindingPattern(pa.name);
      if (!field && !destructured) only = false;
    }
    ts.forEachChild(n, visit);
  };
  visit(d.body);
  return only;
}

/** What a declaration's annotation says of a number: 'i32' (`i32`, `i32 | undefined`), 'f64' (`f64`, `number`), or nothing. */
function annotatedNum(t: ts.TypeNode | undefined): 'i32' | 'f64' | undefined {
  if (!t) return undefined;
  if (ts.isParenthesizedTypeNode(t)) return annotatedNum(t.type);
  if (ts.isUnionTypeNode(t)) {
    const rest = t.types.filter((x) => x.kind !== ts.SyntaxKind.UndefinedKeyword && !(ts.isLiteralTypeNode(x) && x.literal.kind === ts.SyntaxKind.NullKeyword));
    return rest.length === 1 ? annotatedNum(rest[0]) : undefined;
  }
  if (t.kind === ts.SyntaxKind.NumberKeyword) return 'f64';
  if (!ts.isTypeReferenceNode(t) || !ts.isIdentifier(t.typeName)) return undefined;
  return t.typeName.text === 'i32' ? 'i32' : t.typeName.text === 'f64' ? 'f64' : undefined;
}

/** The element type of a list annotation (`f64[]`, `Array<number>`, `Float64Array`): 'f64', 'i32' or nothing. */
function listElement(t: ts.TypeNode | undefined): 'i32' | 'f64' | undefined {
  if (!t) return undefined;
  if (ts.isParenthesizedTypeNode(t) || ts.isTypeOperatorNode(t)) return listElement(t.type);
  if (ts.isArrayTypeNode(t)) return annotatedNum(t.elementType);
  if (!ts.isTypeReferenceNode(t) || !ts.isIdentifier(t.typeName)) return undefined;
  const n = t.typeName.text;
  if (n === 'Float64Array' || n === 'Float32Array') return 'f64';
  if (n === 'Int32Array') return 'i32';
  return (n === 'Array' || n === 'ReadonlyArray') && t.typeArguments?.length === 1 ? annotatedNum(t.typeArguments[0]) : undefined;
}

/** The annotation and initializer of the declaration of what `e` names (a variable, a parameter, a field, a row field). */
function declOf(checker: ts.TypeChecker, e: ts.Expression): { type?: ts.TypeNode; init?: ts.Expression; constant: boolean } | undefined {
  if (ts.isCallExpression(e)) {
    const d = checker.getResolvedSignature(e)?.declaration;
    return d && !ts.isJSDocSignature(d) && !d.getSourceFile().isDeclarationFile ? { type: d.type, constant: false } : undefined;
  }
  const at = ts.isPropertyAccessExpression(e) ? e.name : e;
  let sym = checker.getSymbolAtLocation(at);
  if (sym && sym.flags & ts.SymbolFlags.Alias) sym = checker.getAliasedSymbol(sym);
  const d = sym?.valueDeclaration ?? sym?.declarations?.[0];
  // A `number` of the libraries (`length`, `charCodeAt`) says nothing of i32 or f64: the compiler knows those itself.
  if (!d || d.getSourceFile().isDeclarationFile) return undefined;
  if (ts.isVariableDeclaration(d)) return { type: d.type, init: d.initializer, constant: !!(ts.getCombinedNodeFlags(d) & ts.NodeFlags.Const) };
  if (ts.isParameter(d) || ts.isPropertyDeclaration(d) || ts.isPropertySignature(d)) return { type: d.type, constant: false };
  return undefined;
}

const F64_MATH = new Set(['floor', 'ceil', 'round', 'trunc', 'sqrt', 'abs', 'min', 'max', 'pow', 'random', 'sign', 'log', 'exp']);

/**
 * `e` is a number the compiler holds as an f64, so it does not go where an i32 is expected (TSN110 elsewhere): a
 * fractional or out-of-range literal, arithmetic (`a + b`, `a / b`; an i32 one is written `(a + b) | 0`), a `Math`
 * function other than `imul`/`clz32`, a `let` set from a literal, or something annotated `f64` or `number`. What the
 * compiler proves to be an i32, or cannot tell from here (a row's field, a loop variable), is not.
 */
function isF64(checker: ts.TypeChecker, e: ts.Expression): boolean {
  e = unparen(e);
  if (ts.isNonNullExpression(e)) return isF64(checker, e.expression);
  if (ts.isNumericLiteral(e)) return !Number.isInteger(Number(e.text)) || Math.abs(Number(e.text)) > 2147483647;
  if (ts.isPrefixUnaryExpression(e)) return e.operator !== ts.SyntaxKind.TildeToken && (!ts.isNumericLiteral(e.operand) || isF64(checker, e.operand));
  if (ts.isBinaryExpression(e)) {
    const k = e.operatorToken.kind;
    return k === ts.SyntaxKind.PlusToken || k === ts.SyntaxKind.MinusToken || k === ts.SyntaxKind.AsteriskToken || k === ts.SyntaxKind.SlashToken || k === ts.SyntaxKind.PercentToken || k === ts.SyntaxKind.AsteriskAsteriskToken;
  }
  if (ts.isConditionalExpression(e)) return isF64(checker, e.whenTrue) || isF64(checker, e.whenFalse);
  if (ts.isCallExpression(e) && ts.isPropertyAccessExpression(e.expression) && e.expression.expression.getText() === 'Math') return F64_MATH.has(e.expression.name.text);
  if (ts.isElementAccessExpression(e)) return listElement(declOf(checker, e.expression)?.type) === 'f64';
  if (!(ts.isIdentifier(e) || ts.isPropertyAccessExpression(e) || ts.isCallExpression(e))) return false;
  const d = declOf(checker, e);
  if (!d) return false;
  if (d.type) return annotatedNum(d.type) === 'f64';
  if (!d.init) return false;
  // `const k = 1` is an i32; a `let` set from a literal is an f64, as the compiler takes it.
  return d.constant ? isF64(checker, d.init) : ts.isNumericLiteral(unparen(d.init)) || isF64(checker, d.init);
}

/** The keys of `pick` hold f64: a list annotated so, or a literal with an f64 among them. */
function f64List(checker: ts.TypeChecker, e: ts.Expression): boolean {
  e = unparen(e);
  if (ts.isArrayLiteralExpression(e)) return e.elements.some((x) => !ts.isSpreadElement(x) && isF64(checker, x));
  const d = declOf(checker, e);
  if (d?.type) return listElement(d.type) === 'f64';
  return !!d?.constant && !!d.init && f64List(checker, d.init);
}

/**
 * The members (by their key in the store's meta: `m:name`, `get:name`) and the exported functions of `sf` that return a
 * row of a table where they declare the plain record: in Debug the twin returns a copy of the frozen row (`copy` in
 * __storeClass and __storeFunction), as the bridge builds a new object in Release.
 */
export function rowCopies(checker: ts.TypeChecker, sf: ts.SourceFile): { members: Map<string, Set<string>>; fns: Set<string> } {
  const members = new Map<string, Set<string>>();
  const fns = new Set<string>();
  const returnsRow = (fn: ts.FunctionLikeDeclaration): boolean => {
    if (!fn.body || !fn.type || typeKind(checker.getTypeFromTypeNode(fn.type))) return false;
    let found = false;
    const visit = (n: ts.Node): void => {
      if (found || (n !== fn.body && ts.isFunctionLike(n))) return;
      if (ts.isReturnStatement(n) && n.expression && valueKind(checker, n.expression) === 'Row') found = true;
      ts.forEachChild(n, visit);
    };
    visit(fn.body);
    return found;
  };
  for (const s of sf.statements) {
    if (ts.isFunctionDeclaration(s) && s.name && exportedDecl(s) && returnsRow(s)) fns.add(s.name.text);
    if (!ts.isClassDeclaration(s) || !s.name || !exportedDecl(s)) continue;
    for (const m of s.members) {
      if (!(ts.isMethodDeclaration(m) || ts.isGetAccessorDeclaration(m)) || !ts.isIdentifier(m.name) || !rowAsRecord(m) || !returnsRow(m)) continue;
      const set = members.get(s.name.text) ?? new Set<string>();
      set.add(`${ts.isGetAccessorDeclaration(m) ? 'get' : 'm'}:${m.name.text}`);
      members.set(s.name.text, set);
    }
  }
  return { members, fns };
}
