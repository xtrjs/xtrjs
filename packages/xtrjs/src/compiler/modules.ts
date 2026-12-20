// Imports between *.xtr.ts files (`import { haversine, type Point } from './geo.xtr'`) and the names in each file.
//
// All the *.xtr.ts files of an app go into a single crate (a single lib.rs). What a file does not export is its own: a
// function or a record with the same name in another file is something else, and in Rust it gets a different name
// (`tsn_m<k>_<name>`) only when the name repeats. Exported functions keep their name (it is the global.__xtr name and
// the C symbol: TSN042 if two files export the same one). Classes are still shared by all files (TSN006).
//
// An import can only come from another *.xtr.ts file (TSN100): anything else is code the native version does not have.
// Imports and re-exports form an acyclic graph (TSN100): each file is compiled after the ones it imports, with their
// signatures already inferred (writable parameters, throwing functions). Functions, records, unions, literal aliases,
// constants and classes can be imported; a re-exported name (`export { f } from`, `export *`) is followed to the file
// that declares it (`origin`): it is the same object. namespaces.ts rewrites `import * as` into named imports.
import ts from 'typescript';
import type { Diagnostic } from './diagnostics.ts';
import { STORE_MODULE } from './store.ts';

const K = ts.SyntaxKind;

/** The files of an XTR program: not .d.ts, and either one of the requested files or a *.xtr.ts file they import. */
export function xtrSources(program: ts.Program): ts.SourceFile[] {
  const roots = new Set(program.getRootFileNames());
  return program.getSourceFiles().filter((sf) => !sf.isDeclarationFile && (roots.has(sf.fileName) || /\.xtr\.ts$/.test(sf.fileName)));
}

/**
 * An import (or a re-export `export … from`) in a file: the declaration, the file it comes from (if it is a *.xtr.ts
 * file of the program) and its names. A re-export gives the file no names (`names` empty): it is only a dependency
 * (compilation order, fingerprint and cycles), like `import * as` (`namespaceName`, which namespaces.ts rewrites).
 */
export type Import = {
  decl: ts.ImportDeclaration | ts.ExportDeclaration;
  /** The specifier text, as written (`./geo.xtr`). */
  spec: string;
  target?: ts.SourceFile;
  /** Local name → name exported by `target` (and the node, for diagnostics). */
  names: { local: string; imported: string; node: ts.ImportSpecifier; typeOnly: boolean }[];
  /** `import * as geo`: the namespace name. */
  namespaceName?: string;
  reexports?: boolean;
};

/** TSN100: what cannot be imported by design (another module, cycles); TSN101: what cannot be yet; TSN044: exports. */
function diag(n: ts.Node, message: string, code: 'TSN100' | 'TSN101' | 'TSN044' = 'TSN100'): Diagnostic {
  const sf = n.getSourceFile();
  const { line, character } = sf.getLineAndCharacterOfPosition(n.getStart(sf));
  return { file: sf.fileName, line: line + 1, col: character + 1, code, message };
}

/**
 * The specifiers of a file's imports and re-exports (`export … from`), in order: the dependencies of the bundle
 * wrapper (transform.ts) and of the fingerprint with imports (xtr-file.ts), which must be the same list. `xtrjs/store`
 * is not one (it is not a *.xtr.ts file, and `importsOf` skips it too).
 */
export function dependencies(sf: ts.SourceFile): string[] {
  const out: string[] = [];
  for (const s of sf.statements) {
    if ((ts.isImportDeclaration(s) || ts.isExportDeclaration(s)) && s.moduleSpecifier && ts.isStringLiteral(s.moduleSpecifier) && s.moduleSpecifier.text !== STORE_MODULE) out.push(s.moduleSpecifier.text);
  }
  return out;
}

/**
 * The declaration an imported or re-exported name comes from, following re-exports (`export { f } from`, `export *`,
 * renames): the file that declares it, its name there and its top-level statement.
 */
