// Intl and the locale-dependent methods. Native code has no locale data: each operation
// (`n.toLocaleString(…)`, `a.localeCompare(b)`, `nf.format(x)`…) is requested from the JS runtime through the bridge
// host (XtrHost.intl, cpp/xtr_abi.h), which calls the same JS method. So the result is Hermes's on that device (its
// locale, its time zone, its ICU/Foundation data), with no second copy that might disagree. From a worker thread
// (async functions) the operation goes to the JS thread and the worker waits, as with console.
// An Intl object (`new Intl.NumberFormat(…)`) is a `TsnIntl` in Rust: its class, its locales and its options; the
// bridge creates the JS object once per call (a cache by class, locales and options) and uses it for each format/compare.
// Design and differences: docs/language.md#intl-and-locale-dependent-methods.
import ts from 'typescript';
import { type IntlClass, CLASSES_INTL, isIntl, fail, type IntlTy, noIntl as noHermes, tyName, type Ty } from './types.ts';
import { type Ex, type FnEmitter, ident } from './emit.ts';

const K = ts.SyntaxKind;

/** What Hermes has but native code does not (yet): TSN081. */
function notYet(n: ts.Node, what: string, why: string): never {
  return fail(n, 'TSN081', `${what} is not supported yet: ${why}`);
}

function unparen(e: ts.Expression): ts.Expression {
  while (ts.isParenthesizedExpression(e)) e = e.expression;
  return e;
}

function isUndefined(e: ts.Expression): boolean {
  const x = unparen(e);
  return ts.isIdentifier(x) && x.text === 'undefined';
}

/** The NUL-terminated UTF-8 bytes of a field name, as a `*const c_char`. */
function cLit(s: string): string {
  return `b"${[...new TextEncoder().encode(s)].map((c) => `\\x${c.toString(16).padStart(2, '0')}`).join('')}\\0".as_ptr() as *const ::std::ffi::c_char`;
}

/**
 * The `tsn_intl::Cfg` for a call's `locales` and `options` arguments (in JS order: locales first, then the option
 * values). locales: a string or `undefined`; options: an object literal written in the call, with number, boolean or
 * string fields (any expression of those types), or `undefined`.
 */
function cfg(fe: FnEmitter, loc: ts.Expression | undefined, opt: ts.Expression | undefined): string {
  let l = 'None';
  if (loc && !isUndefined(loc)) {
    const t = fe.argType(loc);
    if (t !== 'str') {
      const list = typeof t === 'object' && 'list' in t;
      fail(loc, 'TSN081', list
        ? 'a list of locales is not supported yet: pass one locale tag (a string) or undefined (the device locale)'
        : `the locales argument is a string or undefined, not ${tyName(t)}`);
    }
    l = `Some(${fe.want(loc, 'str')})`;
  }
  if (!opt || isUndefined(opt)) return `tsn_intl::Cfg { loc: ${l}, rec: None, opts: Vec::new() }`;
  const o = unparen(opt);
  if (!ts.isObjectLiteralExpression(o)) {
    return fail(opt, 'TSN081', 'the options of a locale method or an Intl object are an object literal written in the call (`{ style: "currency", currency: c }`): native code builds that object for JavaScript, field by field');
  }
  const names: string[] = [];
  const types: number[] = [];
  const values: string[] = [];
  for (const p of o.properties) {
    let name: string | undefined;
    let value: ts.Expression | undefined;
    if (ts.isPropertyAssignment(p) && (ts.isIdentifier(p.name) || ts.isStringLiteral(p.name))) {
      name = p.name.text;
      value = p.initializer;
    } else if (ts.isShorthandPropertyAssignment(p)) {
      name = p.name.text;
      value = p.name;
    }
    if (name === undefined || value === undefined) {
      return fail(p, 'TSN081', 'an option is written `name: value` or `name` (no spread, methods or computed names)');
    }
    if (isUndefined(value)) return fail(value, 'TSN081', `leave the option "${name}" out instead of passing undefined`);
    const t = fe.argType(value);
    if (t === 'str') {
      types.push(36);
      values.push(`tsn_intl::Opt::S(${fe.want(value, 'str')})`);
    } else if (t === 'f64' || t === 'i32') {
      types.push(2);
      values.push(`tsn_intl::Opt::N(${t === 'i32' ? `(${fe.want(value, 'i32')} as f64)` : fe.want(value, 'f64')})`);
    } else if (t === 'bool') {
      types.push(3);
      values.push(`tsn_intl::Opt::B(${fe.want(value, 'bool')})`);
    } else {
      return fail(value, 'TSN081', `the option "${name}" is a number, a boolean or a string, not ${tyName(t)}`);
    }
    names.push(name);
  }
  const k = fe.uid++;
  const n = names.length;
  const statics =
    `static TSN_ION${k}: [tsn_console::S<*const ::std::ffi::c_char>; ${n}] = [${names.map((x) => `tsn_console::S(${cLit(x)})`).join(', ')}]; ` +
    `static TSN_IOT${k}: [u8; ${n}] = [${types.join(', ')}]; ` +
    `static TSN_IO${k}: tsn_console::S<tsn_console::RecordType> = tsn_console::S(tsn_console::RecordType { name: ${cLit('Object')}, count: ${n}, field_names: TSN_ION${k}.as_ptr() as *const *const ::std::ffi::c_char, field_types: TSN_IOT${k}.as_ptr(), fields: ::std::ptr::null() });`;
  return `{ ${statics} tsn_intl::Cfg { loc: ${l}, rec: Some(&TSN_IO${k}), opts: vec![${values.join(', ')}] } }`;
}

