// Generics: generic functions, classes, methods and records, by monomorphization at the source level.
//
// Before the other phases, the program is rewritten: each generic declaration is replaced by one copy per list of
// type arguments in use (`id<f64>` → `function id__f64(x: f64): f64`), and each use by the name of its copy
// (`id(a)` → `id__f64(a)`, `Box<string>` → `Box__str`). The rest of the compiler sees a program without generics, so
// every analysis (mutated parameters, throwing functions, TSN065 borrows, hierarchies, dispatch) runs on each copy as on
// any other declaration. In JavaScript the type arguments are erased: each copy is the same code as the generic
// declaration, with concrete types, and the compiler checks it in full.
//
// Type arguments come from the call (`f<f64>(x)`) or from what TypeScript infers (`getResolvedSignature`). `i32` and
// `f64` are both `number` to TypeScript: where inference yields `number`, the argument comes from the annotations of the
// call's arguments (the variable, the field, the result of the function being passed), and if it cannot be known, it is
// TSN082 (write the type argument).
//
// Diagnostics from the rewritten program are reported at positions in the original (with the copy in the message).
import ts from 'typescript';
import type { Diagnostic } from './diagnostics.ts';
import { loadProgram } from './frontend.ts';
import { xtrSources } from './modules.ts';

/** A concrete type: name and arguments. `|` is a union; `number` is a number not known to be i32 or f64. */
type TT = { n: string; a: TT[] };

type GenDecl = ts.FunctionDeclaration | ts.ClassDeclaration | ts.TypeAliasDeclaration | ts.InterfaceDeclaration | ts.MethodDeclaration;
type Mapping = Map<ts.TypeParameterDeclaration, TT>;

type Inst = {
  decl: GenDecl;
  args: TT[];
  M: Mapping;
  name: string;
  pretty: string;
  owner?: Inst;
  ctx?: Ctx;
};

type Edit = { ini: number; end: number; text?: string; hole?: GenDecl };

type Ctx = { sf: ts.SourceFile; region: ts.Node; M: Mapping; inst?: Inst; edits: Edit[] };

type Piece = { text: string; orig: number; exact: boolean; inst?: Inst };

class ErrorGen extends Error {
  node: ts.Node;
  code: string;
  constructor(node: ts.Node, code: string, message: string) {
    super(message);
    this.node = node;
    this.code = code;
  }
}

const failure = (node: ts.Node, code: string, message: string): never => {
  throw new ErrorGen(node, code, message);
};

export type Mono = {
  program?: ts.Program;
  diagnostics: Diagnostic[];
  remap: (d: Diagnostic) => Diagnostic;
};

const CACHE = new WeakMap<ts.Program, Mono | null>();

function isGeneric(n: ts.Node): n is GenDecl {
  return (
    (ts.isFunctionDeclaration(n) || ts.isClassDeclaration(n) || ts.isTypeAliasDeclaration(n) || ts.isInterfaceDeclaration(n) || ts.isMethodDeclaration(n)) &&
    !!n.typeParameters?.length
  );
}

function hasGenerics(sf: ts.SourceFile): boolean {
  const see = (n: ts.Node): boolean => {
    if (isGeneric(n) && !ts.isFunctionLike(n.parent) && !ts.isBlock(n.parent)) return true;
    if (ts.isClassDeclaration(n)) return n.members.some(see);
    return false;
  };
  return sf.statements.some(see);
}

/** The program without generics (cached per program); `undefined` if there are no generic declarations. */
export function monomorphize(program: ts.Program): Mono | undefined {
  const c = CACHE.get(program);
  if (c !== undefined) return c ?? undefined;
  const files = xtrSources(program);
  if (!files.some(hasGenerics)) {
    CACHE.set(program, null);
    return undefined;
  }
  const m = new Monomorphizer(program).execute(files);
  CACHE.set(program, m);
  return m;
}

const NUM = 'number';
const UNION = '|';
const ARRAYS = new Set(['Array', 'ReadonlyArray']);
const TYPED: Record<string, 'f64' | 'i32'> = {
  Float64Array: 'f64', Float32Array: 'f64', Uint32Array: 'f64',
  Int32Array: 'i32', Int16Array: 'i32', Int8Array: 'i32', Uint16Array: 'i32', Uint8Array: 'i32', Uint8ClampedArray: 'i32',
};
const tt = (n: string, a: TT[] = []): TT => ({ n, a });

function maybeNull(t: TT): boolean {
  return t.n === 'undefined' || t.n === 'null';
}
/** The normalized union: no duplicates, the type first and `null`/`undefined` last. */
function union(ts_: TT[]): TT {
  const flattened = ts_.flatMap((t) => (t.n === UNION ? t.a : [t]));
  const seen = new Map<string, TT>();
  for (const t of flattened) seen.set(key(t), t);
  const all = [...seen.values()];
  const order = [...all.filter((t) => !maybeNull(t)), ...all.filter((t) => t.n === 'null'), ...all.filter((t) => t.n === 'undefined')];
  return order.length === 1 ? order[0] : tt(UNION, order);
}
function noNulls(t: TT): TT {
  if (t.n !== UNION) return t;
  const r = t.a.filter((x) => !maybeNull(x));
  return r.length === 1 ? r[0] : tt(UNION, r);
}
function key(t: TT): string {
  if (t.n === UNION) return t.a.map(key).join(' | ');
  return t.a.length ? `${t.n}<${t.a.map(key).join(', ')}>` : t.n;
}
function withNumber(t: TT): boolean {
  return t.n === NUM || t.a.some(withNumber);
}
/**
 * `number` (what TypeScript infers without knowing whether it is i32 or f64) as f64: `number` is an f64 in the
 * language, and an i32 fits in an f64 without loss (exact implicit conversion).
 */
function aF64(t: TT): TT {
  if (t.n === NUM) return tt('f64');
  return tt(t.n, t.a.map(aF64));
}
/** i32 and f64 as number: to compare with what TypeScript sees. */
function numberize(t: TT): TT {
  if (t.n === 'i32' || t.n === 'f64') return tt(NUM);
  return tt(t.n, t.a.map(numberize));
}
function compatibles(a: TT, b: TT): boolean {
  return key(numberize(a)) === key(numberize(b));
}
function mangle(t: TT): string {
  if (t.n === UNION) {
    const rest = t.a.filter((x) => !maybeNull(x));
    const u = t.a.some((x) => x.n === 'undefined');
    const n = t.a.some((x) => x.n === 'null');
    const base = rest.map(mangle).join('_or_');
    return `${u && n ? 'nullish' : n ? 'null' : u ? 'opt' : 'u'}_${base}`;
  }
  const n = t.n === 'string' ? 'str' : t.n === 'boolean' ? 'bool' : ARRAYS.has(t.n) ? 'arr' : t.n.replace(/[^A-Za-z0-9_]/g, '_');
  return t.a.length ? `${n}_${t.a.map(mangle).join('_')}` : n;
}
function pretty(t: TT): string {
  if (t.n === UNION) return t.a.map(pretty).join(' | ');
  if (t.n === 'Array') return `${t.a[0].n === UNION ? `(${pretty(t.a[0])})` : pretty(t.a[0])}[]`;
  return t.a.length ? `${t.n}<${t.a.map(pretty).join(', ')}>` : t.n;
}