export function origin(checker: ts.TypeChecker, name: ts.Identifier): { sf: ts.SourceFile; name: string; decl: ts.Statement } | undefined {
  let sym = checker.getSymbolAtLocation(name);
  if (sym && sym.flags & ts.SymbolFlags.Alias) sym = checker.getAliasedSymbol(sym);
  const d = sym?.declarations?.[0];
  if (!d) return undefined;
  const decl = ts.isVariableDeclaration(d) && ts.isVariableDeclarationList(d.parent) && ts.isVariableStatement(d.parent.parent) ? d.parent.parent : d;
  if (!ts.isSourceFile(decl.parent)) return undefined;
  return { sf: decl.getSourceFile(), name: sym!.name, decl: decl as ts.Statement };
}

/** A name that is only a type (`type`, `interface`): without `type`, a re-export would leave a nonexistent name in JavaScript. */
function isTypeOnlyName(checker: ts.TypeChecker, n: ts.Identifier): boolean {
  let sym = checker.getSymbolAtLocation(n);
  if (sym && sym.flags & ts.SymbolFlags.Alias) sym = checker.getAliasedSymbol(sym);
  return !!sym && !(sym.flags & ts.SymbolFlags.Value);
}

/** The file a specifier leads to, as TypeScript resolves it. */
function resolver(program: ts.Program, spec: ts.Expression): ts.SourceFile | undefined {
  const sym = program.getTypeChecker().getSymbolAtLocation(spec);
  const d = sym?.valueDeclaration ?? sym?.declarations?.[0];
  return d && ts.isSourceFile(d) ? d : undefined;
}

const FROM_XTR = 'a *.xtr.ts file imports only from another *.xtr.ts file (`import { f, type T } from \'./other.xtr\'` or `import * as other from \'./other.xtr\'`)';

/** TSN100 for what a *.xtr.ts file does with `xtrjs/store` other than `import { Store, Table, type Row, type Rows }` (a function: store.ts imports this module). */
const onlyStore = () => `a *.xtr.ts file imports only \`Store\`, \`Table\`, \`Row\`, \`Rows\` and \`Transient\` from '${STORE_MODULE}' (\`import { Store, Table, type Row, type Rows, type Transient } from '${STORE_MODULE}'\`), to declare \`export class X extends Store\`, its tables and the fields it does not save: \`subscribe\` and the rest are used from the app's code, which is where stores are created and watched`;

/** The names a *.xtr.ts file may import from `xtrjs/store`. */
export type StoreName = 'Store' | 'Table' | 'Row' | 'Rows' | 'Transient';
const STORE_NAMES: readonly string[] = ['Store', 'Table', 'Row', 'Rows', 'Transient'] satisfies StoreName[];

/** An `import { Store, Table, type Row, type Rows }` (also renamed) from `xtrjs/store`, or the TSN100 that says why not. */
function storeImport(s: ts.ImportDeclaration, diags: Diagnostic[]) {
  const c = s.importClause;
  const b = c?.namedBindings;
  if (!c || c.name || !b || !ts.isNamedImports(b)) return void diags.push(diag(s, onlyStore()));
  for (const e of b.elements) if (!STORE_NAMES.includes((e.propertyName ?? e.name).text)) diags.push(diag(e, `"${(e.propertyName ?? e.name).text}": ${onlyStore()}`));
}

/**
 * The local names of what `sf` imports from `xtrjs/store` (`import { Table as T }` gives T → Table). A class or a
 * record of the file with the same name is the file's own: TypeScript does not let both exist.
 */
export function storeNames(sf: ts.SourceFile): Map<string, StoreName> {
  const out = new Map<string, StoreName>();
  for (const s of sf.statements) {
    if (!ts.isImportDeclaration(s) || !ts.isStringLiteral(s.moduleSpecifier) || s.moduleSpecifier.text !== STORE_MODULE) continue;
    const b = s.importClause?.namedBindings;
    if (!b || !ts.isNamedImports(b)) continue;
    for (const e of b.elements) {
      const n = (e.propertyName ?? e.name).text;
      if (STORE_NAMES.includes(n)) out.set(e.name.text, n as StoreName);
    }
  }
  return out;
}

/**
 * The imports and re-exports of `sf` (and diagnostics for what is not supported): `import { f, type T }`,
 * `import * as geo`, `export { f, type T } from`, `export * from` (from another *.xtr.ts file) and `export { f }` of an
 * imported name. Importing a module that is not *.xtr.ts is TSN100, even for types only: the wrapper's fingerprint
 * (which decides whether the native code matches this version) cannot follow a .ts file, yet the native layout of its
 * types does change with it.
 */
