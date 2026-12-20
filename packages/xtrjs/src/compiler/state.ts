// State across calls (docs/language.md#exported-classes-state-across-calls): an exported class (`export class C`, not an error class) is a native object
// in Release. Each public member (constructor, methods, accessors) is published as a registry function with the
// instance as its first parameter (XTR_HANDLE); the module wrapper (transform.ts) exports a class with those members
// that calls those functions, and the bridge keeps the Rust instance as the native state of the JS object.
//
// Rules:
// - TSN090: instance fields are #private (JS does not see the state except through the methods).
// - TSN091 (pending): no extends or subclasses, abstract, generics or static methods (async methods are already TSN010).
// - The state may reach hierarchies with cycles (also through function values): cycle collection
//   (classes.ts, CLASSES_RUNTIME) only frees what no instance held by JS can reach any more.
// - TSN063: a method does not return instances; it only receives standalone instances (not inside another value) of
//   exported classes.
import ts from 'typescript';
import type { Class, Classes } from './classes.ts';
import type { Diagnostic } from './diagnostics.ts';
import type { ExportedFn } from './emit.ts';
import { extendsStore } from './store.ts';
import { CompileError, fail, isCls, isList, isMap, isOpt, isRec, isSet, type RecTy, type Ty, tyName } from './types.ts';

const K = ts.SyntaxKind;

const hasMod = (n: ts.Node, k: ts.SyntaxKind) => (ts.canHaveModifiers(n) ? (ts.getModifiers(n) ?? []).some((m) => m.kind === k) : false);

/** An exported class that lives on the native side (error classes cross differently: XTR_CUSTOM_ERROR). */
export function isExported(c: Class): boolean {
  return !c.error && hasMod(c.decl, K.ExportKeyword);
}

/** `persist`: the native save and load of an exported store (persist-emit.ts), `<Class>__persist__save|load|bytes`. */
export type Member = 'new' | 'm' | 'get' | 'set' | 'persist';

/** A member's name in the registry (and in global.__xtr): it shares the namespace of the exports. */
export function registryName(cls: string, typ: Member, key: string): string {
  if (typ === 'new') return `${cls}__constructor`;
  return typ === 'm' ? `${cls}__${key}` : `${cls}__${typ}__${key}`;
}

/** The type contains a class instance (also inside a record, an optional or a collection). */
function withClass(t: Ty, seen: Set<RecTy> = new Set()): boolean {
  if (isCls(t)) return true;
  if (isOpt(t)) return withClass(t.opt, seen);
  if (isList(t)) return withClass(t.list, seen);
  if (isSet(t)) return withClass(t.set, seen);
  if (isMap(t)) return withClass(t.val, seen);
  if (isRec(t) && !seen.has(t)) return (seen.add(t), t.fields.some((f) => withClass(f.ty, seen)));
  return false;
}

/**
 * Why a type in the signature of an export (or of a method of an exported class) cannot cross as an instance:
 * `undefined` if it carries no instances, or if it is a standalone instance of an exported class in an allowed position.
 */
export function instanceNoCross(t: Ty, classes: Classes, loc: 'param' | 'ret', async: boolean): string | undefined {
  if (!withClass(t)) return undefined;
  if (loc === 'ret') return `returns ${tyName(t)}: returning an instance is not supported yet (JavaScript must get the same object for the same native instance); return its data, or create the instance in JavaScript with \`new\``;
  if (!isCls(t)) return `takes ${tyName(t)}: an instance crosses only as a parameter of its own (not inside an array, a map, a record or an optional) yet`;
  const c = classes.get(t.cls);
  if (!c || !isExported(c)) return `takes ${tyName(t)}: only instances of exported classes cross to JavaScript (they live natively; any other instance would reach JavaScript as a plain object without its class, its methods or its identity); export the class, or pass its fields`;
  if (async) return `takes ${tyName(t)}: an async function runs on another thread, and the state of an exported class is used only on the JavaScript thread; pass its data`;
  return undefined;
}

/** The rules for an exported class; errors go to `diags`. */
export function validateExported(classes: Classes, diags: Diagnostic[], all: Classes = classes) {
  for (const c of classes.values()) {
    if (!isExported(c)) continue;
    try {
      validate(c, all);
    } catch (e) {
      if (e instanceof CompileError) diags.push(e.diag);
      else throw e;
    }
  }
}

