// `import * as geo from './geo.xtr'`: before the other phases (and before generics), the program is rewritten with
// named imports. Each `geo.f` (a value, `geo.f(x)`, or a type, `geo.P`) becomes an imported name `geo_f` of the same
// length (`geo.f` → `geo_f`, with more `_` if the file already uses that name): no position in the file moves, and
// diagnostics appear where they are in the original, with the name as written (`geo.f`). The `import * as` declaration
// is replaced by spaces and the named import goes at the end of the file (an import is valid anywhere at the top level).
// So the rest of the compiler only sees named imports: a function from another file is the same direct Rust call,
// whether through a name or through the namespace.
//
// The namespace is only used as `geo.name` (TSN101 otherwise: an object with the module's exports does not exist on
// the native side). In JavaScript (Debug, and the Release fallback) the file does not change: the import is the usual one.
import ts from 'typescript';
import type { Diagnostic } from './diagnostics.ts';
import { loadProgram } from './frontend.ts';
import { xtrSources } from './modules.ts';

export type Namespaces = { program?: ts.Program; diagnostics: Diagnostic[]; remap: (d: Diagnostic) => Diagnostic };

const CACHE = new WeakMap<ts.Program, Namespaces | null>();

function isXtrNamespace(program: ts.Program, s: ts.Statement): s is ts.ImportDeclaration {
  if (!ts.isImportDeclaration(s) || !s.importClause || s.importClause.name || !s.importClause.namedBindings || !ts.isNamespaceImport(s.importClause.namedBindings)) return false;
  // Only those of another *.xtr.ts (the rest are already TSN100: modules.ts).
  const d = program.getTypeChecker().getSymbolAtLocation(s.moduleSpecifier)?.declarations?.[0];
  return !!d && ts.isSourceFile(d) && !d.isDeclarationFile && /\.xtr\.ts$/.test(d.fileName);
}

/** The program without `import * as` (cached per program); `undefined` if no file has one. */
export function noNamespaces(program: ts.Program): Namespaces | undefined {
  const c = CACHE.get(program);
  if (c !== undefined) return c ?? undefined;
  const files = xtrSources(program);
  if (!files.some((sf) => sf.statements.some((s) => isXtrNamespace(program, s)))) {
    CACHE.set(program, null);
    return undefined;
  }
  const r = rewrite(program, files);
  CACHE.set(program, r);
  return r;
}

