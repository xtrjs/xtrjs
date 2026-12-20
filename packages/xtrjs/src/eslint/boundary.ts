// The rule xtrjs/boundary-cost (TSN140 and TSN141, warnings). TSN140: an exported function (or a public method of an exported class) that
// receives or returns a collection the bridge copies element by element at a high cost, and does at most one cheap
// pass over it. Crossing then costs more than the native code saves, and the call is likely slower than the same
// function in JavaScript.
//
// The threshold comes from the boundary matrix (examples/rn-bench/boundary.ts, on the host with
// benchmarks/boundary/bench.ts and in the app with MODE=boundary; tables in docs/boundary.md, Release builds on the iOS
// simulator and the Android emulator):
//   - copied at a high cost: an `Array` of records, tuples, arrays or strings (160–330 ns per record and 125–220 ns per
//     string to cross), also inside a record. Not `number[]`/`boolean[]` (45–100 ns per element: the break-even falls
//     inside ordinary single-pass kernels, decided out earlier), `Map`/`Set` (Hermes iterates them slowly: native still
//     won one cheap pass, 1.3–2.5×), `string` (copied as UTF-16, 1–2 ns per code unit) nor typed arrays (no copy);
//   - a cheap pass: no nested loop, no sort, no recursion, no `while`, and fewer than three transcendental calls
//     (`Math.sin`, `Math.log`, `**`…) per element. Over records, a sum ran at 0.07–0.13× of JavaScript's speed and a pass
//     with a sine and a cosine at 0.27–0.54×; with three transcendental calls, 1.1× on iOS and 0.6× on Android (no
//     warning: it does not lose everywhere).
// TSN141: an export without loops that takes records (each call copies them field by field: about 270 ns per record of
// two fields on the iOS simulator, 400 on the Android emulator), unless another *.xtr.ts of the app imports it (then
// native code calls it, with no copy). Called in a loop from JavaScript it is likely slower than JavaScript, whatever
// its arithmetic: a distance on two {lat, lon} records with seven transcendental calls was 2.1× (iOS) and 3.3×
// (Android) slower natively, per call; with four numbers instead, 1.3× faster and even.
// Anything the analysis cannot see through (a call it cannot resolve, string building, `Map`/`Set` operations, `Date`,
// `Intl`…) counts as work that may pay for the crossing: no warning. Precision before recall.
//
// The types come from TypeScript's checker, with the compiler's program (prelude and XTR options), as in ./nullish.ts.
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import ts from 'typescript';
import { loadProgram } from '../compiler/frontend.ts';
import { findXtr } from '../compiler/project.ts';

const K = ts.SyntaxKind;

export type Boundary = {
  /** Where the warning goes (the parameter's name or the result's type), from 0 in the text. */
  start: number;
  end: number;
  message: string;
};

// The guide: in the installed package, <xtr>/docs/boundary.md; in the repository, <root>/docs/boundary.md.
const GUIDE = [new URL('../../docs/boundary.md', import.meta.url), new URL('../../../../docs/boundary.md', import.meta.url)]
  .map((u) => fileURLToPath(u))
  .find((f) => existsSync(f));
const LINK = `${GUIDE ? pathToFileURL(GUIDE).href : 'docs/boundary.md'}#tsn140`;

let last: { file: string; text: string; r: Boundary[] } | undefined;

/** The TSN140 warnings of `text` (the file `file`). */
export function boundary(file: string, text: string): Boundary[] {
  const abs = resolve(file);
  if (last && last.file === abs && last.text === text) return last.r;
  let r: Boundary[] = [];
  try {
    r = calculate(abs, text, importedNames(abs));
  } catch {
    r = [];
  }
  last = { file: abs, text, r };
  return r;
}

