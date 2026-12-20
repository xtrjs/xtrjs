// Dates: `Date` in the compiler. A Date is a JS object (a reference: `setHours` is seen through every variable
// that shares it, and `===` compares identity); in Rust it is `TsnDate` (an Arc of an AtomicU64 holding the bits of the
// time value), and its algorithms are Hermes's (dates-runtime.ts). Design and differences: docs/language.md#dates.
import ts from 'typescript';
import { fail, tyName } from './types.ts';
import { type Ex, type FnEmitter, ident } from './emit.ts';

export { DATE_RUNTIME } from './dates-runtime.ts';

const K = ts.SyntaxKind;

/** The tsn_date_get field for each getter (the UTC ones use the same number). */
const FIELDS: Record<string, number> = {
  FullYear: 0, Month: 1, Date: 2, Day: 3, Hours: 4, Minutes: 5, Seconds: 6, Milliseconds: 7,
};
/** Setters: Rust function and arguments (required, optional). */
const SETTERS: Record<string, [string, number, number]> = {
  Milliseconds: ['tsn_date_set_ms', 1, 0],
  Seconds: ['tsn_date_set_sec', 1, 1],
  Minutes: ['tsn_date_set_min', 1, 2],
  Hours: ['tsn_date_set_hours', 1, 3],
  Date: ['tsn_date_set_date', 1, 0],
  Month: ['tsn_date_set_month', 1, 1],
  FullYear: ['tsn_date_set_full_year', 1, 2],
};
const TEXTS: Record<string, number> = { toString: 0, toDateString: 1, toTimeString: 2, toUTCString: 3 };

function unparen(e: ts.Expression): ts.Expression {
  while (ts.isParenthesizedExpression(e)) e = e.expression;
  return e;
}

/** A number as f64 (an i32 is converted: in JS both are numbers). */
function num(fe: FnEmitter, x: ts.Expression): string {
  const t = fe.argType(x, 'f64');
  if (t === 'i32') return `(${fe.want(x, 'i32')} as f64)`;
  if (t !== 'f64') fail(x, 'TSN013', `expected a number, not ${tyName(t)}`);
  return fe.want(x, 'f64');
}

/** `&TsnDate` of the receiver: a variable is borrowed without touching the reference count; any other expression, its temporary value. */
function recv(fe: FnEmitter, e: ts.Expression): string {
  const x = unparen(e);
  if (ts.isIdentifier(x) && fe.lookup(x.text) === 'date') return `(&${ident(x.text)})`;
  return `(&${fe.want(e, 'date')})`;
}

/** `new Date(…)`; undefined if it is not Date. */
export function newDate(fe: FnEmitter, n: ts.NewExpression): Ex | undefined {
  if (!fe.global(n.expression, 'Date')) return undefined;
  const a = n.arguments ?? [];
  if (n.typeArguments) fail(n, 'TSN011', 'Date is not generic');
  if (a.length === 0) return { code: 'TsnDate::new(tsn_now())', ty: 'date' };
  if (a.length === 1) {
    const t = fe.argType(a[0], 'f64');
    // Another date: its time value (without going through the string, like Hermes).
    if (t === 'date') return { code: `TsnDate::new(${recv(fe, a[0])}.get())`, ty: 'date' };
    if (t === 'str') return { code: `TsnDate::new(tsn_time_clip(tsn_date_parse(${fe.strSlice(a[0])})))`, ty: 'date' };
    if (t === 'f64' || t === 'i32') return { code: `TsnDate::new(tsn_time_clip(${num(fe, a[0])}))`, ty: 'date' };
    return fail(a[0], 'TSN013', `new Date(x) takes a number (milliseconds since 1970), a string or another Date, not ${tyName(t)}`);
  }
  if (a.length > 7) fail(n, 'TSN013', 'new Date(…) takes at most 7 numbers');
  return { code: `TsnDate::new(tsn_date_local(&[${a.map((x) => num(fe, x)).join(', ')}]))`, ty: 'date' };
}

/** What `Date` does not support here: a message with the code and the alternative (toLocale*String are in intl.ts). */
function outside(n: ts.Node, name: string): never {
  if (name === 'toJSON') {
    return fail(n, 'TSN071', 'Date.prototype.toJSON is not supported: for an invalid date it returns null, which its TypeScript type (string) does not allow; use toISOString() (a RangeError for an invalid date) or check isNaN(d.getTime()) first');
  }
  if (name === 'getYear' || name === 'setYear' || name === 'toGMTString') {
    return fail(n, 'TSN071', `Date.prototype.${name} is a legacy method (Annex B) and is not supported: use ${name === 'toGMTString' ? 'toUTCString()' : name === 'getYear' ? 'getFullYear() - 1900' : 'setFullYear()'}`);
  }
  return fail(n, 'TSN071', `Date.prototype.${name} is not supported`);
}

/**
 * `Date.now()`, `Date.UTC(…)`, `Date.parse(s)`, `Date()`, `Number(d)` and the methods of a date (`d.getHours()`…);
 * undefined if the call is not about dates.
 */