export function importsOf(program: ts.Program, sf: ts.SourceFile, diags: Diagnostic[]): Import[] {
  const out: Import[] = [];
  const checker = program.getTypeChecker();
  const noXtr = (spec: string) =>
    `"${spec}" is not a *.xtr.ts file: ${FROM_XTR}. Native code cannot call into other modules (only JavaScript has them); move what you need into a *.xtr.ts file, or pass it as a parameter. ` +
    'Not even types: the native layout of a type comes from its file, and the check that picks native or JavaScript code at run time follows only *.xtr.ts files';
  for (const s of sf.statements) {
    if (ts.isExportDeclaration(s)) {
      const c = s.exportClause;
      if (!s.moduleSpecifier) {
        // `export { f }`: only for an imported name (a re-export); what is declared here is exported on its declaration.
        if (!c || !ts.isNamedExports(c)) continue;
        for (const e of c.elements) {
          const local = e.propertyName ?? e.name;
          if (!ts.isIdentifier(local)) continue;
          const sym = checker.getExportSpecifierLocalTargetSymbol(e);
          const d = sym?.declarations?.[0];
          if (d && ts.isImportSpecifier(d) && ts.isStringLiteral(d.parent.parent.parent.moduleSpecifier) && d.parent.parent.parent.moduleSpecifier.text === STORE_MODULE) {
            diags.push(diag(e, `re-exporting "${local.text}": ${onlyStore()}`));
          } else if (!d || !ts.isImportSpecifier(d)) {
            diags.push(diag(e, `put \`export\` on the declaration of "${local.text}" (\`export function ${local.text}\`, \`export const ${local.text}\`, \`export type ${local.text}\`…): that is what makes a function native, and an export list (\`export { ${local.text} }\`) is only for names imported from another *.xtr.ts file`, 'TSN044'));
          } else if (!(checker.getAliasedSymbol(sym!).flags & ts.SymbolFlags.Value) && !s.isTypeOnly && !e.isTypeOnly) {
            diags.push(diag(e, `"${local.text}" is a type: re-export it with \`export type { ${local.text} }\` (Babel and Node remove types one file at a time, and without \`type\` the JavaScript would export a name that does not exist)`, 'TSN044'));
          }
        }
        continue;
      }
      if (!ts.isStringLiteral(s.moduleSpecifier)) continue;
      const spec = s.moduleSpecifier.text;
      if (spec === STORE_MODULE) {
        diags.push(diag(s, `re-exporting from '${STORE_MODULE}': ${onlyStore()}`));
        continue;
      }
      const target = resolver(program, s.moduleSpecifier);
      if (!target || target.isDeclarationFile || !/\.xtr\.ts$/.test(target.fileName)) {
        diags.push(diag(s.moduleSpecifier, noXtr(spec)));
        continue;
      }
      if (c && ts.isNamespaceExport(c)) {
        diags.push(diag(c, `\`export * as ${c.name.getText()} from\` is not supported yet: re-export the names (\`export { f, type T } from '${spec}'\` or \`export * from '${spec}'\`), or import the file with \`import * as\` where it is used`, 'TSN101'));
        continue;
      }
      if (c) {
        for (const e of c.elements) {
          const n = e.propertyName ?? e.name;
          if (ts.isIdentifier(n) && !s.isTypeOnly && !e.isTypeOnly && isTypeOnlyName(checker, n)) {
            diags.push(diag(e, `"${n.text}" is a type: re-export it with \`export { type ${e.getText()} } from\` (Babel and Node remove types one file at a time, and without \`type\` the JavaScript would re-export a name that does not exist)`, 'TSN044'));
          }
        }
      }
      out.push({ decl: s, spec, target, names: [], reexports: true });
      continue;
    }
    if (ts.isImportEqualsDeclaration(s)) {
      diags.push(diag(s, `\`import … = require(…)\` is not supported (it is CommonJS): ${FROM_XTR}`));
      continue;
    }
    if (!ts.isImportDeclaration(s) || !ts.isStringLiteral(s.moduleSpecifier)) continue;
    const spec = s.moduleSpecifier.text;
    // `import { Store } from 'xtrjs/store'`: not a dependency (store.ts).
    if (spec === STORE_MODULE) {
      storeImport(s, diags);
      continue;
    }
    const target = resolver(program, s.moduleSpecifier);
    if (!target || target.isDeclarationFile || !/\.xtr\.ts$/.test(target.fileName)) {
      diags.push(diag(s.moduleSpecifier, noXtr(spec)));
      continue;
    }
    const c = s.importClause;
    if (!c) {
      diags.push(diag(s, `an import without names (\`import '${spec}'\`) does nothing in a *.xtr.ts file: ${FROM_XTR}`));
      continue;
    }
    if (c.name) {
      diags.push(diag(c.name, `default imports are not supported: a *.xtr.ts file has only named exports (TSN044); ${FROM_XTR}, or \`import * as ${c.name.text} from '${spec}'\``));
      continue;
    }
    if (!c.namedBindings) continue;
    if (ts.isNamespaceImport(c.namedBindings)) {
      out.push({ decl: s, spec, target, names: [], namespaceName: c.namedBindings.name.text });
      continue;
    }
    const typeOnly = c.isTypeOnly;
    out.push({
      decl: s,
      spec,
      target,
      names: c.namedBindings.elements.map((e) => ({ local: e.name.text, imported: (e.propertyName ?? e.name).text, node: e, typeOnly: typeOnly || e.isTypeOnly })),
    });
  }
  return out;
}

