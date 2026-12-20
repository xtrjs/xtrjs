import ts from 'typescript';
import type { Diagnostic } from './diagnostics.ts';
import { ERROR_KIND, literalOf } from './types.ts';
import { monomorphize } from './generics.ts';
import { derived, xtrSources, genericImports, storeNames } from './modules.ts';
import { useCheckerEnums } from './enums.ts';
import { noNamespaces } from './namespaces.ts';

/** The message for a generic class (also used in classes.ts). */
export const GENERIC = 'generic classes are not supported yet (each type would need its own copy of the class natively): write the class for the type you use (`class BoxF64 { v: f64 }`), or keep the value in a record or a collection';

const K = ts.SyntaxKind;

const ALLOWED_TYPES = new Set([
  'i32', 'f64', 'Float64Array', 'Int32Array', 'Float32Array', 'Int8Array', 'Int16Array', 'Uint8Array', 'Uint8ClampedArray',
  'Uint16Array', 'Uint32Array', 'Date',
]);
const ARRAYS = 'Float64Array, Float32Array, Int32Array, Int16Array, Int8Array, Uint32Array, Uint16Array, Uint8Array or Uint8ClampedArray';

const GENERICS: Record<string, number> = { Array: 1, ReadonlyArray: 1, Map: 2, ReadonlyMap: 2, Set: 1, ReadonlySet: 1 };
/** The generic types of `xtrjs/store` the file being checked imports, by local name, with their most type arguments. */
let STORE_GENERICS = new Map<string, number>();

/** `undefined` or `null` as a type: only inside a union (`T | undefined`); emit.ts checks its shape. */
function isNothing(t: ts.TypeNode): boolean {
  return t.kind === K.UndefinedKeyword || (ts.isLiteralTypeNode(t) && t.literal.kind === K.NullKeyword);
}

/** `null` or `undefined` as a value (one side of `x == null`). */
function isNothingValue(e: ts.Expression): boolean {
  while (ts.isParenthesizedExpression(e)) e = e.expression;
  return e.kind === K.NullKeyword || (ts.isIdentifier(e) && e.text === 'undefined');
}

function isAllowedType(t: ts.TypeNode, records: Set<string>): boolean {
  if (t.kind === K.BooleanKeyword || t.kind === K.VoidKeyword || t.kind === K.StringKeyword || t.kind === K.NumberKeyword) return true;
  // Unions: `T | undefined`, of literals and of records (emit.ts and unions.ts check their shape: TSN120, TSN121).
  if (ts.isUnionTypeNode(t)) return t.types.every((x) => isNothing(x) || isAllowedType(x, records));
  if (literalOf(t) !== undefined) return true;
  if (ts.isParenthesizedTypeNode(t)) return isAllowedType(t.type, records);
  // `(a: f64) => f64`: a function value (closures.ts); its parameters and return are checked like a function's.
  if (ts.isFunctionTypeNode(t)) return true;
  if (ts.isArrayTypeNode(t)) return isAllowedType(t.elementType, records);
  // Tuples (`[f64, f64]`, `readonly [A, B]`, `[x: f64, y: f64]`); optional or rest elements are rejected by emit.ts (TSN122).
  if (ts.isTupleTypeNode(t)) return t.elements.every((e) => isAllowedType(ts.isNamedTupleMember(e) ? e.type : ts.isOptionalTypeNode(e) || ts.isRestTypeNode(e) ? e.type : e, records));
  if (ts.isTypeOperatorNode(t) && t.operator === K.ReadonlyKeyword && (ts.isArrayTypeNode(t.type) || ts.isTupleTypeNode(t.type))) return isAllowedType(t.type, records);
  if (ts.isTypeReferenceNode(t)) {
    // Intl.NumberFormat…: classes that Hermes lacks are rejected by emit.ts (intl.ts, TSN080).
    if (ts.isQualifiedName(t.typeName)) return ts.isIdentifier(t.typeName.left) && t.typeName.left.text === 'Intl' && !t.typeArguments;
    if (!ts.isIdentifier(t.typeName)) return false;
    const n = t.typeName.text;
    if (Object.hasOwn(GENERICS, n)) return t.typeArguments?.length === GENERICS[n] && t.typeArguments.every((a) => isAllowedType(a, records));
    // `Table<Coin>`, `Table<Coin, 'id'>`, `Row<Coin>`, `Rows<Coin>`, `Transient<T>` of `xtrjs/store` (types.ts and store.ts check them).
    const s = STORE_GENERICS.get(n);
    if (s !== undefined) return !!t.typeArguments && t.typeArguments.length >= 1 && t.typeArguments.length <= s && t.typeArguments.every((a) => isAllowedType(a, records));
    return (ALLOWED_TYPES.has(n) || records.has(n)) && !t.typeArguments;
  }
  return false;
}

