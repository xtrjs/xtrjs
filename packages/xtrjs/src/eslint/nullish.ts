// The xtrjs/prefer-nullish rule: `x || d` where `x` is an optional number or string (`m.get(k) || 0`). The compiler
// accepts it with JS's exact result (falsy for undefined, null, 0, -0, NaN and ''), but what is almost always wanted
// is `??`, which only replaces undefined/null. It is a warning with an editor suggestion (not `--fix`: changing
// `||` to `??` changes the result for 0, NaN or '').
//
// The left-hand type comes from TypeScript's checker, using the compiler's program (prelude and XTR options).
import { resolve } from 'node:path';
import ts from 'typescript';
import { loadProgram } from '../compiler/frontend.ts';

const K = ts.SyntaxKind;

export type Nullish = {
  /** Position of the `||` operator in the text (0-based) and its end. */
  start: number;
  end: number;
  /** The left-hand type, as TypeScript prints it (`number | undefined`). */
  typ: string;
  /** The suggestion's edits: the text between `start` and `end`, or with parentheses when needed. */
  changes: { start: number; end: number; text: string }[];
};

let last: { file: string; text: string; r: Nullish[] } | undefined;

/** The `||` operators in `text` (the file `file`) whose left side is a number or string that may be undefined/null. */
export function nullish(file: string, text: string): Nullish[] {
  const abs = resolve(file);
  if (last && last.file === abs && last.text === text) return last.r;
  let r: Nullish[] = [];
  try {
    r = calculate(abs, text);
  } catch {
    r = [];
  }
  last = { file: abs, text, r };
  return r;
}

const logical = (n: ts.Node) =>
  ts.isBinaryExpression(n) && (n.operatorToken.kind === K.BarBarToken || n.operatorToken.kind === K.AmpersandAmpersandToken);

function calculate(file: string, text: string): Nullish[] {
  const { program, checker } = loadProgram([file], new Map([[file, text]]));
  const sf = program.getSourceFile(file);
  if (!sf) return [];
  const out: Nullish[] = [];
  const visit = (n: ts.Node): void => {
    if (ts.isBinaryExpression(n) && n.operatorToken.kind === K.BarBarToken) {
      const t = checker.getTypeAtLocation(n.left);
      const parts = t.isUnion() ? t.types : [t];
      const maybeNull = parts.some((p) => p.flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Null));
      const rest = parts.filter((p) => !(p.flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Null)));
      const value = rest.length > 0 && (rest.every((p) => p.flags & ts.TypeFlags.NumberLike) || rest.every((p) => p.flags & ts.TypeFlags.StringLike));
      if (maybeNull && value) {
        const op = n.operatorToken;
        const start = op.getStart(sf);
        const end = op.getEnd();
        // `??` cannot be mixed with `||`/`&&` without parentheses: `a ?? b || c` is a syntax error.
        const changes = [{ start, end, text: '??' }];
        const wrap = (x: ts.Expression) => {
          changes.push({ start: x.getStart(sf), end: x.getStart(sf), text: '(' }, { start: x.getEnd(), end: x.getEnd(), text: ')' });
        };
        if (logical(n.left)) wrap(n.left);
        if (logical(n.right)) wrap(n.right);
        changes.sort((a, b) => a.start - b.start);
        // Inside another `||`/`&&`, the whole `??` goes in parentheses.
        const parent = n.parent;
        if (parent && logical(parent)) {
          changes.unshift({ start: n.getStart(sf), end: n.getStart(sf), text: '(' });
          changes.push({ start: n.getEnd(), end: n.getEnd(), text: ')' });
        }
        out.push({ start, end, typ: checker.typeToString(t), changes });
      }
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return out;
}