const TYPED_ARRAYS = new Set(['Int8Array', 'Uint8Array', 'Uint8ClampedArray', 'Int16Array', 'Uint16Array', 'Int32Array', 'Uint32Array', 'Float32Array', 'Float64Array', 'BigInt64Array', 'BigUint64Array']);
const COLLECTIONS = new Set(['Map', 'Set', 'ReadonlyMap', 'ReadonlySet', 'WeakMap', 'WeakSet', 'Date', 'Promise']);
// Per element in Hermes, each of these costs several times a plain addition (and natively it is a libm call).
const TRANSCENDENTALS = new Set(['sin', 'cos', 'tan', 'asin', 'acos', 'atan', 'atan2', 'sinh', 'cosh', 'tanh', 'asinh', 'acosh', 'atanh', 'exp', 'expm1', 'log', 'log1p', 'log2', 'log10', 'pow', 'cbrt', 'hypot']);
const CHEAP_MATH = new Set(['abs', 'min', 'max', 'floor', 'ceil', 'round', 'trunc', 'sign', 'sqrt', 'imul', 'fround', 'clz32', 'random']);
// Array and typed-array methods that walk the elements (a pass); `sort` and `toSorted` are O(n log n).
const ITERATING = new Set(['map', 'filter', 'reduce', 'reduceRight', 'forEach', 'some', 'every', 'find', 'findIndex', 'findLast', 'findLastIndex', 'flatMap', 'flat', 'indexOf', 'lastIndexOf', 'includes', 'join', 'slice', 'concat', 'fill', 'reverse', 'toReversed', 'splice', 'toSpliced', 'with', 'copyWithin', 'shift', 'unshift', 'set', 'subarray', 'toString']);
const ARRAY_CHEAP = new Set(['push', 'pop', 'at']);
const STRING_CHEAP = new Set(['charCodeAt', 'codePointAt', 'at']);

type Work = { passes: number; expensive: number; heavy: boolean };

// The names other *.xtr.ts files of the app import from each file: their list once every LIST_MS, each file's imports
// by its date and size.
const lists = new Map<string, { t: number; files: string[] }>();
const LIST_MS = 2000;
const imports = new Map<string, { signature: string; sources: { filePath: string; names: string[] }[] }>();

function root(file: string): string | null {
  for (let d = dirname(file); ; d = dirname(d)) {
    if (existsSync(join(d, 'package.json'))) return d;
    if (dirname(d) === d) return null;
  }
}

/** The names that the other *.xtr.ts files of the app import from `file`. */
function importedNames(file: string): Set<string> {
  const out = new Set<string>();
  const r = root(file);
  if (!r) return out;
  let l = lists.get(r);
  if (!l || Date.now() - l.t > LIST_MS) {
    l = { t: Date.now(), files: findXtr(r) };
    lists.set(r, l);
  }
  const withoutExt = (f: string) => f.replace(/\.ts$/, '').replace(/\.xtr$/, '');
  for (const other of l.files) {
    if (other === file) continue;
    let signature: string;
    try {
      const st = statSync(other);
      signature = `${st.mtimeMs}:${st.size}`;
    } catch {
      continue;
    }
    let c = imports.get(other);
    if (!c || c.signature !== signature) {
      const sf = ts.createSourceFile(other, readFileSync(other, 'utf8'), ts.ScriptTarget.ES2022, false);
      const sources: { filePath: string; names: string[] }[] = [];
      for (const s of sf.statements) {
        if (!ts.isImportDeclaration(s) || !ts.isStringLiteral(s.moduleSpecifier) || !s.moduleSpecifier.text.startsWith('.')) continue;
        const b = s.importClause?.namedBindings;
        if (!b || !ts.isNamedImports(b)) continue;
        sources.push({ filePath: resolve(dirname(other), s.moduleSpecifier.text), names: b.elements.map((e) => (e.propertyName ?? e.name).text) });
      }
      c = { signature, sources };
      imports.set(other, c);
    }
    for (const d of c.sources) if (withoutExt(d.filePath) === withoutExt(file)) d.names.forEach((n) => out.add(n));
  }
  return out;
}