/**
 * Does `sf` import any class from another *.xtr.ts file (by name, through a barrel or, if the file exports one, through
 * `import * as`)? Then its native code receives native instances of that class, and the wrapper of `sf` only uses the
 * native code if the class's module does too (transform.ts, `__xtrN`).
 */
export function importsClasses(program: ts.Program, sf: ts.SourceFile): boolean {
  const checker = program.getTypeChecker();
  const isClass = (sym: ts.Symbol | undefined) => {
    if (sym && sym.flags & ts.SymbolFlags.Alias) sym = checker.getAliasedSymbol(sym);
    return !!sym?.declarations?.some(ts.isClassDeclaration);
  };
  for (const imp of importsOf(program, sf, [])) {
    if (imp.namespaceName && ts.isImportDeclaration(imp.decl)) {
      const mod = checker.getSymbolAtLocation(imp.decl.moduleSpecifier);
      if (mod && checker.getExportsOfModule(mod).some(isClass)) return true;
    }
    if (imp.names.some((n) => isClass(checker.getSymbolAtLocation(n.node.name)))) return true;
  }
  return false;
}

/** Does `sf` export the name `n`? Its top-level declaration, if any. */
export function isExported(sf: ts.SourceFile, n: string): ts.Statement | undefined {
  return sf.statements.find((s) => {
    if (!(ts.canHaveModifiers(s) && ts.getModifiers(s)?.some((m) => m.kind === K.ExportKeyword))) return false;
    if (ts.isFunctionDeclaration(s) || ts.isClassDeclaration(s) || ts.isTypeAliasDeclaration(s) || ts.isInterfaceDeclaration(s)) return s.name?.text === n;
    if (ts.isVariableStatement(s)) return s.declarationList.declarations.some((d) => ts.isIdentifier(d.name) && d.name.text === n);
    return false;
  });
}

/**
 * The files in compilation order: each one after the *.xtr.ts files it imports. A cycle is TSN100 (at the first import
 * that closes it); the files on the cycle are compiled anyway, in program order.
 */
export function sortItems(program: ts.Program, sources: ts.SourceFile[], diags: Diagnostic[]): ts.SourceFile[] {
  const inside = new Set(sources);
  const state = new Map<ts.SourceFile, 'visiting' | 'ready'>();
  const out: ts.SourceFile[] = [];
  const ignore: Diagnostic[] = [];
  const visit = (sf: ts.SourceFile, path: ts.SourceFile[]) => {
    if (state.get(sf) === 'ready') return;
    state.set(sf, 'visiting');
    for (const imp of importsOf(program, sf, ignore)) {
      const d = imp.target;
      if (!d || !inside.has(d)) continue;
      if (state.get(d) === 'visiting') {
        const cycle = [...path.slice(path.indexOf(d)), sf, d].map((x) => x.fileName.split(/[\\/]/).pop()).join(' → ');
        diags.push(diag(imp.decl.moduleSpecifier!, `import cycle (${cycle}): *.xtr.ts files cannot import each other in a cycle; move what both need into a third file`));
        continue;
      }
      visit(d, [...path, sf]);
    }
    state.set(sf, 'ready');
    out.push(sf);
  };
  for (const sf of sources) visit(sf, []);
  return out;
}