/** `new Intl.NumberFormat(locales?, options?)` (and DateTimeFormat, Collator); undefined if it is not Intl. */
export function newIntl(fe: FnEmitter, n: ts.NewExpression): Ex | undefined {
  const e = n.expression;
  if (!ts.isPropertyAccessExpression(e) || !fe.global(e.expression, 'Intl')) return undefined;
  const c = e.name.text;
  if (!Object.hasOwn(CLASSES_INTL, c)) return noHermes(e, `Intl.${c}`);
  const a = n.arguments ?? [];
  if (a.length > 2) fail(n, 'TSN013', `new Intl.${c} takes at most 2 arguments (locales, options)`);
  fe.hostUsed = true;
  return { code: fe.prop(`TsnIntl::new(${CLASSES_INTL[c as IntlClass]}, ${cfg(fe, a[0], a[1])})`), ty: `intl.${c as IntlClass}` };
}

/** A number as f64 (an i32 is converted). */
function num(fe: FnEmitter, x: ts.Expression): string {
  const t = fe.argType(x, 'f64');
  if (t === 'i32') return `(${fe.want(x, 'i32')} as f64)`;
  if (t !== 'f64') fail(x, 'TSN013', `expected a number, not ${tyName(t)}`);
  return fe.want(x, 'f64');
}

/** The Intl receiver of a call: a variable is borrowed; any other expression, its temporary value. */
function recv(fe: FnEmitter, e: ts.Expression, t: Ty): string {
  const x = unparen(e);
  if (ts.isIdentifier(x) && fe.lookup(x.text) === t) return `(&${ident(x.text)})`;
  return `(&${fe.want(e, t)})`;
}

/**
 * The Intl calls: methods of an Intl object, static `Intl.*`, and the locale-dependent methods of numbers
 * (`toLocaleString`), strings (`localeCompare`, `toLocaleUpperCase`/`toLocaleLowerCase`) and dates
 * (`toLocaleString`, `toLocaleDateString`, `toLocaleTimeString`). undefined if it is none of them.
 */