function rewrite(program: ts.Program, files: ts.SourceFile[]): Namespaces {
  const checker = program.getTypeChecker();
  const diagnostics: Diagnostic[] = [];
  const texts = new Map<string, string>();
  /** Per file: its original length, where to put what falls in the added imports, and the names to undo. */
  const maps = new Map<string, { length: number; at: number; names: [string, string][]; sf: ts.SourceFile; lines: readonly number[]; ranges: { ini: number; end: number; at: number }[] }>();
  const diag = (n: ts.Node, message: string) => {
    const sf = n.getSourceFile();
    const { line, character } = sf.getLineAndCharacterOfPosition(n.getStart(sf));
    diagnostics.push({ file: sf.fileName, line: line + 1, col: character + 1, code: 'TSN101', message });
  };
  for (const sf of files) {
    const nsImports = sf.statements.filter((s) => isXtrNamespace(program, s));
    if (!nsImports.length) {
      texts.set(sf.fileName, sf.text);
      continue;
    }
    const usedFields = new Set<string>();
    const see = (n: ts.Node): void => {
      if (ts.isIdentifier(n)) usedFields.add(n.text);
      ts.forEachChild(n, see);
    };
    see(sf);
    const edits: { ini: number; end: number; text: string }[] = [];
    const added: { text: string; uses: number[] }[] = [];
    const names: [string, string][] = [];
    for (const s of nsImports) {
      const nb = s.importClause!.namedBindings as ts.NamespaceImport;
      const ns = nb.name.text;
      const sym = checker.getSymbolAtLocation(nb.name);
      const mod = checker.getSymbolAtLocation(s.moduleSpecifier);
      const exports = mod ? checker.getExportsOfModule(mod) : [];
      const locales = new Map<string, string>();
      /** The first use of each name: errors on the added import go there (e.g. a generic, TSN101). */
      const first = new Map<string, number>();
      const visit = (n: ts.Node): void => {
        if (ts.isIdentifier(n) && n !== nb.name && sym && checker.getSymbolAtLocation(n) === sym) {
          const p = n.parent;
          const member = ts.isPropertyAccessExpression(p) && p.expression === n && ts.isIdentifier(p.name) ? p.name : ts.isQualifiedName(p) && p.left === n ? p.right : undefined;
          if (!member) {
            diag(n, `the namespace "${ns}" (\`import * as ${ns}\`) is used only as \`${ns}.name\` for now: natively there is no object with the exports of a module; use \`${ns}.f(…)\`, \`${ns}.T\`, or import the names you need`);
            return;
          }
          let local = locales.get(member.text);
          if (!local) {
            local = `${ns}_${member.text}`;
            while (usedFields.has(local)) local += '_';
            usedFields.add(local);
            locales.set(member.text, local);
            names.push([local, `${ns}.${member.text}`]);
          }
          const ini = n.getStart(sf);
          if (!first.has(member.text)) first.set(member.text, ini);
          // `geo.f` → `geo_f` (same length); with whitespace or comments in between, it is padded with spaces.
          edits.push({ ini, end: member.end, text: local.padEnd(member.end - ini) });
          return;
        }
        ts.forEachChild(n, visit);
      };
      for (const st of sf.statements) if (st !== s) visit(st);
      // The original declaration, blanked out (line breaks are kept).
      edits.push({ ini: s.getStart(sf), end: s.end, text: sf.text.slice(s.getStart(sf), s.end).replace(/[^\n]/g, ' ') });
      const specs = [...locales].map(([m, l]) => {
        let e = exports.find((x) => x.name === m);
        if (e && e.flags & ts.SymbolFlags.Alias) e = checker.getAliasedSymbol(e);
        return `${e && !(e.flags & ts.SymbolFlags.Value) ? 'type ' : ''}${m} as ${l}`;
      });
      if (specs.length) added.push({ text: `import { ${specs.join(', ')} } from ${s.moduleSpecifier.getText(sf)};`, uses: [...locales.keys()].map((m) => first.get(m) ?? s.getStart(sf)) });
    }
    edits.sort((a, b) => a.ini - b.ini);
    let text = '';
    let pos = 0;
    for (const e of edits) {
      text += sf.text.slice(pos, e.ini) + e.text;
      pos = e.end;
    }
    text += sf.text.slice(pos);
    // The added imports, one line each; each name (`f as geo_f`) remembers its first use.
    if (!text.endsWith('\n')) text += '\n';
    const ranges: { ini: number; end: number; at: number }[] = [];
    for (const a of added) {
      let from = text.length + a.text.indexOf('{') + 2;
      a.text.slice(a.text.indexOf('{') + 2, a.text.indexOf('}') - 1).split(', ').forEach((spec, k) => {
        ranges.push({ ini: from, end: from + spec.length, at: a.uses[k] });
        from += spec.length + 2;
      });
      text += `${a.text}\n`;
    }
    texts.set(sf.fileName, text);
    names.sort((a, b) => b[0].length - a[0].length);
    maps.set(sf.fileName, { length: sf.text.length, at: nsImports[0].getStart(sf), names, sf, lines: starts(text), ranges });
  }
  if (diagnostics.length) return { diagnostics, remap: (d) => d };
  const remap = (d: Diagnostic): Diagnostic => {
    const m = maps.get(d.file);
    if (!m) return d;
    let message = d.message;
    for (const [n, b] of m.names) message = message.split(n).join(b);
    // What falls in the imports added at the end: moved to the name's first use (or to the `import * as`).
    const off = (m.lines[d.line - 1] ?? 0) + d.col - 1;
    if (off < m.length) return { ...d, message };
    const at = m.ranges.find((r) => off >= r.ini && off < r.end)?.at ?? m.at;
    const { line, character } = m.sf.getLineAndCharacterOfPosition(at);
    return { ...d, line: line + 1, col: character + 1, message };
  };
  const updated = loadProgram(files.map((sf) => sf.fileName), texts);
  const ts2 = updated.diagnostics.filter((d) => texts.has(d.file)).map(remap);
  return { program: updated.program, diagnostics: ts2, remap };
}

/** Where each line of `text` starts. */
function starts(text: string): number[] {
  const out = [0];
  for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 10) out.push(i + 1);
  return out;
}