function validate(c: Class, classes: Classes) {
  const name = c.decl.name ?? c.decl;
  if (c.parent) fail(c.decl.heritageClauses![0], 'TSN091', `an exported class cannot \`extends\` another class yet: "${c.name}" lives natively, and its JavaScript class would need the parent's methods too; copy what it needs, or keep the parent as a field`);
  // A subclass of a store is TSN151 (store.ts).
  if (c.children.length && !c.isStore) fail(c.children[0].decl.name ?? c.children[0].decl, 'TSN091', `"${c.children[0].name}" extends the exported class "${c.name}": subclasses of an exported class are not supported yet (in JavaScript, extend the exported class in the app instead)`);
  if (c.isAbstract) fail(name, 'TSN091', `an exported class cannot be \`abstract\` yet`);
  for (const f of c.fields) {
    if (!f.key.startsWith('#')) {
      const priv = hasMod(f.decl, K.PrivateKeyword) || hasMod(f.decl, K.ProtectedKeyword);
      fail(f.decl, 'TSN090', `the exported class "${c.name}" keeps its state natively, so JavaScript must not see its fields: "${f.key}" ${priv ? 'is `private` only for TypeScript (in JavaScript it is an ordinary property, seen by Object.keys, JSON.stringify and spread)' : 'is a public field'}; declare it \`#${f.key}\` and expose it with a getter if needed`);
    }
  }
  for (const m of c.methods) {
    if (m.typ === 'static') fail(m.decl.name, 'TSN091', `static methods of an exported class are not supported yet: "${m.key}" would run natively without an instance; use a function of the file (\`static readonly\` constants are fine)`);
    if (m.key.startsWith('#')) continue;
    for (const [i, p] of m.sig.params.entries()) {
      const reason = instanceNoCross(p.ty, classes, 'param', false);
      if (reason) fail((m.decl as ts.FunctionLikeDeclaration).parameters[i] ?? m.decl.name, 'TSN063', `the method "${c.name}.${m.key}" ${reason}`);
    }
    const reason = instanceNoCross(m.sig.ret, classes, 'ret', false);
    if (reason) fail((m.decl as ts.FunctionLikeDeclaration).type ?? m.decl.name, 'TSN063', `the method "${c.name}.${m.key}" ${reason}`);
  }
  for (const [i, p] of c.init.params.entries()) {
    const reason = instanceNoCross(p.ty, classes, 'param', false);
    if (reason) fail(c.ctor?.parameters[i] ?? name, 'TSN063', `the constructor of "${c.name}" ${reason}`);
  }
}

/** The registry functions of the exported classes: the constructor, the public methods and accessors. */
export function classExports(classes: Classes, locate: (n: ts.Node) => { file: string; line: number; col: number }): ExportedFn[] {
  const out: ExportedFn[] = [];
  for (const c of classes.values()) {
    if (!isExported(c)) continue;
    const self: Ty = { cls: c.name };
    out.push({
      name: registryName(c.name, 'new', ''),
      params: c.init.params.map((p) => p.ty),
      ret: self,
      paramNames: c.init.params.map((p) => p.name),
      loc: locate(c.ctor ?? c.decl.name ?? c.decl),
      throws: c.init.throws === true,
      async: false,
      rust: c.rustNew,
      cls: { name: c.name, typ: 'new', key: '' },
    });
    for (const m of c.methods) {
      if (m.key.startsWith('#') || m.typ === 'static') continue;
      out.push({
        name: registryName(c.name, m.typ, m.key),
        params: [self, ...m.sig.params.map((p) => p.ty)],
        ret: m.sig.ret,
        paramNames: ['this', ...m.sig.params.map((p) => p.name)],
        loc: locate(m.decl.name),
        throws: m.sig.throws === true,
        limit: m.sig.limit === true,
        async: false,
        rust: m.rust,
        cls: { name: c.name, typ: m.typ, key: m.key },
      });
    }
  }
  return out;
}

/**
 * Generic exported classes, and generic methods of an exported class, are TSN091. They are checked in the original
 * program: after monomorphization (generics.ts), each copy is a class or method without type parameters.
 */
export function exportedGenerics(program: ts.Program): Diagnostic[] {
  const diags: Diagnostic[] = [];
  const checker = program.getTypeChecker();
  const test = (n: ts.Node, msg: string) => {
    try {
      fail(n, 'TSN091', msg);
    } catch (e) {
      if (e instanceof CompileError) diags.push(e.diag);
      else throw e;
    }
  };
  for (const sf of program.getSourceFiles()) {
    if (sf.isDeclarationFile) continue;
    for (const s of sf.statements) {
      // Generic error classes are already TSN083 (exported ones cross as errors, not as objects).
      // A class with `extends` is already TSN091 (validate), except a store (`extends Store`, store.ts).
      if (!ts.isClassDeclaration(s) || !s.name || (s.heritageClauses && !extendsStore(checker, s))) continue;
      if (!ts.getModifiers(s)?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)) continue;
      if (s.typeParameters) test(s.typeParameters[0], `an exported class cannot be generic yet: natively there is one class per type argument, and JavaScript has one class; write "${s.name.text}" for the type it needs`);
      for (const m of s.members) {
        const tp = (m as ts.MethodDeclaration).typeParameters;
        if (tp && ts.isMethodDeclaration(m)) test(tp[0], `generic methods of an exported class are not supported yet: "${m.name.getText(sf)}" would need one native function per type argument behind one JavaScript method`);
      }
    }
  }
  return diags;
}