export function intlCall(fe: FnEmitter, n: ts.CallExpression): Ex | undefined {
  const f = n.expression;
  const a = n.arguments;
  // Intl.NumberFormat(…) without new, Intl.getCanonicalLocales(…), Intl.NumberFormat.supportedLocalesOf(…)…
  if (ts.isPropertyAccessExpression(f) && fe.global(f.expression, 'Intl')) {
    const m = f.name.text;
    if (Object.hasOwn(CLASSES_INTL, m)) return fail(n, 'TSN081', `call Intl.${m} with new (\`new Intl.${m}(…)\`)`);
    if (m === 'getCanonicalLocales') return notYet(n, 'Intl.getCanonicalLocales', 'it returns an array of locale tags; write the canonical tag in the source');
    return noHermes(f, `Intl.${m}`);
  }
  if (ts.isPropertyAccessExpression(f) && ts.isPropertyAccessExpression(f.expression) && fe.global(f.expression.expression, 'Intl')) {
    const c = f.expression.name.text;
    if (!Object.hasOwn(CLASSES_INTL, c)) return noHermes(f.expression, `Intl.${c}`);
    return notYet(n, `Intl.${c}.${f.name.text}`, 'it returns an array of locale tags, which depends on the device');
  }
  if (!ts.isPropertyAccessExpression(f)) return undefined;
  // `new Intl.PluralRules(…).select(…)`, `Intl.NumberFormat(…).format(…)`: the receiver's error, not a generic one.
  const r = unparen(f.expression);
  if (ts.isNewExpression(r)) newIntl(fe, r);
  if (ts.isCallExpression(r)) intlCall(fe, r);
  const name = f.name.text;
  const LOCALE = ['toLocaleString', 'toLocaleDateString', 'toLocaleTimeString', 'localeCompare', 'toLocaleUpperCase', 'toLocaleLowerCase'];
  const t = isIntl(fe.recvType(f.expression)) || LOCALE.includes(name) ? fe.recvType(f.expression) : undefined;
  if (t === undefined) return undefined;
  if (isIntl(t)) return intlMethod(fe, n, f, t);
  const maxArgs = (m: number) => {
    if (a.length > m) fail(n, 'TSN013', `${name} takes at most ${m} arguments`);
  };
  if ((t === 'f64' || t === 'i32') && name === 'toLocaleString') {
    maxArgs(2);
    fe.hostUsed = true;
    const x = t === 'i32' ? `(${fe.want(f.expression, 'i32')} as f64)` : fe.want(f.expression, 'f64');
    return { code: fe.prop(`tsn_intl::num(${x}, ${cfg(fe, a[0], a[1])})`), ty: 'str' };
  }
  if (t === 'date' && /^toLocale(Date|Time)?String$/.test(name)) {
    maxArgs(2);
    fe.hostUsed = true;
    const op = name === 'toLocaleString' ? 1 : name === 'toLocaleDateString' ? 2 : 3;
    return { code: fe.prop(`tsn_intl::date(${op}, ${recv(fe, f.expression, 'date')}.get(), ${cfg(fe, a[0], a[1])})`), ty: 'str' };
  }
  if (t === 'str' && name === 'localeCompare') {
    if (a.length < 1) fail(n, 'TSN013', 'localeCompare expects the string to compare with');
    maxArgs(3);
    if (fe.argType(a[0]) !== 'str') fail(a[0], 'TSN013', `localeCompare compares with a string, not ${tyName(fe.argType(a[0]))}`);
    fe.hostUsed = true;
    return { code: fe.prop(`tsn_intl::locale_compare(${fe.strSlice(f.expression)}, ${fe.strSlice(a[0])}, ${cfg(fe, a[1], a[2])})`), ty: 'f64' };
  }
  if (t === 'str' && (name === 'toLocaleUpperCase' || name === 'toLocaleLowerCase')) {
    maxArgs(1);
    fe.hostUsed = true;
    return { code: fe.prop(`tsn_intl::case(${fe.strSlice(f.expression)}, ${name === 'toLocaleUpperCase'}, ${cfg(fe, a[0], undefined)})`), ty: 'str' };
  }
  return undefined;
}

function intlMethod(fe: FnEmitter, n: ts.CallExpression, f: ts.PropertyAccessExpression, t: IntlTy): Ex {
  const a = n.arguments;
  const c = t.slice(5) as IntlClass;
  const name = f.name.text;
  fe.hostUsed = true;
  if (name === 'format' && c !== 'Collator') {
    if (a.length > 1) fail(n, 'TSN013', 'format takes at most 1 argument');
    let x = 'tsn_intl::VOID';
    if (c === 'NumberFormat') {
      // format() with no argument: undefined (NaN in JS), as JS passes it.
      if (a.length === 1) x = `tsn_console::f64(${num(fe, a[0])})`;
    } else if (a.length === 1 && !isUndefined(a[0])) {
      const ta = fe.argType(a[0], 'f64');
      if (ta === 'date') {
        // Only its time value crosses (XTR_DATE_VALUE): it is a read, like d.getTime() (dateAsyncNoCross).
        let d: ts.Expression = a[0];
        while (ts.isParenthesizedExpression(d) || ts.isNonNullExpression(d)) d = d.expression;
        fe.datesReadByIntl.add(d);
        x = `tsn_intl::date_arg(${recv(fe, a[0], 'date')}.get())`;
      }
      else x = `tsn_console::f64(${num(fe, a[0])})`;
    }
    return { code: fe.prop(`${recv(fe, f.expression, t)}.format(${x})`), ty: 'str' };
  }
  if (name === 'compare' && c === 'Collator') {
    if (a.length !== 2) fail(n, 'TSN013', 'compare expects 2 strings');
    for (const x of a) if (fe.argType(x) !== 'str') fail(x, 'TSN013', `compare compares strings, not ${tyName(fe.argType(x))}`);
    return { code: fe.prop(`${recv(fe, f.expression, t)}.compare(${fe.strSlice(a[0])}, ${fe.strSlice(a[1])})`), ty: 'f64' };
  }
  if (name === 'resolvedOptions') {
    return notYet(n, `Intl.${c}.prototype.resolvedOptions`, 'it returns an object whose fields depend on the platform (iOS and Android differ); keep the options you passed');
  }
  if (name === 'formatToParts') {
    return notYet(n, `Intl.${c}.prototype.formatToParts`, c === 'NumberFormat' ? 'Hermes does not implement it on iOS' : 'it returns an array of objects; use format');
  }
  return noHermes(n, `Intl.${c}.prototype.${name}`);
}