export function dateCall(fe: FnEmitter, n: ts.CallExpression): Ex | undefined {
  const f = n.expression;
  const a = n.arguments;
  if (fe.global(f, 'Date')) {
    // Date() without new: the string for the current date (toString), not an object.
    return { code: 'tsn_date_text(tsn_now(), 0)', ty: 'str' };
  }
  if (fe.global(f, 'Number') && a.length === 1 && fe.argType(a[0]) === 'date') return { code: `${recv(fe, a[0])}.get()`, ty: 'f64' };
  if (ts.isPropertyAccessExpression(f) && fe.global(f.expression, 'Date')) {
    const m = f.name.text;
    if (m === 'now') return { code: 'tsn_now()', ty: 'f64' };
    if (m === 'UTC') {
      if (a.length < 1 || a.length > 7) fail(n, 'TSN013', 'Date.UTC takes 1 to 7 numbers');
      return { code: `tsn_date_utc(&[${a.map((x) => num(fe, x)).join(', ')}])`, ty: 'f64' };
    }
    if (m === 'parse') {
      if (a.length !== 1) fail(n, 'TSN013', 'Date.parse expects 1 argument');
      return { code: `tsn_date_parse(${fe.strSlice(a[0])})`, ty: 'f64' };
    }
    return fail(n, 'TSN071', `Date.${m} is not supported`);
  }
  // `d?.m()` arrives here from optionalChain with `d` already replaced by its present value (recvType gives 'date');
  // a `?.` on a Date that is not optional is a `.`.
  if (!ts.isPropertyAccessExpression(f)) return undefined;
  const rt = fe.recvType(f.expression);
  if (rt !== 'date') return undefined;
  const name = f.name.text;
  const r = () => recv(fe, f.expression);
  const noArgs = () => {
    if (a.length) fail(n, 'TSN013', `${name} takes no arguments`);
  };
  if (name === 'getTime' || name === 'valueOf') {
    noArgs();
    return { code: `${r()}.get()`, ty: 'f64' };
  }
  if (name === 'getTimezoneOffset') {
    noArgs();
    return { code: `tsn_date_get(${r()}, 8, false)`, ty: 'f64' };
  }
  const get = /^get(UTC)?(.*)$/.exec(name);
  if (get && Object.hasOwn(FIELDS, get[2])) {
    noArgs();
    return { code: `tsn_date_get(${r()}, ${FIELDS[get[2]]}, ${get[1] === 'UTC'})`, ty: 'f64' };
  }
  if (name === 'setTime') {
    if (a.length !== 1) fail(n, 'TSN013', 'setTime expects 1 argument');
    return { code: `tsn_date_set_time(${r()}, ${num(fe, a[0])})`, ty: 'f64' };
  }
  const set = /^set(UTC)?(.*)$/.exec(name);
  if (set && Object.hasOwn(SETTERS, set[2])) {
    const [fn, required, optionals] = SETTERS[set[2]];
    if (a.length < required || a.length > required + optionals) fail(n, 'TSN013', `${name} takes ${required} to ${required + optionals} numbers`);
    const args = a.map((x) => num(fe, x));
    const rest = Array.from({ length: optionals }, (_, i) => (args[required + i] !== undefined ? `Some(${args[required + i]})` : 'None'));
    return { code: `${fn}(${r()}, ${set[1] === 'UTC'}, ${[...args.slice(0, required), ...rest].join(', ')})`, ty: 'f64' };
  }
  if (Object.hasOwn(TEXTS, name)) {
    noArgs();
    return { code: `tsn_date_text(${r()}.get(), ${TEXTS[name]})`, ty: 'str' };
  }
  if (name === 'toISOString') {
    noArgs();
    return { code: fe.prop(`tsn_date_iso(${r()}.get())`), ty: 'str' };
  }
  return outside(f.name, name);
}

/**
 * Comparisons with dates: `<`, `<=`, `>`, `>=` compare the time values (valueOf, like JS; with NaN, false);
 * `===`, `!==`, `==` and `!=` between two dates compare identity (two objects with the same value are different, as in
 * JS). A date against anything else is TSN013. undefined if neither side is a date.
 */
export function compareDates(fe: FnEmitter, n: ts.BinaryExpression): Ex | undefined {
  const lit = (x: ts.Expression) => {
    const y = unparen(x);
    return y.kind === K.NullKeyword || (ts.isIdentifier(y) && y.text === 'undefined');
  };
  if (lit(n.left) || lit(n.right)) return undefined;
  const tl = fe.argType(n.left);
  const tr = fe.argType(n.right);
  if (tl !== 'date' && tr !== 'date') return undefined;
  const k = n.operatorToken.kind;
  const op = n.operatorToken.getText();
  if (tl !== tr) return fail(n, 'TSN013', `a Date cannot be compared with ${tyName(tl === 'date' ? tr : tl)}: compare d.getTime() with a number`);
  if (k === K.EqualsEqualsEqualsToken || k === K.EqualsEqualsToken || k === K.ExclamationEqualsEqualsToken || k === K.ExclamationEqualsToken) {
    const neg = k === K.ExclamationEqualsEqualsToken || k === K.ExclamationEqualsToken;
    const code = `${recv(fe, n.left)}.same(${recv(fe, n.right)})`;
    return { code: neg ? `(!${code})` : `(${code})`, ty: 'bool' };
  }
  if (k === K.LessThanToken || k === K.LessThanEqualsToken || k === K.GreaterThanToken || k === K.GreaterThanEqualsToken) {
    return { code: `(${recv(fe, n.left)}.get() ${op} ${recv(fe, n.right)}.get())`, ty: 'bool' };
  }
  return undefined;
}

/** `${d}`, `'' + d`, `String(d)`: JS's toString (the local time with its offset). */
export function dateText(fe: FnEmitter, x: ts.Expression): string {
  return `&tsn_date_text(${recv(fe, x)}.get(), 0)`;
}