/**
 * The Rust name of each file's functions (and constants) and records: their own, unless another file declares the same
 * one (then `tsn_m<k>_<name>`, with `k` the file's position). Exported functions and classes always keep their own.
 */
export function rustNames(sources: ts.SourceFile[]): (sf: ts.SourceFile, name: string, cls: 'value' | 'typ', fixed: boolean) => string | undefined {
  const values = new Map<string, number>();
  const types = new Map<string, number>();
  const count = (m: Map<string, number>, ns: Set<string>) => {
    for (const n of ns) m.set(n, (m.get(n) ?? 0) + 1);
  };
  for (const sf of sources) {
    const v = new Set<string>();
    const t = new Set<string>();
    for (const s of sf.statements) {
      if (ts.isFunctionDeclaration(s) && s.name) v.add(s.name.text);
      else if (ts.isVariableStatement(s)) for (const d of s.declarationList.declarations) if (ts.isIdentifier(d.name)) v.add(d.name.text);
      if ((ts.isTypeAliasDeclaration(s) || ts.isInterfaceDeclaration(s) || ts.isClassDeclaration(s)) && s.name) t.add(s.name.text);
    }
    count(values, v);
    count(types, t);
  }
  const index = new Map(sources.map((sf, k) => [sf, k]));
  return (sf, name, cls, fixed) => {
    if (fixed || ((cls === 'value' ? values : types).get(name) ?? 0) < 2) return undefined;
    return `tsn_m${index.get(sf) ?? 0}_${name}`;
  };
}

/**
 * Imports of generic functions or records from another file: not yet (TSN101). Checked before monomorphization
 * (generics.ts), which makes each file's copies from its own uses and does not follow imports.
 */
export function genericImports(program: ts.Program): Diagnostic[] {
  const out: Diagnostic[] = [];
  const ignore: Diagnostic[] = [];
  const checker = program.getTypeChecker();
  const generic = (id: ts.Identifier) => {
    const d = origin(checker, id)?.decl;
    return !!d && (ts.isFunctionDeclaration(d) || ts.isTypeAliasDeclaration(d) || ts.isInterfaceDeclaration(d) || ts.isClassDeclaration(d)) && !!d.typeParameters;
  };
  const message = (n: string) => `"${n}" is generic: importing or re-exporting generic functions or records from another *.xtr.ts file is not supported yet (each file makes its own copies); declare it in the file that uses it`;
  for (const sf of xtrSources(program)) {
    for (const imp of importsOf(program, sf, ignore)) {
      // Through a barrel too: the name is followed to its declaration.
      for (const n of imp.names) if (generic(n.node.name)) out.push(diag(n.node, message(n.imported), 'TSN101'));
      const c = ts.isExportDeclaration(imp.decl) ? imp.decl.exportClause : undefined;
      if (c && ts.isNamedExports(c)) for (const e of c.elements) if (ts.isIdentifier(e.propertyName ?? e.name) && generic((e.propertyName ?? e.name) as ts.Identifier)) out.push(diag(e, message((e.propertyName ?? e.name).text), 'TSN101'));
    }
  }
  return out;
}

/**
 * `Pick<R, 'a' | 'b'>`, `Omit<R, 'c'>`, `Partial<R>`, `Readonly<R>` (nested too): a new named record (named after the
 * alias) whose fields come from R's, in R's order. Only as the value of a `type Name = …`.
 */
export function derived(t: ts.TypeNode): { op: 'Pick' | 'Omit' | 'Partial' | 'Readonly'; base: ts.TypeNode; keys?: ts.TypeNode } | undefined {
  if (!ts.isTypeReferenceNode(t) || !ts.isIdentifier(t.typeName)) return undefined;
  const op = t.typeName.text;
  const a = t.typeArguments ?? [];
  if ((op === 'Pick' || op === 'Omit') && a.length === 2) return { op, base: a[0], keys: a[1] };
  if ((op === 'Partial' || op === 'Readonly') && a.length === 1) return { op, base: a[0] };
  return undefined;
}