/** `nf.format` without calling it (a function bound to the object): TSN033, like other functions as values. */
export function notAsValueIntl(n: ts.PropertyAccessExpression, t: Ty | undefined): void {
  if (isIntl(t) && (n.name.text === 'format' || n.name.text === 'compare')) {
    const usage = n.name.text === 'compare' ? `\`(a, b) => ${n.getText()}(a, b)\` as a sort comparator` : `\`xs.map((x) => ${n.getText()}(x))\``;
    fail(n, 'TSN033', `${n.getText()} is a function: functions are not values natively; call it in place (${usage})`);
  }
}

export const INTL_RUNTIME = `
// Intl and the locale-dependent methods: each operation is requested from the JS runtime through the bridge
// host (XtrHost.intl in cpp/xtr_abi.h), which calls the same JS method; the result is Hermes's on that device.
// A JS error it throws (invalid options, an invalid date in format…) comes back with its class and message.
pub mod tsn_intl {
    use std::ffi::c_void;
    use crate::tsn_console::{self as c, Arg, Arr, RecordType, Value, S};
    use crate::{TsnErr, TsnErrKind, TsnStr};

    /// The value of one option in a literal options object.
    #[derive(Clone, Debug)]
    pub enum Opt { N(f64), B(bool), S(TsnStr) }

    /// A call's locales and options arguments: a string or undefined, and a new object with those fields.
    #[derive(Clone)]
    pub struct Cfg { pub loc: Option<TsnStr>, pub rec: Option<&'static S<RecordType>>, pub opts: Vec<Opt> }

    pub const VOID: Arg = Arg { ty: 0, value: Value { i32: 0 }, record: std::ptr::null() };
    /// A date (XTR_DATE_VALUE): the host passes new Date(t).
    pub fn date_arg(t: f64) -> Arg { Arg { ty: 90, value: Value { f64: t }, record: std::ptr::null() } }

    impl Cfg {
        fn values(&self) -> Vec<Value> {
            self.opts.iter().map(|o| match o {
                Opt::N(x) => Value { f64: *x },
                Opt::B(b) => Value { b: *b },
                Opt::S(s) => Value { array: Arr { ptr: s.as_ptr() as *const c_void, len: s.len() } },
            }).collect()
        }
        fn args(&self, values: &[Value]) -> [Arg; 2] {
            let l = match &self.loc { Some(s) => c::s16(&s[..]), None => VOID };
            let o = match self.rec { Some(r) => c::rec(r, values), None => VOID };
            [l, o]
        }
    }

    unsafe extern "C" fn sink(ctx: *mut c_void, ascii: bool, data: *const c_void, n: usize) {
        let v = &mut *(ctx as *mut Vec<u16>);
        if n == 0 { return; }
        if ascii { v.extend(std::slice::from_raw_parts(data as *const u8, n).iter().map(|&b| b as u16)); }
        else { v.extend_from_slice(std::slice::from_raw_parts(data as *const u16, n)); }
    }

    fn cls(code: i32) -> TsnErrKind {
        match code {
            3 => TsnErrKind::EvalError, 4 => TsnErrKind::RangeError, 5 => TsnErrKind::ReferenceError,
            6 => TsnErrKind::SyntaxError, 7 => TsnErrKind::TypeError, 8 => TsnErrKind::URIError, _ => TsnErrKind::Error,
        }
    }

    /// Operation op (XTR_INTL_*) in the runtime: the result's text and number, or the error it threw.
    fn run(op: u8, args: &[Arg]) -> Result<(Vec<u16>, f64), TsnErr> {
        let h = c::host();
        if h.is_null() { panic!("Intl and the locale methods need the JavaScript runtime (no host on this thread)"); }
        let f = match unsafe { (*h).intl } { Some(f) => f, None => panic!("Intl and the locale methods need the JavaScript runtime (this host has no Intl)") };
        let mut out: Vec<u16> = Vec::new();
        let mut num = 0.0_f64;
        let code = unsafe { f((*h).ctx, op, args.as_ptr(), args.len() as u32, &mut num, &mut out as *mut Vec<u16> as *mut c_void, sink) };
        match code {
            0 => Ok((out, num)),
            2..=8 => Err(TsnErr::with(cls(code), TsnStr::from_vec(out))),
            _ => panic!("Intl threw a value that is not an error, or the JavaScript runtime is gone"),
        }
    }
    fn text(op: u8, args: &[Arg]) -> Result<TsnStr, TsnErr> { run(op, args).map(|(t, _)| TsnStr::from_vec(t)) }
    fn number(op: u8, args: &[Arg]) -> Result<f64, TsnErr> { run(op, args).map(|(_, n)| n) }

    /// Number.prototype.toLocaleString(locales, options).
    pub fn num(x: f64, cfg: Cfg) -> Result<TsnStr, TsnErr> {
        let v = cfg.values();
        let [l, o] = cfg.args(&v);
        text(0, &[c::f64(x), l, o])
    }
    /// Date.prototype.toLocaleString (op 1), toLocaleDateString (2), toLocaleTimeString (3).
    pub fn date(op: u8, t: f64, cfg: Cfg) -> Result<TsnStr, TsnErr> {
        let v = cfg.values();
        let [l, o] = cfg.args(&v);
        text(op, &[date_arg(t), l, o])
    }
    /// String.prototype.localeCompare(that, locales, options).
    pub fn locale_compare(s: &[u16], that: &[u16], cfg: Cfg) -> Result<f64, TsnErr> {
        let v = cfg.values();
        let [l, o] = cfg.args(&v);
        number(4, &[c::s16(s), c::s16(that), l, o])
    }
    /// String.prototype.toLocaleUpperCase / toLocaleLowerCase(locales).
    pub fn case(s: &[u16], upper: bool, cfg: Cfg) -> Result<TsnStr, TsnErr> {
        let [l, _] = cfg.args(&[]);
        text(if upper { 5 } else { 6 }, &[c::s16(s), l])
    }

    /// An Intl object (NumberFormat 0, DateTimeFormat 1, Collator 2): a reference, as in JS.
    #[derive(Clone)]
    pub struct TsnIntl(std::sync::Arc<(i32, Cfg)>);
    impl PartialEq for TsnIntl {
        fn eq(&self, o: &TsnIntl) -> bool { std::sync::Arc::ptr_eq(&self.0, &o.0) }
    }
    impl std::fmt::Debug for TsnIntl {
        fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result { write!(f, "TsnIntl({})", self.0 .0) }
    }
    impl TsnIntl {
        /// new Intl.<cls>(locales, options): the runtime creates it (and throws if the options are invalid).
        pub fn new(kind: i32, cfg: Cfg) -> Result<TsnIntl, TsnErr> {
            {
                let v = cfg.values();
                let [l, o] = cfg.args(&v);
                run(7, &[c::i32(kind), l, o])?;
            }
            Ok(TsnIntl(std::sync::Arc::new((kind, cfg))))
        }
        fn with_args<R>(&self, f: impl FnOnce([Arg; 3]) -> R) -> R {
            let v = self.0 .1.values();
            let [l, o] = self.0 .1.args(&v);
            f([c::i32(self.0 .0), l, o])
        }
        /// format(x) of a NumberFormat or a DateTimeFormat.
        pub fn format(&self, x: Arg) -> Result<TsnStr, TsnErr> {
            self.with_args(|[k, l, o]| text(8, &[k, l, o, x]))
        }
        /// compare(a, b) of a Collator.
        pub fn compare(&self, a: &[u16], b: &[u16]) -> Result<f64, TsnErr> {
            self.with_args(|[k, l, o]| number(9, &[k, l, o, c::s16(a), c::s16(b)]))
        }
    }
}
pub use tsn_intl::TsnIntl;
`;