function calculate(file: string, text: string, usedByXtr: Set<string>): Boundary[] {
  const { program, checker } = loadProgram([file], new Map([[file, text]]));
  const sf = program.getSourceFile(file);
  if (!sf) return [];
  const out: Boundary[] = [];

  const isExported = (n: ts.Node) => ts.canHaveModifiers(n) && !!ts.getModifiers(n)?.some((m) => m.kind === K.ExportKeyword);
  const nameOf = (t: ts.Type) => (t.aliasSymbol ?? t.getSymbol())?.getName();

  const noNulls = (t: ts.Type): ts.Type[] => (t.isUnion() ? t.types : [t]).filter((p) => !(p.flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Null)));
  const isArray = (t: ts.Type) => checker.isArrayType(t);
  const isTuple = (t: ts.Type) => checker.isTupleType(t);
  const isObject = (t: ts.Type) => !!(t.flags & ts.TypeFlags.Object) && !isArray(t) && !isTuple(t) && !TYPED_ARRAYS.has(nameOf(t) ?? '') && !COLLECTIONS.has(nameOf(t) ?? '') && t.getCallSignatures().length === 0;

  /** An element of an Array that costs 125–330 ns to cross: a record, a tuple, an array or a string. */
  const expensiveElement = (e: ts.Type): boolean =>
    noNulls(e).some((p) => !!(p.flags & ts.TypeFlags.StringLike) || isArray(p) || isTuple(p) || (isObject(p) && !p.isClass() && !(p.getSymbol()?.flags! & ts.SymbolFlags.Class)));

  /** A parameter or result that the bridge copies element by element at a high cost (also inside a record). */
  const expensive = (t: ts.Type, prof = 0): string | undefined => {
    if (prof > 4) return undefined;
    for (const p of noNulls(t)) {
      if (isArray(p)) {
        const [e] = checker.getTypeArguments(p as ts.TypeReference);
        if (e && expensiveElement(e)) return noNulls(e).some((x) => x.flags & ts.TypeFlags.StringLike) ? 'strings' : 'records';
        continue;
      }
      if (isObject(p) && !(p.getSymbol()?.flags! & ts.SymbolFlags.Class)) {
        for (const prop of p.getProperties()) {
          const decl = prop.valueDeclaration ?? prop.declarations?.[0];
          if (!decl) continue;
          const r = expensive(checker.getTypeOfSymbolAtLocation(prop, decl), prof + 1);
          if (r) return r;
        }
      }
    }
    return undefined;
  };

  /** The work of a function body: passes outside any loop, transcendental calls per element, or "heavy". */
  const analyze = (body: ts.Node, stack: ts.Node[], inOuterLoop = false): Work => {
    const w: Work = { passes: 0, expensive: 0, heavy: false };
    const sum = (o: Work) => {
      w.passes += o.passes;
      w.expensive += o.expensive;
      w.heavy ||= o.heavy;
    };
    /** A function declaration in the program, analysed as if inlined where it is called. */
    const callCode = (decl: ts.Declaration | undefined, inLoop: boolean) => {
      const f = decl && (ts.isFunctionDeclaration(decl) || ts.isMethodDeclaration(decl) || ts.isFunctionExpression(decl) || ts.isArrowFunction(decl)) ? decl : undefined;
      if (!f || !f.body) return void (w.heavy = true);
      if (stack.includes(f)) return void (w.heavy = true); // recursion
      const o = analyze(f.body, [...stack, f], inLoop);
      if (inLoop && o.passes > 0) o.heavy = true;
      sum(o);
    };
    const visit = (n: ts.Node, inLoop: boolean): void => {
      if (w.heavy) return;
      if (ts.isWhileStatement(n) || ts.isDoStatement(n)) return void (w.heavy = true);
      if (ts.isForStatement(n) || ts.isForOfStatement(n) || ts.isForInStatement(n)) {
        if (inLoop) return void (w.heavy = true);
        w.passes++;
        ts.forEachChild(n, (c) => visit(c, c === n.statement));
        return;
      }
      if (ts.isFunctionExpression(n) || ts.isArrowFunction(n) || ts.isFunctionDeclaration(n) || ts.isClassDeclaration(n) || ts.isClassExpression(n)) {
        // A function written here and not passed to an array method: what it does depends on who calls it.
        if (!(n.parent && ts.isCallExpression(n.parent) && n.parent.arguments.includes(n as ts.Expression))) return void (w.heavy = true);
      }
      if (ts.isBinaryExpression(n)) {
        const op = n.operatorToken.kind;
        if (op === K.AsteriskAsteriskToken || op === K.AsteriskAsteriskEqualsToken) {
          if (inLoop) w.expensive++;
        } else if ((op === K.PlusToken || op === K.PlusEqualsToken) && inLoop) {
          const isStringLit = (e: ts.Expression) => !!(checker.getTypeAtLocation(e).flags & ts.TypeFlags.StringLike);
          if (isStringLit(n.left) || isStringLit(n.right)) return void (w.heavy = true);
        }
      }
      if ((ts.isTemplateExpression(n) || ts.isTaggedTemplateExpression(n)) && inLoop) return void (w.heavy = true);
      if (ts.isSpreadElement(n) || ts.isSpreadAssignment(n)) {
        if (inLoop) return void (w.heavy = true);
        w.passes++;
      }
      if (ts.isNewExpression(n)) {
        const name = ts.isIdentifier(n.expression) ? n.expression.text : '';
        if (TYPED_ARRAYS.has(name)) {
          const a = n.arguments?.[0];
          if (a && !(checker.getTypeAtLocation(a).flags & ts.TypeFlags.NumberLike)) {
            if (inLoop) return void (w.heavy = true);
            w.passes++;
          }
        } else if (name === 'Array') {
          // `new Array<T>(n)`: an allocation.
        } else if (!/Error$/.test(name)) return void (w.heavy = true);
      }
      if (ts.isCallExpression(n)) {
        const callee = n.expression;
        if (ts.isPropertyAccessExpression(callee) || ts.isElementAccessExpression(callee)) {
          const m = ts.isPropertyAccessExpression(callee) ? callee.name.text : '';
          const recv = callee.expression;
          if (ts.isIdentifier(recv) && recv.text === 'Math') {
            if (TRANSCENDENTALS.has(m)) {
              if (inLoop) w.expensive++;
            } else if (!CHEAP_MATH.has(m)) return void (w.heavy = true);
            n.arguments.forEach((a) => visit(a, inLoop));
            return;
          }
          const tr = checker.getTypeAtLocation(recv);
          const parts = noNulls(tr);
          const isList = parts.length > 0 && parts.every((p) => isArray(p) || isTuple(p) || TYPED_ARRAYS.has(nameOf(p) ?? ''));
          if (isList) {
            if (m === 'sort' || m === 'toSorted') return void (w.heavy = true);
            if (ARRAY_CHEAP.has(m)) {
              ts.forEachChild(n, (c) => visit(c, inLoop));
              return;
            }
            if (ITERATING.has(m)) {
              if (inLoop) return void (w.heavy = true);
              w.passes++;
              visit(recv, inLoop);
              // The callback runs once per element.
              for (const a of n.arguments) {
                if (ts.isArrowFunction(a) || ts.isFunctionExpression(a)) visit(a.body, true);
                else if (ts.isIdentifier(a) && checker.getTypeAtLocation(a).getCallSignatures().length > 0) callCode(checker.getSymbolAtLocation(a)?.valueDeclaration, true);
                else visit(a, inLoop);
              }
              return;
            }
            return void (w.heavy = true);
          }
          if (parts.length > 0 && parts.every((p) => !!(p.flags & ts.TypeFlags.StringLike))) {
            if (!STRING_CHEAP.has(m)) return void (w.heavy = true);
            ts.forEachChild(n, (c) => visit(c, inLoop));
            return;
          }
          // A method of a class of the program (this.#m(), obj.m()): its body, inlined.
          const decl = checker.getResolvedSignature(n)?.getDeclaration();
          if (decl && decl.getSourceFile() && !decl.getSourceFile().isDeclarationFile) {
            visit(recv, inLoop);
            n.arguments.forEach((a) => visit(a, inLoop));
            callCode(decl as ts.Declaration, inLoop);
            return;
          }
          return void (w.heavy = true);
        }
        if (ts.isIdentifier(callee)) {
          n.arguments.forEach((a) => visit(a, inLoop));
          if (callee.text === 'i32' || callee.text === 'f64') return;
          const decl = checker.getResolvedSignature(n)?.getDeclaration();
          if (decl && decl.getSourceFile() && !decl.getSourceFile().isDeclarationFile) callCode(decl as ts.Declaration, inLoop);
          else w.heavy = true;
          return;
        }
        return void (w.heavy = true);
      }
      ts.forEachChild(n, (c) => visit(c, inLoop));
    };
    visit(body, inOuterLoop);
    return w;
  };

  /** A record (a plain object type, not a collection, typed array, instance or function) and not costly as a whole. */
  const record = (t: ts.Type) => noNulls(t).some((p) => isObject(p) && !(p.getSymbol()?.flags! & ts.SymbolFlags.Class) && !p.isClass());

  const review = (f: ts.FunctionDeclaration | ts.MethodDeclaration, exported: string | undefined) => {
    if (!f.body) return;
    const copied: { node: ts.Node; name: string; typ: string; cls: string; result: boolean }[] = [];
    for (const p of f.parameters) {
      const t = checker.getTypeAtLocation(p);
      const cls = expensive(t);
      if (cls) copied.push({ node: p.name, name: p.name.getText(sf), typ: p.type ? p.type.getText(sf) : checker.typeToString(t), cls, result: false });
    }
    const sig = checker.getSignatureFromDeclaration(f);
    if (sig) {
      let r = sig.getReturnType();
      if (nameOf(r) === 'Promise') r = checker.getTypeArguments(r as ts.TypeReference)[0] ?? r;
      const cls = expensive(r);
      if (cls) {
        const typ = f.type && ts.isTypeReferenceNode(f.type) && f.type.typeName.getText(sf) === 'Promise' && f.type.typeArguments?.[0] ? f.type.typeArguments[0] : f.type;
        copied.push({ node: typ ?? f.name ?? f, name: 'the result', typ: typ ? typ.getText(sf) : checker.typeToString(r), cls, result: true });
      }
    }
    // Imported by another *.xtr.ts of the app: native code calls it (no copy), maybe JavaScript never does.
    if (exported !== undefined && usedByXtr.has(exported)) return;
    if (copied.length > 0) {
      const w = analyze(f.body, [f]);
      if (w.heavy || w.passes > 1 || w.expensive >= 3) return;
      // A result built without a pass has a fixed size (a literal): not a collection that grows with the input.
      const warned = copied.filter((c) => !c.result || w.passes > 0);
      for (const c of warned) out.push({ start: c.node.getStart(sf), end: c.node.getEnd(), message: message(c) });
      if (warned.length > 0 || copied.some((c) => !c.result)) return;
    }
    const recordList = f.parameters.filter((p) => record(checker.getTypeAtLocation(p)));
    if (recordList.length === 0 || !f.name) return;
    const w = analyze(f.body, [f]);
    if (w.heavy || w.passes > 0) return;
    const names = recordList.map((p) => `\`${p.name.getText(sf)}\``);
    const types = [...new Set(recordList.map((p) => (p.type ? p.type.getText(sf) : checker.typeToString(checker.getTypeAtLocation(p)))))];
    out.push({ start: f.name.getStart(sf), end: f.name.getEnd(), message: callMessage(names, types) });
  };

  for (const s of sf.statements) {
    if (ts.isFunctionDeclaration(s) && isExported(s)) review(s, s.name?.text);
    if (ts.isClassDeclaration(s) && isExported(s)) {
      for (const m of s.members) {
        if (!ts.isMethodDeclaration(m) || ts.isPrivateIdentifier(m.name)) continue;
        if (ts.getModifiers(m)?.some((x) => x.kind === K.PrivateKeyword || x.kind === K.ProtectedKeyword)) continue;
        // A method is called on an instance that JavaScript created (or native code did): no import tells them apart.
        review(m, undefined);
      }
    }
  }
  return out;
}