class Monomorphizer {
  program: ts.Program;
  checker: ts.TypeChecker;
  insts = new Map<string, Inst>();
  list: Inst[] = [];
  queue: Inst[] = [];
  /** The files' identifiers: copy names do not clash with them. */
  usedFields = new Set<string>();
  constructor(program: ts.Program) {
    this.program = program;
    this.checker = program.getTypeChecker();
  }

  execute(files: readonly ts.SourceFile[]): Mono {
    const diagnostics: Diagnostic[] = [];
    const roots = new Map<ts.SourceFile, Ctx>();
    for (const sf of files) {
      // Copy names do not clash with any identifier in the file.
      const see = (n: ts.Node): void => {
        if (ts.isIdentifier(n) || ts.isPrivateIdentifier(n)) this.usedFields.add(n.text);
        ts.forEachChild(n, see);
      };
      see(sf);
    }
    const report = (e: unknown, sf: ts.SourceFile) => {
      if (!(e instanceof ErrorGen)) throw e;
      const s = e.node.getSourceFile() ?? sf;
      const { line, character } = s.getLineAndCharacterOfPosition(e.node.getStart(s));
      diagnostics.push({ file: s.fileName, line: line + 1, col: character + 1, code: e.code, message: e.message });
    };
    for (const sf of files) {
      const ctx: Ctx = { sf, region: sf, M: new Map(), edits: [] };
      roots.set(sf, ctx);
      try {
        this.checkDeclarations(sf);
        this.traverse(ctx);
      } catch (e) {
        report(e, sf);
      }
    }
    while (this.queue.length && !diagnostics.length) {
      const inst = this.queue.shift()!;
      try {
        if (this.list.length > 400) failure(inst.decl.name ?? inst.decl, 'TSN083', `too many copies of generic declarations (the last one, ${inst.pretty}): a generic that calls itself with a bigger type (\`f<T[]>\` inside \`f<T>\`) would need infinitely many copies`);
        this.traverse(inst.ctx!);
      } catch (e) {
        report(e, inst.ctx!.sf);
      }
    }
    if (diagnostics.length) return { diagnostics, remap: (d) => d };

    // The new texts and, for each one, the pieces that map back to the original positions.
    const texts = new Map<string, string>();
    const maps = new Map<string, { pieces: (Piece & { updated: number })[]; original: ts.SourceFile; updated: string; lines: number[] }>();
    for (const [sf, ctx] of roots) {
      const pieces = this.assemble(ctx);
      let pos = 0;
      const withPos = pieces.map((p) => {
        const r = { ...p, updated: pos };
        pos += p.text.length;
        return r;
      });
      const updated = pieces.map((p) => p.text).join('');
      texts.set(sf.fileName, updated);
      const lines = [0];
      for (let i = 0; i < updated.length; i++) if (updated.charCodeAt(i) === 10) lines.push(i + 1);
      maps.set(sf.fileName, { pieces: withPos, original: sf, updated, lines });
    }
    const names = [...this.insts.values()].map((i) => [i.name, i.pretty] as const).sort((a, b) => b[0].length - a[0].length);
    const remap = (d: Diagnostic): Diagnostic => {
      const m = maps.get(d.file);
      if (!m) return d;
      const off = (m.lines[d.line - 1] ?? m.updated.length) + d.col - 1;
      let lo = 0;
      let hi = m.pieces.length - 1;
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (m.pieces[mid].updated <= off) lo = mid;
        else hi = mid - 1;
      }
      const p = m.pieces[lo];
      const orig = p ? (p.exact ? p.orig + Math.min(off - p.updated, p.text.length) : p.orig) : 0;
      const { line, character } = m.original.getLineAndCharacterOfPosition(Math.min(orig, m.original.text.length));
      let message = d.message;
      for (const [n, b] of names) message = message.split(n).join(b);
      if (p?.inst) message += ` (in ${p.inst.pretty})`;
      return { ...d, line: line + 1, col: character + 1, message };
    };
    const files2 = [...roots.keys()].map((sf) => sf.fileName);
    const updated = loadProgram(files2, texts);
    // The rewritten program has the same types as the original: a TypeScript error here is a type the concrete copy
    // does not accept (e.g. two different copies that TypeScript conflated because they are structurally identical).
    const ts2 = updated.diagnostics.filter((d) => maps.has(d.file)).map(remap);
    return { program: updated.program, diagnostics: ts2, remap };
  }

  // ---------------------------------------------------------------- unsupported forms

  checkDeclarations(sf: ts.SourceFile) {
    for (const s of sf.statements) {
      if (ts.isFunctionDeclaration(s) && s.typeParameters?.length && s.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)) {
        failure(s.typeParameters[0], 'TSN082', `the export "${s.name?.text}" cannot be generic: JavaScript can call it with any type, and native code needs one concrete type per copy; export one function per type (\`export function ${s.name?.text}F64(…)\`) that calls the generic one`);
      }
      if (!ts.isClassDeclaration(s)) continue;
      if (s.typeParameters?.length) {
        for (const m of s.members) {
          if (ts.canHaveModifiers(m) && ts.getModifiers(m)?.some((x) => x.kind === ts.SyntaxKind.StaticKeyword)) {
            failure(m, 'TSN083', `static members of a generic class are not supported yet (there is one class in JavaScript and one copy per type natively): move "${m.name?.getText() ?? 'static'}" to a top-level function`);
          }
        }
        if (this.isError(s)) failure(s.typeParameters[0], 'TSN083', 'a custom error class cannot be generic: the error crosses to JavaScript by its class name');
      }
      for (const m of s.members) {
        if (!ts.isMethodDeclaration(m) || !m.typeParameters?.length) continue;
        if (ts.getModifiers(m)?.some((x) => x.kind === ts.SyntaxKind.AbstractKeyword) || !m.body) {
          failure(m.typeParameters[0], 'TSN083', 'an abstract generic method is not supported yet: each subclass would need the same copies');
        }
        const name = m.name.getText();
        if (this.redefined(s, name)) {
          failure(m.typeParameters[0], 'TSN083', `the generic method "${name}" is redefined in a parent class or a subclass: overriding generic methods is not supported yet (each copy would need the same copy in every class of the hierarchy); give it another name`);
        }
      }
    }
  }

  isError(c: ts.ClassDeclaration): boolean {
    for (let k: ts.ClassDeclaration | undefined = c; k; k = this.parent(k)) {
      const h = k.heritageClauses?.find((x) => x.token === ts.SyntaxKind.ExtendsKeyword)?.types[0];
      if (h && ts.isIdentifier(h.expression) && /Error$/.test(h.expression.text) && !this.classOf(h.expression)) return true;
    }
    return false;
  }

  parent(c: ts.ClassDeclaration): ts.ClassDeclaration | undefined {
    const h = c.heritageClauses?.find((x) => x.token === ts.SyntaxKind.ExtendsKeyword)?.types[0];
    return h ? this.classOf(h.expression) : undefined;
  }

  classOf(e: ts.Node): ts.ClassDeclaration | undefined {
    const s = this.checker.getSymbolAtLocation(e);
    const d = s?.declarations?.find(ts.isClassDeclaration);
    return d && !d.getSourceFile().isDeclarationFile ? d : undefined;
  }

  /** Another class in the hierarchy (ancestor or descendant) declares a member with that name. */
  redefined(c: ts.ClassDeclaration, name: string): boolean {
    const has = (k: ts.ClassDeclaration) => k.members.some((m) => m.name?.getText() === name);
    for (let p = this.parent(c); p; p = this.parent(p)) if (has(p)) return true;
    for (const sf of this.program.getSourceFiles()) {
      if (sf.isDeclarationFile) continue;
      for (const s of sf.statements) {
        if (!ts.isClassDeclaration(s) || s === c) continue;
        for (let p = this.parent(s); p; p = this.parent(p)) if (p === c && has(s)) return true;
      }
    }
    return false;
  }

  // ---------------------------------------------------------------- instances

  /** The copy of `decl` for `args` (with `owner`, the copy of a method's class), created if it did not exist. */
  instantiate(decl: GenDecl, args: TT[], at: ts.Node, owner?: Inst): Inst {
    const tps = decl.typeParameters!;
    if (args.length !== tps.length) failure(at, 'TSN082', `${tps.length} type argument${tps.length > 1 ? 's' : ''} expected`);
    args = args.map(aF64);
    for (const a of args) {
      const prof = (t: TT): number => 1 + Math.max(0, ...t.a.map(prof));
      if (prof(a) > 8) failure(at, 'TSN083', `the type ${pretty(a)} is too deep: a generic that calls itself with a bigger type (\`f<T[]>\` inside \`f<T>\`) would need infinitely many copies`);
    }
    const k = `${owner ? owner.name + '.' : ''}${this.idOf(decl)}<${args.map(key).join(', ')}>`;
    const existing = this.insts.get(k);
    if (existing) return existing;
    const baseName = decl.name!.getText();
    let name = `${baseName}__${args.map(mangle).join('_')}`;
    for (let i = 2; this.usedFields.has(name); i++) name = `${baseName}__${args.map(mangle).join('_')}_${i}`;
    this.usedFields.add(name);
    const M: Mapping = new Map(owner?.M);
    tps.forEach((p, i) => M.set(p, args[i]));
    const pref = owner ? `${owner.pretty}.` : ts.isMethodDeclaration(decl) && ts.isClassDeclaration(decl.parent) ? `${decl.parent.name?.text}.` : '';
    const inst: Inst = { decl, args, M, name, pretty: `${pref}${baseName}<${args.map(pretty).join(', ')}>`, owner };
    inst.ctx = { sf: decl.getSourceFile(), region: decl, M, inst, edits: [] };
    this.insts.set(k, inst);
    this.list.push(inst);
    this.queue.push(inst);
    return inst;
  }

  idOf(d: ts.Node): string {
    return `${d.getSourceFile().fileName}:${d.pos}`;
  }

  ambiguous(n: string, tps: readonly ts.TypeParameterDeclaration[], updated = false): string {
    const list = tps.map(() => 'f64').join(', ');
    return `the type arguments of "${n}" cannot be known here: TypeScript sees i32 and f64 as the same \`number\`, and neither the arguments nor the place of the ${updated ? '`new`' : 'call'} say which one it is; write them (\`${updated ? 'new ' : ''}${n}<${list}>(…)\`)`;
  }

  // ---------------------------------------------------------------- types

  /** An annotation with the type parameters of `M` substituted. */
  nodeTT(node: ts.TypeNode, M: Mapping): TT {
    if (ts.isParenthesizedTypeNode(node)) return this.nodeTT(node.type, M);
    if (ts.isTypeOperatorNode(node) && node.operator === ts.SyntaxKind.ReadonlyKeyword && ts.isArrayTypeNode(node.type)) return tt('ReadonlyArray', [this.nodeTT(node.type.elementType, M)]);
    if (ts.isArrayTypeNode(node)) return tt('Array', [this.nodeTT(node.elementType, M)]);
    if (ts.isUnionTypeNode(node)) return union(node.types.map((t) => this.nodeTT(t, M)));
    switch (node.kind) {
      case ts.SyntaxKind.NumberKeyword:
        // An explicit `number`: an f64 (types.ts).
        return tt('f64');
      case ts.SyntaxKind.StringKeyword:
        return tt('string');
      case ts.SyntaxKind.BooleanKeyword:
        return tt('boolean');
      case ts.SyntaxKind.UndefinedKeyword:
        return tt('undefined');
      case ts.SyntaxKind.VoidKeyword:
        return tt('void');
    }
    if (ts.isLiteralTypeNode(node) && node.literal.kind === ts.SyntaxKind.NullKeyword) return tt('null');
    if (ts.isTypeReferenceNode(node)) {
      if (ts.isQualifiedName(node.typeName)) return tt(node.typeName.getText());
      const sym = this.checker.getSymbolAtLocation(node.typeName);
      const tp = sym?.declarations?.find(ts.isTypeParameterDeclaration);
      if (tp) return M.get(tp) ?? failure(node, 'TSN083', `the type parameter ${tp.name.text} cannot be used here`);
      const args = (node.typeArguments ?? []).map((a) => this.nodeTT(a, M));
      const g = this.genOfType(node.typeName);
      if (g && args.length < g.typeParameters!.length) {
        // Default arguments (`class Box<T = f64>` used as `Box`).
        const M2: Mapping = new Map(M);
        g.typeParameters!.forEach((p, i) => {
          const v = args[i] ?? (p.default ? this.nodeTT(p.default, M2) : failure(node, 'TSN082', `"${node.getText()}" needs its type arguments`));
          M2.set(p, v);
          args[i] = v;
        });
      }
      return tt(node.typeName.text, args);
    }
    return this.ttOfType(this.checker.getTypeFromTypeNode(node), M, node);
  }

  /** The generic declaration (class, alias or interface) a type name refers to. */
  genOfType(n: ts.Node): GenDecl | undefined {
    const sym = this.checker.getSymbolAtLocation(n);
    const d = sym?.declarations?.find((x) => ts.isClassDeclaration(x) || ts.isTypeAliasDeclaration(x) || ts.isInterfaceDeclaration(x)) as GenDecl | undefined;
    return d && isGeneric(d) && !d.getSourceFile().isDeclarationFile ? d : undefined;
  }

  /** A TypeScript type as a TT (with `number` where TypeScript does not tell i32 from f64). */
  ttOfType(t: ts.Type, M: Mapping, at: ts.Node): TT {
    const F = ts.TypeFlags;
    if (t.flags & F.TypeParameter) {
      const d = t.symbol?.declarations?.find(ts.isTypeParameterDeclaration);
      return (d && M.get(d)) ?? failure(at, 'TSN082', `the type parameter ${t.symbol?.name} has no type here`);
    }
    if (t.flags & (F.Number | F.NumberLiteral)) return tt(NUM);
    if (t.flags & (F.String | F.StringLiteral | F.TemplateLiteral)) return tt('string');
    if (t.flags & (F.Boolean | F.BooleanLiteral)) return tt('boolean');
    if (t.flags & F.Undefined) return tt('undefined');
    if (t.flags & F.Null) return tt('null');
    if (t.flags & F.Void) return tt('void');
    if (t.isUnion()) return union(t.types.map((x) => this.ttOfType(x, M, at)));
    if (t.aliasSymbol && t.aliasSymbol.declarations?.some((d) => !d.getSourceFile().isDeclarationFile)) {
      return tt(t.aliasSymbol.name, (t.aliasTypeArguments ?? []).map((x) => this.ttOfType(x, M, at)));
    }
    if (t.flags & F.Object) {
      const sym = t.symbol;
      if (!sym) return failure(at, 'TSN082', `the type ${this.checker.typeToString(t)} cannot be a type argument`);
      const name = this.checker.getFullyQualifiedName(sym).replace(/^"[^"]*"\./, '');
      const ref = (t as ts.ObjectType).objectFlags & ts.ObjectFlags.Reference ? (t as ts.TypeReference) : undefined;
      const n = ref?.target.typeParameters?.length ?? 0;
      const args = ref ? this.checker.getTypeArguments(ref).slice(0, n).map((x) => this.ttOfType(x, M, at)) : [];
      if (sym.flags & (ts.SymbolFlags.Class | ts.SymbolFlags.Interface | ts.SymbolFlags.TypeLiteral) || name.startsWith('Intl.')) {
        if (sym.flags & ts.SymbolFlags.TypeLiteral) return failure(at, 'TSN082', `the type ${this.checker.typeToString(t)} cannot be a type argument: declare a record and use its name`);
        return tt(name, args);
      }
    }
    return failure(at, 'TSN082', `the type ${this.checker.typeToString(t)} cannot be a type argument`);
  }

  /** The text of a type in the rewritten program (generics replaced by the name of their copy). */
  text(t: TT, at: ts.Node, sf: ts.SourceFile): string {
    if (t.n === UNION) return t.a.map((x) => this.text(x, at, sf)).join(' | ');
    if (t.n === NUM) return 'f64';
    if (ARRAYS.has(t.n)) return `${t.n}<${this.text(t.a[0], at, sf)}>`;
    if (t.a.length) {
      const g = this.genByName(t.n, sf);
      if (g) return this.instantiate(g, t.a, at).name;
      return `${t.n}<${t.a.map((x) => this.text(x, at, sf)).join(', ')}>`;
    }
    return t.n;
  }

  genByName(n: string, sf: ts.SourceFile): GenDecl | undefined {
    for (const s of sf.statements) {
      if ((ts.isClassDeclaration(s) || ts.isTypeAliasDeclaration(s) || ts.isInterfaceDeclaration(s)) && s.name?.text === n && s.typeParameters?.length) return s;
    }
    return undefined;
  }

  // ---------------------------------------------------------------- the declared type of an expression

  /**
   * The type of an expression according to the annotations (with i32 and f64), if it can be known; otherwise
   * TypeScript's when it has no `number`; otherwise undefined.
   */
  declTT(e: ts.Expression, ctx: Ctx): TT | undefined {
    const see = this.checker.getTypeAtLocation(e);
    let fromChecker: TT | undefined;
    try {
      fromChecker = this.ttOfType(see, ctx.M, e);
    } catch {
      fromChecker = undefined;
    }
    let d: TT | undefined;
    try {
      d = this.declaredOf(e, ctx);
    } catch (x) {
      if (!(x instanceof ErrorGen)) throw x;
      d = undefined;
    }
    if (d && fromChecker) {
      // The annotation may have a `| undefined` that TypeScript already removed (narrowing): match what it sees.
      if (compatibles(d, fromChecker)) return d;
      const s = noNulls(d);
      if (compatibles(s, fromChecker)) return s;
      return withNumber(fromChecker) ? undefined : fromChecker;
    }
    if (d) return d;
    return fromChecker && !withNumber(fromChecker) ? fromChecker : undefined;
  }

  declaredOf(e0: ts.Expression, ctx: Ctx): TT | undefined {
    let e = e0;
    while (ts.isParenthesizedExpression(e)) e = e.expression;
    if (ts.isNonNullExpression(e)) {
      const t = this.declTT(e.expression, ctx);
      return t && noNulls(t);
    }
    if (ts.isAsExpression(e) || ts.isTypeAssertionExpression(e)) return this.nodeTT(e.type, ctx.M);
    if (ts.isSatisfiesExpression(e) || ts.isAwaitExpression(e)) return this.declTT(e.expression, ctx);
    if (ts.isConditionalExpression(e)) return this.declTT(e.whenTrue, ctx) ?? this.declTT(e.whenFalse, ctx);
    if (ts.isBinaryExpression(e) && e.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken) {
      const l = this.declTT(e.left, ctx);
      return l && noNulls(l);
    }
    if (e.kind === ts.SyntaxKind.ThisKeyword) return this.thisTT(e, ctx);
    if (ts.isIdentifier(e)) return this.fromSymbol(e, ctx);
    if (ts.isPropertyAccessExpression(e)) {
      if (e.name.text === 'length' || e.name.text === 'size') {
        const r = this.declTT(e.expression, ctx);
        if (r && (ARRAYS.has(r.n) || r.n in TYPED || r.n === 'string' || r.n === 'Map' || r.n === 'Set')) return tt('i32');
      }
      return this.fromMember(e, ctx);
    }
    if (ts.isElementAccessExpression(e)) {
      const r = this.declTT(e.expression, ctx);
      return r && this.elementOf(r);
    }
    if (ts.isCallExpression(e)) return this.fromCall(e, ctx);
    if (ts.isNewExpression(e)) {
      const c = this.classOf(e.expression);
      if (c?.typeParameters?.length) return tt(c.name!.text, this.newArgs(e, c, ctx));
      // `new Map<string, f64>()`, `new Array<i32>(n)`: the explicit arguments.
      if (!c && e.typeArguments?.length && ts.isIdentifier(e.expression)) return tt(e.expression.text, e.typeArguments.map((a) => this.nodeTT(a, ctx.M)));
    }
    if (ts.isArrayLiteralExpression(e) && e.elements.length) {
      // As XTR does: the type of the first element that is not a literal; if all are numeric literals, f64.
      let lit: TT | undefined;
      for (const x of e.elements) {
        let y: ts.Expression = ts.isSpreadElement(x) ? x.expression : x;
        while (ts.isParenthesizedExpression(y)) y = y.expression;
        if (ts.isPrefixUnaryExpression(y) && y.operator === ts.SyntaxKind.MinusToken) y = y.operand;
        if (ts.isNumericLiteral(y)) {
          lit = tt('f64');
          continue;
        }
        const t = this.declTT(y, ctx);
        if (!t) return undefined;
        return ts.isSpreadElement(x) ? (ARRAYS.has(t.n) ? tt('Array', [t.a[0]]) : undefined) : tt('Array', [t]);
      }
      return lit && tt('Array', [lit]);
    }
    return undefined;
  }

  elementOf(r: TT): TT | undefined {
    if (ARRAYS.has(r.n)) return r.a[0];
    if (r.n in TYPED) return tt(TYPED[r.n]);
    if (r.n === 'string') return r;
    if (r.n === 'Set') return r.a[0];
    return undefined;
  }

  thisTT(e: ts.Node, ctx: Ctx): TT | undefined {
    const c = ts.findAncestor(e, ts.isClassDeclaration);
    if (!c?.name) return undefined;
    if (!c.typeParameters?.length) return tt(c.name.text);
    return tt(c.name.text, c.typeParameters.map((p) => ctx.M.get(p) ?? failure(e, 'TSN083', `the type parameter ${p.name.text} has no type here`)));
  }

  fromSymbol(e: ts.Identifier, ctx: Ctx): TT | undefined {
    const sym = this.checker.getSymbolAtLocation(e);
    const d = sym?.valueDeclaration;
    if (!d) return undefined;
    if (ts.isVariableDeclaration(d)) {
      if (d.type) return this.nodeTT(d.type, ctx.M);
      if (d.initializer) return this.declTT(d.initializer, ctx);
      const fo = d.parent?.parent;
      if (fo && ts.isForOfStatement(fo)) {
        const r = this.declTT(fo.expression, ctx);
        return r && this.elementOf(r);
      }
      return undefined;
    }
    if (ts.isParameter(d)) {
      if (d.type) {
        const t = this.nodeTT(d.type, ctx.M);
        return d.questionToken || d.initializer ? union([t, tt('undefined')]) : t;
      }
      if (d.initializer) {
        const i = d.initializer;
        if (ts.isStringLiteral(i)) return tt('string');
        if (i.kind === ts.SyntaxKind.TrueKeyword || i.kind === ts.SyntaxKind.FalseKeyword) return tt('boolean');
        if (ts.isNumericLiteral(i)) return tt('f64');
      }
      return this.fromCallback(d, ctx);
    }
    return undefined;
  }

  /** An unannotated callback parameter (`xs.map((x, i) => …)`): the receiver's element, or the index. */
  fromCallback(p: ts.ParameterDeclaration, ctx: Ctx): TT | undefined {
    const f = p.parent;
    if (!(ts.isArrowFunction(f) || ts.isFunctionExpression(f))) return undefined;
    const call = f.parent;
    if (!ts.isCallExpression(call) || !ts.isPropertyAccessExpression(call.expression)) return undefined;
    const i = f.parameters.indexOf(p);
    const m = call.expression.name.text;
    const r = this.declTT(call.expression.expression, ctx);
    if (!r) return undefined;
    if (r.n === 'Map' && m === 'forEach') return i === 0 ? r.a[1] : i === 1 ? r.a[0] : undefined;
    const el = this.elementOf(r);
    if (!el || r.n === 'string') return undefined;
    if (m === 'sort') return el;
    if (m === 'reduce' || m === 'reduceRight') return i === 1 ? el : i === 2 ? tt('i32') : undefined;
    if (r.n === 'Set' && m === 'forEach') return i < 2 ? el : undefined;
    if (['map', 'forEach', 'filter', 'some', 'every', 'find', 'findIndex', 'findLast', 'findLastIndex', 'flatMap'].includes(m)) return i === 0 ? el : i === 1 ? tt('i32') : undefined;
    return undefined;
  }

  /** `a.b`: the declared field or getter, with the object's type arguments. */
  fromMember(e: ts.PropertyAccessExpression, ctx: Ctx): TT | undefined {
    const sym = this.checker.getSymbolAtLocation(e.name);
    const d = sym?.valueDeclaration ?? sym?.declarations?.[0];
    if (!d || d.getSourceFile().isDeclarationFile) return undefined;
    const typ = ts.isPropertyDeclaration(d) || ts.isPropertySignature(d) ? d.type : ts.isGetAccessorDeclaration(d) ? d.type : undefined;
    if (!typ) return undefined;
    const M = this.ownerMap(e.expression, d.parent, ctx);
    if (!M) return undefined;
    const t = this.nodeTT(typ, M);
    return (ts.isPropertyDeclaration(d) || ts.isPropertySignature(d)) && d.questionToken ? union([t, tt('undefined')]) : t;
  }

  /** The type parameters of `ownerDecl` (the member's class, alias or interface) according to the type of the object `obj`. */
  ownerMap(obj: ts.Expression, ownerDecl: ts.Node, ctx: Ctx): Mapping | undefined {
    const M: Mapping = new Map(ctx.M);
    const decl = ownerDecl as GenDecl;
    if (!(ts.isClassDeclaration(ownerDecl) || ts.isInterfaceDeclaration(ownerDecl) || ts.isTypeLiteralNode(ownerDecl))) return M;
    const owner = ts.isTypeLiteralNode(ownerDecl) ? ownerDecl.parent : decl;
    if (!(owner as GenDecl).typeParameters?.length) return M;
    let r: TT | undefined;
    if (obj.kind === ts.SyntaxKind.SuperKeyword) {
      const c = ts.findAncestor(obj, ts.isClassDeclaration);
      const h = c?.heritageClauses?.find((x) => x.token === ts.SyntaxKind.ExtendsKeyword)?.types[0];
      r = h ? tt(h.expression.getText(), (h.typeArguments ?? []).map((a) => this.nodeTT(a, ctx.M))) : undefined;
    } else r = this.declTT(obj, ctx);
    if (!r) return undefined;
    r = noNulls(r);
    return this.mapUpTo(r, owner as GenDecl, M);
  }

  /** Walks the inheritance chain from the class of `r` up to `target`, with each one's type arguments. */
  mapUpTo(r: TT, target: GenDecl, M: Mapping): Mapping | undefined {
    let decl: GenDecl | undefined = this.genByName(r.n, target.getSourceFile()) ?? this.byName(r.n, target.getSourceFile());
    let args = r.a;
    for (let i = 0; decl && i < 50; i++) {
      const Mi: Mapping = new Map(M);
      decl.typeParameters?.forEach((p, k) => {
        const v = args[k] ?? (p.default ? this.nodeTT(p.default, Mi) : undefined);
        if (v) Mi.set(p, v);
      });
      if (decl === target) return Mi;
      if (!ts.isClassDeclaration(decl)) return undefined;
      const h = decl.heritageClauses?.find((x) => x.token === ts.SyntaxKind.ExtendsKeyword)?.types[0];
      if (!h) return undefined;
      args = (h.typeArguments ?? []).map((a) => this.nodeTT(a, Mi));
      decl = this.classOf(h.expression);
    }
    return undefined;
  }

  byName(n: string, sf: ts.SourceFile): GenDecl | undefined {
    return sf.statements.find((s) => (ts.isClassDeclaration(s) || ts.isInterfaceDeclaration(s) || ts.isTypeAliasDeclaration(s)) && s.name?.text === n) as GenDecl | undefined;
  }

  /** The declared result of a call. */
  fromCall(e: ts.CallExpression, ctx: Ctx): TT | undefined {
    const sig = this.checker.getResolvedSignature(e);
    const d = sig?.declaration;
    const callee = e.expression;
    if (ts.isPropertyAccessExpression(callee) && (!d || d.getSourceFile().isDeclarationFile)) {
      const m = callee.name.text;
      if (ts.isIdentifier(callee.expression) && callee.expression.text === 'Math') return tt('f64');
      const r = this.declTT(callee.expression, ctx);
      if (!r) return undefined;
      if (ARRAYS.has(r.n) || r.n in TYPED) {
        const el = this.elementOf(r)!;
        if (['pop', 'shift', 'at', 'find', 'findLast'].includes(m)) return union([el, tt('undefined')]);
        if (['indexOf', 'lastIndexOf', 'findIndex', 'findLastIndex', 'push', 'unshift'].includes(m)) return tt('i32');
        if (['slice', 'filter', 'concat', 'reverse', 'toReversed', 'toSpliced', 'with', 'fill', 'sort', 'copyWithin', 'splice'].includes(m)) return r;
      }
      if (r.n === 'Map' && m === 'get') return union([r.a[1], tt('undefined')]);
      return undefined;
    }
    if (!d || !(ts.isFunctionDeclaration(d) || ts.isMethodDeclaration(d)) || !d.type) return undefined;
    let M: Mapping = ctx.M;
    if (ts.isMethodDeclaration(d) && ts.isPropertyAccessExpression(callee)) {
      const m2 = this.ownerMap(callee.expression, d.parent, ctx);
      if (!m2) return undefined;
      M = m2;
    }
    if (d.typeParameters?.length) {
      const args = this.callArgs(e, d, ctx, M);
      M = new Map(M);
      d.typeParameters.forEach((p, i) => M.set(p, args[i]));
    }
    let t = d.type;
    if (d.modifiers?.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword) && ts.isTypeReferenceNode(t) && t.typeArguments?.length === 1) t = t.typeArguments[0];
    if (d.getSourceFile().isDeclarationFile && !(ts.isTypeReferenceNode(t) && ts.isIdentifier(t.typeName) && (t.typeName.text === 'i32' || t.typeName.text === 'f64'))) return undefined;
    return this.nodeTT(t, M);
  }

  // ---------------------------------------------------------------- type argument inference

  /** Binds the type parameters of `tps` that appear in `pattern` to the parts of `t`. */
  unify(pattern: ts.TypeNode, t: TT, tps: Set<ts.TypeParameterDeclaration>, out: Map<ts.TypeParameterDeclaration, TT[]>): void {
    if (ts.isParenthesizedTypeNode(pattern)) return this.unify(pattern.type, t, tps, out);
    if (ts.isTypeOperatorNode(pattern) && pattern.operator === ts.SyntaxKind.ReadonlyKeyword) return this.unify(pattern.type, t, tps, out);
    if (ts.isUnionTypeNode(pattern)) {
      const rest = pattern.types.filter((x) => !(x.kind === ts.SyntaxKind.UndefinedKeyword || (ts.isLiteralTypeNode(x) && x.literal.kind === ts.SyntaxKind.NullKeyword)));
      if (rest.length === 1) this.unify(rest[0], noNulls(t), tps, out);
      return;
    }
    if (ts.isArrayTypeNode(pattern)) {
      if (ARRAYS.has(t.n)) this.unify(pattern.elementType, t.a[0], tps, out);
      return;
    }
    if (ts.isTypeReferenceNode(pattern) && ts.isIdentifier(pattern.typeName)) {
      const sym = this.checker.getSymbolAtLocation(pattern.typeName);
      const tp = sym?.declarations?.find(ts.isTypeParameterDeclaration);
      if (tp && tps.has(tp)) {
        out.set(tp, [...(out.get(tp) ?? []), t]);
        return;
      }
      const n = pattern.typeName.text;
      const args = pattern.typeArguments ?? [];
      if (t.n === n || (ARRAYS.has(n) && ARRAYS.has(t.n))) args.forEach((a, i) => t.a[i] && this.unify(a, t.a[i], tps, out));
    }
  }

  /** The type expected where an expression appears: an annotated variable, a function's `return`, an assignment. */
  context(e: ts.Expression, ctx: Ctx): TT | undefined {
    const p = e.parent;
    if (ts.isVariableDeclaration(p) && p.initializer === e && p.type) return this.nodeTT(p.type, ctx.M);
    if (ts.isPropertyDeclaration(p) && p.initializer === e && p.type) return this.nodeTT(p.type, ctx.M);
    if (ts.isReturnStatement(p)) {
      const f = ts.findAncestor(p, (x) => ts.isFunctionDeclaration(x) || ts.isMethodDeclaration(x) || ts.isGetAccessorDeclaration(x)) as ts.FunctionDeclaration | undefined;
      let t = f?.type;
      if (t && f?.modifiers?.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword) && ts.isTypeReferenceNode(t) && t.typeArguments?.length === 1) t = t.typeArguments[0];
      return t && this.nodeTT(t, ctx.M);
    }
    if (ts.isBinaryExpression(p) && p.right === e && p.operatorToken.kind === ts.SyntaxKind.EqualsToken) return this.declTT(p.left, ctx);
    return undefined;
  }

  /** The type arguments of a call to `d` (explicit, or inferred with i32/f64 from the annotations). */
  callArgs(e: ts.CallExpression | ts.NewExpression, d: ts.SignatureDeclaration & { typeParameters?: ts.NodeArray<ts.TypeParameterDeclaration> }, ctx: Ctx, M: Mapping, tps0?: readonly ts.TypeParameterDeclaration[]): TT[] {
    const tps = tps0 ?? d.typeParameters ?? [];
    if (e.typeArguments?.length) return e.typeArguments.map((a) => this.nodeTT(a, ctx.M));
    let inferred: (TT | undefined)[] = [];
    if (!tps0) {
      const sig = this.checker.getResolvedSignature(e);
      const ta = sig ? this.checker.getTypeArgumentsForResolvedSignature(sig) : undefined;
      inferred = (ta ?? []).map((t) => {
        try {
          return this.ttOfType(t, ctx.M, e);
        } catch (x) {
          if (x instanceof ErrorGen) return undefined;
          throw x;
        }
      });
    } else {
      // A class: the arguments TypeScript gave to the type of the `new`.
      try {
        const r = this.ttOfType(this.checker.getTypeAtLocation(e), ctx.M, e);
        inferred = r.a;
      } catch (x) {
        if (!(x instanceof ErrorGen)) throw x;
      }
    }
    if (tps.every((_, i) => inferred[i] && !withNumber(inferred[i]!))) return inferred as TT[];
    const set = new Set(tps);
    const fromArgs = new Map<ts.TypeParameterDeclaration, TT[]>();
    const fromLits = new Map<ts.TypeParameterDeclaration, TT[]>();
    // Literals with decimals (`0.5`): with them, an i32 from the arguments is not enough (`max(k, 0.5)` is an f64).
    const decimals = new Map<ts.TypeParameterDeclaration, TT[]>();
    const args = e.arguments ?? [];
    d.parameters.forEach((p, i) => {
      const a = args[i];
      if (!a || !p.type) return;
      let x: ts.Expression = a;
      while (ts.isParenthesizedExpression(x)) x = x.expression;
      if (ts.isPrefixUnaryExpression(x) && x.operator === ts.SyntaxKind.MinusToken) x = x.operand;
      if (ts.isNumericLiteral(x)) {
        this.unify(p.type, tt('f64'), set, fromLits);
        if (!Number.isInteger(Number(x.text))) this.unify(p.type, tt('f64'), set, decimals);
        return;
      }
      const t = this.declTT(a, ctx);
      if (t) this.unify(p.type, t, set, fromArgs);
    });
    const fromCtx = new Map<ts.TypeParameterDeclaration, TT[]>();
    const c = this.context(e, ctx);
    if (c) {
      if (ts.isNewExpression(e)) {
        const cls = this.classOf(e.expression);
        if (cls && noNulls(c).n === cls.name?.text) noNulls(c).a.forEach((x, i) => tps[i] && fromCtx.set(tps[i], [x]));
      } else if (d.type) this.unify(d.type, c, set, fromCtx);
    }
    return tps.map((tp, i) => {
      const inf = inferred[i];
      if (inf && !withNumber(inf)) return inf;
      for (const source of [fromArgs, fromCtx, fromLits]) {
        const cands = (source.get(tp) ?? []).filter((x) => !withNumber(x) && (!inf || compatibles(inf, x)));
        const distinct = [...new Map(cands.map((x) => [key(x), x])).values()];
        // i32 for one argument and f64 for another: f64 (the i32 converts without loss, like `number` in JS).
        if (distinct.length > 1 && distinct.every((x) => x.n === 'i32' || x.n === 'f64')) return tt('f64');
        if (distinct.length > 1) {
          failure(e, 'TSN082', `the type argument ${tp.name.text} of "${ts.isNewExpression(e) ? e.expression.getText() : (d.name?.getText() ?? '')}" is ${distinct.map(pretty).join(' for one argument and ')} for another: TypeScript sees both as \`number\`; write the type argument, and convert the arguments that differ (\`f64(x)\`)`);
        }
        if (distinct.length === 1) return distinct[0].n === 'i32' && decimals.get(tp)?.some((x) => x.n === 'f64') ? tt('f64') : distinct[0];
      }
      if (tp.default && (!inf || !withNumber(this.nodeTT(tp.default, M)))) {
        const def = this.nodeTT(tp.default, M);
        if (!inf || compatibles(inf, def)) return def;
      }
      // What TypeScript infers, with `number` as f64 (no annotations saying i32).
      if (inf) return aF64(inf);
      return failure(e, 'TSN082', this.ambiguous(ts.isNewExpression(e) ? e.expression.getText() : (d.name?.getText() ?? ''), tps, ts.isNewExpression(e)));
    });
  }

  newArgs(e: ts.NewExpression, c: ts.ClassDeclaration, ctx: Ctx): TT[] {
    if (e.typeArguments?.length) return e.typeArguments.map((a) => this.nodeTT(a, ctx.M));
    // The class's own constructor; an inherited one uses the ancestor's type parameters: then only what TypeScript
    // infers and the place of the `new` count.
    const ctor = c.members.find(ts.isConstructorDeclaration);
    return this.callArgs(e, ctor ?? ts.factory.createConstructorDeclaration(undefined, [], undefined), ctx, ctx.M, c.typeParameters);
  }

  // ---------------------------------------------------------------- the traversal

  traverse(ctx: Ctx) {
    const { region, inst, sf } = ctx;
    if (inst) {
      const d = inst.decl;
      ctx.edits.push({ ini: d.name!.getStart(sf), end: d.name!.end, text: inst.name });
      const tpl = d.typeParameters!;
      ctx.edits.push({ ini: tpl.pos - 1, end: tpl.end + 1, text: '' });
      // The declaration: its parts, except the name and the type parameters.
      ts.forEachChild(region, (c) => {
        if (c === d.name || ts.isTypeParameterDeclaration(c)) return;
        this.visit(c, ctx);
      });
    } else ts.forEachChild(region, (c) => this.visit(c, ctx));
  }

  visit(n: ts.Node, ctx: Ctx): void {
    const sf = ctx.sf;
    const edit = (ini: number, end: number, text: string) => ctx.edits.push({ ini, end, text });
    if (isGeneric(n) && (n.parent === sf || ts.isClassDeclaration(n.parent))) {
      ctx.edits.push({ ini: n.getStart(sf), end: n.end, hole: n });
      return;
    }
    if (ts.isTypeParameterDeclaration(n)) return;
    if (ts.isTypeReferenceNode(n)) {
      const sym = this.checker.getSymbolAtLocation(n.typeName);
      const tp = sym?.declarations?.find(ts.isTypeParameterDeclaration);
      if (tp || this.genOfType(n.typeName)) {
        edit(n.getStart(sf), n.end, this.text(this.nodeTT(n, ctx.M), n, sf));
        return;
      }
    }
    if (ts.isExpressionWithTypeArguments(n)) {
      const g = this.genOfType(n.expression);
      if (g) {
        const args = this.withDefaults(g, (n.typeArguments ?? []).map((a) => this.nodeTT(a, ctx.M)), n);
        edit(n.getStart(sf), n.end, this.instantiate(g, args, n).name);
        return;
      }
    }
    if (ts.isCallExpression(n) && this.callCode(n, ctx)) return;
    if (ts.isNewExpression(n)) {
      const c = this.classOf(n.expression);
      if (c?.typeParameters?.length) {
        const args = this.withDefaults(c, this.newArgs(n, c, ctx), n);
        const end = n.typeArguments ? this.closure(n.typeArguments, sf) : n.expression.end;
        edit(n.expression.getStart(sf), end, this.instantiate(c, args, n).name);
        n.arguments?.forEach((a) => this.visit(a, ctx));
        return;
      }
    }
    if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.InstanceOfKeyword) {
      const c = this.classOf(n.right);
      if (c?.typeParameters?.length) {
        const args = this.instanceofArgs(n, c, ctx);
        this.visit(n.left, ctx);
        edit(n.right.getStart(sf), n.right.end, this.instantiate(c, args, n).name);
        return;
      }
    }
    if (ts.isIdentifier(n) && !this.isDeclName(n)) {
      const sym = this.checker.getSymbolAtLocation(n);
      const d = sym?.declarations?.[0];
      if (d && isGeneric(d) && !d.getSourceFile().isDeclarationFile && (ts.isFunctionDeclaration(d) || ts.isClassDeclaration(d))) {
        failure(n, 'TSN083', ts.isFunctionDeclaration(d)
          ? `the generic function "${n.text}" can only be called: as a value (a callback by name) it has no single type; write an arrow function, \`(x) => ${n.text}(x)\``
          : `the generic class "${n.text}" can only be used with \`new\`, as a type and with \`instanceof\``);
      }
    }
    ts.forEachChild(n, (c) => this.visit(c, ctx));
  }

  isDeclName(n: ts.Identifier): boolean {
    const p = n.parent;
    return !!p && (ts.isFunctionDeclaration(p) || ts.isClassDeclaration(p) || ts.isMethodDeclaration(p) || ts.isTypeAliasDeclaration(p) || ts.isInterfaceDeclaration(p) || ts.isPropertyDeclaration(p)) && (p as ts.NamedDeclaration).name === n;
  }

  withDefaults(g: GenDecl, args: TT[], at: ts.Node): TT[] {
    const tps = g.typeParameters!;
    if (args.length >= tps.length) return args;
    const M: Mapping = new Map();
    return tps.map((p, i) => {
      const v = args[i] ?? (p.default ? this.nodeTT(p.default, M) : failure(at, 'TSN082', `"${g.name?.getText()}" needs ${tps.length} type arguments`));
      M.set(p, v);
      return v;
    });
  }

  /** The position after the `>` of a type argument list. */
  closure(l: ts.NodeArray<ts.TypeNode>, sf: ts.SourceFile): number {
    let i = l.end;
    while (i < sf.text.length && sf.text[i] !== '>') i++;
    return i + 1;
  }

  /** A call to a generic function or method: the copy's name. true if it handled it. */
  callCode(n: ts.CallExpression, ctx: Ctx): boolean {
    const sf = ctx.sf;
    const sig = this.checker.getResolvedSignature(n);
    const d = sig?.declaration;
    if (!d || !(ts.isFunctionDeclaration(d) || ts.isMethodDeclaration(d)) || !d.typeParameters?.length || d.getSourceFile().isDeclarationFile) return false;
    const callee = n.expression;
    let owner: Inst | undefined;
    let M = ctx.M;
    let nodeName: ts.Node;
    if (ts.isMethodDeclaration(d)) {
      if (!ts.isPropertyAccessExpression(callee)) return failure(n, 'TSN083', 'a generic method is called as `obj.method(…)`');
      const cls = d.parent as ts.ClassDeclaration;
      if (cls.typeParameters?.length) {
        const M2 = this.ownerMap(callee.expression, cls, ctx);
        if (!M2) return failure(callee.expression, 'TSN082', `the type arguments of the class of "${callee.expression.getText()}" cannot be known here`);
        owner = this.instantiate(cls, cls.typeParameters.map((p) => M2.get(p)!), n);
        M = M2;
      }
      nodeName = callee.name;
    } else {
      if (!ts.isIdentifier(callee)) return false;
      nodeName = callee;
    }
    const args = this.callArgs(n, d, ctx, M);
    const inst = this.instantiate(d, args, n, owner);
    const end = n.typeArguments ? this.closure(n.typeArguments, sf) : nodeName.end;
    ctx.edits.push({ ini: nodeName.getStart(sf), end, text: inst.name });
    if (ts.isPropertyAccessExpression(callee)) this.visit(callee.expression, ctx);
    n.arguments.forEach((a) => this.visit(a, ctx));
    return true;
  }


  // ---------------------------------------------------------------- instanceof

  /** `x instanceof C<…>`: C's type arguments come from the type of `x` (its class or an ancestor). */
  instanceofArgs(n: ts.BinaryExpression, c: ts.ClassDeclaration, ctx: Ctx): TT[] {
    const x = this.declTT(n.left, ctx);
    const no = () =>
      failure(n, 'TSN083', `"${n.getText()}": the type arguments of ${c.name?.text} do not follow from the type of "${n.left.getText()}" (${x ? pretty(x) : 'unknown'}): in JavaScript instanceof is true for every type argument, natively each copy is its own class; test a value whose type is a ${c.name?.text}<…> or one of its parent classes with the type parameters`);
    if (!x) return no();
    const r = noNulls(x);
    if (r.n === c.name?.text) return r.a;
    // The class of `x` is an ancestor A of C: walk up C's inheritance with its parameters as unknowns (`?0`, `?1`…)
    // until A, and bind them to the type arguments of `x`.
    const tps = c.typeParameters!;
    let M: Mapping = new Map(ctx.M);
    tps.forEach((p, i) => M.set(p, tt(`?${i}`)));
    let k: ts.ClassDeclaration | undefined = c;
    for (let step = 0; k && step < 50; step++) {
      const h: ts.ExpressionWithTypeArguments | undefined = k.heritageClauses?.find((y) => y.token === ts.SyntaxKind.ExtendsKeyword)?.types[0];
      const p: ts.ClassDeclaration | undefined = h && this.classOf(h.expression);
      if (!h || !p) return no();
      const args = (h.typeArguments ?? []).map((a) => this.nodeTT(a, M));
      if (p.name?.text === r.n) {
        const bindings = new Map<string, TT>();
        const unite = (pat: TT, t: TT): boolean => {
          if (/^\?\d+$/.test(pat.n)) {
            const existing = bindings.get(pat.n);
            if (existing && key(existing) !== key(t)) return false;
            bindings.set(pat.n, t);
            return true;
          }
          return pat.n === t.n && pat.a.length === t.a.length && pat.a.every((y, i) => unite(y, t.a[i]));
        };
        if (!args.every((a, i) => r.a[i] && unite(a, r.a[i]))) return no();
        return tps.map((_, i) => bindings.get(`?${i}`) ?? no());
      }
      M = new Map(ctx.M);
      p.typeParameters?.forEach((tp, i) => args[i] && M.set(tp, args[i]));
      k = p;
    }
    return no();
  }

  // ---------------------------------------------------------------- the new text

  assemble(ctx: Ctx): Piece[] {
    const { sf, region, inst } = ctx;
    const ini = region === sf ? 0 : region.getStart(sf);
    const end = region === sf ? sf.text.length : region.end;
    const edits = [...ctx.edits].sort((a, b) => a.ini - b.ini);
    const pieces: Piece[] = [];
    let pos = ini;
    for (const e of edits) {
      if (e.ini < pos) continue;
      if (e.ini > pos) pieces.push({ text: sf.text.slice(pos, e.ini), orig: pos, exact: true, inst });
      if (e.hole) {
        const copies = this.list.filter((i) => i.decl === e.hole && i.owner === inst);
        copies.forEach((c, k) => {
          if (k) pieces.push({ text: '\n', orig: e.ini, exact: false, inst });
          pieces.push(...this.assemble(c.ctx!));
        });
      } else pieces.push({ text: e.text!, orig: e.ini, exact: false, inst });
      pos = e.end;
    }
    if (end > pos) pieces.push({ text: sf.text.slice(pos, end), orig: pos, exact: true, inst });
    return pieces;
  }
}
