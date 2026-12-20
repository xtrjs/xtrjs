// Dates at the JS boundary: XTR_DATE (70) in ABI 7 (cpp/xtr_abi.h).
//
// A JS Date is a mutable object with identity: the native function must see the same object twice if JS passed it
// twice (also inside an Array or a record), its changes (setHours…) are visible in JS on return, and returning a
// received date returns the same JS object. That is why a date crosses as its time plus a number: the bridge numbers the
// distinct Date objects it reads (0, 1, 2… in the order it reads them) and the generated Rust keeps, during the call,
// an id → TsnDate table (the same TsnDate for the same id). On return:
// - the final time of each received date is written back where it came from, and the bridge calls setTime if it changed
//   (as in JS, also if the function threw an error; not on a Rust panic);
// - a date in the result that is a received one carries its id (the bridge returns the original JS object); a new one
//   gets an id after the last received one, the same for the same TsnDate, and the bridge creates one Date per id.
// A parameter that is written back (byRef) may carry dates: the bridge compares dates by their id
// (cpp/xtr_writeback.h) and writes in place the JS object for that id (the received one, or a new one).
// An async function: a Date parameter (or Date | undefined | null) only to read it before the first await
// (dateAsyncNoCross); a date inside another parameter is TSN072.
import ts from 'typescript';
import type { ExportedFn } from './emit.ts';
import { isList, isMap, isOpt, isRec, isSet, recRs, type Ty } from './types.ts';

/** The type is, or contains, a date. */
export function withDate(t: Ty, seen = new Set<string>()): boolean {
  if (t === 'date') return true;
  if (isOpt(t)) return withDate(t.opt, seen);
  if (isList(t)) return withDate(t.list, seen);
  if (isMap(t)) return withDate(t.map, seen) || withDate(t.val, seen);
  if (isSet(t)) return withDate(t.set, seen);
  if (isRec(t)) {
    if (seen.has(recRs(t))) return false;
    seen.add(recRs(t));
    return t.fields.some((f) => withDate(f.ty, seen));
  }
  return false;
}

/** An export uses dates in its parameters or its result. */
export function usesDates(f: ExportedFn): boolean {
  return [...f.params, f.ret].some((t) => withDate(t));
}

/** `Date`, `Date | undefined`, `Date | null`…: a standalone date (not inside another value). */
export function looseDate(t: Ty): boolean {
  return t === 'date' || (isOpt(t) && t.opt === 'date');
}

/** Why a date cannot cross in this export (TSN072), or undefined. */
export function dateNoCross(f: ExportedFn): string | undefined {
  // Standalone dates of an async function are checked by dateAsyncNoCross (using the body).
  const k = f.params.findIndex((t) => f.async && withDate(t) && !looseDate(t));
  if (k < 0) return undefined;
  return `"${f.name}" is async and its parameter "${f.paramNames[k]}" carries a Date inside another value: JavaScript could read or change that Date while the native task runs on another thread; pass the Date as a parameter of its own (read it before the first await), or its time (getTime()), and build the Date inside`;
}

/**
 * An async export with a Date parameter: the native task runs on another thread with the time the bridge read when it
 * was called, and JS keeps the same object. This is exact if the body only reads the date (its methods that do not start
 * with `set`, or comparing it with undefined/null) and only before the first `await`: up to that point the JS function
 * runs without pausing when called and sees the same time; afterwards it would see any changes the caller made in the
 * meantime. Changing it (`setHours`) cannot be exact (JS would see the change when the call returns, before the task
 * runs), nor can storing or returning it (it would be the same JS object). Passing it to
 * `DateTimeFormat.prototype.format` also counts as reading it (its time crosses as XTR_DATE_VALUE; `readByIntl`,
 * which intl.ts marks while emitting). Returns the first use that does not comply, or undefined.
 */
export function dateAsyncNoCross(
  s: ts.FunctionDeclaration,
  params: { name: string; ty: Ty }[],
  readByIntl: (n: ts.Node) => boolean = () => false,
): { at: ts.Node; message: string } | undefined {
  const body = s.body?.statements ?? ts.factory.createNodeArray<ts.Statement>();
  const withAwait = (n: ts.Node): boolean => ts.isAwaitExpression(n) || (!ts.isFunctionLike(n) && (ts.forEachChild(n, withAwait) ?? false));
  const firstAwait = body.findIndex(withAwait);
  for (const p of params) {
    if (!looseDate(p.ty)) continue;
    let wrong: { at: ts.Node; message: string } | undefined;
    const see = (n: ts.Node, k: number): void => {
      if (wrong) return;
      if (ts.isIdentifier(n) && n.text === p.name && !isName(n)) {
        if (firstAwait >= 0 && k >= firstAwait) {
          wrong = { at: n, message: `"${p.name}" is a Date parameter of an async export, used at or after the first \`await\`: by then JavaScript would see the changes the caller made to that Date after the call, and the native task sees the time when it was called; read it before (\`const t = ${p.name}.getTime();\` as the first statement)` };
          return;
        }
        if (!readUsage(n) && !readByIntl(n)) {
          wrong = { at: n, message: `"${p.name}" is a Date parameter of an async export: the native task runs on another thread with a copy of its time, so it can only be read (getTime(), getHours(), toISOString(), toLocaleString()…, formatted with Intl.DateTimeFormat, or compared with undefined/null), not changed, stored, passed or returned (that would be the caller's object in JavaScript); return a new Date instead` };
          return;
        }
      }
      ts.forEachChild(n, (h) => see(h, k));
    };
    body.forEach((st, k) => see(st, k));
    if (wrong) return wrong;
  }
  return undefined;
}