// The numbers are the measured ones of docs/boundary.md (iOS simulator and Android emulator, Release).
function message(c: { name: string; typ: string; cls: string; result: boolean }): string {
  const howMuch = c.cls === 'strings' ? COST.strings : COST.records;
  if (c.result) {
    return `TSN140 the result (${c.typ}) is created element by element as new JavaScript objects on every call (${COST.output}), and this function does at most one cheap pass to build it: the call is likely slower than the same function in JavaScript. Return one Float64Array per field, write into a typed array the caller passes, return only the small result the caller needs, or keep this function in JavaScript (see ${LINK})`;
  }
  return `TSN140 \`${c.name}\` (${c.typ}) is copied element by element on every call (${howMuch}), and this function makes at most one cheap pass over it: the call is likely slower than the same function in JavaScript. Keep the data in an exported class instance and pass indices or ids, pass one Float64Array per field (columns) instead of ${c.cls === 'strings' ? 'an array of strings' : 'an array of records'}, batch many small calls into one, or keep this function in JavaScript (see ${LINK})`;
}

function callMessage(names: string[], types: string[]): string {
  const owner = names.length === 1 ? `${names[0]} (${types.join(', ')}) is` : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]} (${types.join(', ')}) are`;
  return `TSN141 ${owner} copied field by field on every call (${COST.record}), and this function has no loop, so its work is small next to that: called in a loop from JavaScript, it is likely slower than the same function in JavaScript. Pass the fields as numbers, or batch: one call for all the items with one Float64Array per field (see ${LINK.replace('#tsn140', '#tsn141')})`;
}

const COST = {
  record: 'about 270 ns per record of two fields on the iOS simulator, 400 on the Android emulator',
  records: 'measured: 160 ns per record of two fields on the iOS simulator and 330 on the Android emulator, against 20–25 ns for a cheap pass in Hermes',
  strings: 'measured: 125 ns per string on the iOS simulator and 220 on the Android emulator, against about 20 ns for a cheap pass in Hermes',
  output: 'measured: 240 ns per record of two fields on the iOS simulator and 280 on the Android emulator',
};