/** `type X = 'a' | 'b'`, `type X = A | B`, `type X = 1`, `type X = [f64, f64]`: an alias of a union, a literal or a tuple (unions.ts). */
function isUnionOrLiteral(t: ts.TypeNode): boolean {
  while (ts.isParenthesizedTypeNode(t)) t = t.type;
  if (ts.isTypeOperatorNode(t) && t.operator === ts.SyntaxKind.ReadonlyKeyword) t = t.type;
  return ts.isUnionTypeNode(t) || literalOf(t) !== undefined || ts.isTupleTypeNode(t);
}

const RESERVED_NAMES = new Set(['f64', 'i32', 'NaN', 'Infinity', 'Math']);

function reservedName(n: string): boolean {
  return n.startsWith('tsn_') || n.startsWith('__') || RESERVED_NAMES.has(n);
}

/**
 * `this` inside an instance member of a class (method, accessor, constructor, field initializer), also inside an
 * arrow function (which has no `this` of its own). A nested `function` or a `static` member has a different one.
 */
function classThis(node: ts.Node): boolean {
  for (let p = node.parent; p; p = p.parent) {
    if (ts.isArrowFunction(p)) continue;
    if (ts.isPropertyDeclaration(p) || ts.isMethodDeclaration(p) || ts.isGetAccessorDeclaration(p) || ts.isSetAccessorDeclaration(p) || ts.isConstructorDeclaration(p)) {
      return !p.modifiers?.some((m) => m.kind === K.StaticKeyword) && !!p.parent && ts.isClassDeclaration(p.parent);
    }
    if (ts.isFunctionLike(p) || ts.isClassLike(p) || ts.isSourceFile(p)) return false;
  }
  return false;
}

function insideFunction(node: ts.Node): boolean {
  for (let p = node.parent; p; p = p.parent) {
    if (ts.isFunctionLike(p)) return true;
  }
  return false;
}

/** `Promise<T>`: the return type of an `async function`; T is checked like any other type. */
function promiseOf(t: ts.TypeNode): ts.TypeNode | undefined {
  return ts.isTypeReferenceNode(t) && ts.isIdentifier(t.typeName) && t.typeName.text === 'Promise' && t.typeArguments?.length === 1 ? t.typeArguments[0] : undefined;
}

export function checkSubset(program: ts.Program): Diagnostic[] {
  // `import * as`: check the program rewritten with named imports (namespaces.ts), at the same positions.
  const flat = noNamespaces(program);
  if (flat) return flat.program && !flat.diagnostics.length ? checkSubset(flat.program).map(flat.remap) : flat.diagnostics;
  const generics = genericImports(program);
  if (generics.length) return generics;
  // Generics: check the program with one copy per type (generics.ts); emitRust already reports their errors.
  const mono = monomorphize(program);
  if (mono) return mono.program && !mono.diagnostics.length ? check(mono.program).map(mono.remap) : mono.diagnostics;
  return check(program);
}

/** The names in lib.es2025.float16.d.ts: the Hermes in React Native 0.88/0.89 has none of them. */
const FLOAT16 = new Set(['f16round', 'Float16Array', 'getFloat16', 'setFloat16']);

/** Is `id` one of the names in lib.es2025.float16.d.ts (and not a user-defined one with the same name)? */
function fromFloat16(id: ts.Identifier, checker: ts.TypeChecker): boolean {
  if (!FLOAT16.has(id.text)) return false;
  const decl = checker.getSymbolAtLocation(id)?.declarations;
  return !!decl?.length && decl.some((d) => d.getSourceFile().fileName.endsWith('lib.es2025.float16.d.ts'));
}