/** The identifier is a property name (`x.d`, `{ d: 1 }`), not a variable. */
function isName(n: ts.Identifier): boolean {
  const p = n.parent;
  return (ts.isPropertyAccessExpression(p) && p.name === n) || (ts.isPropertyAssignment(p) && p.name === n) || (ts.isMethodDeclaration(p) && p.name === n);
}

/** `d.getTime()`, `d?.toISOString()`, `d!.getHours()` (a method that does not start with set) or `d === undefined`/`null`. */
function readUsage(n: ts.Identifier): boolean {
  let h: ts.Node = n;
  let p = n.parent;
  while (ts.isParenthesizedExpression(p) || ts.isNonNullExpression(p)) {
    h = p;
    p = p.parent;
  }
  if (ts.isPropertyAccessExpression(p) && p.expression === h && ts.isIdentifier(p.name) && !p.name.text.startsWith('set')) {
    let c: ts.Node = p.parent;
    let q: ts.Node = p;
    while (ts.isParenthesizedExpression(c)) {
      q = c;
      c = c.parent;
    }
    return ts.isCallExpression(c) && c.expression === q;
  }
  if (ts.isBinaryExpression(p) && [ts.SyntaxKind.EqualsEqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsEqualsToken].includes(p.operatorToken.kind)) {
    const other = p.left === h ? p.right : p.left;
    return other.kind === ts.SyntaxKind.NullKeyword || (ts.isIdentifier(other) && other.text === 'undefined');
  }
  return false;
}

/** Rust for the date boundary (in the ffi module): the per-call table, decoding and encoding. */
export const DATE_FFI_RUST = `
// ---- Dates (XTR_DATE = 70; see src/compiler/dates-ffi.ts and cpp/xtr_abi.h). ----
// value.record = 2 XtrValue: [0].f64 the time (ms since 1970, NaN if invalid) and [1].i32 the date's id within the
// call. One stack per thread: a nested call (the console calls another function) has its own table.
thread_local! {
    static XTR_DATES: std::cell::RefCell<Vec<Vec<Option<(crate::TsnDate, *mut XtrValue)>>>> = const { std::cell::RefCell::new(Vec::new()) };
}
/// The dates of one call. When dropped (on return, also after an error) it writes the final time of each received date
/// back where it came from, so the bridge can set it on the JS Date if it changed.
struct XtrDates;
impl XtrDates {
    fn fresh() -> Self {
        XTR_DATES.with(|f| f.borrow_mut().push(Vec::new()));
        XtrDates
    }
}
impl Drop for XtrDates {
    fn drop(&mut self) {
        let table = XTR_DATES.with(|f| f.borrow_mut().pop()).unwrap_or_default();
        for (d, p) in table.into_iter().flatten() {
            if !p.is_null() {
                unsafe { (*p).f64 = d.get() };
            }
        }
    }
}
unsafe fn xtr_dec_date(v: XtrValue) -> crate::TsnDate {
    let c = v.record;
    let (t, id) = ((*c).f64, (*c.add(1)).i32);
    XTR_DATES.with(|f| {
        let mut f = f.borrow_mut();
        let table = f.last_mut().expect("xtr: Date outside a call");
        let id = id.max(0) as usize;
        if table.len() <= id {
            table.resize(id + 1, None);
        }
        match &table[id] {
            Some((d, _)) => d.clone(),
            None => {
                let d = crate::TsnDate::new(t);
                table[id] = Some((d.clone(), c));
                d
            }
        }
    })
}
unsafe fn xtr_enc_date(r: &crate::TsnDate, a: &mut XtrArena) -> XtrValue {
    let id = XTR_DATES.with(|f| {
        let mut f = f.borrow_mut();
        let table = f.last_mut().expect("xtr: Date outside a call");
        match table.iter().position(|x| matches!(x, Some((d, _)) if d.same(r))) {
            Some(i) => i,
            None => {
                table.push(Some((r.clone(), std::ptr::null_mut())));
                table.len() - 1
            }
        }
    });
    let v: Vec<XtrValue> = vec![XtrValue { f64: r.get() }, XtrValue { i32: id as i32 }];
    XtrValue { record: a.keep(v).ptr as *mut XtrValue }
}
`;

/** Rust for XtrRegistry.set_engine: the Hermes version (or "") picks the local-time rule (dates-runtime.ts). */
export const ENGINE_RUST = `
/// XtrRegistry.set_engine: the calling JS engine ("hermes 260318099.0.5"…; NULL or "" if unknown).
unsafe extern "C" fn xtr_set_engine(version: *const c_char) {
    let v = if version.is_null() { String::new() } else { std::ffi::CStr::from_ptr(version).to_string_lossy().into_owned() };
    crate::tsn_dates_engine(v.strip_prefix("hermes ").unwrap_or(""));
}
`;