function check(program: ts.Program): Diagnostic[] {
  const out: Diagnostic[] = [];
  const checker = program.getTypeChecker();
  useCheckerEnums(checker);

  for (const sf of xtrSources(program)) {
    STORE_GENERICS = new Map([...storeNames(sf)].flatMap(([local, n]) => (n === 'Table' ? [[local, 2]] : n === 'Row' || n === 'Rows' || n === 'Transient' ? [[local, 1]] : [])));

    const err = (node: ts.Node, code: string, message: string, at?: number) => {
      const pos = at ?? node.getStart(sf);
      const { line, character } = sf.getLineAndCharacterOfPosition(pos);
      out.push({ file: sf.fileName, line: line + 1, col: character + 1, code, message });
    };

    // Records: the top-level aliases `type Name = { … }` (emit.ts validates their fields).
    const records = new Set(
      sf.statements.filter((s) => (ts.isTypeAliasDeclaration(s) && (ts.isTypeLiteralNode(s.type) || derived(s.type) || isUnionOrLiteral(s.type))) || ts.isInterfaceDeclaration(s)).map((s) => (s as ts.TypeAliasDeclaration | ts.InterfaceDeclaration).name.text),
    );
    // Names imported from another *.xtr.ts (modules.ts checks what they are).
    for (const s of sf.statements) {
      const b = ts.isImportDeclaration(s) ? s.importClause?.namedBindings : undefined;
      if (b && ts.isNamedImports(b)) for (const e of b.elements) records.add(e.name.text);
    }
    // Classes: their names are types (the instances); emit.ts (classes.ts) validates their members. Enums too (enums.ts).
    for (const s of sf.statements) if ((ts.isClassDeclaration(s) || ts.isEnumDeclaration(s)) && s.name) records.add(s.name.text);

    const annotation = (t: ts.TypeNode | undefined) => {
      if (!t || t.kind === K.AnyKeyword || isAllowedType(t, records)) return;
      // Float16Array: reported by its name (TSN099, not in Hermes).
      if (ts.isTypeReferenceNode(t) && ts.isIdentifier(t.typeName) && fromFloat16(t.typeName, checker)) return;
      // `catch (e: unknown)`: the only annotation TypeScript allows there (besides any).
      if (t.kind === K.UnknownKeyword && t.parent && ts.isVariableDeclaration(t.parent) && ts.isCatchClause(t.parent.parent)) return;
      // A type parameter of a generic class: already TSN006 on the class (one error, not one per use).
      if (ts.isTypeReferenceNode(t) && ts.isIdentifier(t.typeName)) {
        const name = t.typeName.text;
        const c = ts.findAncestor(t, ts.isClassDeclaration);
        if (c?.typeParameters?.some((p) => p.name.text === name)) return;
      }
      if (ts.isConstructorTypeNode(t)) {
        err(t, 'TSN033', 'constructor types (`new (…) => T`) are not supported: classes are not values; call `new C(…)` where the object is needed');
      } else if (ts.isTypeLiteralNode(t)) {
        err(t, 'TSN011', 'inline object types are not supported: declare the record at the top level (`type Name = { … }`) and use its name');
      } else if (derived(t)) {
        err(t, 'TSN011', `a record derived with ${t.getText(sf)} needs a name: declare \`type Name = ${t.getText(sf)};\` at the top level and use Name (records are nominal: each one is its own struct)`);
      } else {
        err(t, 'TSN011', `unsupported type "${t.getText(sf)}": use number (or i32, f64), boolean, string, a typed array (${ARRAYS}), Array<T>, Map<K, V>, Set<T>, Date, a record type or void`);
      }
    };

    const reserved = (name: ts.Node) => {
      if (ts.isIdentifier(name) && reservedName(name.text)) {
        err(name, 'TSN020', `the name "${name.text}" is reserved by the compiler (prefixes tsn_ and __, and f64, i32, NaN, Infinity, Math)`);
      }
    };

    const visit = (node: ts.Node): void => {
      switch (node.kind) {
        case K.AnyKeyword:
          err(node, 'TSN001', '`any` does not exist in this language: annotate a concrete type');
          break;
        case K.Identifier:
          if ((node as ts.Identifier).text === 'eval') err(node, 'TSN002', '`eval` is not allowed');
          else if (fromFloat16(node as ts.Identifier, checker)) {
            const n = (node as ts.Identifier).text;
            const what = n === 'Float16Array' ? 'Float16Array (ES2025)' : n === 'f16round' ? 'Math.f16round (ES2025)' : `DataView.prototype.${n} (ES2025)`;
            err(ts.isPropertyAccessExpression(node.parent) && node.parent.name === node ? node.parent : node, 'TSN099', `${what} is not available in Hermes yet (React Native 0.88/0.89): it is undefined there, so the JavaScript side would throw and native code cannot give the same result`);
          }
          break;
        case K.BinaryExpression: {
          const b = node as ts.BinaryExpression;
          const op = b.operatorToken;
          // `x == null` / `x != undefined`: the only loose equality allowed, which is exact (undefined or null, both at once).
          if ((op.kind === K.EqualsEqualsToken || op.kind === K.ExclamationEqualsToken) && !isNothingValue(b.left) && !isNothingValue(b.right)) {
            err(op, 'TSN003', `use ${op.kind === K.EqualsEqualsToken ? '===' : '!=='} instead of ${op.kind === K.EqualsEqualsToken ? '==' : '!='}: ${op.kind === K.EqualsEqualsToken ? '==' : '!='} converts its operands first`);
          }
          break;
        }
        case K.DeleteExpression:
          err(node, 'TSN004', '`delete` is not allowed: objects have a fixed shape');
          break;
        case K.ThisKeyword:
          if (!classThis(node)) err(node, 'TSN005', '`this` is only allowed inside the instance members of a class (methods, accessors, the constructor and field initializers), and in arrow functions there');
          break;
        case K.EnumDeclaration:
          if (insideFunction(node)) err(node, 'TSN099', `an enum can only be declared at the top level of the file, not inside a function: move "${(node as ts.EnumDeclaration).name.text}" out`);
          break;
        case K.ClassExpression:
          err(node, 'TSN006', 'class expressions are not supported: declare the class at the top level of the file (`class Name { … }`)');
          break;
        case K.ClassDeclaration:
          if (insideFunction(node)) err(node, 'TSN006', 'a class can only be declared at the top level of the file, not inside a function');
          else if ((node as ts.ClassDeclaration).typeParameters) err((node as ts.ClassDeclaration).typeParameters![0], 'TSN006', GENERIC);
          break;
        // Functions inside functions and functions as values (closures.ts): emit.ts checks each use.
        case K.FunctionExpression:
          if ((node as ts.FunctionExpression).name) {
            err((node as ts.FunctionExpression).name!, 'TSN007', 'a function expression cannot have a name yet: declare a local function (`function name(…) {…}`) or use `const name = (…) => …`');
          }
          if ((node as ts.FunctionExpression).asteriskToken) err(node, 'TSN099', 'generator functions are not supported');
          break;
        case K.FunctionDeclaration:
          if ((node as ts.FunctionDeclaration).asteriskToken) err(node, 'TSN099', 'generator functions are not supported');
          if (insideFunction(node) && (node as ts.FunctionDeclaration).typeParameters) {
            err((node as ts.FunctionDeclaration).typeParameters![0], 'TSN118', 'generic local functions are not supported yet: move the function to the top level of the file (generic functions there get one copy per type)');
          }
          break;
        case K.TaggedTemplateExpression:
          err(node, 'TSN008', 'tagged templates are not supported: the tag receives a cached strings array with a `raw` property; call a function with the values instead');
          break;
        case K.RegularExpressionLiteral:
          err(node, 'TSN008', 'regular expressions are not supported (no engine with the exact semantics of Hermes yet): use the string methods (indexOf, startsWith, includes, replaceAll…) or a loop over charCodeAt');
          break;
        // `await` is validated by emit.ts (what can be awaited). `async` only on a function declared at the top level.
        case K.AsyncKeyword:
          if (!(node.parent && ts.isFunctionDeclaration(node.parent) && !insideFunction(node.parent))) {
            err(node, 'TSN010', 'only top-level function declarations can be `async` (`async function f(…): Promise<T>`): async arrow functions, function expressions and methods are not supported');
          }
          break;
        case K.Parameter:
          annotation((node as ts.ParameterDeclaration).type);
          reserved((node as ts.ParameterDeclaration).name);
          break;
        case K.VariableDeclaration:
          annotation((node as ts.VariableDeclaration).type);
          reserved((node as ts.VariableDeclaration).name);
          break;
        case K.VariableDeclarationList:
          if (!((node as ts.VariableDeclarationList).flags & (ts.NodeFlags.Let | ts.NodeFlags.Const))) {
            err(node, 'TSN019', '`var` is not allowed: use `let` or `const` (the scope of `var` does not match Rust)');
          }
          break;
      }
      if (ts.isFunctionDeclaration(node) && node.name) reserved(node.name);
      if (ts.isFunctionLike(node) && node.type) {
        const async = ts.isFunctionDeclaration(node) && node.modifiers?.some((m) => m.kind === K.AsyncKeyword);
        const t = async ? promiseOf(node.type) : undefined;
        if (async && !t) err(node.type, 'TSN010', 'an async function returns `Promise<T>`, with T one of the types of the language (i32, f64, boolean, a typed array, a record or void)');
        else if (!async && promiseOf(node.type)) err(node.type, 'TSN010', 'a function that returns a Promise is declared `async function` (natively only XTR async functions make promises)');
        else annotation(t ?? node.type);
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
  }

  return out;
}
