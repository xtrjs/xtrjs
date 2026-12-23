import ts from 'typescript';
import { basename, isAbsolute, relative, sep } from 'node:path';
import type { Diagnostic } from './diagnostics.ts';
import { rsStrLit, rsUnits, STR_RUNTIME } from './strings.ts';
import {
  ABI_ARRAY, ARRAY_ELEM, ARRAY_NAME, assignable, CLASSES, shares, shared, CompileError, isCls, ELEM_BYTES, ELEM_RUST, type Elem, elemVal, ERROR_KIND, fail, isArr, isCopy, isFlatRec, isList, isMap, isObj, isOpt, isRec, isScalar,
  isSet, type Field, type ListTy, mapOf, type MapTy, optional as tyOptional, type OptTy, byRef, recRs, type RecTy, setOf, type SetTy, rustParamTy, rustTy, tyEq, tyName, tyOfAnnotation, type Ty,
  insideTyped, isIntl, isFn, withFunction, type FnTy, isTup, isUni, isLitTy, literalOf, type TupTy, ALIAS, STORE_NAMES, isRow, isRows, isTable,
} from './types.ts';
import { dateAsyncNoCross } from './dates-ffi.ts';
import { newInXtr, useCheckerOrigin } from './origin.ts';
import { enumAsValue, enumLocal, endWithoutDefault, inverse, useCheckerEnums, validateEnums, memberValue } from './enums.ts';
import { isNu, OPT_RUNTIME, optSome, optConv, optIs, optNone, optPattern, optValue } from './optional.ts';
import { borrowedString, collectionField, verifyTemporal, verifyAlive, stringLines, notAsValue, type StringBorrow, prepareFields, borrowExpr, fieldRoot, walkField } from './fields.ts';
import {
  errorArgs, assignMember, errorField, errorClass, ownError, type Classes, CLASSES_RUNTIME, bodies, type Class, type CtorState, type Body, dispatchers, exMember, exThis, identity, incrementMember,
  instanceOfClass, invokeMember, classMembers, newInstance, newOf, prepareClasses, resetDispatches, structOf,
} from './classes.ts';
import { compareDates, DATE_RUNTIME, dateCall, newDate, dateText } from './dates.ts';
import { INTL_RUNTIME, intlCall, notAsValueIntl, newIntl } from './intl.ts';
import { monomorphize } from './generics.ts';
import { implsRecord, MEMORY_RUNTIME } from './memory.ts';
import { classExports, exportedGenerics, instanceNoCross, isExported as isExportedClass, type Member, validateExported } from './state.ts';
import { tableKindOf, validateStores, validateTables, validateTransient } from './store.ts';
import { forOfTable, plainExport, rowAsRecord, rowAssertion, rowField, tableCall, tableSize } from './table-emit.ts';
import { derived, isExported, xtrSources, importsOf, rustNames, sortItems, origin, storeNames } from './modules.ts';
import { noNamespaces } from './namespaces.ts';
import { stackValuesGrew, addCall, stackCall, partition, stackGuard, STACK_RUNTIME, resetStack, recursive, rsStack, limitValue, stackValue } from './recursion.ts';
import { reassignedByLocal } from './closures.ts';
import { captureArgs, inCell, emptyFunc, usedInOtherFunction, startPass, readCell, lift, callValue, localOf, newCell, putCell, resetLocals, synthetic, functionValue } from './closures.ts';
import {
  aUnion, AliasUnion, unionField, compareTag, withEnum, withLiterals, tupleElement, pendingEnums, isAliasUnion, narrowUnion, annotationBoundary, noWriteBack, literalTuple, noTupleWrite, objectUnion,
  resetUnions, rsLit, UNION_RUNTIME,
} from './unions.ts';
import { jsonConflicts, type JsonJs, jsonJs, pendingJson, jsonCall, resetJson } from './json.ts';
import { pendingTable, resetTable } from './table-runtime.ts';
import { emitPersist } from './persist-emit.ts';
import { pendingPersist, resetPersist } from './persist-runtime.ts';
import { Indices, climb as climbUse, readUsage } from './indices.ts';

const K = ts.SyntaxKind;

const URI_FNS = ['encodeURI', 'encodeURIComponent', 'decodeURI', 'decodeURIComponent'];

const RUST_KW = new Set(
  ('as break const continue crate else enum extern false fn for if impl in let loop match mod move mut pub ref ' +
    'return self Self static struct super trait true type unsafe use where while async await dyn abstract become ' +
    'box do final macro override priv typeof unsized virtual yield try gen').split(' '),
);
const NO_RAW = new Set(['self', 'Self', 'super', 'crate']);

export function ident(name: string): string {
  if (name === '_') return 'tsn_underscore';
  if (NO_RAW.has(name)) return `tsn_${name}`;
  return RUST_KW.has(name) ? `r#${name}` : name;
}

const HELPERS = `#![allow(unused_mut, unused_parens, dead_code, unused_variables, unused_assignments, unused_braces, non_snake_case, non_camel_case_types, redundant_semicolons, unused_labels, unreachable_code)]

/// \`NaN\` in code: Hermes's constant, with the sign bit set (0xfff8…, the one for its global NaN and for 0/0), not
/// f64::NAN (0x7ff8…). It only shows up in the bytes of a typed array and in Android's Intl ("-NaN").
#[inline(always)]
fn tsn_nan() -> f64 { f64::from_bits(0xfff8_0000_0000_0000) }

/// A JS function value (closures.ts): an Rc of a closure; copying it shares the same function, as in JS.
pub struct TsnFn<F: ?Sized + 'static>(pub ::std::rc::Rc<F>, pub TsnLoose);
impl<F: ?Sized> Clone for TsnFn<F> { fn clone(&self) -> Self { TsnFn(self.0.clone(), TsnLoose) } }
/// The last reference to a function is released without recursion (like instances, \`tsn_release\` in classes.ts): a
/// chain of functions that each hold the previous one (\`f = () => g() + 1\` in a loop) would be freed with one Drop inside another
/// and overflow the native stack. A copy of the Rc goes onto the stack of things to release; then the field is released (the
/// count drops to 1, freeing nothing) and finally \`TsnLoose\`, the second field, drains the stack with a loop (if it is already
/// being drained further down, that loop does it).
impl<F: ?Sized + 'static> Drop for TsnFn<F> {
    fn drop(&mut self) {
        if ::std::rc::Rc::strong_count(&self.0) != 1 { return; }
        let another: ::std::rc::Rc<dyn ::std::any::Any> = ::std::rc::Rc::new(self.0.clone());
        // When the thread shuts down (without this thread's stack) it is released directly.
        let _ = TSN_RELEASE.try_with(move |s| s.borrow_mut().1.push(another));
    }
}
pub struct TsnLoose;
impl Drop for TsnLoose { fn drop(&mut self) { tsn_release_stack(); } }
impl<F: ?Sized> ::std::fmt::Debug for TsnFn<F> { fn fmt(&self, f: &mut ::std::fmt::Formatter<'_>) -> ::std::fmt::Result { f.write_str("[Function]") } }

fn tsn_min(a: f64, b: f64) -> f64 {
    if a.is_nan() || b.is_nan() { f64::NAN }
    else if a == b { if a.is_sign_negative() { a } else { b } }
    else if a < b { a } else { b }
}

fn tsn_max(a: f64, b: f64) -> f64 {
    if a.is_nan() || b.is_nan() { f64::NAN }
    else if a == b { if a.is_sign_positive() { a } else { b } }
    else if a > b { a } else { b }
}

// JS (a / b) | 0 and (a % b) | 0: dividing by zero gives Infinity/NaN, which | 0 turns into 0.
fn tsn_idiv(a: i32, b: i32) -> i32 { if b == 0 { 0 } else { a.wrapping_div(b) } }
fn tsn_irem(a: i32, b: i32) -> i32 { if b == 0 { 0 } else { a.wrapping_rem(b) } }

// JS Math.round with the same algorithm as Hermes (roundHalfwaysTowardsInfinity): halves go towards +∞,
// [-0.5, -0] gives -0, and above 2^52 everything is an integer (adding 0.5 would round).
fn tsn_round(x: f64) -> f64 {
    let a = x.abs();
    if a >= 4503599627370496.0 { x }
    else if a < 0.5 { 0.0_f64.copysign(x) }
    else { (x + 0.5).floor().copysign(x) }
}

// Math.sign: NaN → NaN, ±0 → ±0, otherwise ±1 (f64::signum gives 1 for +0).
fn tsn_sign(x: f64) -> f64 {
    if x.is_nan() { f64::NAN } else if x == 0.0 { x } else if x < 0.0 { -1.0 } else { 1.0 }
}

// Math.hypot with the Hermes and V8 algorithm (the same in both): ±Infinity beats NaN, all zeros gives +0,
// otherwise a Kahan sum of (x / max)^2 and sqrt(sum) * max. f64::hypot (the system libm) gives different bits.
fn tsn_hypot(v: &[f64]) -> f64 {
    let mut max = 0.0_f64;
    let mut nan = false;
    let mut inf = false;
    for &x in v {
        inf = inf || x.is_infinite();
        nan = nan || x.is_nan();
        if x.abs() > max { max = x.abs(); }
    }
    if inf { return f64::INFINITY; }
    if nan { return f64::NAN; }
    if max == 0.0 { return 0.0; }
    let mut sum = 0.0_f64;
    let mut c = 0.0_f64;
    for &x in v {
        let addend = (x / max) * (x / max);
        let y = addend - c;
        let t = sum + y;
        c = (t - sum) - y;
        sum = t;
    }
    sum.sqrt() * max
}

// JS errors (\`throw new RangeError("…")\`, and those JS itself throws: negative length, reduce of an empty
// array…): a value, not a panic. A function that can throw returns Result<T, TsnErr>; the error propagates with \`?\` or
// jumps (labelled break) to the enclosing catch/finally. The error-free path costs no more than one comparison.
// The discriminants are the XtrError.code codes of the ABI (cpp/xtr_abi.h).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TsnErrKind { Error = 2, EvalError = 3, RangeError = 4, ReferenceError = 5, SyntaxError = 6, TypeError = 7, URIError = 8, Other = 9 }

// Boxed: Result<f64, TsnErr> fits in two registers. The message is an XTR string (UTF-16, as in JS);
// None is \`new Error()\` with no argument. The third field is 0, or n if it is the n-th exception the runtime threw
// through the host (tsn_console): XTR code only sees its class (Other if it is not an error), and if it leaves the
// function the bridge rethrows the original exception. The fourth, that of a user-defined error class (classes.ts):
// its name, its ancestors, its constructor arguments and its fields. The fifth, the XTR frames of the error
// (TsnSite): where it was created and each call it propagated through, from innermost to outermost.
#[derive(Clone, Debug)]
pub struct TsnErr(Box<(TsnErrKind, Option<TsnStr>, u32, Option<Box<TsnErrClass>>, Vec<&'static TsnSite>)>);

// A site in the .xtr.ts (docs/crash-reporting.md): the XTR function, the file (relative to the app root) and the
// line and column (1-based). They all live in the static table TSN_SITES, at the end of the crate; the code only stores
// the address of one when an error passes through it, on the cold path.
#[derive(Debug)]
pub struct TsnSite { pub f: &'static str, pub a: &'static str, pub l: u32, pub c: u32 }

// At most this many frames per error (deep recursion): the innermost ones, like Hermes's stack limit.
const TSN_FRAMES_MAX: usize = 64;

// \`r?\` adding to an error the site it propagates through (a call that can throw). The error-free path is the same
// \`match\` as \`?\`.
#[inline(always)]
fn tsn_with_site<T>(r: Result<T, TsnErr>, s: &'static TsnSite) -> Result<T, TsnErr> {
    match r { Ok(v) => Ok(v), Err(e) => Err(e.push_frame(s)) }
}

impl TsnErr {
    #[cold]
    #[inline(never)]
    pub fn new(kind: TsnErrKind, message: &'static str) -> TsnErr { TsnErr(Box::new((kind, Some(TsnStr::from_str(message)), 0, None, Vec::new()))) }
    #[cold]
    #[inline(never)]
    pub fn bare(kind: TsnErrKind) -> TsnErr { TsnErr(Box::new((kind, None, 0, None, Vec::new()))) }
    #[cold]
    #[inline(never)]
    pub fn owned(kind: TsnErrKind, message: String) -> TsnErr { TsnErr(Box::new((kind, Some(TsnStr::from_str(&message)), 0, None, Vec::new()))) }
    /// \`new RangeError(s)\` with a computed message.
    #[cold]
    #[inline(never)]
    pub fn with(kind: TsnErrKind, message: TsnStr) -> TsnErr { TsnErr(Box::new((kind, Some(message), 0, None, Vec::new()))) }
    /// The exception the host threw: XTR_HOST_THROW(n, class) from cpp/xtr_abi.h.
    #[cold]
    #[inline(never)]
    pub fn host(code: i32) -> TsnErr {
        let kind = match code & 0xff {
            2 => TsnErrKind::Error, 3 => TsnErrKind::EvalError, 4 => TsnErrKind::RangeError, 5 => TsnErrKind::ReferenceError,
            6 => TsnErrKind::SyntaxError, 7 => TsnErrKind::TypeError, 8 => TsnErrKind::URIError, _ => TsnErrKind::Other,
        };
        TsnErr(Box::new((kind, None, (code as u32) >> 8, None, Vec::new())))
    }
    pub fn kind(&self) -> TsnErrKind { self.0 .0 }
    /// Adds an XTR frame: the site where the error is created or a call it propagates through (docs/crash-reporting.md).
    #[cold]
    #[inline(never)]
    pub fn push_frame(mut self, s: &'static TsnSite) -> TsnErr {
        if self.0 .4.len() < TSN_FRAMES_MAX { self.0 .4.push(s); }
        self
    }
    /// The XTR frames as lines of a JavaScript stack (\`    at f (file:line:column)\`, the Hermes and
    /// V8 format), from innermost to outermost; None without frames.
    pub fn stack(&self) -> Option<String> {
        if self.0 .4.is_empty() { return None; }
        Some(self.0 .4.iter().map(|s| format!("    at {} ({}:{}:{})", s.f, s.a, s.l, s.c)).collect::<Vec<_>>().join("\\n"))
    }
    /// XtrError.code: the class, or XTR_HOST_THROW(n, class) if it comes from the host.
    pub fn code(&self) -> i32 { if self.0 .3.is_some() { return TSN_CUSTOM_ERROR; } (((self.0 .2) << 8) | (self.0 .0 as u32)) as i32 }
    pub fn name(&self) -> &'static str {
        match self.0 .0 {
            TsnErrKind::Error => "Error", TsnErrKind::EvalError => "EvalError", TsnErrKind::RangeError => "RangeError",
            TsnErrKind::ReferenceError => "ReferenceError", TsnErrKind::SyntaxError => "SyntaxError",
            TsnErrKind::TypeError => "TypeError", TsnErrKind::URIError => "URIError", TsnErrKind::Other => "",
        }
    }
    /// The message; None if the error was created with no argument (in JS, with no own \`message\` property: it inherits "").
    pub fn message(&self) -> Option<&TsnStr> { self.0 .1.as_ref() }
    /// The message in UTF-8 for C and for panics (lone surrogates come out as U+FFFD).
    pub fn message_utf8(&self) -> Option<String> { self.0 .1.as_ref().map(|m| m.to_lossy()) }
    /// The number of the host exception (0 if the error comes from XTR code).
    pub fn host_n(&self) -> u32 { self.0 .2 }
    /// \`e instanceof C\`: every error is an Error; the other classes, only their own (there are no subclasses of subclasses). What
    /// the console threw without being an error (Other) is an instance of none.
    pub fn is(&self, k: TsnErrKind) -> bool { self.0 .0 != TsnErrKind::Other && (k == TsnErrKind::Error || self.0 .0 == k) }
}

// An error from the string length limit (TSN_STR_MAX) where the function does not throw errors (and is not inside a
// try): it propagates as an unwind carrying the error, without changing the function's signature (like the stack error of a recursive function without
// Result, recursion.ts), and is turned into the JS error where needed: in a call inside a try (the catch and
// the finally see it, as in JavaScript), in the closure of a comparator, in the wrapper of a recursive function and in the
// bridge (which first writes back the parameters that change). It also carries the error of a closure of a
// function value that cannot return Result (tsn_stack_panic).
pub struct TsnLimit(pub TsnErr);
// It only crosses the unwind of the same thread (or that of a worker waiting on run_all, which repeats it in its own).
unsafe impl Send for TsnLimit {}
#[cold]
#[inline(never)]
pub fn tsn_limit_raise(e: TsnErr) -> ! { ::std::panic::resume_unwind(Box::new(TsnLimit(e))) }
#[inline]
pub fn tsn_limit<T>(r: Result<T, TsnErr>) -> T { match r { Ok(v) => v, Err(e) => tsn_limit_raise(e) } }
/// Runs f and returns as Err an error that propagated by unwinding (TsnLimit, or the stack error of a recursive function without
/// Result); a real panic goes on its way. Used by a call inside a try to a function that can release it.
#[inline(always)]
pub fn tsn_catch<T>(f: impl FnOnce() -> T) -> Result<T, TsnErr> {
    match ::std::panic::catch_unwind(::std::panic::AssertUnwindSafe(f)) {
        Ok(v) => Ok(v),
        Err(p) => tsn_caught(p),
    }
}
#[cold]
#[inline(never)]
pub fn tsn_caught<T>(p: Box<dyn ::std::any::Any + Send>) -> Result<T, TsnErr> {
    match p.downcast::<TsnLimit>() {
        Ok(l) => Err(l.0),
        Err(p) => if p.is::<TsnStackPanic>() { Err(tsn_err_stack()) } else { ::std::panic::resume_unwind(p) },
    }
}

// new Float64Array(n) / new Int32Array(n): in JS a negative length throws RangeError (with Hermes's message).
fn tsn_len(n: i32) -> Result<usize, TsnErr> {
    if n < 0 { return Err(TsnErr::new(TsnErrKind::RangeError, "A negative value cannot be an index")); }
    Ok(n as usize)
}

// JS ToInt32 (modulo 2^32; NaN and infinities give 0). Rust's \`as i32\` saturates: no good here.
fn tsn_to_int32(x: f64) -> i32 {
    if !x.is_finite() { return 0; }
    x.trunc().rem_euclid(4294967296.0) as u32 as i32
}

// Writing into a Uint8ClampedArray (JS ToUint8Clamp): NaN and negatives give 0, 255 and above give 255, otherwise
// round to nearest with ties to even (unlike Math.round). From an i32: clamp.
fn tsn_u8_clamp(x: f64) -> u8 {
    if !(x > 0.0) { 0 } else if x >= 255.0 { 255 } else { x.round_ties_even() as u8 }
}
fn tsn_u8_clamp_i32(x: i32) -> u8 { x.clamp(0, 255) as u8 }

// JS relative index (start/end of fill, slice, subarray, copyWithin…): negative counts from the end; clamped
// to [0, len]. An end before the start gives an empty range.
fn tsn_rel(i: i32, len: usize) -> usize {
    if i < 0 { (len as i64 + i as i64).max(0) as usize } else { (i as usize).min(len) }
}
fn tsn_range(len: usize, s: i32, e: i32) -> ::std::ops::Range<usize> {
    let a = tsn_rel(s, len);
    let b = tsn_rel(e, len);
    a..b.max(a)
}
// a[i] with i an f64: only a non-negative integer (-0 included) is an index; otherwise JS reads another property (undefined).
fn tsn_fidx(i: f64) -> usize {
    if !(i >= 0.0 && i.trunc() == i && i < 9007199254740992.0) { panic!("index {} is not an array index (undefined in JavaScript)", i); }
    i as usize
}
// at(i): negative counts from the end; out of range JS gives undefined (here, a panic).
fn tsn_at(i: i32, len: usize) -> usize {
    let k = if i < 0 { len as i64 + i as i64 } else { i as i64 };
    if k < 0 || k >= len as i64 { panic!("at({}): index out of range for length {} (undefined in JavaScript)", i, len); }
    k as usize
}
// ---- Array<T> (Vec<T>) ----
// a[i] = x: inside, it writes; at i == length it appends (as in JS); beyond that JS would create holes: panic.
fn tsn_put<T>(v: &mut Vec<T>, i: usize, x: T) {
    if i < v.len() { v[i] = x; }
    else if i == v.len() { v.push(x); }
    else { panic!("a[{}] = …: writing past the end of an array of length {} would create holes (empty slots) in JavaScript", i, v.len()); }
}
// a[i] = x with an unproven index (None: not an element's index): inside, it writes; at length it appends; otherwise JS would leave
// holes or add a property to the object, which a native array does not have: a catchable error, not a panic.
fn tsn_put_ix<T>(v: &mut Vec<T>, i: Option<usize>, x: T) -> Result<(), TsnErr> {
    match i {
        Some(k) if k < v.len() => { v[k] = x; Ok(()) }
        Some(k) if k == v.len() => { v.push(x); Ok(()) }
        _ => Err(tsn_err_hole(v.len())),
    }
}
// x! with no value outside the places where Hermes throws (assertion in emit.ts): an XTR TypeError, on a cold path.
#[cold]
#[inline(never)]
fn tsn_err_assert(m: &'static str) -> TsnErr { TsnErr::new(TsnErrKind::TypeError, m) }
#[cold]
#[inline(never)]
fn tsn_err_hole(len: usize) -> TsnErr {
    TsnErr::owned(TsnErrKind::RangeError, format!("XTR: this element of an array of length {} does not exist (JavaScript would leave holes or add a property; native arrays only have elements 0 to length - 1, and writing at length appends)", len))
}
// a[i] (= op= ++) on a typed array with an unproven index, as in Hermes: Some(k) if it is an element; None if it is an
// array index (integer, < 2^32 - 1) ≥ length, which JS ignores; Err if JS would add a property to the object (a
// negative, non-integer, NaN, ±Infinity or ≥ 2^32 - 1 index), which a native typed array does not have.
fn tsn_ta_ix(i: f64, len: usize) -> Result<Option<usize>, TsnErr> {
    if i >= 0.0 && i.trunc() == i && i < 4294967295.0 { Ok(if (i as usize) < len { Some(i as usize) } else { None }) } else { Err(tsn_err_ta(i)) }
}
fn tsn_ta_ixi(i: i64, len: usize) -> Result<Option<usize>, TsnErr> {
    if i >= 0 && i < 4294967295 { Ok(if (i as u64) < len as u64 { Some(i as usize) } else { None }) } else { Err(tsn_err_ta(i as f64)) }
}
#[cold]
#[inline(never)]
fn tsn_err_ta(i: f64) -> TsnErr {
    let t = if i.is_nan() { "NaN".to_string() } else if i.is_infinite() { (if i > 0.0 { "Infinity" } else { "-Infinity" }).to_string() } else { format!("{}", i) };
    TsnErr::owned(TsnErrKind::RangeError, format!("XTR: {} is not an element index of a typed array (JavaScript would add a property to the object; native typed arrays only have elements)", t))
}
// a.length = n: shortens; negative is a RangeError (as in JS); lengthening would create holes: an error (not a panic).
fn tsn_set_len<T>(v: &mut Vec<T>, n: i32) -> Result<(), TsnErr> {
    if n < 0 { return Err(TsnErr::new(TsnErrKind::RangeError, "Invalid array length")); }
    if n as usize > v.len() { return Err(TsnErr::owned(TsnErrKind::RangeError, format!("XTR: a.length = {} on an array of length {} would leave holes in JavaScript; native arrays have no holes", n, v.len()))); }
    v.truncate(n as usize);
    Ok(())
}
// A call with spread (\`f(...a)\`, \`Math.max(...a)\`, \`b.push(...a)\`) with \`n\` arguments in total. Hermes puts them on its
// register stack (128 × 1024) and throws RangeError if they don't fit: the limit drops with whatever is already on the stack. Here, the
// same error wherever Hermes always fails (measured with nothing else on the stack, Hermes 0.5 and 0.9): above \`copy\` the
// arguments don't fit; above \`frame\` (a JS function) the function's frame doesn't fit as well.
#[inline(always)]
fn tsn_args(n: usize, frame: usize, copy: usize) -> Result<(), TsnErr> {
    if n > frame { return Err(tsn_err_args(n > copy)); }
    Ok(())
}
#[cold]
#[inline(never)]
fn tsn_err_args(copy: bool) -> TsnErr {
    TsnErr::new(TsnErrKind::RangeError, if copy { "Maximum call stack size exceeded (native stack depth)" } else { "Maximum call stack size exceeded" })
}
// new Array(n).fill(x): negative n is a RangeError, as in JS (Hermes writes it in lowercase here, not in a.length = n).
fn tsn_new_len(n: i32) -> Result<usize, TsnErr> {
    if n < 0 { return Err(TsnErr::new(TsnErrKind::RangeError, "invalid array length")); }
    Ok(n as usize)
}
// splice(start, deleteCount?, ...items) with JS indices: start is relative, deleteCount clamped to [0, len - start].
fn tsn_splice<T>(v: &mut Vec<T>, start: i32, dc: Option<i32>, items: Vec<T>) -> Vec<T> {
    let s = tsn_rel(start, v.len());
    let d = match dc { None => v.len() - s, Some(d) => (d.max(0) as usize).min(v.len() - s) };
    v.splice(s..s + d, items).collect()
}
// at(i) that may not exist (\`a.at(i) ?? x\`).
fn tsn_at_opt(i: i32, len: usize) -> Option<usize> {
    let k = if i < 0 { len as i64 + i as i64 } else { i as i64 };
    if k < 0 || k >= len as i64 { None } else { Some(k as usize) }
}
// sort(cmp) of an Array: stable merge sort of the indices (the elements are neither copied nor cloned) and
// then they are placed in that order. A comparator that can throw: the error comes out without touching the array.
fn tsn_sort_list<T>(v: &mut Vec<T>, mut cmp: impl FnMut(&T, &T) -> f64) {
    let _ = tsn_sort_list_try(v, |a, b| Ok(cmp(a, b)));
}
fn tsn_sort_list_try<T>(v: &mut Vec<T>, mut cmp: impl FnMut(&T, &T) -> Result<f64, TsnErr>) -> Result<(), TsnErr> {
    let n = v.len();
    if n < 2 { return Ok(()); }
    let mut p: Vec<usize> = (0..n).collect();
    let mut buf: Vec<usize> = p.clone();
    let mut w = 1;
    while w < n {
        let mut lo = 0;
        while lo < n {
            let mid = (lo + w).min(n);
            let hi = (lo + 2 * w).min(n);
            let (mut i, mut j, mut k) = (lo, mid, lo);
            while i < mid && j < hi {
                if cmp(&v[p[i]], &v[p[j]])? > 0.0 { buf[k] = p[j]; j += 1; } else { buf[k] = p[i]; i += 1; }
                k += 1;
            }
            while i < mid { buf[k] = p[i]; i += 1; k += 1; }
            while j < hi { buf[k] = p[j]; j += 1; k += 1; }
            lo = hi;
        }
        ::std::mem::swap(&mut p, &mut buf);
        w *= 2;
    }
    let mut old: Vec<Option<T>> = ::std::mem::take(v).into_iter().map(Some).collect();
    v.extend(p.into_iter().map(|i| old[i].take().unwrap()));
    Ok(())
}

// ---- Map and Set: insertion order and SameValueZero keys, without external crates. ----
// Entries live in a Vec in insertion order; deleting leaves a hole (None) so that an ongoing iteration
// stays in place, and the index (normalized key → position) is rebuilt on compaction, only when there is no
// active iteration. An iteration reads the length at each step: it sees added entries and skips deleted ones, as in JS.
// Keys: numbers and booleans by their bits (Copy); strings by their UTF-16 units (TsnStr: cloning just adds a
// reference).
pub trait TsnKey: Clone {
    /// What the index stores: equal if and only if the keys are equal under SameValueZero.
    type Idx: ::std::hash::Hash + Eq + Clone;
    /// How the index hashes it: with a secret seed, whatever the type.
    type Build: ::std::hash::BuildHasher + Default + Clone;
    /// The key Map.prototype.set stores: -0 becomes +0 (and NaN, a canonical NaN).
    fn tsn_norm(self) -> Self;
    /// Consumes the key (a lookup does not clone the string).
    fn tsn_idx(self) -> Self::Idx;
}
impl TsnKey for i32 {
    type Idx = u64;
    type Build = TsnSeeded;
    fn tsn_norm(self) -> i32 { self }
    fn tsn_idx(self) -> u64 { self as u32 as u64 }
}
impl TsnKey for f64 {
    type Idx = u64;
    type Build = TsnSeeded;
    fn tsn_norm(self) -> f64 { if self.is_nan() { f64::NAN } else if self == 0.0 { 0.0 } else { self } }
    fn tsn_idx(self) -> u64 { self.tsn_norm().to_bits() }
}
impl TsnKey for bool {
    type Idx = u64;
    type Build = TsnSeeded;
    fn tsn_norm(self) -> bool { self }
    fn tsn_idx(self) -> u64 { self as u64 }
}
// Two strings are the same key if they have the same UTF-16 units (JS === and SameValueZero).
impl TsnKey for TsnStr {
    type Idx = TsnStr;
    type Build = ::std::collections::hash_map::RandomState;
    fn tsn_norm(self) -> TsnStr { self }
    fn tsn_idx(self) -> TsnStr { self }
}

/// The hasher of number and boolean keys: splitmix64 over the key's bits XOR a secret seed drawn once per process, so
/// that keys cannot be prepared to land in the same bucket. String keys use std's RandomState (SipHash, TsnKey::Build):
/// a seed is not enough for a multiply-rotate mix, which has collisions that hold for every seed.
#[derive(Clone, Copy)]
pub struct TsnHasher(u64);
impl ::std::hash::Hasher for TsnHasher {
    #[inline]
    fn finish(&self) -> u64 {
        let mut z = self.0.wrapping_add(0x9E37_79B9_7F4A_7C15);
        z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
        z ^ (z >> 31)
    }
    fn write(&mut self, bytes: &[u8]) { for &b in bytes { self.0 = (self.0.rotate_left(8) ^ b as u64).wrapping_mul(0x517c_c1b7_2722_0a95); } }
    #[inline]
    fn write_u64(&mut self, x: u64) { self.0 ^= x; }
    #[inline]
    fn write_usize(&mut self, x: usize) { self.write_u64(x as u64) }
}
#[derive(Clone, Copy)]
pub struct TsnSeeded(u64);
impl ::std::default::Default for TsnSeeded {
    #[inline]
    fn default() -> TsnSeeded {
        static SEED: ::std::sync::OnceLock<u64> = ::std::sync::OnceLock::new();
        TsnSeeded(*SEED.get_or_init(|| ::std::hash::BuildHasher::hash_one(&::std::collections::hash_map::RandomState::new(), 0u64)))
    }
}
impl ::std::hash::BuildHasher for TsnSeeded {
    type Hasher = TsnHasher;
    #[inline]
    fn build_hasher(&self) -> TsnHasher { TsnHasher(self.0) }
}
type TsnIndex<K> = ::std::collections::HashMap<<K as TsnKey>::Idx, usize, <K as TsnKey>::Build>;

/// While it lives, the collection is not compacted (an ongoing iteration holds positions). The counter is atomic (Arc,
/// not Rc) so that a Map or a Set can move to another thread (Send) and be read from two at once (Sync), as in
/// Promise.all; it only counts iterations, so Relaxed ordering is enough.
pub struct TsnIterGuard(::std::sync::Arc<::std::sync::atomic::AtomicU32>);
impl Drop for TsnIterGuard {
    fn drop(&mut self) { self.0.fetch_sub(1, ::std::sync::atomic::Ordering::Relaxed); }
}

pub struct TsnMap<K: TsnKey, V> {
    slots: Vec<Option<(K, V)>>,
    index: TsnIndex<K>,
    iters: ::std::sync::Arc<::std::sync::atomic::AtomicU32>,
}
impl<K: TsnKey, V> TsnMap<K, V> {
    pub fn new() -> Self { TsnMap { slots: Vec::new(), index: TsnIndex::<K>::default(), iters: Default::default() } }
    pub fn with_capacity(n: usize) -> Self {
        TsnMap { slots: Vec::with_capacity(n), index: TsnIndex::<K>::with_capacity_and_hasher(n, Default::default()), iters: Default::default() }
    }
    pub fn size(&self) -> i32 { self.index.len() as i32 }
    pub fn has(&self, k: K) -> bool { self.index.contains_key(&k.tsn_idx()) }
    pub fn get(&self, k: K) -> Option<&V> {
        match self.index.get(&k.tsn_idx()) {
            Some(&i) => self.slots[i].as_ref().map(|e| &e.1),
            None => None,
        }
    }
    /// m.get(k)!.push(x): the value that is in the map (the same object in JS).
    pub fn get_mut(&mut self, k: K) -> Option<&mut V> {
        match self.index.get(&k.tsn_idx()) {
            Some(&i) => self.slots[i].as_mut().map(|e| &mut e.1),
            None => None,
        }
    }
    /// A key that is already present keeps its position; a new one goes at the end.
    pub fn set(&mut self, k: K, v: V) {
        let b = k.clone().tsn_idx();
        match self.index.get(&b) {
            Some(&i) => { if let Some(e) = self.slots[i].as_mut() { e.1 = v; } }
            None => { self.index.insert(b, self.slots.len()); self.slots.push(Some((k.tsn_norm(), v))); }
        }
    }
    /// Like set, but a new key is stored as is, without normalizing (-0 stays -0): what Hermes does in
    /// new Set(array) and when copying the elements of one Set into another (copies and set operations).
    pub fn set_raw(&mut self, k: K, v: V) {
        let b = k.clone().tsn_idx();
        match self.index.get(&b) {
            Some(&i) => { if let Some(e) = self.slots[i].as_mut() { e.1 = v; } }
            None => { self.index.insert(b, self.slots.len()); self.slots.push(Some((k, v))); }
        }
    }
    pub fn delete(&mut self, k: K) -> bool {
        match self.index.remove(&k.tsn_idx()) {
            Some(i) => { self.slots[i] = None; self.compact(); true }
            None => false,
        }
    }
    pub fn clear(&mut self) {
        self.index.clear();
        if self.activeIters() == 0 { self.slots.clear(); } else { for s in self.slots.iter_mut() { *s = None; } }
    }
    fn compact(&mut self) {
        if self.activeIters() != 0 || self.slots.len() < 16 || self.index.len() * 2 > self.slots.len() { return; }
        self.slots.retain(|s| s.is_some());
        for (i, s) in self.slots.iter().enumerate() {
            if let Some(e) = s { self.index.insert(e.0.clone().tsn_idx(), i); }
        }
    }
    fn activeIters(&self) -> u32 { self.iters.load(::std::sync::atomic::Ordering::Relaxed) }
    pub fn iterating(&self) -> TsnIterGuard { self.iters.fetch_add(1, ::std::sync::atomic::Ordering::Relaxed); TsnIterGuard(self.iters.clone()) }
    pub fn slots_len(&self) -> usize { self.slots.len() }
    pub fn entry_ref(&self, i: usize) -> Option<&(K, V)> { self.slots[i].as_ref() }
    pub fn alive(&self) -> impl Iterator<Item = &(K, V)> { self.slots.iter().flatten() }
}
// Values that are copied (numbers, booleans, Copy records) or shared (strings): the entry is read whole.
impl<K: TsnKey, V: Clone> TsnMap<K, V> {
    pub fn entry(&self, i: usize) -> Option<(K, V)> { self.slots[i].clone() }
}
impl<K: TsnKey, V: Clone> Clone for TsnMap<K, V> {
    fn clone(&self) -> Self {
        // Without holes, the index stays valid as is (same positions); with holes, it is rebuilt over the live entries.
        if self.slots.len() == self.index.len() {
            return TsnMap { slots: self.slots.clone(), index: self.index.clone(), iters: Default::default() };
        }
        let mut m = TsnMap::with_capacity(self.index.len());
        for e in self.alive() { m.set_raw(e.0.clone(), e.1.clone()); }
        m
    }
}
impl<K: TsnKey + ::std::fmt::Debug, V: ::std::fmt::Debug> ::std::fmt::Debug for TsnMap<K, V> {
    fn fmt(&self, f: &mut ::std::fmt::Formatter<'_>) -> ::std::fmt::Result { f.debug_map().entries(self.alive().map(|e| (&e.0, &e.1))).finish() }
}

pub struct TsnSet<K: TsnKey>(TsnMap<K, ()>);
impl<K: TsnKey> TsnSet<K> {
    pub fn new() -> Self { TsnSet(TsnMap::new()) }
    pub fn size(&self) -> i32 { self.0.size() }
    pub fn has(&self, k: K) -> bool { self.0.has(k) }
    pub fn add(&mut self, k: K) { self.0.set(k, ()) }
    pub fn delete(&mut self, k: K) -> bool { self.0.delete(k) }
    pub fn clear(&mut self) { self.0.clear() }
    pub fn iterating(&self) -> TsnIterGuard { self.0.iterating() }
    pub fn slots_len(&self) -> usize { self.0.slots_len() }
    pub fn entry(&self, i: usize) -> Option<K> { self.0.slots[i].as_ref().map(|e| e.0.clone()) }
    pub fn alive(&self) -> impl Iterator<Item = K> + '_ { self.0.alive().map(|e| e.0.clone()) }
    /// new Set(array) in Hermes: the element as is (-0 included); add normalizes it.
    pub fn add_raw(&mut self, k: K) { self.0.set_raw(k, ()) }
    fn with_capacity(n: usize) -> Self { TsnSet(TsnMap::with_capacity(n)) }
    // The ES2025 set operations, with the steps of the specification (those that depend on the sizes, in
    // intersection and in isDisjointFrom) and the elements copied as they are stored, like Hermes (which does not change
    // -0 to +0 when reading them from another Set). o is a real Set: its has/keys have no side effects.
    pub fn tsn_union(&self, o: &TsnSet<K>) -> TsnSet<K> {
        let mut r = self.clone();
        r.0.slots.reserve(o.0.index.len());
        r.0.index.reserve(o.0.index.len());
        for k in o.alive() { r.add_raw(k); }
        r
    }
    pub fn tsn_intersection(&self, o: &TsnSet<K>) -> TsnSet<K> {
        let mut r = TsnSet::with_capacity(self.0.index.len().min(o.0.index.len()));
        if self.size() <= o.size() {
            for k in self.alive() { if o.has(k.clone()) { r.add_raw(k); } }
        } else {
            for k in o.alive() { if self.has(k.clone()) { r.add_raw(k); } }
        }
        r
    }
    // Whichever one is iterated, what remains are those of self not in o, in their order.
    pub fn tsn_difference(&self, o: &TsnSet<K>) -> TsnSet<K> {
        let mut r = TsnSet::with_capacity(self.0.index.len());
        for k in self.alive() { if !o.has(k.clone()) { r.add_raw(k); } }
        r
    }
    // Those of self not in o (in their order) and then those of o not in self (in theirs).
    pub fn tsn_symmetric_difference(&self, o: &TsnSet<K>) -> TsnSet<K> {
        let mut r = TsnSet::with_capacity(self.0.index.len() + o.0.index.len());
        for k in self.alive() { if !o.has(k.clone()) { r.add_raw(k); } }
        for k in o.alive() { if !self.has(k.clone()) { r.add_raw(k); } }
        r
    }
    pub fn tsn_is_subset_of(&self, o: &TsnSet<K>) -> bool {
        self.size() <= o.size() && self.alive().all(|k| o.has(k))
    }
    pub fn tsn_is_superset_of(&self, o: &TsnSet<K>) -> bool {
        self.size() >= o.size() && o.alive().all(|k| self.has(k))
    }
    pub fn tsn_is_disjoint_from(&self, o: &TsnSet<K>) -> bool {
        if self.size() <= o.size() { !self.alive().any(|k| o.has(k)) } else { !o.alive().any(|k| self.has(k)) }
    }
}
impl<K: TsnKey> Clone for TsnSet<K> {
    fn clone(&self) -> Self { TsnSet(self.0.clone()) }
}
impl<K: TsnKey + ::std::fmt::Debug> ::std::fmt::Debug for TsnSet<K> {
    fn fmt(&self, f: &mut ::std::fmt::Formatter<'_>) -> ::std::fmt::Result { f.debug_set().entries(self.alive()).finish() }
}

// set(source, offset): JS throws RangeError if offset is negative or the source does not fit from offset (Hermes's
// messages, which name the source: a typed array or an array).
fn tsn_set_offset(off: i32, n: usize, len: usize, ta: bool) -> Result<usize, TsnErr> {
    if off < 0 { return Err(TsnErr::new(TsnErrKind::RangeError, "Offset must not be negative if supplied")); }
    if off as usize + n > len {
        return Err(TsnErr::new(TsnErrKind::RangeError, if ta {
            "The sum of the length of the given TypedArray and the offset cannot be greater than the length of this TypedArray"
        } else {
            "The sum of the length of the given object and the offset cannot be greater than the length of this TypedArray"
        }));
    }
    Ok(off as usize)
}
// copyWithin(target, start, end) with JS relative indices.
fn tsn_copy_within<T: Copy>(a: &mut [T], t: i32, s: i32, e: i32) {
    let len = a.len();
    let to = tsn_rel(t, len);
    let from = tsn_rel(s, len);
    let end = tsn_rel(e, len);
    if end > from {
        let count = (end - from).min(len - to);
        if count > 0 { a.copy_within(from..from + count, to); }
    }
}
// copyWithin of an Array: like the typed array one; elements that are not Copy (strings) are cloned.
fn tsn_copy_within_list<T: Clone>(a: &mut [T], t: i32, s: i32, e: i32) {
    let len = a.len();
    let to = tsn_rel(t, len);
    let from = tsn_rel(s, len);
    let end = tsn_rel(e, len);
    if end > from {
        let count = (end - from).min(len - to);
        if count > 0 {
            let leg: Vec<T> = a[from..from + count].to_vec();
            a[to..to + count].clone_from_slice(&leg);
        }
    }
}
// indexOf / includes (from from, negative from the end) and lastIndexOf (backwards from from).
fn tsn_index_of<T>(a: &[T], from: i32, eq: impl Fn(&T) -> bool) -> i32 {
    let len = a.len() as i64;
    let mut k = if from < 0 { (len + from as i64).max(0) } else { from as i64 };
    while k < len {
        if eq(&a[k as usize]) { return k as i32; }
        k += 1;
    }
    -1
}
fn tsn_last_index_of<T>(a: &[T], from: i32, eq: impl Fn(&T) -> bool) -> i32 {
    let len = a.len() as i64;
    let mut k = if from < 0 { len + from as i64 } else { (from as i64).min(len - 1) };
    while k >= 0 {
        if eq(&a[k as usize]) { return k as i32; }
        k -= 1;
    }
    -1
}
// sort() of a typed array: numeric order with -0 before +0 and all NaNs at the end (total_cmp would put -NaN first).
fn tsn_num_cmp(x: f64, y: f64) -> ::std::cmp::Ordering {
    match (x.is_nan(), y.is_nan()) {
        (true, true) => ::std::cmp::Ordering::Equal,
        (true, false) => ::std::cmp::Ordering::Greater,
        (false, true) => ::std::cmp::Ordering::Less,
        _ => x.total_cmp(&y),
    }
}
// sort(cmp): stable merge sort (the specification requires it) that never panics: with an
// inconsistent comparator the order differs, but it terminates (Rust's sort_by can panic if the order is not total). A
// NaN result from the comparator counts as 0. b goes before a only if cmp(a, b) > 0.
fn tsn_sort_by<T: Copy>(v: &mut [T], mut cmp: impl FnMut(T, T) -> f64) {
    let n = v.len();
    if n < 2 { return; }
    let mut buf: Vec<T> = v.to_vec();
    let mut w = 1;
    while w < n {
        let mut lo = 0;
        while lo < n {
            let mid = (lo + w).min(n);
            let hi = (lo + 2 * w).min(n);
            let (mut i, mut j, mut k) = (lo, mid, lo);
            while i < mid && j < hi {
                if cmp(v[i], v[j]) > 0.0 { buf[k] = v[j]; j += 1; } else { buf[k] = v[i]; i += 1; }
                k += 1;
            }
            while i < mid { buf[k] = v[i]; i += 1; k += 1; }
            while j < hi { buf[k] = v[j]; j += 1; k += 1; }
            lo = hi;
        }
        v.copy_from_slice(&buf);
        w *= 2;
    }
}
// The same with a comparator that can throw: the error comes out as soon as it is thrown, and \`v\` is a working copy (the
// user's array is not touched, as in the specification).
fn tsn_sort_by_try<T: Copy>(v: &mut [T], mut cmp: impl FnMut(T, T) -> Result<f64, TsnErr>) -> Result<(), TsnErr> {
    let n = v.len();
    if n < 2 { return Ok(()); }
    let mut buf: Vec<T> = v.to_vec();
    let mut w = 1;
    while w < n {
        let mut lo = 0;
        while lo < n {
            let mid = (lo + w).min(n);
            let hi = (lo + 2 * w).min(n);
            let (mut i, mut j, mut k) = (lo, mid, lo);
            while i < mid && j < hi {
                if cmp(v[i], v[j])? > 0.0 { buf[k] = v[j]; j += 1; } else { buf[k] = v[i]; i += 1; }
                k += 1;
            }
            while i < mid { buf[k] = v[i]; i += 1; k += 1; }
            while j < hi { buf[k] = v[j]; j += 1; k += 1; }
            lo = hi;
        }
        v.copy_from_slice(&buf);
        w *= 2;
    }
    Ok(())
}

fn tsn_is_integer(x: f64) -> bool { x.is_finite() && x.trunc() == x }
fn tsn_is_safe_integer(x: f64) -> bool { tsn_is_integer(x) && x.abs() <= 9007199254740991.0 }
// Boolean(x) / ToBoolean of a number: false for ±0 and NaN.
fn tsn_truthy(x: f64) -> bool { !(x == 0.0 || x.is_nan()) }
// Object.is (SameValue): NaN is NaN, +0 is not -0.
fn tsn_same_value(a: f64, b: f64) -> bool {
    if a.is_nan() { b.is_nan() } else { a == b && a.is_sign_negative() == b.is_sign_negative() }
}

// Math.random: per-thread splitmix64, seeded with system randomness (that of RandomState). It is not the sequence
// of Hermes (mt19937_64 with a random seed, not reproducible either): same distribution, uniform in [0, 1).
thread_local! {
    static TSN_RNG: ::std::cell::Cell<u64> = ::std::cell::Cell::new({
        use ::std::hash::{BuildHasher, Hasher};
        ::std::collections::hash_map::RandomState::new().build_hasher().finish()
    });
}
fn tsn_random() -> f64 {
    TSN_RNG.with(|s| {
        let mut z = s.get().wrapping_add(0x9e3779b97f4a7c15);
        s.set(z);
        z = (z ^ (z >> 30)).wrapping_mul(0xbf58476d1ce4e5b9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94d049bb133111eb);
        z ^= z >> 31;
        (z >> 11) as f64 * (1.0 / 9007199254740992.0)
    })
}

// Transcendental Math functions: the same symbol of the platform libm that Hermes calls (C's std::sin…).
// Always through an opaque pointer (black_box): LLVM recognizes sin, pow… by name and could fold them with
// the libm of the compiling machine, change them (pow(x, 2) → x * x) or fuse them (sin + cos → sincos).
mod tsn_libm {
    unsafe extern "C" {
        pub fn exp(x: f64) -> f64; pub fn expm1(x: f64) -> f64; pub fn log(x: f64) -> f64; pub fn log2(x: f64) -> f64;
        pub fn log10(x: f64) -> f64; pub fn log1p(x: f64) -> f64; pub fn sin(x: f64) -> f64; pub fn cos(x: f64) -> f64;
        pub fn tan(x: f64) -> f64; pub fn asin(x: f64) -> f64; pub fn acos(x: f64) -> f64; pub fn atan(x: f64) -> f64;
        pub fn sinh(x: f64) -> f64; pub fn cosh(x: f64) -> f64; pub fn tanh(x: f64) -> f64; pub fn asinh(x: f64) -> f64;
        pub fn acosh(x: f64) -> f64; pub fn atanh(x: f64) -> f64; pub fn cbrt(x: f64) -> f64;
        pub fn atan2(y: f64, x: f64) -> f64; pub fn pow(x: f64, y: f64) -> f64;
    }
}
#[inline(always)]
fn tsn_m1(f: unsafe extern "C" fn(f64) -> f64, x: f64) -> f64 { unsafe { ::std::hint::black_box(f)(x) } }
#[inline(always)]
fn tsn_m2(f: unsafe extern "C" fn(f64, f64) -> f64, x: f64, y: f64) -> f64 { unsafe { ::std::hint::black_box(f)(x, y) } }
// Math.pow and ** with the cases C resolves differently, like Hermes's expOp.
fn tsn_pow(x: f64, y: f64) -> f64 {
    if y.is_nan() { f64::NAN }
    else if y == 0.0 { 1.0 }
    else if x.abs() == 1.0 && y.is_infinite() { f64::NAN }
    else { tsn_m2(tsn_libm::pow, x, y) }
}

// console.log/info/warn/error/debug: native code calls back into the runtime's console (globalThis.console)
// through the host the JSI bridge leaves on the thread for the duration of each call (XtrHost from cpp/xtr_abi.h). That way the
// destination and the format are those of JS. Without a host (a C caller without a bridge) it does nothing.
pub mod tsn_console {
    use std::cell::Cell;
    use std::ffi::{c_char, c_void};

    #[repr(C)]
    #[derive(Clone, Copy)]
    pub struct Arr { pub ptr: *const c_void, pub len: usize }
    /// The same XtrValue as the ABI.
    #[repr(C)]
    #[derive(Clone, Copy)]
    pub union Value { pub i32: i32, pub f64: f64, pub b: bool, pub array: Arr, pub record: *const Value }
    #[repr(C)]
    pub struct RecordType { pub name: *const c_char, pub count: u32, pub field_names: *const *const c_char, pub field_types: *const u8, pub fields: *const c_void }
    /// XtrLogArg: ty is XTR_I32 (1), XTR_F64 (2), XTR_BOOL (3), a typed array (4, 5, 9 to 15), XTR_RECORD (8) or XTR_STRING (32).
    #[repr(C)]
    #[derive(Clone, Copy)]
    pub struct Arg { pub ty: u8, pub value: Value, pub record: *const RecordType }
    /// XtrHost: console returns 0, or XTR_HOST_THROW(n, class) if the console threw an exception (the bridge keeps it).
    /// string_op (ABI 7, may be NULL): a string operation performed by the runtime (see string_op).
    #[repr(C)]
    pub struct Host {
        pub ctx: *mut c_void,
        pub console: unsafe extern "C" fn(*mut c_void, u8, *const Arg, u32) -> i32,
        pub string_op: Option<unsafe extern "C" fn(*mut c_void, u8, *const u16, usize, i32, *mut c_void, Sink) -> i32>,
        /// intl (may be NULL): an Intl operation performed by the runtime (see tsn_intl).
        pub intl: Option<unsafe extern "C" fn(*mut c_void, u8, *const Arg, u32, *mut f64, *mut c_void, Sink) -> i32>,
    }
    /// XtrSink: the host writes the resulting text in chunks (ASCII or UTF-16), like jsi::String::getStringData.
    pub type Sink = unsafe extern "C" fn(*mut c_void, bool, *const c_void, usize);
    #[repr(transparent)]
    pub struct S<T>(pub T);
    unsafe impl<T> Sync for S<T> {}

    thread_local! { static HOST: Cell<*const Host> = const { Cell::new(std::ptr::null()) }; }

    /// Sets this thread's host and returns the previous one (the bridge restores it on return: nested calls).
    pub fn set_host(h: *const Host) -> *const Host { HOST.with(|c| c.replace(h)) }
    /// This thread's host (Promise.all passes it to the threads that run its calls).
    pub fn host() -> *const Host { HOST.with(|c| c.get()) }

    const NULL_RECORD: *const RecordType = std::ptr::null();

    /// If the console threw, an XTR error with the class of the thrown value and its number (XTR_HOST_THROW): an enclosing
    /// catch catches it, as in JS; if it leaves the exported function, the bridge rethrows the original exception.
    #[inline]
    pub fn call(method: u8, args: &[Arg]) -> Result<(), crate::TsnErr> {
        let h = HOST.with(|c| c.get());
        if h.is_null() { return Ok(()); }
        let code = unsafe { ((*h).console)((*h).ctx, method, args.as_ptr(), args.len() as u32) };
        if code != 0 { Err(crate::TsnErr::host(code)) } else { Ok(()) }
    }
    unsafe extern "C" fn sink(ctx: *mut c_void, ascii: bool, data: *const c_void, n: usize) {
        let v = &mut *(ctx as *mut Vec<u16>);
        if n == 0 { return; }
        if ascii { v.extend(std::slice::from_raw_parts(data as *const u8, n).iter().map(|&b| b as u16)); }
        else { v.extend_from_slice(std::slice::from_raw_parts(data as *const u16, n)); }
    }

    /// A string operation performed by the JS runtime (XTR_STRING_* from cpp/xtr_abi.h): 0 toUpperCase, 1
    /// toLowerCase, 2 normalize (arg: 0 NFC, 1 NFD, 2 NFKC, 3 NFKD), 3 and 4 the \`message\` and \`name\` of the exception
    /// number arg that the host kept. None if there is no host; Some(Ok(None)) if the result is not a string;
    /// Some(Err(code)) if it threw.
    pub fn string_op(op: u8, s: &[u16], arg: i32) -> Option<Result<Option<Vec<u16>>, i32>> {
        let h = HOST.with(|c| c.get());
        if h.is_null() { return None; }
        let f = unsafe { (*h).string_op }?;
        let mut out: Vec<u16> = Vec::new();
        let code = unsafe { f((*h).ctx, op, s.as_ptr(), s.len(), arg, &mut out as *mut Vec<u16> as *mut c_void, sink) };
        Some(match code { 0 => Ok(Some(out)), 1 => Ok(None), c => Err(c) })
    }

    pub fn i32(x: i32) -> Arg { Arg { ty: 1, value: Value { i32: x }, record: NULL_RECORD } }
    pub fn f64(x: f64) -> Arg { Arg { ty: 2, value: Value { f64: x }, record: NULL_RECORD } }
    pub fn b(x: bool) -> Arg { Arg { ty: 3, value: Value { b: x }, record: NULL_RECORD } }
    /// A literal text in UTF-8 (without a trailing NUL: it carries its length).
    pub fn s(t: &'static str) -> Arg { Arg { ty: 32, value: Value { array: Arr { ptr: t.as_ptr() as *const c_void, len: t.len() } }, record: NULL_RECORD } }
    /// An XTR string (UTF-16, XTR_STRING16): the memory belongs to Rust and the bridge copies it during the call.
    pub fn s16(t: &[u16]) -> Arg { Arg { ty: 36, value: Value { array: Arr { ptr: t.as_ptr() as *const c_void, len: t.len() } }, record: NULL_RECORD } }
    /// A typed array: ty is its ABI code; the memory belongs to Rust and the bridge copies it during the call.
    pub fn arr<T>(ty: u8, a: &[T]) -> Arg { Arg { ty, value: Value { array: Arr { ptr: a.as_ptr() as *const c_void, len: a.len() } }, record: NULL_RECORD } }
    pub fn rec(t: &'static S<RecordType>, fields: &[Value]) -> Arg { Arg { ty: 8, value: Value { record: fields.as_ptr() }, record: &t.0 } }
}

// \`await new Promise((r) => setTimeout(r, ms))\` in an async function: native code runs on a worker
// thread of the bridge, without an event loop, so the wait sleeps that thread. As with setTimeout, a NaN or
// negative delay is 0 (and it is clamped to 2^31 − 1 ms).
fn tsn_sleep(ms: f64) {
    if ms > 0.0 { ::std::thread::sleep(::std::time::Duration::from_secs_f64(ms.min(2147483647.0) / 1000.0)); }
}

// Promise.all of async functions: the calls run in parallel on the bridge's threads (XtrExecutor from
// cpp/xtr_abi.h, which the installer sets with XtrRegistry.set_executor). Without an executor, one after another.
pub mod tsn_async {
    use std::ffi::c_void;
    use std::sync::atomic::{AtomicPtr, Ordering};
    use std::sync::Mutex;

    #[repr(C)]
    pub struct Executor {
        pub ctx: *mut c_void,
        pub run_all: unsafe extern "C" fn(*mut c_void, u32, unsafe extern "C" fn(*mut c_void, u32), *mut c_void),
    }
    static EXEC: AtomicPtr<Executor> = AtomicPtr::new(std::ptr::null_mut());
    pub fn set_executor(e: *const Executor) { EXEC.store(e as *mut Executor, Ordering::Release); }

    pub type Job<'a> = &'a mut (dyn FnMut() + Send);
    type Panic = Option<Box<dyn std::any::Any + Send>>;
    struct Data { jobs: *mut Job<'static>, host: *const crate::tsn_console::Host, panics: Vec<Mutex<Panic>> }

    // Each index is run by a single thread (the executor guarantees it): the &mut of jobs do not overlap.
    unsafe extern "C" fn trampoline(d: *mut c_void, i: u32) {
        let d = &*(d as *const Data);
        // console for the call: the same host as the waiting thread (the calls are serialized on the JS thread).
        let previous = crate::tsn_console::set_host(d.host);
        let job = &mut *d.jobs.add(i as usize);
        let r = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| (job)()));
        crate::tsn_console::set_host(previous);
        if let Err(p) = r {
            if let Ok(mut m) = d.panics[i as usize].lock() { *m = Some(p); }
        }
    }

    /// Runs all the calls and returns when they have finished. A panic from one is repeated here (the first in order).
    pub fn run_all(jobs: &mut [Job<'_>]) {
        let e = EXEC.load(Ordering::Acquire);
        if e.is_null() || jobs.len() < 2 {
            for j in jobs.iter_mut() { (j)(); }
            return;
        }
        let data = Data {
            jobs: jobs.as_mut_ptr() as *mut Job<'static>,
            host: crate::tsn_console::host(),
            panics: (0..jobs.len()).map(|_| Mutex::new(None)).collect(),
        };
        unsafe { ((*e).run_all)((*e).ctx, jobs.len() as u32, trampoline, &data as *const Data as *mut c_void) };
        for p in data.panics {
            if let Some(p) = p.into_inner().ok().flatten() { std::panic::resume_unwind(p); }
        }
    }
}
`+ STR_RUNTIME;

/** The TsnBuf method that writes an Array element the way JS converts it to a string (join, sort() without a comparator). */
const TEXT_ELEM: Record<string, 'f' | 'i' | 'b' | 's'> = { f64: 'f', i32: 'i', bool: 'b', str: 's' };

/** The console methods that reach native code, in the order of their codes (XTR_CONSOLE_LOG = 0…). */
const CONSOLE_METHODS = ['log', 'info', 'warn', 'error', 'debug'];

/** Rust literal (`"…"`) with the exact text of a JS literal without lone surrogates. */
function rustStr(s: string): string {
  let out = '';
  for (const ch of s) {
    const c = ch.codePointAt(0)!;
    out += c >= 0x20 && c < 0x7f && ch !== '"' && ch !== '\\' ? ch : `\\u{${c.toString(16)}}`;
  }
  return `"${out}"`;
}

/**
 * `ref`: an optional of a borrowed non-Copy object (`Option<&T>`, `TsnNu<&T>`): a parameter, or what
 * `find`/`Map.get` give for an element that stays in its array or map. Without `ref`, the optional owns its value.
 */
export type Ex = { code: string; ty: Ty; ref?: boolean; mutCode?: string; /** A real undefined (an out-of-range read): TypeScript does not see it, so it is not narrowed. */ noNarrowing?: boolean };

/** The TypeScript checker of the program being emitted: the narrowed type of each read of an optional. */
let CHECKER: ts.TypeChecker | undefined;
/** The in-range index proofs of the current program (indices.ts). */
let INDICES: Indices | undefined;
/** A non-negative integer literal index (`a[0]`, `a[3]`), less than 2^32 − 1: its value. */
function nonNegIntegerLiteral(e: ts.Expression): number | undefined {
  const x = stripParens(e);
  if (!ts.isNumericLiteral(x)) return undefined;
  const v = Number(x.text);
  return Number.isInteger(v) && v >= 0 && v < 4294967295 ? v : undefined;
}
/** The bitwise operators (their operands go through ToInt32). */
const BITS_OP = new Set([K.BarToken, K.AmpersandToken, K.CaretToken, K.LessThanLessThanToken, K.GreaterThanGreaterThanToken, K.GreaterThanGreaterThanGreaterThanToken]);
/** The checker of the program being emitted (classes.ts). */
export const checker = () => CHECKER;
/**
 * The top-level constants of the file being emitted (`const R = 6371000;`, imported ones too): their Rust
 * code (a Rust `const`, or the literal of a string) and their type. See `constantsOf`.
 */
export type Constant = { code: string; ty: Ty };
let CONSTANTS = new Map<string, Constant>();
/** The signatures of the functions emitted in the fixed point: they tell whether a function throws anything besides the stack error (`real`). */
const EMITTED = new Set<Sig>();
/** Those of the file being emitted: only these can be marked `stack` (those of another file are already emitted). */
const FILE_SIGS = new Set<Sig>();
/** `throws`: the function can throw an error it does not catch (it is inferred, see `Thrower`): it returns `Result<T, TsnErr>`. */
/** `async`: `async function f(…): Promise<T>`; `ret` is T. In Rust it is a normal function: a worker thread calls it. */
/**
 * A parameter `x?: T` has type `T | undefined`. One with a default value (`x: T = d`) too, seen from outside
 * (`ty`); inside the function it is `inside` (T), with `def` evaluated at the start if undefined was passed, as in JS.
 */
/** `pattern`: a destructured parameter (`{ a, b }: P`); `name` is then a hidden name (`tsn_p0`). */
/**
 * `capture`: a variable of an outer function that a local function receives as a parameter (closures.ts): `val` by
 * value (or borrowed, if it is an object), `mut` as `&mut T` because the function reassigns it.
 */
/** The type of normalize's form only accepts 'NFC', 'NFD', 'NFKC' or 'NFKD' (a literal or a union of literals). */
function validForms(e: ts.Expression): boolean {
  if (!CHECKER) return false;
  const t = CHECKER.getTypeAtLocation(e);
  const parts = t.isUnion() ? t.types : [t];
  return parts.every((p) => p.isStringLiteral() && ['NFC', 'NFD', 'NFKC', 'NFKD'].includes(p.value));
}

/**
 * `rest`: the rest parameter (`...xs: T[]`), the last one: an `Array<T>` that the call creates from the leftover arguments
 * (spreads included), as in JS. Inside, it is just another Array parameter (borrowed: it is new, nobody else sees it).
 */
export type Param = { name: string; ty: Ty; def?: ts.Expression; inside?: Ty; pattern?: ts.BindingPattern; capture?: 'val' | 'mut' | 'cell'; writes?: boolean; decl?: ts.ParameterDeclaration; rest?: boolean };
/** `family`: the implementations of a method overridden in a class hierarchy (they change the same parameters). */
/** `rs`: the function's name in Rust (see modules.ts: its own, or `tsn_m<k>_<name>` if another file uses the same one). */
/** `local`: a hoisted local function (closures.ts): its first `local` parameters are its own, the rest are its captures. */
/**
 * `stack`: the function can recurse (it is in a call cycle, recursion.ts): it checks the stack on entry and throws the
 * JavaScript RangeError (hence also `throws`). `real`: whether it throws something other than the stack error (the
 * fixed point marks it together with `throws`; a function that only throws the stack error can be a function value). `targets`: what a dispatcher or a
 * `new` really calls (its implementations, the init). `limit`: without Result, it can release the string limit error as an
 * unwind (TsnLimit): a call inside a try catches it there (`catchLimit`).
 */
export type Sig = { params: Param[]; ret: Ty; throws?: boolean; async?: boolean; family?: Sig[]; rs?: string; local?: number; stack?: boolean; real?: boolean; targets?: Sig[]; panic?: boolean; limit?: boolean };

/**
 * Writable array parameters. A parameter is writable if the function writes into one of its elements or passes it to
 * a writable parameter of another function (or of itself). It is inferred with a fixed point: each function is emitted,
 * marking what is written, until nothing changes.
 */
type Marker = (fn: Sig, param: string) => void;
/**
 * Functions that throw. A function throws if a `throw`, a call to another function that throws, or an operation that throws in JS
 * (negative length, `reduce` of an empty array, out-of-range `set`) can leave it without a `catch` that
 * catches it. It is inferred with the same fixed point as the writable parameters.
 */
type Thrower = (fn: Sig, real?: boolean) => void;
export type ExportedFn = {
  name: string;
  params: Ty[];
  ret: Ty;
  /** Parameter names (for the C header and the JSI bridge messages). */
  paramNames: string[];
  /** Position of the function's name, for the FFI layer diagnostics. */
  loc: { file: string; line: number; col: number };
  /** Can throw a JS error (the Rust returns Result): the FFI layer turns it into an XtrError with its class. */
  throws: boolean;
  /** Can release the string limit error by unwinding (`Sig.limit`): the bridge catches it before writing the parameters back. */
  limit?: boolean;
  /** `export async function`: the bridge runs it on a worker thread and returns a Promise (XTR_FN_ASYNC). */
  async: boolean;
  /** The Rust function the registry calls, if it is not `name` (the members of an exported class, state.ts). */
  rust?: string;
  /** A member of an exported class (state.ts): the constructor (XTR_FN_CONSTRUCTOR), a method or an accessor. */
  cls?: { name: string; typ: Member; key: string };
  /**
   * A result that holds rows (Row, Row | undefined, Rows: table-emit.ts `plainExport`): `ret` is then its plain record (or an
   * array of them), and the registry encodes the rows themselves, with their versions (ffi.ts, XTR_ROW and XTR_ROWS).
   */
  rowRet?: Ty;
};

const ARITH: Partial<Record<ts.SyntaxKind, string>> = {
  [K.PlusToken]: '+',
  [K.MinusToken]: '-',
  [K.AsteriskToken]: '*',
  [K.SlashToken]: '/',
  [K.PercentToken]: '%',
};
const COMPOUND: Partial<Record<ts.SyntaxKind, string>> = {
  [K.PlusEqualsToken]: '+',
  [K.MinusEqualsToken]: '-',
  [K.AsteriskEqualsToken]: '*',
  [K.SlashEqualsToken]: '/',
  [K.PercentEqualsToken]: '%',
};
// Why each i32 operator is rejected outside its form: in JS `i32` is a `number` and the result
// is neither truncated nor wrapped; only `| 0` and Math.imul do in JS the same as the emitted Rust.
const I32_REJECTION: Record<string, [string, string]> = {
  '+': ['TSN021', 'i32 addition is only allowed inside `| 0`: write `(a + b) | 0` (in JavaScript `a + b` can overflow i32)'],
  '-': ['TSN021', 'i32 subtraction is only allowed inside `| 0`: write `(a - b) | 0` (in JavaScript `a - b` can overflow i32)'],
  '*': ['TSN022', 'i32 multiplication is written `Math.imul(a, b)` (in JavaScript `a * b` can overflow i32 or lose precision)'],
  '/': ['TSN023', 'i32 division is written `(a / b) | 0` (in JavaScript `a / b` gives decimals)'],
  '%': ['TSN023', 'i32 remainder is written `(a % b) | 0` (in JavaScript `a % b` can give -0 or NaN)'],
};
// Bitwise operators: in JS they convert each operand with ToInt32 (modulo 2^32), so their operands accept the
// same modular chains as `| 0`. Shifts use the count `& 31`, like wrapping_shl/shr.
const BITWISE: Partial<Record<ts.SyntaxKind, string>> = {
  [K.AmpersandToken]: '&',
  [K.BarToken]: '|',
  [K.CaretToken]: '^',
  [K.LessThanLessThanToken]: '<<',
  [K.GreaterThanGreaterThanToken]: '>>',
  [K.GreaterThanGreaterThanGreaterThanToken]: '>>>',
};
const BIT_COMPOUND: Partial<Record<ts.SyntaxKind, string>> = {
  [K.AmpersandEqualsToken]: '&',
  [K.BarEqualsToken]: '|',
  [K.CaretEqualsToken]: '^',
  [K.LessThanLessThanEqualsToken]: '<<',
  [K.GreaterThanGreaterThanEqualsToken]: '>>',
  [K.GreaterThanGreaterThanGreaterThanEqualsToken]: '>>>',
};

/** Rust code for `l op r` over i32; `>>>` gives a u32 (the user decides whether it is an f64 or its bits as an i32). */
function bitCode(op: string, l: string, r: string): string {
  if (op === '<<') return `(${l}).wrapping_shl((${r}) as u32)`;
  if (op === '>>') return `(${l}).wrapping_shr((${r}) as u32)`;
  if (op === '>>>') return `((${l}) as u32).wrapping_shr((${r}) as u32)`;
  return `(${l} ${op} ${r})`;
}

function isUshr(e: ts.Expression): e is ts.BinaryExpression {
  return ts.isBinaryExpression(e) && e.operatorToken.kind === K.GreaterThanGreaterThanGreaterThanToken;
}

const COMPARE: Partial<Record<ts.SyntaxKind, string>> = {
  [K.LessThanToken]: '<',
  [K.LessThanEqualsToken]: '<=',
  [K.GreaterThanToken]: '>',
  [K.GreaterThanEqualsToken]: '>=',
  [K.EqualsEqualsEqualsToken]: '==',
  [K.ExclamationEqualsEqualsToken]: '!=',
};

// Math constants: Rust's are the same double (the closest to the real value) as JS's.
const MATH_CONST: Record<string, string> = {
  PI: 'PI', E: 'E', LN2: 'LN_2', LN10: 'LN_10', LOG2E: 'LOG2_E', LOG10E: 'LOG10_E', SQRT2: 'SQRT_2', SQRT1_2: 'FRAC_1_SQRT_2',
};
// One-argument Math functions over f64 with an exact result (IEEE 754): the same bits in JS and in Rust.
// Over an i32 they are the identity (floor, ceil, trunc, round) or signum (sign).
const MATH_1: Record<string, string> = { floor: '({}).floor()', ceil: '({}).ceil()', trunc: '({}).trunc()', round: 'tsn_round({})', sign: 'tsn_sign({})' };

// Math functions that Hermes computes with the platform libm (MathStdFunctions.def): the same symbol is called.
const MATH_LIBM_1 = new Set(['exp', 'expm1', 'log', 'log2', 'log10', 'log1p', 'sin', 'cos', 'tan', 'asin', 'acos', 'atan', 'sinh', 'cosh', 'tanh', 'asinh', 'acosh', 'atanh', 'cbrt']);

// Number.X: the same doubles as in JS. MIN_VALUE is the smallest subnormal (not f64::MIN_POSITIVE).
const NUMBER_CONST: Record<string, string> = {
  EPSILON: 'f64::EPSILON', MAX_VALUE: 'f64::MAX', MIN_VALUE: 'f64::from_bits(1)',
  MAX_SAFE_INTEGER: '9007199254740991_f64', MIN_SAFE_INTEGER: '(-9007199254740991_f64)',
  POSITIVE_INFINITY: 'f64::INFINITY', NEGATIVE_INFINITY: 'f64::NEG_INFINITY', NaN: 'tsn_nan()',
};
// Number predicates (and the global isNaN/isFinite, identical on numbers): code over f64 and a fixed result over i32.
const NUMBER_PRED: Record<string, [string, boolean]> = {
  isNaN: ['({}).is_nan()', false],
  isFinite: ['({}).is_finite()', true],
  isInteger: ['tsn_is_integer({})', true],
  isSafeInteger: ['tsn_is_safe_integer({})', true],
};

function isAssignment(k: ts.SyntaxKind): boolean {
  return (
    k === K.EqualsToken || k in COMPOUND || k in BIT_COMPOUND || k === K.AmpersandAmpersandEqualsToken || k === K.BarBarEqualsToken ||
    k === K.AsteriskAsteriskEqualsToken || k === K.QuestionQuestionEqualsToken
  );
}

/**
 * Target of `break`/`continue`: a loop, a `switch` or a labelled block, with its JS labels and its Rust
 * label. In Rust every `break`/`continue` carries a label (an unlabelled `break` cannot leave a block).
 */
type Target = { labels: string[]; rust: string; kind: 'loop' | 'switch' | 'block'; nm: number };

/**
 * An ongoing `try`. `catch`: the body of the `try` is a labelled block whose value is `Some(error)` if something throws (and
 * `None` if it completes). `finally`: the whole `try`/`catch` is a labelled block whose value is a completion code
 * (0 normal, 1 `return` with the value in `rv`, 2 an error in `ex`, 3… a `break`/`continue` from `jumps`); after
 * the `finally` that completion is resumed, and if the `finally` itself exits earlier (`return`, `break`, `throw`) it
 * replaces it, as in JS.
 */
type Frame =
  | { kind: 'catch'; label: string }
  | { kind: 'finally'; label: string; rv: string; ex: string; jumps: { op: 'break' | 'continue'; d: Target }[]; ret: boolean; throws: boolean };

/** Error classes the file does not redefine (like `Number` or `Math`): `Error`, `RangeError`… */
const ERROR_CLASSES = Object.keys(ERROR_KIND);

/** JS ToBoolean over an already evaluated Rust value (`code`, side-effect free): false for 0, -0, NaN or ''. */
function truthinessOf(code: string, t: Ty): string {
  if (t === 'i32') return `(${code} != 0)`;
  if (t === 'f64') return `tsn_truthy(${code})`;
  if (t === 'str') return `(!(${code})[..].is_empty())`;
  return code;
}

function isNumeric(t: Ty): t is 'i32' | 'f64' {
  return t === 'i32' || t === 'f64';
}

export function stripParens(e: ts.Expression): ts.Expression {
  while (ts.isParenthesizedExpression(e)) e = e.expression;
  return e;
}

/**
 * The operand of `++`/`--` without parentheses or the `!` of an element (`a[i]!++`, which TypeScript requires with
 * `noUncheckedIndexedAccess`): in JS the `!` does not exist, and an out-of-range element is already a panic natively.
 */
function incrementOperand(e: ts.Expression): ts.Expression {
  let x = stripParens(e);
  while (ts.isNonNullExpression(x) && ts.isElementAccessExpression(stripParens(x.expression))) x = stripParens(x.expression);
  return x;
}

function isMathAbs(e: ts.Expression): e is ts.CallExpression {
  return (
    ts.isCallExpression(e) &&
    ts.isPropertyAccessExpression(e.expression) &&
    ts.isIdentifier(e.expression.expression) &&
    e.expression.expression.text === 'Math' &&
    e.expression.name.text === 'abs' &&
    e.arguments.length === 1
  );
}

function isAddSub(e: ts.Expression): e is ts.BinaryExpression {
  return ts.isBinaryExpression(e) && (e.operatorToken.kind === K.PlusToken || e.operatorToken.kind === K.MinusToken);
}

function isNegation(e: ts.Expression): e is ts.PrefixUnaryExpression {
  return ts.isPrefixUnaryExpression(e) && e.operator === K.MinusToken && !ts.isNumericLiteral(e.operand);
}

function isLit(n: ts.Node): boolean {
  if (ts.isNumericLiteral(n)) return true;
  // A numeric member of an enum (`E.A`) is its number: just another literal (enums.ts).
  if ((ts.isPropertyAccessExpression(n) || ts.isElementAccessExpression(n)) && typeof memberValue(n) === 'number') return true;
  if (ts.isParenthesizedExpression(n)) return isLit(n.expression);
  if (ts.isPrefixUnaryExpression(n)) return n.operator === K.MinusToken && isLit(n.operand);
  if (ts.isBinaryExpression(n)) return n.operatorToken.kind in ARITH && isLit(n.left) && isLit(n.right);
  // `c ? 1 : 2`: its branches take the type of the context, like a literal.
  if (ts.isConditionalExpression(n)) return isLit(n.whenTrue) && isLit(n.whenFalse);
  return false;
}

function numLiteral(raw: string, negative: boolean, t: Ty, node: ts.Node): string {
  // The TypeScript scanner already removes separators (`1_000` → "1000"); a node created with ts.factory keeps them.
  const text = raw.replace(/_/g, '');
  const v = Number(text) * (negative ? -1 : 1);
  if (t === 'i32') {
    if (!Number.isInteger(v) || v < -2147483648 || v > 2147483647) {
      fail(node, 'TSN014', `the literal ${v} does not fit in i32 (it must be a 32-bit integer)`);
    }
    return `${v}_i32`;
  }
  const s = text.replace('+', '');
  return negative ? `(-${s}_f64)` : `${s}_f64`;
}

/** The set operations of Set.prototype (ES2025). */
const SET_OPERATIONS = ['union', 'intersection', 'difference', 'symmetricDifference', 'isSubsetOf', 'isSupersetOf', 'isDisjointFrom'];

/** Read of an element stored as `code`: its JS value as an i32 or f64 (exact). */
function readElem(e: Elem, code: string): string {
  if (e === 'f64' || e === 'i32') return code;
  return `(${code} as ${elemVal(e)})`;
}

/**
 * Write into an element: the JS conversion when storing a number (ToInt8, ToUint16, ToUint8Clamp…). From an
 * i32, `as` between integers is exactly JS's reduction modulo 2^n; from an f64, ToInt32 (modulo 2^32) first, because
 * `as` from an f64 saturates. Float32Array rounds to nearest even (`as f32`, same as JS).
 */
function save(e: Elem, code: string, t: 'i32' | 'f64'): string {
  if (e === 'f64') return t === 'f64' ? code : `((${code}) as f64)`;
  if (e === 'f32') return `((${code}) as f32)`;
  if (e === 'u8c') return t === 'f64' ? `tsn_u8_clamp(${code})` : `tsn_u8_clamp_i32(${code})`;
  const x = t === 'f64' ? `tsn_to_int32(${code})` : `(${code})`;
  return e === 'i32' ? x : `(${x} as ${ELEM_RUST[e]})`;
}

/** An array as the receiver of a method or as an argument: the variable, a `a.subarray(…)` view or a new value in a temporary. */
type Recv = {
  /** Preceding statements (the temporary, the range of the view). */
  pre: string[];
  elem: Elem;
  /** The Rust Vec or slice. */
  base: string;
  /** Range of the view inside `base` (usize expressions). */
  ini?: string;
  end?: string;
  /** A new value (not a variable): returning it does not create an alias. */
  fresh: boolean;
  /** The variable it comes from (for TSN016/TSN032). */
  name?: string;
  /** A field (`b.xs`): its root (`b`, or `this`), so as not to borrow the same thing twice in `set`. */
  fieldRoot?: string;
};
export const sl = (r: Recv) => (r.ini ? `${r.base}[${r.ini}..${r.end}]` : `${r.base}[..]`);
const lenOf = (r: Recv) => (r.ini ? `(${r.end} - ${r.ini})` : `${r.base}.len()`);
const elemAt = (r: Recv, k: string) => (r.ini ? `${r.base}[${r.ini} + ${k}]` : `${r.base}[${k}]`);

/** An ongoing callback: `return` leaves its labelled block. `closure`: it is a comparator (it cannot write outside). */
type Callback = { label: string; ret: Ty; cmp: boolean };

/**
 * A borrow: a local variable that names a part of another object (`const r = rows[i]`, `const q = c.min`,
 * `const f = m.get(k)!`, `const f = this.rows[i]`). In JS it is the same object; natively, a Rust reference (`&T`,
 * or `&mut T` if something changes it through it), which lives from its declaration until the last statement of its block
 * that uses it (`from`/`upTo`, positions in `sf`). While it lives, its root does not change (nor is it read, if it is `mut`): TSN095.
 */
type Alias = { decl: ts.VariableDeclaration; src: ts.Expression; root?: string; mut: boolean; from: number; upTo: number; sf: ts.SourceFile };
/** Borrows that something changes (inferred with the fixed point of the parameters that change: `inferWritables`). */
const ALIAS_MUT = new WeakSet<ts.Node>();
let aliasChanged = false;
/** A function became `limit` in this pass of the fixed point: its callers see it in the next one. */
let CHANGE_LIMIT = false;

/** `n` is where the borrow `a` lives. */
function isAlive(n: ts.Node, a: Alias): boolean {
  return n.getSourceFile() === a.sf && n.getStart() >= a.from && n.end <= a.upTo;
}

/** Line (1…) of a node, for messages. */
function lineOf(n: ts.Node): number {
  return n.getSourceFile().getLineAndCharacterOfPosition(n.getStart()).line + 1;
}

/** A typed array inside t (a field, nested ones too). */
function withTyped(t: Ty, seen: Set<RecTy> = new Set()): boolean {
  if (isArr(t)) return true;
  if (isOpt(t)) return withTyped(t.opt, seen);
  if (isList(t)) return withTyped(t.list, seen);
  if (isMap(t)) return withTyped(t.val, seen);
  if (isRec(t) && !seen.has(t)) return seen.add(t), t.fields.some((f) => withTyped(f.ty, seen));
  return false;
}

/** An instance of a class inside t (an Rc: it does not move from one thread to another). */
function withClass(t: Ty, seen: Set<RecTy> = new Set()): boolean {
  if (isCls(t)) return true;
  if (isOpt(t)) return withClass(t.opt, seen);
  if (isList(t)) return withClass(t.list, seen);
  if (isMap(t)) return withClass(t.val, seen);
  // A record that contains itself (already TSN045) does not crash the compiler.
  if (isRec(t) && !seen.has(t)) return seen.add(t), t.fields.some((f) => withClass(f.ty, seen));
  return false;
}

/** `e` has a call (outside the functions it contains): evaluating it can change variables, fields or elements. */
function hasCall(e: ts.Node): boolean {
  if (ts.isCallExpression(e) || ts.isNewExpression(e) || ts.isTaggedTemplateExpression(e)) return true;
  if (ts.isArrowFunction(e) || ts.isFunctionExpression(e)) return false;
  return ts.forEachChild(e, hasCall) ?? false;
}
/** The values a number stored as an integer can take (both ends included). */
type IntRange = { lo: number; hi: number; saturates?: boolean; direction?: Direction };
/**
 * How a saturated counter changes (see `saturable`): '+' only goes up (`++`, `+= 1`), '-' only goes down, '±' both.
 * One that only goes up does not saturate at each step: it is stored unclamped and read clamped (`x.min(2^53)`), which is the same.
 */
type Direction = '+' | '-' | '±';
/** A `for` counter that is a candidate to be stored as an integer (see `integerCounter`). */
type Counter = { decl: ts.VariableDeclaration; name: string; step: number; bound: { rel: '<' | '<=' | '>' | '>='; E: ts.Expression }; ini?: IntRange; line?: number; f64?: string; saturates?: Direction | false };
/** 2^53: the integer from which `x + 1` in f64 no longer changes `x` (see `saturable`). */
const TWO53 = 2 ** 53;
const saturated = (direction: Direction): IntRange => ({ lo: -TWO53, hi: TWO53, saturates: true, direction });

/** TypeScript accepts undefined where `n` goes (a `return` of a `T | undefined` function, a variable or an optional parameter). */
function allowsUndefined(n: ts.Expression): boolean {
  let h: ts.Node = n;
  while (ts.isParenthesizedExpression(h.parent)) h = h.parent;
  const t = CHECKER?.getContextualType(h as ts.Expression);
  if (!t) return false;
  const types = t.isUnion() ? t.types : [t];
  return types.some((x) => (x.flags & ts.TypeFlags.Undefined) !== 0);
}

export class FnEmitter {
  lines: string[] = [];
  /** The classes of the file; `cls`: that of the member being emitted (the type of `this`); `ctor`: its ongoing constructor. */
  classes: Classes = new Map();
  cls?: Class;
  ctor?: CtorState;
  depth = 1;
  /**
   * `borrow`: an element of an array being iterated (an alias in JS): read-only, it is not stored. `alias`: a
   * borrow (`const r = rows[i]`, see `localBorrow`): a Rust reference to the object inside, the same one as in JS.
   */
  scopes: Map<string, { ty: Ty; param: boolean; borrow?: boolean; forLoop: number; moved?: ts.Node; alias?: Alias; deref?: boolean; cell?: 'cell' | 'ref'; integer?: IntRange; maybe?: ts.ElementAccessExpression }>[] = [new Map()];
  /**
   * In the body of a local function (closures.ts): the name under which each outer variable it captures is seen (its own,
   * or a hidden one if it does not name it). `deref` on a variable: it is a `&mut T` (a capture the function reassigns).
   */
  capVis?: Map<ts.Symbol, string>;
  /** Emitting a Promise.all task: it runs on another thread, with another stack (this one's limit is not passed to it, recursion.ts). */
  otherThread = false;

  /** Another emitter with the same functions and records (the body of a local function). */
  updated(sig: Sig, markFn?: Marker, thrower?: Thrower): FnEmitter {
    return new FnEmitter(this.sigs, this.records, sig, markFn, thrower);
  }

  /** The Rust code of the variable `name` as a place: `(*x)` if it is a `&mut` (a reassigned capture). */
  varRs(name: string, at?: ts.Node): string {
    const inf = this.info(name);
    if (inf?.cell) {
      // A variable in a shared cell (closures.ts) is not a Rust place: each site that writes it handles it separately.
      if (at) fail(at, 'TSN115', `"${name}" is shared with a function value (it lives in a shared cell) and cannot be used this way yet; copy it to a local variable first`);
      throw new Error(`internal: shared cell "${name}" used as a place`);
    }
    return inf?.deref ? `(*${ident(name)})` : ident(name);
  }
  /** Loops (and callbacks, which run several times) surrounding the emission point, from outside the current callback. */
  loopBase = 0;
  loopDepth(): number {
    return this.loopBase + this.targets.filter((d) => d.kind === 'loop').length;
  }
  /**
   * Arrays that cannot change while the callback of one of their methods or a for … of over their objects runs,
   * or while a borrow of a part of them lives (`alias`, only between `from` and `upTo`; `usage`: the borrow changes the
   * object, so the root is not even read).
   */
  frozen: { root: string; kind: 'reassign' | 'shrink' | 'all' | 'usage'; what: string; alias?: Alias }[] = [];
  /** Borrows of collection fields (fields.ts): the guards that are released after the last statement that uses the borrow. */
  release = new Map<ts.Statement, string[]>();
  /** Scope from which the current callback starts: its variables can be moved in a `return`. */
  cbScope = 0;
  /** Inside the branches of `?:`: a variable is not moved (only one branch runs). */
  inConditional = false;
  /** `x ?? d`: the call on the left returns an Option instead of panicking. */
  optionMode?: ts.Node;
  uid = 0;
  sigs: Map<string, Sig>;
  ret: Ty;
  self: Sig;
  records: Map<string, RecTy>;
  /** Only in the inference of writable parameters; in the final emission everything is already marked. */
  markFn?: Marker;
  targets: Target[] = [];
  /** JS labels (`a: b: for …`) pending for the statement about to be emitted. */
  labels: string[] = [];
  /** The `try`s surrounding the emission point, from outside in. */
  frames: Frame[] = [];
  /** Inside a callback: the frames from here on are its own (a `return` does not leave the outer ones). */
  cbBase = 0;
  /** Inside a sort comparator (a Rust closure): an error without a frame leaves the closure with `return Err`. */
  closure = false;
  /** The current comparator can throw (its closure returns Result). */
  closureThrows = false;
  /** The sort of the current comparator is inside a try: the limit error leaves the closure as an error. */
  closureInTry = false;
  /** `a[i]!` reads without a proven index: they are read as proven, with the index checked (see `index`). */
  checked = new Set<ts.Node>();
  /** Only in the inference: marks the function as throwing. */
  thrower?: Thrower;
  /** The innermost expression or statement being emitted: the site of an error created or propagating there (TSN_SITES). */
  node?: ts.Node;

  /** A JS global (`Number`, `Object`, `isNaN`…) that the file does not redefine. */
  global(e: ts.Expression, name: string): boolean {
    return ts.isIdentifier(e) && e.text === name && !this.lookup(name) && !this.sigs.has(name);
  }

  target(kind: Target['kind']): Target {
    const d = { labels: this.labels, rust: `'tsn_l${this.uid++}`, kind, nm: this.frames.length };
    this.labels = [];
    return d;
  }
  withTarget(d: Target, f: () => void) {
    this.targets.push(d);
    f();
    this.targets.pop();
  }

  constructor(sigs: Map<string, Sig>, records: Map<string, RecTy>, self: Sig, markFn?: Marker, thrower?: Thrower) {
    this.sigs = sigs;
    this.records = records;
    this.self = self;
    if (thrower) {
      EMITTED.add(self);
      FILE_SIGS.add(self);
    }
    this.ret = self.ret;
    this.markFn = markFn;
    this.thrower = thrower;
  }

  // ---- errors: throw, try/catch/finally ----

  /** An error leaving the function (or the closure of the current comparator). */
  escapes(real = true) {
    if (this.closure) {
      this.closureThrows = true;
      return;
    }
    if (this.self.throws && (this.self.real || !real)) return;
    if (!this.thrower) {
      if (this.self.throws) return;
      throw new Error('internal: a function that throws was not marked');
    }
    this.thrower(this.self, real);
  }

  /**
   * Rust code (of type `!`) that throws the error `err` (an expression of type TsnErr): it jumps to the nearest `catch` or
   * `finally`, or leaves the function with `return Err(…)`.
   */
  throws(err: string, site: boolean | ts.Node = true, real = true): string {
    // The site where the error is created, or through which it propagates (docs/crash-reporting.md); not in `throw e` nor when rethrowing
    // after a `finally`: the error already has its own, as in JS (the stack is that of where it was created).
    const s = site === false ? undefined : site === true ? (this.node && siteOf(this.node)) : siteOf(site);
    if (s) err = `(${err}).push_frame(${s})`;
    const m = this.frames[this.frames.length - 1];
    if (m?.kind === 'catch') return `break ${m.label} Some(${err})`;
    if (m?.kind === 'finally') {
      m.throws = true;
      return `{ ${m.ex} = Some(${err}); break ${m.label} 2_u32 }`;
    }
    this.escapes(real);
    return `return Err(${err})`;
  }

  /**
   * `x!` whose value JS immediately uses as an object (`x!.p`, `x!.m(…)`, `x!.p = v`, `x![i]`): if x is undefined or null,
   * JS throws a TypeError there, and natively the same one is thrown (Hermes's class and message, catchable). Gives the
   * Rust code (of type `!`) for each case, or undefined if `x!` goes elsewhere (in JS the undefined would carry on:
   * the documented panic) or if JS would evaluate something with side effects before throwing (the call arguments, the assigned
   * value, the index) that native code evaluates in a different order. `afterValue`: the check runs after the assigned
   * value is evaluated (a deferred borrow, fields.ts), as in JS, so the value may have side effects. `put`: the error is
   * that of the write of `=` itself (after the value in JS), not of a read on the way to it.
   */
  missingNonNull(nn: ts.Node, afterValue = false): { u: string; n: string; put?: boolean } | undefined {
    const climb = (h: ts.Node): [ts.Node, ts.Node | undefined] => {
      let p = h.parent;
      // (`a[i]!.m()`: the `!` does nothing in JS.)
      while (p && (ts.isParenthesizedExpression(p) || ts.isNonNullExpression(p))) {
        h = p;
        p = p.parent;
      }
      return [h, p];
    };
    const pure = (a: ts.Expression): boolean => {
      const x = stripParens(a);
      if (ts.isStringLiteral(x) || ts.isNoSubstitutionTemplateLiteral(x)) return true;
      if (ts.isArrayLiteralExpression(x)) return x.elements.every((el) => !ts.isSpreadElement(el) && pure(el));
      if (ts.isObjectLiteralExpression(x)) return x.properties.every((q) => ts.isPropertyAssignment(q) && pure(q.initializer));
      return this.noEffects(x);
    };
    const [h, p] = climb(nn);
    if (!p) return undefined;
    let msg: (actual: string) => string;
    let put = false;
    if (ts.isPropertyAccessExpression(p) && p.expression === h && !p.questionDotToken && ts.isIdentifier(p.name)) {
      const key = p.name.text;
      const [g, gp] = climb(p);
      const assigns = gp && ts.isBinaryExpression(gp) && gp.left === g && gp.operatorToken.kind === K.EqualsToken;
      if (gp && ts.isCallExpression(gp) && gp.expression === g && !gp.arguments.every(pure)) return undefined;
      if (assigns && !afterValue && !pure((gp as ts.BinaryExpression).right)) return undefined;
      put = assigns === true;
      msg = (actual) => `Cannot ${assigns ? 'set' : 'read'} property '${key}' of ${actual}`;
    } else if (ts.isElementAccessExpression(p) && p.expression === h && !p.questionDotToken) {
      const [g, gp] = climb(p);
      // Writing an element: the message carries the index as text (`Cannot set property '0' of undefined`), which is
      // computed when throwing (with a side-effect free index and value: JS evaluates them before the error).
      // (`x![j] += v` reads before writing: the error is the read one, below, before evaluating the value.)
      if (gp && ts.isBinaryExpression(gp) && gp.left === g && gp.operatorToken.kind === K.EqualsToken) {
        // (Even after the value: the message evaluates the index again, which the value could have changed.)
        if (!pure(p.argumentExpression) || !pure(gp.right)) return undefined;
        const ix = this.keepWith(p.argumentExpression, () => this.ex(p.argumentExpression));
        const text = ix.ty === 'f64' ? `tsn_f64_str(${ix.code})` : ix.ty === 'i32' ? ix.code : undefined;
        if (!text) return undefined;
        const err = (actual: string) => this.throws(`TsnErr::owned(TsnErrKind::TypeError, format!("Cannot set property '{}' of ${actual}", ${text}))`);
        return { u: err('undefined'), n: err('null'), put: true };
      }
      if (!pure(p.argumentExpression)) return undefined;
      msg = (actual) => `Cannot convert ${actual} value to object`;
    } else return undefined;
    const err = (actual: string) => this.throws(`TsnErr::new(TsnErrKind::TypeError, ${JSON.stringify(msg(actual))})`);
    return { u: err('undefined'), n: err('null'), put };
  }

  /** An expression returning Result<T, TsnErr> used as T: if it is an error, it is thrown. */
  /** `real`: the error may be something other than the stack error (see `reallyThrows`); by default, yes. */
  prop(code: string, real = true): string {
    // The body of a recursive function without Result (recursion.ts): the only thing that can fail here is the stack (from a call that is not
    // in the same mode), and it comes out as the marked panic up to the wrapper. An error of another kind takes it out of that mode
    // (in the next pass of the fixed point).
    if (this.self.panic) {
      if (real) this.escapes(true);
      return `match ${code} { Ok(tsn_ok) => tsn_ok, Err(tsn_e) => tsn_stack_panic(tsn_e) }`;
    }
    if (this.frames.length === 0) {
      this.escapes(real);
      return this.propSite(code);
    }
    return `match ${code} { Ok(tsn_ok) => tsn_ok, Err(tsn_e) => ${this.throws('tsn_e', true, real)} }`;
  }

  /**
   * A `Result` whose only possible error is the string length limit one (TSN_STR_MAX): inside a try, or
   * if the function already throws, a JS error like the others (prop); otherwise, it propagates with tsn_limit, the function does not become throwing
   * and stays `limit` (see TsnLimit and `catchLimit`).
   */
  propLimit(code: string): string {
    // It is not a `real` error (recursion.ts): the function can still be a value, and a recursive function without Result releases it
    // with tsn_stack_panic up to its wrapper. In the closure of a comparator of a sort inside a try it leaves the closure with
    // `?`, and the sort throws it; outside a try, it unwinds through the sort.
    if (this.frames.length > 0 || (this.closure ? this.closureInTry : this.self.throws)) return this.prop(code, false);
    this.limits();
    const s = this.node && siteOf(this.node);
    return s ? `tsn_limit(tsn_with_site(${code}, ${s}))` : `tsn_limit(${code})`;
  }

  /** The current function can release the limit error by unwinding (`Sig.limit`). */
  limits() {
    if (this.self.limit || this.self.panic) return;
    if (!this.thrower) throw new Error('internal: a function that can unwind with the string limit error was not marked');
    this.self.limit = true;
    CHANGE_LIMIT = true;
  }

  /**
   * A call to `sig`, which can release the limit error by unwinding: inside a try (or the closure of a
   * comparator) it is caught at the call (`wrapLimit`), so that the catch or the finally see it as in JavaScript;
   * outside, the unwinding continues, and the current function can release it too.
   */
  catchLimit(sig: Sig): boolean {
    if (!sig.limit || this.insideCatch > 0) return false;
    if (this.frames.length > 0 || (this.closure && this.closureInTry)) return true;
    this.limits();
    return false;
  }

  /** `code` (T, or Result<T> if `throws`) as Result<T>, with the error that propagates by unwinding. No exits inside. */
  wrapLimit(code: string, throws: boolean): string {
    return throws ? `tsn_catch(|| ${code}).and_then(|tsn_r| tsn_r)` : `tsn_catch(|| ${code})`;
  }

  /**
   * The already written call `code` to `sig` (T, or Result<T> if it throws), without arguments that can exit (`?`, `break`):
   * with its error propagated, and catching the limit error that propagates by unwinding inside a try.
   */
  completedCall(n: ts.Node, sig: Sig, code: string, real = reallyThrows(sig)): string {
    if (this.catchLimit(sig)) {
      if (escapesClosure(code)) fail(n, 'TSN118', 'an argument of this call can throw, and the call can throw the string length error while unwinding: compute the argument into a local first');
      return this.prop(this.wrapLimit(code, sig.throws === true), sig.throws ? real : false);
    }
    return sig.throws ? this.prop(code, real) : code;
  }

  /** `(code)?` adding to the error the site of the current node (the call it propagates through). */
  propSite(code: string): string {
    const s = this.node && siteOf(this.node);
    return s ? `tsn_with_site(${code}, ${s})?` : `(${code})?`;
  }

  /** `return` (with the value already in Rust code): goes through the surrounding `finally`s first, from nearest to farthest. */
  emitReturn(value?: string): string {
    for (let i = this.frames.length - 1; i >= this.cbBase; i--) {
      const m = this.frames[i];
      if (m.kind !== 'finally') continue;
      m.ret = true;
      return value === undefined ? `break ${m.label} 1_u32` : `{ ${m.rv} = Some(${value}); break ${m.label} 1_u32 }`;
    }
    if (this.cb) return value === undefined ? `break ${this.cb.label}` : `break ${this.cb.label} ${value}`;
    if (this.self.throws && !this.self.panic) return `return Ok(${value ?? '()'})`;
    return value === undefined ? 'return' : `return ${value}`;
  }

  /** `break`/`continue` towards `d`: goes through the `finally`s in between first. */
  jumpTo(op: 'break' | 'continue', d: Target): string {
    for (let i = this.frames.length - 1; i >= d.nm; i--) {
      const m = this.frames[i];
      if (m.kind !== 'finally') continue;
      let k = m.jumps.findIndex((x) => x.op === op && x.d === d);
      if (k < 0) k = m.jumps.push({ op, d }) - 1;
      return `break ${m.label} ${3 + k}_u32`;
    }
    return `${op} ${d.rust}`;
  }

  /**
   * `throw new RangeError("…")` (or `Error`, `TypeError`… with or without `new`, with a literal message or without one) and
   * `throw e` (the error of a `catch`). Throwing anything else is TSN009.
   */
  throwStmt(n: ts.ThrowStatement) {
    const x = stripParens(n.expression);
    if (ts.isIdentifier(x) && this.lookup(x.text) === 'err') {
      this.line(`${this.throws(`${ident(x.text)}.clone()`, false)};`);
      return;
    }
    if ((ts.isNewExpression(x) || ts.isCallExpression(x)) && ts.isIdentifier(x.expression)) {
      const cls = x.expression.text;
      if (cls === 'AggregateError' && this.global(x.expression, cls)) {
        fail(x, 'TSN049', 'AggregateError is not supported: it holds an array of errors (throw one error)');
      }
      if (ERROR_CLASSES.includes(cls) && this.global(x.expression, cls)) {
        this.line(`${this.throws(this.newError(x, cls), x)};`);
        return;
      }
      const ownField = ownError(this, x);
      if (ownField !== undefined) {
        this.line(`{ let tsn_e: TsnErr = ${ownField}; ${this.throws('tsn_e', x)}; }`);
        return;
      }
    }
    fail(n.expression, 'TSN009', 'only errors can be thrown: `throw new Error("…")`, `throw new RangeError("…")`, TypeError… with a literal message, or rethrow the caught error with `throw e`');
  }

  /** `new RangeError("…")` as a TsnErr value (only directly in a `throw`). */
  newError(x: ts.NewExpression | ts.CallExpression, cls: string): string {
    const args = x.arguments ?? [];
    if (args.length > 1) fail(args[1], 'TSN049', 'the options argument of an error (`{ cause }`) is not supported yet');
    if (args.length === 0) return `TsnErr::bare(TsnErrKind::${cls})`;
    const m = stripParens(args[0]);
    // A literal without lone surrogates or NUL: a &'static str. Any other (computed) string: a TsnStr.
    if ((ts.isStringLiteral(m) || ts.isNoSubstitutionTemplateLiteral(m)) && !/[\0\uD800-\uDFFF]/.test(m.text)) {
      return `TsnErr::new(TsnErrKind::${cls}, ${rsStr(m.text, m)})`;
    }
    const t = this.sumType(args[0]);
    if (t !== 'str') fail(args[0], 'TSN013', `the message of an error is a string, not ${tyName(t)} (use String(x) or a template)`);
    return `TsnErr::with(TsnErrKind::${cls}, ${this.want(args[0], 'str')})`;
  }

  /**
   * `try { … } catch (e) { … } finally { … }`. The error of a `catch` only allows `e instanceof C` and `throw e`
   * (TSN048); without `(e)`, the `catch` does not name it.
   */
  tryStmt(n: ts.TryStatement) {
    const id = this.uid++;
    let end: Extract<Frame, { kind: 'finally' }> | undefined;
    if (n.finallyBlock) {
      const rt = this.cb ? this.cb.ret : this.ret;
      end = { kind: 'finally', label: `'tsn_f${id}`, rv: `tsn_rv${id}`, ex: `tsn_ex${id}`, jumps: [], ret: false, throws: false };
      this.line('{');
      this.depth++;
      if (rt !== 'void') this.line(`let mut ${end.rv}: Option<${rustTy(rt)}> = None;`);
      this.line(`let mut ${end.ex}: Option<TsnErr> = None;`);
      this.line(`let tsn_c${id}: u32 = ${end.label}: {`);
      this.depth++;
      this.frames.push(end);
    }
    if (n.catchClause) {
      const label = `'tsn_t${id}`;
      this.line(`let tsn_e${id}: Option<TsnErr> = ${label}: {`);
      this.depth++;
      this.frames.push({ kind: 'catch', label });
      this.stmt(n.tryBlock);
      this.frames.pop();
      this.line('None');
      this.depth--;
      this.line('};');
      const v = n.catchClause.variableDeclaration;
      if (v && !ts.isIdentifier(v.name)) fail(v.name, 'TSN099', 'destructuring the caught error is not supported: write `catch (e)`');
      const name = v ? (v.name as ts.Identifier).text : undefined;
      this.line(name !== undefined ? `if let Some(${ident(name)}) = tsn_e${id} {` : `if tsn_e${id}.is_some() {`);
      this.scoped(() => {
        if (name !== undefined) this.declare(name, 'err');
        n.catchClause!.block.statements.forEach((s) => this.stmt(s));
      });
      this.line('}');
    } else {
      this.stmt(n.tryBlock);
    }
    if (!end) return;
    this.frames.pop();
    this.line('0_u32');
    this.depth--;
    this.line('};');
    this.stmt(n.finallyBlock!);
    // The pending completion is resumed (with the outer frames: it may go through another finally).
    const arms: string[] = [];
    if (end.ret) {
      const rt = this.cb ? this.cb.ret : this.ret;
      arms.push(rt === 'void' ? `1_u32 => { ${this.emitReturn()}; }` : `1_u32 => { let tsn_v = ${end.rv}.take().unwrap(); ${this.emitReturn('tsn_v')}; }`);
    }
    if (end.throws) arms.push(`2_u32 => { let tsn_v = ${end.ex}.take().unwrap(); ${this.throws('tsn_v', false)}; }`);
    end.jumps.forEach((s, k) => arms.push(`${3 + k}_u32 => { ${this.jumpTo(s.op, s.d)}; }`));
    if (arms.length) this.line(`match tsn_c${id} { ${arms.join(' ')} _ => {} }`);
    this.depth--;
    this.line('}');
  }

  /**
   * A callback does not assign an optional declared outside it (TSN054): TypeScript keeps what it narrowed before the
   * method call (`if (x !== undefined) { a.forEach(() => { x = undefined; }); x + 1 }` is f64 for TypeScript).
   */
  noNarrowOutside(name: string, at: ts.Node) {
    if (!this.cb) return;
    for (let i = this.scopes.length - 1; i >= 0; i--) {
      if (!this.scopes[i].has(name)) continue;
      if (i < this.cbScope) {
        fail(at, 'TSN054', `a callback cannot assign "${at.getText()}", an optional declared outside it: TypeScript keeps what it narrowed before the call (\`if (x !== undefined)\`) after the callback changed it; assign it after the call, or use a variable of the callback`);
      }
      return;
    }
  }

  /** `name` (an array) is written: if it is a parameter of this function, it becomes writable. */
  writes(name: string) {
    const inf = this.info(name);
    if (!inf?.param || !isArr(inf.ty) || inf.ty.mut) return;
    if (!this.markFn) throw new Error(`internal: parameter "${name}" was not marked as writable`);
    inf.ty = { ...inf.ty, mut: true };
    this.markFn(this.self, name);
  }

  /**
   * `name` (an Array, Map, Set or record parameter) changes: it becomes received by reference (`&mut`), and the caller sees the
   * change, as in JS. It is inferred with the same fixed point as the writable typed arrays.
   */
  writeObj(name: string) {
    const inf = this.info(name);
    if (!inf?.param || !(isList(inf.ty) || isMap(inf.ty) || isSet(inf.ty) || isRec(inf.ty) || isUni(inf.ty)) || inf.ty.mut) return;
    if (!this.markFn) throw new Error(`internal: parameter "${name}" was not marked as changed`);
    inf.ty = { ...inf.ty, mut: true };
    this.markFn(this.self, name);
  }

  /**
   * A change that replaces, removes or reorders the objects inside `e` (`ps[i] = {…}`, `ps.pop()`, `ps.sort(…)`,
   * `r.q = {…}`, `m.set(k, {…})` with object values). If `e` comes from a parameter, it is TSN046: the bridge writes the final
   * state into the same JS objects, position by position, and could not tell a moved object from a changed one.
   */
  fixedObjects(e: ts.Expression, at: ts.Node, what: string) {
    let r = root(e);
    let inf = r !== undefined ? this.info(r) : undefined;
    // A borrowed part (`const f = ps[0]; f.items.pop()`): the objects of its root.
    while (inf?.alias) {
      r = inf.alias.root;
      inf = r !== undefined ? this.info(r) : undefined;
    }
    if (!inf?.param) return;
    fail(at, 'TSN046', `${what} of the parameter "${r}", whose objects the caller may still hold: natively the bridge writes the final state back into the same JavaScript objects, position by position, so a parameter's objects can be changed in place and new ones added (push), but not replaced, removed or reordered; build a new array or object and return it`);
  }

  line(s: string) {
    this.lines.push('    '.repeat(this.depth) + s);
  }
  declare(name: string, ty: Ty, param = false, borrow = false) {
    this.scopes[this.scopes.length - 1].set(name, { ty, param, borrow, forLoop: this.loopDepth() });
  }
  info(name: string) {
    for (let i = this.scopes.length - 1; i >= 0; i--) {
      const t = this.scopes[i].get(name);
      if (t !== undefined) return t;
    }
    return undefined;
  }
  lookup(name: string): Ty | undefined {
    return this.info(name)?.ty;
  }

  /** An error created outside a `throw` (`const e = new Error("…")`): there are no error values yet (TSN049). */
  noErrorValue(n: ts.Node): never {
    return fail(n, 'TSN049', 'an error object can only be created directly in a `throw` (`throw new RangeError("…")`): errors cannot be stored, passed or returned yet');
  }

  /** A local array or parameter used as the base of an operation; parameters are read-only. */
  arrayBase(e: ts.Expression, mutate: boolean): { code: string; elem: Elem; pre: string } {
    const x = stripParens(e);
    // A field of a record or of an instance (`b.xs`, `layers[i].weight`, `this.counts`): the place itself.
    const place = this.typedPlace(x, mutate);
    if (place) return { code: place.base, elem: place.elem, pre: place.pre.join(' ') };
    // A tuple is read with tupleElement; only the write of an element gets here (unions.ts).
    if (isTup(this.recvType(x))) noTupleWrite(x);
    if (!ts.isIdentifier(x)) fail(e, 'TSN099', 'only arrays stored in a variable or a field can be indexed');
    const inf = this.info(x.text);
    if (!inf || !isArr(inf.ty)) fail(e, 'TSN013', `"${x.text}" is not an array`);
    this.notMoved(x);
    if (mutate) {
      this.writeAt(x.text, x);
      this.writes(x.text);
    }
    return { code: ident(x.text), elem: inf.ty.arr, pre: '' };
  }

  /** `typedPlace` of an argument: the borrow of an instance field lives for the duration of the call `n` (fields.ts). */
  placeInCall(x: ts.Expression, mutate: boolean, n: ts.Node, prevPre: string[]): { base: string; elem: Elem } | undefined {
    const prev = this.fieldRegion;
    this.fieldRegion = n;
    try {
      const l = this.typedPlace(x, mutate);
      if (l) prevPre.push(...l.pre);
      return l;
    } finally {
      this.fieldRegion = prev;
    }
  }

  /**
   * A typed array that is a field (`b.xs`, `layers[i].weight`, `this.counts`) or a borrow (`const xs = b.xs`): the Rust
   * place (with the indices and the borrow of an instance field in `pre`). Writing it changes its root (`mutates`).
   */
  typedPlace(x: ts.Expression, mutate: boolean): { base: string; elem: Elem; pre: string[] } | undefined {
    const isAlias = ts.isIdentifier(x) && this.info(x.text)?.alias !== undefined;
    if (!isAlias && !((ts.isPropertyAccessExpression(x) || ts.isElementAccessExpression(x)) && (isPlace(x) || fieldRoot(this, x)))) return undefined;
    const t = this.recvType(x);
    if (!isArr(t)) return undefined;
    if (mutate) this.mutates(x, 'elem');
    const pre: string[] = [];
    return { base: this.place(x, pre, mutate), elem: t.arr, pre };
  }

  /**
   * Temporary borrows of a collection field used as a value (`[...this.items]`): their code carries the marker
   * `tsn_ptN` (a Rust comment); if it reaches the emitted lines, its statement is checked (fields.ts) when the function ends.
   */
  fieldMarks = new Map<string, ts.PropertyAccessExpression>();
  markField(n: ts.PropertyAccessExpression): string {
    const k = `tsn_pt${this.uid++}`;
    this.fieldMarks.set(k, n);
    return k;
  }
  verifyMarks() {
    if (this.fieldMarks.size === 0) return;
    const everything = this.lines.join('\n');
    for (const [k, n] of this.fieldMarks) if (everything.includes(`/*${k}*/`)) verifyTemporal(n);
  }
  /** The code that runs while the borrow of a collection field taken by `place` lives (fields.ts), if known. */
  fieldRegion?: ts.Node;
  /** Arguments already evaluated before the borrow of a collection field (fields.ts, `borrowExpr`). */
  preEvaluated: ts.Node[] = [];
  /** Deferred borrows (fields.ts, `borrowExpr`): the lines that take them, right before writing. */
  deferred?: string[];
  /**
   * Chains that use a borrowed element of a collection field (`this.m.get(k)?.length`, `this.m.get(k)!.push(x)`):
   * the field (its node) and the whole chain, during which its borrow lives (fields.ts, `borrowInChain`).
   */
  strings = new Map<ts.Node, ts.Node>();
  /** The borrow of each field of `strings` (by node: what is already in the `ex` cache stays valid). */
  stringBorrows = new Map<ts.Node, StringBorrow>();
  /**
   * `f` (the code of `n`) inside the borrow of a collection field if `n` is a chain that uses one of its elements
   * (fields.ts, `borrowedString`): the element is a reference into the field, which must stay borrowed.
   */
  withChain(n: ts.Expression, f: () => string): string {
    const node = borrowedString(this, n);
    if (!node || this.strings.has(node)) return f();
    this.forgetString(n, node);
    this.strings.set(node, n);
    let code: string;
    try {
      code = f();
    } finally {
      this.strings.delete(node);
      this.forgetString(n, node);
    }
    const p = this.stringBorrows.get(node);
    return p ? `{ ${stringLines(p)} ${code} }` : code;
  }
  /**
   * Removes from the `ex` cache what lies between `n` and the field `node` (and what `n` receives whole): what is emitted outside
   * the chain (when looking at the type of a receiver) takes its own borrow, and what is emitted inside uses the chain's,
   * which is not valid outside it.
   */
  forgetString(n: ts.Node, node: ts.Node) {
    const erase = (x: ts.Node) => {
      if (x === node) return;
      this.cache.delete(x);
      ts.forEachChild(x, erase);
    };
    erase(n);
  }
  /**
   * `this.xs.push(a)`, `this.m.set(k, v)`, `this.s.add(x)`: the arguments are evaluated (in `pre`, in order) before
   * borrowing the field, so they can read it (`this.m.set(k, (this.m.get(k) ?? 0) + 1)`). As in JS, which already has the object,
   * as long as it is not replaced (fields.ts). Only on the field itself (`this.f`, `x.f`), not on a part of it.
   */
  /** `f` with the collection field borrows deferred (fields.ts): returns their lines, to take them when writing. */
  deferredLines<R>(f: () => R): { r: R; lines: string[] } {
    const prevs = this.deferred;
    const lines: string[] = [];
    this.deferred = lines;
    try {
      return { r: f(), lines };
    } finally {
      this.deferred = prevs;
    }
  }
  /**
   * `f` with the deferred borrows off: what it evaluates on the way to the target (an index, a key) reads fields with
   * borrows of its own that end inside it; only the field being written is borrowed at the write.
   */
  undeferred<R>(f: () => R): R {
    const prevs = this.deferred;
    this.deferred = undefined;
    try {
      return f();
    } finally {
      this.deferred = prevs;
    }
  }
  withEvalAhead(n: ts.CallExpression, recvE: ts.Expression, name: string, f: () => Ex): Ex {
    const pre: string[] = [];
    const before = this.preEvaluated.length;
    if (!this.evalAhead(n, recvE, name, pre)) return f();
    try {
      const r = f();
      return { ...r, code: `{ ${pre.join(' ')} ${r.code} }` };
    } finally {
      for (const a of n.arguments) this.substitutes.delete(a);
      this.preEvaluated.length = before;
    }
  }
  evalAhead(n: ts.CallExpression, recvE: ts.Expression, name: string, pre: string[]): boolean {
    const cc = collectionField(this, recvE);
    if (!cc) return false;
    const r = stripParens(cc.recv);
    if (!(r.kind === K.ThisKeyword || (ts.isIdentifier(r) && isCls(this.info(r.text)?.ty)))) return false;
    const t = cc.field.ty;
    const types: Ty[] | undefined =
      isList(t) && (name === 'push' || name === 'unshift') ? n.arguments.map(() => t.list)
      : isMap(t) && name === 'set' ? [t.map, t.val]
      : isMap(t) && name === 'delete' ? [t.map]
      : isSet(t) && (name === 'add' || name === 'delete') ? [t.set]
      : undefined;
    if (!types || n.arguments.length !== types.length || n.arguments.some((a) => ts.isSpreadElement(a) || ts.isArrowFunction(a) || ts.isFunctionExpression(a))) return false;
    n.arguments.forEach((a, i) => {
      const v = `tsn_h${this.uid++}`;
      pre.push(`let ${v}: ${rustTy(types[i])} = ${this.value(a, types[i])};`);
      this.substitutes.set(a, { code: shared(types[i]) ? `${v}.clone()` : v, ty: types[i] });
      this.preEvaluated.push(a);
    });
    return true;
  }
  /** `place` with the borrow of a collection field limited to `region` (the block of an operation). */
  placeIn(x: ts.Expression, pre: string[], mut: boolean, region: ts.Node): string {
    const prev = this.fieldRegion;
    this.fieldRegion = region;
    try {
      return this.place(x, pre, mut);
    } finally {
      this.fieldRegion = prev;
    }
  }
  /**
   * A read inside a collection field that yields a value (`this.items[i]`, `this.pos.x`, `this.items.length`,
   * `this.m.size`): the borrow lives only in its block. undefined if `n` is not that.
   */
  readField(n: ts.Expression): Ex | undefined {
    if (!(ts.isPropertyAccessExpression(n) || ts.isElementAccessExpression(n)) || collectionField(this, n) || !fieldRoot(this, n)) return undefined;
    const b = stripParens(n.expression);
    const tb = this.recvType(b);
    if (ts.isPropertyAccessExpression(n) && !(isRec(tb) || (n.name.text === 'length' && isList(tb)) || (n.name.text === 'size' && (isMap(tb) || isSet(tb))))) return undefined;
    if (ts.isElementAccessExpression(n) && !isList(tb)) return undefined;
    // Without a proven index: the optional read (`readOption`, with the same borrow) and the substitute for its use.
    if (ts.isElementAccessExpression(n) && !this.inRange(n)) return undefined;
    const pre: string[] = [];
    if (ts.isPropertyAccessExpression(n) && !isRec(tb)) {
      const base = this.placeIn(b, pre, false, n);
      return { code: `{ ${pre.join(' ')} ${n.name.text === 'length' ? `${base}.len() as i32` : `${base}.size()`} }`, ty: 'i32' };
    }
    const t = ts.isPropertyAccessExpression(n) ? field(tb as RecTy, n.name).ty : (tb as ListTy).list;
    // An object (a record, an array) is a part of the field: it takes the general path (a temporary borrow).
    if (isObj(t)) return undefined;
    const place = this.placeIn(n, pre, false, n);
    return { code: `{ ${pre.join(' ')} ${place}${isCopy(t) ? '' : '.clone()'} }`, ty: t };
  }

  /** Current callback (inside its body, `return` leaves the callback) and the write boundary of a comparator. */
  cb?: Callback;
  /** Inside a sort comparator: variables declared in scopes below this index are not written. */
  boundary?: number;

  /** `name` is written: inside a sort comparator, only if it is a variable of the comparator itself (TSN034). */
  writeAt(name: string, at: ts.Node) {
    if (this.boundary === undefined) return;
    for (let i = this.scopes.length - 1; i >= 0; i--) {
      if (this.scopes[i].has(name)) {
        if (i < this.boundary) {
          fail(at, 'TSN034', `a sort comparator cannot write "${name}", which is declared outside it: the number and order of comparator calls differ between engines; compute it before or after sorting`);
        }
        return;
      }
    }
  }

  /**
   * The steps of a place from its root variable: the name of each record field, and null at the first step that is not
   * one (an index, `get`/`find`/`at`, an array property…), which in Rust borrows the whole object.
   */
  path(e: ts.Expression): (string | null)[] {
    const x = stripParens(e);
    if (ts.isNonNullExpression(x)) return this.path(x.expression);
    if (partCall(x)) return [...this.path((x.expression as ts.PropertyAccessExpression).expression), null];
    if (ts.isPropertyAccessExpression(x) || ts.isElementAccessExpression(x)) {
      const b = this.path(x.expression);
      if (b.includes(null)) return b;
      // (The declared type, without emitting anything: this runs inside the emission of an identifier.)
      return ts.isPropertyAccessExpression(x) && isRec(this.declaredType(x.expression)) ? [...b, x.name.text] : [...b, null];
    }
    return [];
  }

  /** `n` (a variable) is not used after being stored in another object (it was moved). */
  notMoved(n: ts.Identifier) {
    const mv = this.info(n.text)?.moved;
    if (mv !== undefined && mv !== n) {
      fail(n, 'TSN017', `"${n.text}" was stored in another object at line ${mv.getSourceFile().getLineAndCharacterOfPosition(mv.getStart()).line + 1} (in JavaScript both would be the same object, natively it moved): it cannot be used after that; store a new object, or use it before`);
    }
  }

  /** Something changes the object through the borrow `a`: it becomes `&mut` (in the inference; in the final emission it already is). */
  aliasMut(a: Alias) {
    if (a.mut) return;
    if (!this.markFn) throw new Error(`internal: the borrow "${a.decl.name.getText()}" was not marked as changed`);
    a.mut = true;
    ALIAS_MUT.add(a.decl);
    aliasChanged = true;
  }

  /** TSN095: the root `r` of the borrow `a` is changed, moved or (with a borrow that changes the object) read at `at`. */
  clash(at: ts.Node, r: string, a: Alias, what: 'changed' | 'read' | 'moved'): never {
    const name = a.decl.name.getText();
    const end = a.sf.getLineAndCharacterOfPosition(a.upTo).line + 1;
    const why = what === 'read'
      ? `"${name}" changes that object, so natively it holds it exclusively and "${r}" cannot even be read meanwhile; read what you need from "${r}" before declaring "${name}", or write through \`${a.src.getText().slice(0, 40)}\` instead of "${name}"`
      : `natively "${name}" is a reference into "${r}", which cannot ${what === 'moved' ? 'be moved' : 'change'} while it is in use; use "${name}" before this, or index again (\`${a.src.getText().slice(0, 40)}\`) after it`;
    return fail(at, 'TSN095', `"${r}" is ${what} here while "${name}" (${a.src.getText().slice(0, 40)}, line ${lineOf(a.decl)}) is still in use (until line ${end}): in JavaScript "${name}" is the same object as that part of "${r}"; ${why}`);
  }

  /**
   * `const r = <part>` (`rows[i]`, `c.min`, `m.get(k)!`, `a.find(cb)!`, `a.at(i)!`, `this.rows[i]`, another borrow): in
   * JS, `r` is the same object. Natively, a reference (`&T`, or `&mut T` if something changes it through `r`) that lives
   * until the last statement of its block that uses `r`; meanwhile its root does not change, is not moved, and (if `r` changes
   * the object) is not read: TSN095. With a collection field of an instance as root, its borrow (fields.ts) lives as long,
   * and whatever runs meanwhile is checked like any field borrow (TSN065). true if it declared `r`.
   */
  localBorrow(d: ts.VariableDeclaration, isConst: boolean): boolean {
    if (!ts.isIdentifier(d.name) || !d.initializer) return false;
    const ini = stripParens(d.initializer);
    const name = d.name.text;
    if (!(isPart(ini) || (ts.isIdentifier(ini) && this.info(ini.text)?.alias))) return false;
    const t = this.recvType(ini);
    if (t === undefined || !isObj(t) || isOpt(t)) return false;
    if (d.type && !tyEq(tyOfAnnotation(d.type, this.records), t)) return false;
    // Parts of an optional (`r.q!.x`): not yet (TSN017, as before).
    for (let x: ts.Expression = ini; ts.isPropertyAccessExpression(x) || ts.isElementAccessExpression(x) || ts.isNonNullExpression(x); x = stripParens(x.expression)) {
      if (!ts.isNonNullExpression(x) && isOpt(this.declaredType(x))) return false;
      if (ts.isNonNullExpression(x) && !partCall(stripParens(x.expression))) return false;
    }
    const vs = d.parent.parent;
    if (!ts.isVariableStatement(vs) || !ts.isBlock(vs.parent)) return false;
    const rootField = fieldRoot(this, ini);
    const r = rootField ? undefined : root(ini);
    if (!rootField) {
      const inf = r !== undefined ? this.info(r) : undefined;
      if (!inf || isOpt(inf.ty) || isCls(inf.ty) || !isObj(inf.ty)) return false;
    }
    const block = vs.parent.statements;
    if (!isConst) {
      const re = block.slice(block.indexOf(vs) + 1).map((st) => findReassignment(st, name)).find((x) => x !== undefined);
      if (re) fail(ini, 'TSN017', `"${name}" would be ${ini.getText().slice(0, 60)} itself (the same object in JavaScript), and it is reassigned at line ${lineOf(re)}: declare it with const, or use another variable for the other object`);
    }
    // How long it lives: the last statement of the block that names `r` (a loop or a callback, as a whole).
    const sym = CHECKER?.getSymbolAtLocation(d.name);
    const uses = (n: ts.Node): boolean =>
      (ts.isIdentifier(n) && n !== d.name && n.text === name && (!sym || CHECKER!.getSymbolAtLocation(n) === sym)) || ts.forEachChild(n, (c) => (uses(c) ? true : undefined)) === true;
    const i0 = block.indexOf(vs);
    let latest = i0;
    for (let k = i0 + 1; k < block.length; k++) if (uses(block[k])) latest = k;
    const mut = ALIAS_MUT.has(d);
    const alias: Alias = { decl: d, src: ini, root: r, mut, from: d.end, upTo: block[latest].end, sf: d.getSourceFile() };
    const pre: string[] = [];
    let place: string;
    if (rootField) {
      place = this.placeIn(ini, pre, mut, vs);
      verifyAlive(this, ini, mut, block.slice(i0 + 1, latest + 1));
      const guards = pre.map((l) => /^let (?:mut )?(tsn_g\d+) =/.exec(l)?.[1]).filter((g): g is string => g !== undefined);
      this.release.set(block[latest], [...(this.release.get(block[latest]) ?? []), ...guards]);
    } else if (!mut && containsPartCall(ini)) {
      // `m.get(k)!`, `a.find(cb)!`: the element that is in the collection (the root does not change while it lives).
      // (For a non-Copy object they give a reference; for a Copy record, its value, which does not change while it lives.)
      const v = this.ex(ini);
      place = isCopy(t) ? v.code : `(*${v.code})`;
    } else {
      place = this.place(ini, pre, mut);
    }
    for (const l of pre) this.line(l);
    this.line(`let ${ident(name)}: &${mut ? 'mut ' : ''}${rustTy(t)} = &${mut ? 'mut ' : ''}${place};`);
    this.declare(name, t);
    this.info(name)!.alias = alias;
    if (r !== undefined) this.frozen.push({ root: r, kind: mut ? 'usage' : 'all', what: `the life of "${name}"`, alias });
    return true;
  }

  /**
   * An object (array, record, Map, Set) that is stored (in a variable, an element, a field, an argument of push…)
   * must be new: a literal, a call or a method that creates one. A variable or a part of another object
   * (`p.items`, `a[i]`, `a.find(cb)!`) would be the same object under two names in JavaScript; natively, a copy.
   */
  noAlias(e: ts.Expression) {
    let x: ts.Expression = e;
    while (ts.isParenthesizedExpression(x)) x = x.expression;
    // `x ?? d` and `x!` store x (or d): in JS, the same object.
    if (ts.isBinaryExpression(x) && x.operatorToken.kind === K.QuestionQuestionToken) {
      this.noAlias(x.left);
      this.noAlias(x.right);
      return;
    }
    if (ts.isNonNullExpression(x) && ts.isIdentifier(stripParens(x.expression))) {
      this.noAlias(x.expression);
      return;
    }
    if (ts.isConditionalExpression(x)) {
      const previous = this.inConditional;
      this.inConditional = true;
      try {
        this.noAlias(x.whenTrue);
        this.noAlias(x.whenFalse);
      } finally {
        this.inConditional = previous;
      }
      return;
    }
    // A local variable stored elsewhere (`m.push(row)`, `const b = a`) is moved: in JS both names
    // would be the same object, so the variable can no longer be used afterwards (nor be moved inside a loop).
    const inf0 = ts.isIdentifier(x) && x === stripParens(e) ? this.info(x.text) : undefined;
    if (ts.isIdentifier(x) && this.info(x.text)?.alias) {
      const a = this.info(x.text)!.alias!;
      fail(e, 'TSN017', `"${x.text}" is ${a.src.getText().slice(0, 60)} itself (line ${lineOf(a.decl)}), not a copy: stored here, JavaScript would hold the same object in two places; store a new one (an object literal, slice(), map(…))`);
    }
    if (ts.isIdentifier(x) && inf0 && isObj(inf0.ty) && !inf0.param && !inf0.borrow && !this.inConditional) {
      for (const c of this.frozen) if (c.alias && c.root === x.text && isAlive(x, c.alias)) this.clash(x, x.text, c.alias, 'moved');
      if (this.loopDepth() > inf0.forLoop) {
        fail(e, 'TSN017', `"${x.text}" is stored here inside a loop (or a callback) but declared outside it: in JavaScript every pass would store the same object; declare it inside the loop, or store a new one`);
      }
      if (inf0.moved !== undefined && inf0.moved !== x) {
        fail(x, 'TSN017', `"${x.text}" was already stored in another object: in JavaScript both would hold the same object; store a new one`);
      }
      inf0.moved = x;
      return;
    }
    if (ts.isIdentifier(x) && isArr(this.lookup(x.text))) {
      fail(e, 'TSN017', `the array "${x.text}" cannot be copied or aliased: create a new one with new Float64Array(n) / new Int32Array(n) or with a function`);
    }
    if (ts.isIdentifier(x) && isRec(this.lookup(x.text))) {
      fail(e, 'TSN017', `the record "${x.text}" cannot be copied or aliased (in JavaScript both names would be the same object): create a new one with an object literal { … } or with a function`);
    }
    if (ts.isIdentifier(x) && isObj(this.lookup(x.text))) {
      fail(e, 'TSN017', `"${x.text}" (${tyName(this.lookup(x.text)!)}) cannot be copied or aliased (in JavaScript both names would be the same object): create a new one (a literal, slice(), new Map(m)…) or with a function`);
    }
    if (isPart(x)) {
      const t = this.recvType(x);
      if (isObj(t)) {
        fail(e, 'TSN017', `"${x.getText()}" is part of another object (${tyName(t!)}): stored here it would be the same object in JavaScript and a copy in native code; create a new one (an object literal, slice(), map(…)), or read its fields`);
      }
    }
  }

  /** A parameter (or a part of it, or an element being iterated) is not returned: the caller would have an alias. */
  noReturnParam(e: ts.Expression) {
    const x = stripParens(e);
    if (ts.isConditionalExpression(x)) {
      this.noReturnParam(x.whenTrue);
      this.noReturnParam(x.whenFalse);
      return;
    }
    if (ts.isIdentifier(x) && this.info(x.text)?.param) {
      fail(x, 'TSN017', `the parameter "${x.text}" cannot be returned: create a new ${isRec(this.lookup(x.text)) ? 'record' : 'array'}`);
    }
    let r = root(x);
    let inf = r !== undefined ? this.info(r) : undefined;
    // A borrow (or a part of it): what counts is the root it comes from.
    let borrowed = false;
    while (inf?.alias) {
      borrowed = true;
      if (inf.alias.root === undefined) fail(x, 'TSN017', `"${x.getText()}" is part of an object kept in a field of an instance: returned, the caller would get the same object in JavaScript and a copy in native code; create a new one`);
      r = inf.alias.root;
      inf = this.info(r);
    }
    if (inf && (inf.param || inf.borrow) && (isPart(x) || inf.borrow || borrowed)) {
      fail(x, 'TSN017', `"${x.getText()}" is ${inf.param ? `part of the parameter "${r}"` : `an element of the array being iterated`}: returned, the caller would get the same object in JavaScript and a copy in native code; create a new one`);
    }
  }

  /**
   * A write into the object the place `e` comes from (its root variable): an element or a field (`elem`), something that
   * can shorten the array (`shrink`: pop, shift, splice, length) or the variable itself (`reassign`). An
   * Array/Map/Set/record parameter becomes received by reference (see `writeObj`); typed arrays become writable (`writes`).
   */
  mutates(e: ts.Expression, kind: 'elem' | 'shrink' | 'reassign', at: ts.Node = e, from?: Alias) {
    if (kind !== 'reassign') this.noOptionalMutation(e, at);
    const r = root(e);
    if (r === undefined) return;
    const inf = this.info(r);
    if (!inf) return;
    this.writeAt(r, at);
    // Through a borrow: it changes the object of its root (which becomes changed, if it is a parameter).
    if (inf.alias) {
      if (kind === 'reassign' && ts.isIdentifier(stripParens(e))) fail(at, 'TSN017', `"${r}" is ${inf.alias.src.getText().slice(0, 60)} itself (the same object in JavaScript): it cannot be reassigned; use another variable`);
      this.aliasMut(inf.alias);
      this.mutates(inf.alias.src, kind === 'reassign' ? 'elem' : kind, at, inf.alias);
    }
    if (inf.borrow && kind !== 'reassign') {
      fail(at, 'TSN046', `"${r}" is an element of the array being iterated: in JavaScript it is the same object as the element, natively a borrowed copy; it is read-only here (write \`a[i]…\` by index after the loop, or build a new object)`);
    }
    // An Array/Map/Set/record parameter that changes becomes received by reference (see writeObj).
    if (inf.param && isObj(inf.ty) && !isArr(inf.ty) && kind !== 'reassign') {
      // With a default value (`xs: T[] = []`), the signature is optional: the bridge does not write back an optional.
      if (isOpt(this.self.params.find((p) => p.name === r)?.ty)) {
        fail(at, 'TSN099', `"${r}" has a default value: a parameter with a default value cannot be changed yet (natively the bridge does not write back optional parameters); copy it into a local (\`const local = [...${r}]\`) or drop the default`);
      }
      this.writeObj(r);
    }
    for (const c of this.frozen) {
      if (c.root !== r) continue;
      if (c.alias) {
        if (c.alias === from || !isAlive(at, c.alias) || !overlaps(this.path(e), this.path(c.alias.src))) continue;
        this.clash(at, r, c.alias, 'changed');
      }
      if (c.kind === 'all' || (c.kind === 'shrink' && kind !== 'elem') || (c.kind === 'reassign' && kind === 'reassign')) {
        fail(at, 'TSN051', `"${r}" cannot be ${kind === 'reassign' ? 'reassigned' : kind === 'shrink' ? 'shortened' : 'written'} inside ${c.what}: JavaScript and native code would visit different elements; change it before or after`);
      }
    }
  }

  /** The declared (unnarrowed) type of a place: a variable, a field, an element, `x!`. */
  declaredType(x: ts.Expression): Ty | undefined {
    x = stripParens(x);
    if (ts.isIdentifier(x)) return this.substitutes.get(x)?.ty ?? this.lookup(x.text);
    if (ts.isNonNullExpression(x)) return this.declaredType(x.expression);
    let b = ts.isPropertyAccessExpression(x) || ts.isElementAccessExpression(x) ? this.declaredType(x.expression) : undefined;
    if (isOpt(b)) b = b.opt;
    if (ts.isPropertyAccessExpression(x) && isRec(b)) return b.fields.find((f) => f.name === x.name.text)?.ty;
    if (ts.isPropertyAccessExpression(x) && isUni(b)) return b.vars.flatMap((r) => r.fields).find((f) => f.name === x.name.text)?.ty;
    if (ts.isElementAccessExpression(x) && isList(b)) return b.list;
    return undefined;
  }

  /**
   * Changing an object through an optional (`x!.push(1)`, `x.push(1)` after `if (x)`, `p.items!.length = 0`) not yet:
   * native code would have to borrow the present value to write it (TSN099).
   */
  noOptionalMutation(e: ts.Expression, at: ts.Node) {
    for (let x = stripParens(e); ; ) {
      if (!this.substitutes.has(x) && isOpt(this.declaredType(x))) {
        fail(at, 'TSN099', `"${x.getText()}" is optional (${tyName(this.declaredType(x)!)}): changing the object through it is not supported yet; build the new value and assign it (\`x = [...(x ?? []), v]\`), or keep a non-optional local`);
      }
      if (this.substitutes.has(x) && !this.substitutesMut.has(x)) fail(at, 'TSN099', '`?.` can change the object only after `m.get(k)` (`m.get(k)?.push(x)`): write `if (x !== undefined)` around a non-optional local');
      if (ts.isPropertyAccessExpression(x) || ts.isElementAccessExpression(x) || ts.isNonNullExpression(x)) x = stripParens(x.expression);
      else break;
    }
  }

  /**
   * `a[i]` is an element: the compiler proves it (indices.ts) or the index is a literal into a tuple. Without a proof, the
   * read cannot panic: it gives the JS result (`untestedRead`) or it is TSN135.
   */
  inRange(n: ts.ElementAccessExpression): boolean {
    if (INDICES?.inRange(n)) return true;
    // `a[i]!`: the program asserts the element exists. It is read as a proven one, and the index is checked: out of
    // range, Hermes's TypeError if JS immediately uses it as an object, or XTR's (`assertion`), never a panic.
    if (this.asserted(n)) {
      this.checked.add(n);
      return true;
    }
    return false;
  }

  /** `a[i]!` (with or without parentheses) on an Array, a typed array or a string. */
  asserted(n: ts.ElementAccessExpression): boolean {
    if (n.questionDotToken || ts.isOptionalChain(n)) return false;
    let h: ts.Node = n;
    while (h.parent && ts.isParenthesizedExpression(h.parent)) h = h.parent;
    if (!h.parent || !ts.isNonNullExpression(h.parent)) return false;
    const t = this.baseType(n.expression);
    return isList(t) || isArr(t) || t === 'str';
  }

  /** The type of the base of `a[i]` without going through `inRange` (avoids coming back here). */
  baseType(e: ts.Expression): Ty | undefined {
    try {
      return this.keepWith(e, () => this.recvType(e));
    } catch (err) {
      if (err instanceof CompileError) return undefined;
      throw err;
    }
  }

  /** The assertion `x!` with no value outside the places where Hermes throws: an XTR TypeError with the expression and the line. */
  assertion(nn: ts.Node): { u: string; n: string } {
    const x = ts.isNonNullExpression(nn) ? nn.expression : nn;
    const t = x.getText();
    const what = `${t.length > 60 ? `${t.slice(0, 60)}…` : t}!`;
    const sf = nn.getSourceFile();
    const loc = `${sf.fileName.split('/').pop()}:${sf.getLineAndCharacterOfPosition(nn.getStart()).line + 1}`;
    const err = (actual: string) => this.throws(`tsn_err_assert(${rustStr(`XTR: non-null assertion failed: ${what} is ${actual} (${loc})`)})`);
    return { u: err('undefined'), n: err('null') };
  }

  /**
   * A TypeScript narrowing that a call may have undone: a field or an element (TypeScript keeps it after
   * calling a method that changes it), or a variable that a local function reassigns.
   */
  unstable(n: ts.Expression): boolean {
    let x: ts.Expression = n;
    while (ts.isParenthesizedExpression(x) || ts.isNonNullExpression(x)) x = x.expression;
    if (ts.isPropertyAccessExpression(x) || ts.isElementAccessExpression(x)) return true;
    return ts.isIdentifier(x) && reassignedByLocal(x);
  }

  /**
   * A narrowing that a call may have undone. If there is a call to code of the file between the check and the
   * read and JavaScript would give another value (`exact`: the other variant of a union reads undefined; an optional number reads
   * NaN), TSN136. Otherwise, the XTR TypeError just in case (Rust code of type `!`); when the value is used as an object
   * (`this.left.v`), JavaScript also throws a TypeError.
   */
  unstableNarrowed(n: ts.Expression, actual: string, exact: boolean): string {
    if (exact && undoneByCall(n)) {
      const t = n.getText();
      fail(n, 'TSN136', `TypeScript narrowed ${t} before a call that may change it (here it would be ${actual}), and JavaScript would then read ${actual === 'not the variant TypeScript narrowed it to' ? 'undefined from the other variant' : 'undefined'} where native code has no such value: copy it to a local before the call (\`const v = ${t};\`) and use the local, or check it again after the call`);
    }
    return this.narrowedFailure(n, actual);
  }

  /**
   * A call to a function value (`code`) of a type whose values can be a recursive function (recursion.ts): if the stack
   * runs out inside, the closure exits with the marked panic; here it is caught and thrown as the RangeError, which a `catch` sees,
   * as in JavaScript. Inside a recursive function without Result it is not needed: the panic continues up to its wrapper. `closure`: in
   * the closure of a comparator (the error leaves it with `?`).
   */
  catchValue(n: ts.Node, code: string, t: FnTy, closure = false): string {
    if (!this.catches(t) || this.insideCatch > 0) return code;
    // The call goes inside a closure: nothing in it can leave the function (`?`, `return`,
    // `break`). That happens if an argument throws: in that case, it goes into a local first.
    if (escapesClosure(code)) {
      fail(n, 'TSN118', 'an argument of this call can throw, and the function value may be a recursive function (which can run out of stack): compute the argument into a local first');
    }
    const caught = `tsn_stack_catch(|| ${code})`;
    return closure ? `(${caught})?` : this.prop(caught, false);
  }

  /** A call to a value of type `t` is caught (`catchValue`). */
  catches(t: FnTy): boolean {
    return !this.self.panic && stackValue(rustTy(t));
  }

  /** Inside the arguments of a call that is caught: what is inside does not need to be caught (`g(f(x))`). */
  insideCatch = 0;

  /** The XTR TypeError of a narrowing that does not hold (Rust code of type `!`). */
  narrowedFailure(n: ts.Node, actual: string): string {
    const t = n.getText();
    const what = t.length > 60 ? `${t.slice(0, 60)}…` : t;
    const sf = n.getSourceFile();
    const loc = `${sf.fileName.split('/').pop()}:${sf.getLineAndCharacterOfPosition(n.getStart()).line + 1}`;
    return this.throws(`tsn_err_assert(${rustStr(`XTR: ${what} is ${actual} here, although TypeScript narrowed it: a call changed it after the check (${loc})`)})`);
  }

  /** The index `e` as `Option<usize>`: None if in JS it is not an element index (negative, non-integer, NaN…). */
  indexOpt(e: ts.Expression): string {
    let x: ts.Expression = e;
    while (ts.isParenthesizedExpression(x)) x = x.expression;
    if (ts.isPrefixUnaryExpression(x) && x.operator === K.MinusToken && ts.isNumericLiteral(x.operand)) fail(e, 'TSN018', 'negative index');
    if (!isLit(x) && (this.withInteger(x) || this.ex(x).ty === 'f64')) {
      const asInt = this.integer(x, false, true);
      if (asInt) return `usize::try_from(${asInt.code}).ok()`;
    }
    const sum = this.sumI32(x);
    if (sum !== undefined) return `tsn_fidx_opt(${sum})`;
    if (!isLit(x) && this.ex(x).ty === 'f64') return `tsn_fidx_opt(${this.want(e, 'f64')})`;
    return `usize::try_from(${this.want(e, 'i32')}).ok()`;
  }

  /** The unconverted index `e`, to check a write: an i64 (`f: false`) or an f64. */
  rawIndex(e: ts.Expression): { code: string; f: boolean } {
    let x: ts.Expression = e;
    while (ts.isParenthesizedExpression(x)) x = x.expression;
    if (ts.isPrefixUnaryExpression(x) && x.operator === K.MinusToken && ts.isNumericLiteral(x.operand)) fail(e, 'TSN018', 'negative index');
    if (!isLit(x) && (this.withInteger(x) || this.ex(x).ty === 'f64')) {
      const asInt = this.integer(x, false, true);
      if (asInt) return { code: asInt.code, f: false };
    }
    const sum = this.sumI32(x);
    if (sum !== undefined) return { code: sum, f: true };
    if (!isLit(x) && this.ex(x).ty === 'f64') return { code: this.want(e, 'f64'), f: true };
    return { code: `(${this.want(e, 'i32')} as i64)`, f: false };
  }

  /** TSN135: an unproven read whose JS `undefined` has no exact substitute here. */
  noSubstitute(n: ts.Expression, why?: string, read?: ts.ElementAccessExpression): never {
    const shortFmt = (x: string) => (x.length > 40 ? `${x.slice(0, 40)}…` : x);
    const l = read ?? (n as ts.ElementAccessExpression);
    const a = shortFmt(l.expression.getText());
    const i = shortFmt(l.argumentExpression.getText());
    const what = this.recvType(l.expression) === 'str' ? 'string' : 'array';
    const subject = read ? `"${n.getText()}" holds ${a}[${i}], which may be outside the ${what} (undefined in JavaScript),` : `${a}[${i}] may be outside the ${what} (JavaScript then reads undefined),`;
    return fail(n, 'TSN135', `${subject} ${why ? `and ${why}` : 'and the value is used where native code cannot reproduce undefined'}: give a default (\`${a}[${i}] ?? d\`), check the index so the compiler sees it (\`if (${i} >= 0 && ${i} < ${a}.length)\`, an early \`return\` when it is outside, or a \`for\` loop bounded by \`${a}.length\`), or declare the variable \`T | undefined\``);
  }

  /**
   * `a[i]`, `s[i]` without a proven index (see `inRange`): the JS result where native code can produce it, depending on
   * how the value is used (indices.ts). Returns undefined where the read does not change (`a[i] ?? d`, `a[i] === undefined`,
   * `a[i]?.x`: these are resolved by `optionalAccess`, which also checks the range; they only get here as a type probe).
   */
  untestedRead(n: ts.ElementAccessExpression, elem: Ty, expected?: Ty): Ex | undefined {
    if (n.questionDotToken || ts.isOptionalChain(n)) return undefined;
    {
      const x = stripParens(n.argumentExpression);
      if (ts.isPrefixUnaryExpression(x) && x.operator === K.MinusToken && ts.isNumericLiteral(x.operand)) fail(n.argumentExpression, 'TSN018', 'negative index');
    }
    let h: ts.Node = n;
    while (ts.isParenthesizedExpression(h.parent)) h = h.parent;
    const p = h.parent;
    if (ts.isBinaryExpression(p) && p.left === h && (p.operatorToken.kind === K.QuestionQuestionToken || p.operatorToken.kind === K.QuestionQuestionEqualsToken)) return undefined;
    if (ts.isBinaryExpression(p) && (p.operatorToken.kind === K.EqualsEqualsEqualsToken || p.operatorToken.kind === K.ExclamationEqualsEqualsToken)) {
      const other = stripParens(p.left === h ? p.right : p.left);
      if (other.kind === K.NullKeyword || (ts.isIdentifier(other) && other.text === 'undefined')) return undefined;
    }
    if ((ts.isPropertyAccessExpression(p) || ts.isElementAccessExpression(p)) && p.expression === h && p.questionDotToken) return undefined;
    const t = this.recvType(n.expression);
    const copy = t === 'str' || isArr(t) || isCopy(elem) || shared(elem);
    const option = () => this.readOption(n, copy);
    // An element that can already be undefined (`(T | undefined)[]`): out of range is another undefined, exact.
    if (isOpt(elem)) return { ...this.flatten(option(), elem, !copy, n), noNarrowing: true };
    // It goes somewhere TypeScript accepts undefined (`return a[i]` from a `T | undefined` function, an optional
    // parameter…): the undefined as is.
    if (copy && (expected === undefined || isOpt(expected) || tyEq(expected, elem) || (isRow(elem) && tyEq(expected, elem.row))) && allowsUndefined(n)) return { ...this.flatten(option(), elem, false, n), noNarrowing: true };
    // Used immediately as an object in an Array of objects: the element itself (a place), or the JS TypeError.
    const [hh, pp] = climbUse(n);
    if (isList(t) && !copy && hh === n && pp && (ts.isPropertyAccessExpression(pp) || ts.isElementAccessExpression(pp)) && pp.expression === n) {
      const missing = this.missingNonNull(n);
      if (!missing) return this.noSubstitute(n, 'JavaScript would evaluate the rest of the expression before its TypeError');
      if (!this.noEffects(n.expression)) return this.noSubstitute(n, 'the array expression has side effects');
      const b = this.ex(n.expression).code;
      return { code: `${b}[match ${this.indexOpt(n.argumentExpression)}${within(`(${b})`)} { Some(tsn_k) => tsn_k, None => ${missing.u} }]${shared(elem) ? '.clone()' : ''}`, ty: elem };
    }
    if (!copy) return this.noSubstitute(n);
    return this.substitute(n, elem, expected, option, () => this.noSubstitute(n));
  }

  /** `a[i]` as `Option<T>` (of `&T` if `copy` is false): None if the index is not that of an element. */
  readOption(n: ts.ElementAccessExpression, copy = true): string {
    const t = this.recvType(n.expression);
    const idx = this.indexOpt(n.argumentExpression);
    if (t === 'str') return `(match ${this.strSlice(n.expression)} { tsn_u => ${idx}.filter(|&tsn_k| tsn_k < tsn_u.len()).map(|tsn_k| TsnStr::from_slice(&tsn_u[tsn_k..tsn_k + 1])) })`;
    if (isArr(t)) {
      const b = this.arrayBase(n.expression, false);
      return `{ ${b.pre} ${idx}.and_then(|tsn_i| ${b.code}.get(tsn_i)).map(|tsn_e| ${readElem(b.elem, '*tsn_e')}) }`;
    }
    // Inside a collection field of an instance: with its borrow, only in this block (fields.ts).
    if (copy && fieldRoot(this, n.expression) && !collectionField(this, n)) {
      const pre: string[] = [];
      const base = this.placeIn(n.expression, pre, false, n);
      return `{ ${pre.join(' ')} let tsn_b = &${base}; ${idx}.and_then(|tsn_i| tsn_b.get(tsn_i)).cloned() }`;
    }
    // The array is evaluated before the index (as in JS) and outside the closure (it can throw or jump).
    return `{ let tsn_b = &(${this.ex(n.expression).code}); ${idx}.and_then(|tsn_i| tsn_b.get(tsn_i))${copy ? '.cloned()' : ''} }`;
  }

  /**
   * `const v = a[i]` (or a `let` that does not change) with an unproven index and a number, boolean or string element: in JS
   * `v` can be undefined. It is stored as `Option<T>` and each of its uses gets the exact substitute from `substitute`
   * (or TSN135 at that use). Returns whether it declared it.
   */
  /** The reads whose use is being examined (see `substitute`). */
  inUse = new Set<ts.Node>();

  maybeLocal(d: ts.VariableDeclaration, isConst: boolean): boolean {
    if (!ts.isIdentifier(d.name) || !d.initializer || !INDICES) return false;
    const ini = stripParens(d.initializer);
    if (!ts.isElementAccessExpression(ini) || ini.questionDotToken || ts.isOptionalChain(ini)) return false;
    const t = this.recvType(ini.expression);
    const elem: Ty | undefined = t === 'str' ? 'str' : isArr(t) ? elemVal(t.arr) : isList(t) ? t.list : undefined;
    if (!(elem === 'f64' || elem === 'i32' || elem === 'bool' || elem === 'str')) return false;
    // With type `T | undefined` (without null) too: TypeScript narrows it to T because of the assignment, and it is not.
    const annotated = d.type ? tyOfAnnotation(d.type, this.records) : elem;
    const ty = isOpt(annotated) && annotated.u && !annotated.n ? annotated.opt : annotated;
    if (!(ty === elem || (ty === 'f64' && elem === 'i32'))) return false;
    if (this.inRange(ini) || usedInOtherFunction(d) || (!isConst && INDICES.written(d))) return false;
    const conv = ty !== elem ? '.map(|tsn_v| tsn_v as f64)' : '';
    this.declare(d.name.text, ty);
    this.info(d.name.text)!.maybe = ini;
    this.line(`let ${ident(d.name.text)}: Option<${rustTy(ty)}> = ${this.readOption(ini)}${conv};`);
    return true;
  }

  /**
   * The JS value of a `T | undefined` (`option()`, an `Option<T>` of a scalar or a string) that TypeScript believes is
   * `T`, depending on its use (indices.ts): an optional where `undefined` fits; `NaN` where a number is converted with ToNumber
   * (`undefined` and `NaN` give the same there); false in a condition; `"undefined"` in a concatenation; Hermes's
   * TypeError if used as an object; `===` compares the optionals. Otherwise, `no()` (TSN135).
   */
  substitute(n: ts.Expression, elem: Ty, expected: Ty | undefined, option: () => string, no: (why?: string) => never): Ex {
    // (A row where its optional record is expected: the optional row, which `want` copies.)
    if (isOpt(expected) && (tyEq(expected.opt, elem) || (isRow(elem) && tyEq(expected.opt, elem.row)))) return { ...this.flatten(option(), elem, false, n), noNarrowing: true };
    const numeric = elem === 'f64' || elem === 'i32';
    const [h, p] = climbUse(n);
    // `a[i] + b[j]`: the use of each one looks at the type of the other, which comes back to this one; there its type is enough (the sum of two
    // numbers or of two strings, which is what the real use gives).
    if (this.inUse.has(n)) {
      if (numeric) return { code: `(match ${option()} { Some(tsn_v) => tsn_v as f64, None => tsn_nan() })`, ty: 'f64' };
      if (elem === 'str') return { code: `(match ${option()} { Some(tsn_v) => tsn_v, None => TsnStr::from_str("undefined") })`, ty: 'str' };
      return no();
    }
    this.inUse.add(n);
    let usage: ReturnType<typeof readUsage>;
    try {
      usage = readUsage(n, numeric, (e) => this.sumType(e) === 'str');
    } finally {
      this.inUse.delete(n);
    }
    if (usage === 'cmp') {
      if (!(numeric || elem === 'bool' || elem === 'str')) return no();
      // With a number that is never undefined, `undefined === x` is false, like `NaN === x`. With another that can be
      // (another read, an optional), the two optionals are compared (`undefined === undefined`).
      let other = stripParens((p as ts.BinaryExpression).left === h ? (p as ts.BinaryExpression).right : (p as ts.BinaryExpression).left);
      while (ts.isNonNullExpression(other) || ts.isParenthesizedExpression(other)) other = other.expression;
      // (The type of the other side may come back to this read: `a[i]! < b[j]!`; meanwhile, this one counts as a number.)
      let maybe = (ts.isElementAccessExpression(other) && !this.inRange(other)) || (ts.isIdentifier(other) && !!this.info(other.text)?.maybe);
      if (!maybe) {
        this.inUse.add(n);
        try {
          maybe = isOpt(this.keepWith(other, () => this.ex(other).ty));
        } finally {
          this.inUse.delete(n);
        }
      }
      if (numeric && !maybe) return { code: `(match ${option()} { Some(tsn_v) => tsn_v as f64, None => tsn_nan() })`, ty: 'f64' };
      if (numeric) return { code: `${option()}.map(|tsn_v| tsn_v as f64)`, ty: tyOptional('f64', true, false, n), noNarrowing: true };
      return { ...this.flatten(option(), elem, false, n), noNarrowing: true };
    }
    if (usage === 'num' || usage === 'num-store' || (usage === 'cond' && numeric)) {
      if (usage === 'num-store' && !isArr(this.recvType((stripParens((p as ts.BinaryExpression).left) as ts.ElementAccessExpression).expression))) return no('storing undefined into an Array element is not the same as storing NaN');
      if (expected === 'i32') {
        // Direct operand of a bitwise operator (`a[i] | 0`, `a[i] ^ x`, `~a[i]`): ToInt32(undefined) is 0, like NaN.
        const bits = p && ((ts.isBinaryExpression(p) && BITS_OP.has(p.operatorToken.kind)) || (ts.isPrefixUnaryExpression(p) && p.operator === K.TildeToken));
        if (bits && elem === 'i32') return { code: `${option()}.unwrap_or(0)`, ty: 'i32' };
        return no('it is used where an i32 is needed (JavaScript would turn undefined into 0 only after the arithmetic)');
      }
      // In a numeric operation `undefined` is `NaN` (ToNumber), and as a condition both are false.
      return { code: `(match ${option()} { Some(tsn_v) => tsn_v as f64, None => tsn_nan() })`, ty: 'f64' };
    }
    if (usage === 'cond' && elem === 'bool') return { code: `${option()}.unwrap_or(false)`, ty: 'bool' };
    if (usage === 'cond' && elem === 'str') return { code: `${option()}.unwrap_or_else(TsnStr::new)`, ty: 'str' };
    if (usage === 'text' && (numeric || elem === 'bool' || elem === 'str')) {
      // In a string (`'x' + a[i]`, a template): the text "undefined", like JS ToString.
      const v = elem === 'str' ? 'tsn_v' : elem === 'bool' ? 'TsnStr::from_str(if tsn_v { "true" } else { "false" })' : 'tsn_f64_str(tsn_v as f64)';
      return { code: `(match ${option()} { Some(tsn_v) => ${v}, None => TsnStr::from_str("undefined") })`, ty: 'str' };
    }
    if (usage === 'obj' && h === n) {
      const missing = this.missingNonNull(n);
      if (!missing) return no('JavaScript would evaluate the rest of the expression before its TypeError');
      return { code: `(match ${option()} { Some(tsn_v) => tsn_v, None => ${missing.u} })`, ty: elem };
    }
    return no();
  }

  /**
   * The index as a usize to compare it with the length: a negative integer (`as usize` sign-extends) or an f64 that
   * is not an index give a value ≥ any length. (`as usize` instead of `usize::try_from`: measured 25 % faster
   * in a lookup table.)
   */
  indexUsize(e: ts.Expression): string {
    const x = stripParens(e);
    if (!isLit(x) && (this.withInteger(x) || this.ex(x).ty === 'f64')) {
      const asInt = this.integer(x, false, true);
      if (asInt) return `((${asInt.code}) as usize)`;
    }
    const sum = this.sumI32(x);
    if (sum !== undefined) return `tsn_fidx_opt(${sum}).unwrap_or(usize::MAX)`;
    if (!isLit(x) && this.ex(x).ty === 'f64') return `tsn_fidx_opt(${this.want(e, 'f64')}).unwrap_or(usize::MAX)`;
    return `((${this.want(e, 'i32')}) as usize)`;
  }

  /**
   * `base`: the already taken place of the array (`place`), from which the length of an `a[i]!` is read. Without it the
   * receiver would be evaluated again, and on a collection field that requests the field again while its mutable borrow is taken
   * (`this.#f[i]!.push(v)`): the «RefCell already mutably borrowed» panic.
   */
  index(e: ts.Expression, base?: string): string {
    const acc = e.parent;
    if (acc && ts.isElementAccessExpression(acc) && acc.argumentExpression === e && this.checked.has(acc)) {
      let nn: ts.Node = acc;
      while (nn.parent && ts.isParenthesizedExpression(nn.parent)) nn = nn.parent;
      nn = nn.parent!;
      const t = this.baseType(acc.expression);
      const len = base !== undefined ? `${base}.len()` : t === 'str' ? `(${this.strSlice(acc.expression)}).len()` : `(${this.ex(acc.expression).code}).len()`;
      const err = this.missingNonNull(nn) ?? this.assertion(nn);
      // (The length outside the closure: its code can throw, `m[i]![j]!`.)
      return `{ let tsn_l: usize = ${len}; let tsn_k: usize = ${this.indexUsize(e)}; if tsn_k < tsn_l { tsn_k } else { ${err.u} } }`;
    }
    let x: ts.Expression = e;
    while (ts.isParenthesizedExpression(x)) x = x.expression;
    if (ts.isPrefixUnaryExpression(x) && x.operator === K.MinusToken && ts.isNumericLiteral(x.operand)) {
      fail(e, 'TSN018', 'negative index');
    }
    // An index with an integer counter (`a[i]`, `a[i - 1]`, `a[n - 1 - i]`): the exact integer, without going through f64.
    if (!isLit(x) && (this.withInteger(x) || this.ex(x).ty === 'f64')) {
      const asInt = this.integer(x, false, true);
      if (asInt) return `((${asInt.code}) as usize)`;
    }
    // `a[i - 1]`, `a[i + j]` with i32: in JS the sum is an exact number (it does not wrap); here too, in f64.
    const sum = this.sumI32(x);
    if (sum !== undefined) return `tsn_fidx(${sum})`;
    // An f64 index (a `let i = 0` counter): an exact non-negative integer; otherwise, in JS it would be another property (undefined).
    if (!isLit(x) && this.ex(x).ty === 'f64') return `tsn_fidx(${this.want(e, 'f64')})`;
    return `(${this.want(e, 'i32')}) as usize`;
  }
  /**
   * `i - 1`, `i + j`, `n - k - 1` with i32 operands (and integer literals), without `| 0`: in JS the result is an exact
   * number (|sum| < 2^53), which can leave the i32 range. Only as an index and in a comparison, where that exact
   * number is what counts: it is computed in f64, without wrapping, same as JS. Elsewhere it is still TSN021 (the value
   * would not fit in an i32). Returns the f64 code, or undefined if `x` does not have that form.
   */
  sumI32(x: ts.Expression): string | undefined {
    const leaves: ts.Expression[] = [];
    const shape = (e: ts.Expression): boolean => {
      e = stripParens(e);
      if (ts.isBinaryExpression(e) && (e.operatorToken.kind === K.PlusToken || e.operatorToken.kind === K.MinusToken)) return shape(e.left) && shape(e.right);
      leaves.push(e);
      return true;
    };
    const e0 = stripParens(x);
    if (!ts.isBinaryExpression(e0) || (e0.operatorToken.kind !== K.PlusToken && e0.operatorToken.kind !== K.MinusToken) || !shape(e0)) return undefined;
    const integer = (e: ts.Expression) => ts.isNumericLiteral(e) && Number.isInteger(Number(e.text)) && Math.abs(Number(e.text)) <= 2 ** 31;
    if (leaves.every(integer)) return undefined;
    for (const h of leaves) if (!integer(h) && this.valueType(h, 'i32') !== 'i32') return undefined;
    const code = (e: ts.Expression): string => {
      e = stripParens(e);
      if (ts.isBinaryExpression(e) && (e.operatorToken.kind === K.PlusToken || e.operatorToken.kind === K.MinusToken)) {
        return `(${code(e.left)} ${e.operatorToken.kind === K.PlusToken ? '+' : '-'} ${code(e.right)})`;
      }
      return integer(e) ? `${Number((e as ts.NumericLiteral).text)}_f64` : `(${this.want(e, 'i32')} as f64)`;
    };
    return code(e0);
  }

  // ---- `number` stored as an integer ----
  // `number` is an f64. A `for` counter bounded by `.length` (or another integer) is stored as an i64: as long as its
  // value is an integer of magnitude < 2^53, i64 and f64 give the same numbers, and the compiler proves it with the range of
  // each expression (`IntRange`). It is read as `(i as f64)` where a number is needed, and as an integer in indices and
  // comparisons, so an index loop costs the same as with i32.

  /** Some variable of `x` (without descending into calls or indices) is a number stored as an integer. */
  withInteger(x: ts.Expression): boolean {
    x = stripParens(x);
    if (ts.isIdentifier(x)) return !!this.info(x.text)?.integer && this.lookup(x.text) === 'f64';
    if (ts.isBinaryExpression(x)) return this.withInteger(x.left) || this.withInteger(x.right);
    if (ts.isPrefixUnaryExpression(x)) return this.withInteger(x.operand);
    return false;
  }

  /**
   * `x` as an exact integer (i64 code) with its range, or undefined if it cannot be proven: integer literals, i32 values,
   * integer counters and `+ - *` of them with |result| ≤ 2^53. With `value`, the result has to be the same number
   * in its sign too: no `-0` (a `-x` or a product that can give `-0` is not allowed); in an index or a comparison
   * `-0` and `0` are the same. With `index`, the final result (not the intermediate ones) can leave ±2^53: outside that
   * range f64 rounds it, but it is still negative or ≥ 2^53, which is not the index of any element in either case.
   */
  integer(x: ts.Expression, value: boolean, index = false): { code: string } & IntRange | undefined {
    x = stripParens(x);
    const inside = (r: IntRange) => Math.max(Math.abs(r.lo), Math.abs(r.hi)) <= (index ? 2 ** 62 : 2 ** 53);
    if (ts.isNumericLiteral(x)) {
      const v = Number(x.text);
      return Number.isInteger(v) && Math.abs(v) <= 2 ** 53 ? { code: `${v}_i64`, lo: v, hi: v } : undefined;
    }
    if (ts.isPrefixUnaryExpression(x) && x.operator === K.MinusToken) {
      const o = stripParens(x.operand);
      if (ts.isNumericLiteral(o)) {
        const v = Number(o.text);
        if (!Number.isInteger(v) || v > 2 ** 53 || (v === 0 && value)) return undefined;
        return { code: `(-${v}_i64)`, lo: -v, hi: -v };
      }
      const r = this.integer(o, value);
      if (!r || (value && r.lo <= 0 && r.hi >= 0)) return undefined;
      return { code: `(-${r.code})`, lo: -r.hi, hi: -r.lo };
    }
    if (ts.isIdentifier(x)) {
      const inf = this.info(x.text);
      if (inf?.integer && inf.ty === 'f64') return { code: this.readInt(x.text), lo: inf.integer.lo, hi: inf.integer.hi };
    }
    if (ts.isBinaryExpression(x) && [K.PlusToken, K.MinusToken, K.AsteriskToken].includes(x.operatorToken.kind)) {
      const k = x.operatorToken.kind;
      // A sum with a string is a concatenation.
      if (k === K.PlusToken && (this.sumType(x.left) === 'str' || this.sumType(x.right) === 'str')) return undefined;
      const l = this.integer(x.left, value);
      const r = l && this.integer(x.right, value);
      if (!l || !r) return undefined;
      let res: IntRange;
      if (k === K.PlusToken) res = { lo: l.lo + r.lo, hi: l.hi + r.hi };
      else if (k === K.MinusToken) res = { lo: l.lo - r.hi, hi: l.hi - r.lo };
      else {
        // `0 * -1` is -0 in JS: as a value, only products of non-negatives.
        if (value && (l.lo < 0 || r.lo < 0)) return undefined;
        const c = [l.lo * r.lo, l.lo * r.hi, l.hi * r.lo, l.hi * r.hi];
        res = { lo: Math.min(...c), hi: Math.max(...c) };
      }
      if (!inside(res)) return undefined;
      const op = k === K.PlusToken ? '+' : k === K.MinusToken ? '-' : '*';
      return { code: `(${l.code} ${op} ${r.code})`, ...res };
    }
    if (isLit(x) || ts.isBinaryExpression(x) || ts.isConditionalExpression(x)) return undefined;
    // An i32 value (a variable, `.length`, an element of an Int32Array, `x | 0`…): never -0.
    if (this.ex(x).ty !== 'i32') return undefined;
    const len = ts.isPropertyAccessExpression(x) && x.name.text === 'length';
    return { code: `(${this.want(x, 'i32')} as i64)`, lo: len ? 0 : -(2 ** 31), hi: 2 ** 31 - 1 };
  }

  /** `x` as an exact i32 if it is an expression with integer counters or `+ - *` of integers that fits in i32; otherwise, undefined. */
  integerI32(n: ts.Expression): string | undefined {
    const x = stripParens(n);
    const shape = ts.isBinaryExpression(x) ? [K.PlusToken, K.MinusToken, K.AsteriskToken].includes(x.operatorToken.kind) : this.withInteger(x);
    if (!shape) return undefined;
    const r = this.integer(x, true);
    if (!r || r.lo < -(2 ** 31) || r.hi > 2 ** 31 - 1) return undefined;
    return `((${r.code}) as i32)`;
  }

  /**
   * A numeric `let` that only changes with `++`, `--`, `+= 1`, `-= 1` or `= <integer literal>` (a counter): it is stored
   * as an i64 with the steps saturated at ±2^53, which is exactly what f64 does. Its values are integers in
   * [-2^53, 2^53], all exact in f64; in f64, `x + 1` is `x + 1` except at 2^53, where it rounds to 2^53 (2^53 + 1 does not
   * exist and the tie goes to even), and `x - 1` likewise at -2^53: `min(x + 1, 2^53)` and `max(x - 1, -2^53)` in i64.
   */
  saturable(d: ts.VariableDeclaration): Direction | false {
    if (!CHECKER || !ts.isIdentifier(d.name)) return false;
    const sym = CHECKER.getSymbolAtLocation(d.name);
    const scope = ts.findAncestor(d, (x) => ts.isFunctionLike(x) || ts.isSourceFile(x) || ts.isClassStaticBlockDeclaration(x));
    if (!sym || !scope) return false;
    const name = d.name.text;
    const es = (e: ts.Node) => {
      let x = e;
      while (ts.isParenthesizedExpression(x) || ts.isNonNullExpression(x)) x = x.expression;
      return ts.isIdentifier(x) && x.text === name && CHECKER!.getSymbolAtLocation(x) === sym;
    };
    const uses = (e: ts.Node): boolean => es(e) || ts.forEachChild(e, (c) => (uses(c) ? true : undefined)) === true;
    const integerLiteral = (e: ts.Expression) => {
      let x = stripParens(e);
      let sign = 1;
      if (ts.isPrefixUnaryExpression(x) && x.operator === K.MinusToken) [x, sign] = [stripParens(x.operand), -1];
      if (!ts.isNumericLiteral(x)) return false;
      const v = Number(x.text) * sign;
      return Number.isInteger(v) && Math.abs(v) <= TWO53 && !Object.is(v, -0);
    };
    let ok = true;
    let [raise, goesDown] = [false, false];
    const visit = (e: ts.Node): void => {
      if (!ok) return;
      if ((ts.isPrefixUnaryExpression(e) || ts.isPostfixUnaryExpression(e)) && (e.operator === K.PlusPlusToken || e.operator === K.MinusMinusToken)) {
        if (es(e.operand)) {
          if (e.operator === K.PlusPlusToken) raise = true;
          else goesDown = true;
          return;
        }
      } else if (ts.isBinaryExpression(e) && isAssignment(e.operatorToken.kind)) {
        const k = e.operatorToken.kind;
        if (es(e.left)) {
          const one = (k === K.PlusEqualsToken || k === K.MinusEqualsToken) && ts.isNumericLiteral(stripParens(e.right)) && Number((stripParens(e.right) as ts.NumericLiteral).text) === 1;
          if (!one && !(k === K.EqualsToken && integerLiteral(e.right))) ok = false;
          if (one && k === K.PlusEqualsToken) raise = true;
          if (one && k === K.MinusEqualsToken) goesDown = true;
          return;
        }
        // Inside a pattern (`[x, y] = …`): another write.
        if ((ts.isArrayLiteralExpression(stripParens(e.left)) || ts.isObjectLiteralExpression(stripParens(e.left))) && uses(e.left)) ok = false;
      } else if ((ts.isForOfStatement(e) || ts.isForInStatement(e)) && !ts.isVariableDeclarationList(e.initializer) && uses(e.initializer)) {
        ok = false;
      }
      ts.forEachChild(e, visit);
    };
    visit(scope);
    if (!ok) return false;
    return raise && goesDown ? '±' : goesDown ? '-' : '+';
  }

  /**
   * A step of a saturated counter (`x++`, `x -= 1`): the Rust code that changes it. If the counter only changes in one
   * direction, the step does not saturate (the read clamps, see `readInt`): `min(v + n, 2^53)` is the same as saturating at each
   * of the n steps, and the loop is left without the dependency on `min` (it can be vectorized). The i64 does not overflow: from
   * 2^53 it takes 2^63 − 2^53 steps, centuries at one step per nanosecond.
   */
  saturatedStep(name: string, op: '+' | '-', direction: Direction = '±'): string {
    if (direction === op) return `${name} ${op}= 1_i64`;
    return op === '+' ? `${name} = (${name} + 1_i64).min(${TWO53}_i64)` : `${name} = (${name} - 1_i64).max(-${TWO53}_i64)`;
  }

  /** The value (i64) of a number stored as an integer: a counter that only goes up or only goes down is clamped when read. */
  readInt(name: string): string {
    const s = this.info(name)?.integer?.direction;
    if (s === '+') return `${ident(name)}.min(${TWO53}_i64)`;
    if (s === '-') return `${ident(name)}.max(-${TWO53}_i64)`;
    return ident(name);
  }

  /**
   * The counter of a `for` that can be stored as an integer: `let i = <integer>` (a number), a condition with a
   * term `i < E`, `i <= E` (or `>`/`>=` when counting down) with E an integer, the step `i++`/`i--`/`i += k`/`i -= k` (k a positive integer
   * literal) in the direction of the bound, and no other write of `i` anywhere in the loop. Then `i` is always
   * between its initial value and E ± k: an exact integer. The conditions that depend on the types (the initial value and E
   * are integers) are checked when emitting (`varList`, `forStmt`).
   */
  integerCounter(n: ts.ForStatement): Counter | undefined {
    const list = n.initializer;
    if (!CHECKER || !list || !ts.isVariableDeclarationList(list) || !(list.flags & ts.NodeFlags.Let) || !n.condition || !n.incrementor) return undefined;
    const inc = stripParens(n.incrementor);
    let name: ts.Identifier | undefined;
    let step = 0;
    if ((ts.isPostfixUnaryExpression(inc) || ts.isPrefixUnaryExpression(inc)) && (inc.operator === K.PlusPlusToken || inc.operator === K.MinusMinusToken)) {
      const o = stripParens(inc.operand);
      if (ts.isIdentifier(o)) [name, step] = [o, inc.operator === K.PlusPlusToken ? 1 : -1];
    } else if (ts.isBinaryExpression(inc) && (inc.operatorToken.kind === K.PlusEqualsToken || inc.operatorToken.kind === K.MinusEqualsToken)) {
      const o = stripParens(inc.left);
      const r = stripParens(inc.right);
      const v = ts.isNumericLiteral(r) ? Number(r.text) : NaN;
      if (ts.isIdentifier(o) && Number.isInteger(v) && v > 0 && v <= 2 ** 31) [name, step] = [o, inc.operatorToken.kind === K.PlusEqualsToken ? v : -v];
    }
    if (!name) return undefined;
    const sym = CHECKER.getSymbolAtLocation(name);
    const decl = list.declarations.find((d) => ts.isIdentifier(d.name) && d.name.text === name!.text);
    if (!sym || !decl || !decl.initializer || CHECKER.getSymbolAtLocation(decl.name) !== sym) return undefined;
    // A local function or a function as a value that uses the counter receives it as an f64 (closures.ts).
    if (usedInOtherFunction(decl)) return undefined;
    const es = (e: ts.Node) => ts.isIdentifier(e) && e.text === name!.text && CHECKER!.getSymbolAtLocation(e) === sym;
    const uses = (e: ts.Node): boolean => es(e) || ts.forEachChild(e, (c) => (uses(c) ? true : undefined)) === true;
    // The other declarations in the list do not read `i` (they are emitted before knowing whether it is an integer).
    if (list.declarations.some((d) => d !== decl && uses(d))) return undefined;
    // The term of the condition that bounds `i`, in the direction of the step.
    const terms: ts.Expression[] = [];
    const part = (e: ts.Expression) => {
      e = stripParens(e);
      if (ts.isBinaryExpression(e) && e.operatorToken.kind === K.AmpersandAmpersandToken) {
        part(e.left);
        part(e.right);
      } else terms.push(e);
    };
    part(n.condition);
    let bound: Counter['bound'] | undefined;
    for (const t of terms) {
      if (!ts.isBinaryExpression(t)) continue;
      const op = t.operatorToken.kind;
      const [l, r] = [stripParens(t.left), stripParens(t.right)];
      let rel: '<' | '<=' | '>' | '>=' | undefined;
      let E: ts.Expression | undefined;
      const inv: Partial<Record<ts.SyntaxKind, '<' | '<=' | '>' | '>='>> = { [K.LessThanToken]: '>', [K.LessThanEqualsToken]: '>=', [K.GreaterThanToken]: '<', [K.GreaterThanEqualsToken]: '<=' };
      const dir: Partial<Record<ts.SyntaxKind, '<' | '<=' | '>' | '>='>> = { [K.LessThanToken]: '<', [K.LessThanEqualsToken]: '<=', [K.GreaterThanToken]: '>', [K.GreaterThanEqualsToken]: '>=' };
      if (es(l) && !uses(r)) [rel, E] = [dir[op], t.right];
      else if (es(r) && !uses(l)) [rel, E] = [inv[op], t.left];
      if (!rel || !E) continue;
      if ((step > 0) !== (rel === '<' || rel === '<=')) continue;
      bound = { rel, E };
      break;
    }
    if (!bound) return undefined;
    // No other write of `i`: not in the condition, nor in the body, nor in the step except the step itself.
    // `i` as the target of a write: itself, or inside a pattern (`[i, j] = …`, `({ i } = …)`); `a[i] = x` does not count.
    const target = (e: ts.Node): boolean => {
      let x = e;
      while (ts.isParenthesizedExpression(x) || ts.isNonNullExpression(x)) x = x.expression;
      if (es(x)) return true;
      if (ts.isArrayLiteralExpression(x)) return x.elements.some((el) => target(ts.isSpreadElement(el) ? el.expression : el));
      if (ts.isObjectLiteralExpression(x)) {
        return x.properties.some((p) => (ts.isShorthandPropertyAssignment(p) ? es(p.name) : ts.isPropertyAssignment(p) ? target(p.initializer) : ts.isSpreadAssignment(p) ? target(p.expression) : false));
      }
      if (ts.isBinaryExpression(x) && x.operatorToken.kind === K.EqualsToken) return target(x.left);
      return false;
    };
    const writes = (e: ts.Node): boolean => {
      if (e === inc) return false;
      if ((ts.isPrefixUnaryExpression(e) || ts.isPostfixUnaryExpression(e)) && (e.operator === K.PlusPlusToken || e.operator === K.MinusMinusToken) && target(e.operand)) return true;
      if (ts.isBinaryExpression(e) && isAssignment(e.operatorToken.kind) && target(e.left)) return true;
      if ((ts.isForOfStatement(e) || ts.isForInStatement(e)) && !ts.isVariableDeclarationList(e.initializer) && target(e.initializer)) return true;
      return ts.forEachChild(e, (c) => (writes(c) ? true : undefined)) === true;
    };
    if (writes(n.condition) || writes(n.statement) || writes(n.incrementor)) return undefined;
    return { decl, name: name.text, step, bound };
  }

  scoped(f: () => void) {
    this.scopes.push(new Map());
    this.depth++;
    const frozen = this.frozen.length;
    f();
    this.frozen.length = frozen;
    this.depth--;
    this.scopes.pop();
  }

  // ---- expressions ----

  want(n: ts.Expression, expected: Ty): string {
    // A number where an i32 is needed (`s.charAt(i)`, `new Float64Array(n - 1)`): exact if the compiler proves it is
    // an integer that fits in i32 (a bounded counter, `a.length - 1`…); then it is that integer.
    if (expected === 'i32') {
      const e = this.integerI32(n);
      if (e !== undefined) return e;
    }
    const r = this.ex(n, expected);
    // A row where its record is expected: a copy (JavaScript gets a new object, store.ts).
    {
      const c = rowAsRecord(r.code, r.ty, expected);
      if (c !== undefined) return c;
    }
    // A record of one variant where its union is expected (optional too): `U::Vk(value)`.
    {
      const u = isUni(expected) ? expected : isOpt(expected) && isUni(expected.opt) ? expected.opt : undefined;
      const w = u && aUnion(u, r);
      if (w !== undefined) return isOpt(expected) ? optSome(expected, w) : w;
    }
    // An i32 where an f64 (`number`) is expected: in JS both are the same number, and the conversion is exact.
    if (r.ty === 'i32' && (expected === 'f64' || (isOpt(expected) && expected.opt === 'f64'))) {
      const code = `(${r.code} as f64)`;
      return isOpt(expected) ? optConv(code, 'f64', expected, n) : code;
    }
    if (expected === 'i32' && r.ty === 'f64') {
      fail(n, 'TSN110', `this needs an integer (i32), and the compiler cannot prove that this number is one: JavaScript would convert it here (truncating, wrapping or throwing, depending on the method), and native code only takes exact integers. Use an integer the compiler can follow (a loop counter bounded by \`.length\`, \`a.length - 1\`, an Int32Array element), or convert explicitly with i32(x) (truncates towards zero, saturates)`);
    }
    if (isOpt(expected) && !tyEq(r.ty, expected) && (isOpt(r.ty) || assignable(r.ty, expected.opt))) {
      // A present value where undefined/null fits, or an optional with other states (T | undefined in T | null | undefined).
      return optConv(r.ref ? `(${r.code}).cloned()` : r.code, r.ty, expected, n);
    }
    if (isOpt(expected) && r.ref) return `(${r.code}).cloned()`;
    if (expected === 'bool' && isOpt(r.ty)) return this.truthiness(n, r);
    // A number or a string as a condition: JS ToBoolean (false for 0, -0, NaN or '').
    if (expected === 'bool' && (isNumeric(r.ty) || r.ty === 'str')) return truthinessOf(r.code, r.ty);
    // A table where a table is expected (a parameter or a result `Table<Coin>`): TSN152 reports it (store.ts), and its
    // key, which only a store field names, would make the types differ here for no other reason.
    if (isTable(expected) && isTable(r.ty)) return r.code;
    if (!assignable(r.ty, expected)) {
      if (expected === 'bool') fail(n, 'TSN013', `${tyName(r.ty)} is not a condition: it is always true in JavaScript; write the comparison you mean`);
      fail(n, 'TSN013', `expected ${tyName(expected)} but got ${tyName(r.ty)} (there is no implicit conversion${isNumeric(expected) ? ': use Number(x) or String(x)' : ''})`);
    }
    return r.code;
  }

  /**
   * An optional as a condition (`if (x)`, `!x`, `x && …`), with JS ToBoolean: false for undefined/null; otherwise a
   * boolean is its value, a number is false for 0, -0 and NaN, an empty string is false, and an object (record, class,
   * array, Map…) is always true.
   */
  truthiness(n: ts.Expression, r: Ex): string {
    const t = r.ty as OptTy;
    if (t.opt === 'bool') return `matches!(${r.code}, ${optPattern(t, 'true')})`;
    // An object, an instance or a function is always true: the condition is exact.
    if (isObj(t.opt) || isCls(t.opt) || isFn(t.opt)) return `(!${optIs(t, r.code, 'maybeNull')})`;
    // An optional number or string: false for undefined/null, and otherwise by the rules of its type (0, -0, NaN, '').
    if (isNumeric(t.opt) || t.opt === 'str') {
      const v = r.ref ? '(*tsn_x)' : 'tsn_x';
      return `(match ${r.code} { ${optPattern(t, 'tsn_x')} => ${truthinessOf(v, t.opt)}, _ => false })`;
    }
    return `(!${optIs(t, r.code, 'maybeNull')})`;
  }

  /** `undefined` or `null` as a value: they need a type that admits them (`T | undefined`, `T | null`). */
  nothing(n: ts.Expression, expected?: Ty): Ex {
    const which = n.kind === K.NullKeyword ? 'n' : 'u';
    const word = which === 'n' ? 'null' : 'undefined';
    if (isOpt(expected) && expected[which]) return { code: optNone(expected, which), ty: expected };
    if (expected !== undefined) return fail(n, 'TSN013', `${word} is not a ${tyName(expected)}: declare the type \`${tyName(isOpt(expected) ? expected.opt : expected)} | ${word}\``);
    return fail(n, 'TSN012', `the type of this ${word} is unknown: use it where a type allows it (\`const x: f64 | ${word} = ${word}\`)`);
  }

  /**
   * `a?.b`, `a?.m(…)`, `a?.[i]` (and longer chains, `a?.b.c`, `a?.b?.c`): if `a` is undefined or null, the whole chain
   * is undefined without evaluating the rest, as in JS; otherwise, the chain with the present value of `a`. `n` is the end of
   * the chain. Returns undefined if no `?.` in the chain follows an optional (then `?.` is a `.`).
   */
  optionalChain(n: ts.Expression, expected?: Ty, statement = false): Ex | undefined {
    let r: Ex | undefined;
    const code = this.withChain(n, () => (r = this.optionalChainBare(n, expected, statement))?.code ?? '');
    return r && { ...r, code };
  }

  optionalChainBare(n: ts.Expression, expected?: Ty, statement = false): Ex | undefined {
    const chainLinks: ts.Expression[] = [];
    for (let x: ts.Expression = n; ts.isOptionalChain(x); x = (x as ts.PropertyAccessExpression).expression) {
      if ((x as ts.PropertyAccessExpression).questionDotToken) chainLinks.unshift((x as ts.PropertyAccessExpression).expression);
      if (ts.isNonNullExpression(x)) break;
    }
    for (const rx of chainLinks) {
      if (this.substitutes.has(rx)) continue;
      // `a[i]?.x`: out of range, `a[i]` is undefined in JS and `?.` short-circuits the chain (not a panic).
      const r = this.optionalAccess(rx) ?? this.ex(rx);
      if (!isOpt(r.ty)) continue;
      const t = r.ty;
      const o = `tsn_o${this.uid++}`;
      const copy = isCopy(t.opt) || shared(t.opt);
      // `m.get(k)?.push(x)`: the chain changes the map's value, which is taken with get_mut (the same object, as in JS).
      this.substitutes.set(rx, { code: copy ? o : `(*${o})`, ty: t.opt });
      let gm: string | undefined;
      let e: Ex;
      try {
        gm = !copy && this.chainMutates(n, rx) ? this.getMutOptional(rx) : undefined;
        if (gm) this.substitutesMut.add(rx);
        // As a statement (`m.get(k)?.sort(cmp);`), the final call is emitted as a statement: its value is not used.
        e = statement && ts.isCallExpression(n)
          ? (this.optionalChain(n, undefined, true) ?? this.call(n, undefined, true))
          : ((this.indexInString === n ? this.optionalAccess(n) : undefined) ?? this.exUncached(n, isOpt(expected) ? expected.opt : expected));
      } finally {
        this.substitutes.delete(rx);
        this.substitutesMut.delete(rx);
      }
      const source = gm ?? (copy ? (shared(t.opt) ? `(${r.code}).clone()` : r.code) : r.ref ? r.code : `(${r.code}).as_ref()`);
      if (statement && ts.isCallExpression(n)) return { code: `{ match ${source} { ${optPattern(t, o)} => { ${e.code}; } _ => {} } }`, ty: 'void' };
      if (e.ty === 'void') return fail(n, 'TSN099', '`?.` on a call that returns nothing is not supported yet: write `if (x !== undefined) x.m(…)`');
      const end: OptTy = isOpt(e.ty) ? { opt: e.ty.opt, u: true, n: e.ty.n } : { opt: e.ty, u: true, n: false };
      const part = !isCopy(end.opt) && !shared(end.opt) && isPart(stripParens(n));
      const value = isOpt(e.ty) ? optConv(e.ref ? `(${e.code}).cloned()` : e.code, e.ty, end, n) : optSome(end, part ? `(${e.code}).clone()` : e.code);
      return { code: `(match ${source} { ${optPattern(t, o)} => ${value}, _ => ${optNone(end, 'u')} })`, ty: end };
    }
    return undefined;
  }

  /** Between `rx` and the end `n` of an optional chain there is a call that changes its receiver (`push`, `set`, `sort`…). */
  chainMutates(n: ts.Expression, rx: ts.Expression): boolean {
    for (let x: ts.Expression = stripParens(n); x !== rx; ) {
      if (ts.isCallExpression(x) && ts.isPropertyAccessExpression(x.expression)) {
        const t = this.recvType(x.expression.expression);
        if ((isList(t) && MUTATES_LIST.has(x.expression.name.text)) || ((isMap(t) || isSet(t)) && MUTATES_COLLECTION.has(x.expression.name.text))) return true;
      }
      if (ts.isCallExpression(x) || ts.isPropertyAccessExpression(x) || ts.isElementAccessExpression(x) || ts.isNonNullExpression(x) || ts.isParenthesizedExpression(x)) x = x.expression;
      else return false;
    }
    return false;
  }

  /** `m.get(k)` before a `?.` that changes the value: `Option<&mut V>` (`get_mut`), with the map as the place being written. */
  getMutOptional(rx: ts.Expression): string | undefined {
    const c = stripParens(rx);
    if (!ts.isCallExpression(c) || !ts.isPropertyAccessExpression(c.expression) || c.expression.name.text !== 'get' || c.arguments.length !== 1) return undefined;
    const t = this.recvType(c.expression.expression);
    if (!isMap(t)) return undefined;
    const recv = c.expression.expression;
    if (!ts.isIdentifier(stripParens(recv)) && !isPart(recv)) return undefined;
    this.mutates(recv, 'elem', rx);
    const pre: string[] = [];
    const b = this.place(recv, pre, true);
    const q = `tsn_q${this.uid++}`;
    pre.push(`let ${q}: ${rustTy(t.map)} = ${this.want(c.arguments[0], t.map)};`);
    return `{ ${pre.join(' ')} ${b}.get_mut(${q}) }`;
  }

  operandTy(l: ts.Expression, r: ts.Expression, fallback: Ty | undefined): Ty {
    if (!isLit(l)) return this.ex(l).ty;
    if (!isLit(r)) return this.ex(r).ty;
    return fallback !== undefined && isNumeric(fallback) ? fallback : 'f64';
  }

  /**
   * `a || b` and `a && b` as a value (not as a condition) with numbers, strings or optionals of them: the operand that
   * JS picks, with short-circuit evaluation. `a || b`: `a` if it is truthy, otherwise `b` (type: that of `b`, which may also
   * be optional). `a && b`: `a` if it is falsy (0, -0, NaN, '', undefined, null), otherwise `b` (type: that of `a`).
   * undefined if both are booleans or the result has no type in the language (`false || 1`).
   */
  andOrValue(n: ts.BinaryExpression, o: boolean): Ex | undefined {
    // If TypeScript says the result is boolean (`s && s.length > 0 || false`), the truthy values of the side
    // that can be returned are only `true`: the boolean form gives the same value.
    const tt = CHECKER?.getTypeAtLocation(n);
    if (tt && (tt.isUnion() ? tt.types : [tt]).every((p) => p.flags & ts.TypeFlags.BooleanLike)) return undefined;
    const value = (t: Ty) => isNumeric(t) || t === 'str';
    const tl = this.valueType(n.left, 'f64');
    const bl = isOpt(tl) ? tl.opt : tl;
    if (!value(bl)) return undefined;
    // A literal on the right takes the type of the left (`m.get(k) || 0`), except a decimal against an i32.
    const tr0: Ty = isLit(n.right) ? (bl === 'i32' && this.valueType(n.right, 'i32') === 'f64' ? 'f64' : bl) : this.ex(n.right).ty;
    const br = isOpt(tr0) ? tr0.opt : tr0;
    const base = isNumeric(bl) && isNumeric(br) ? (bl === br ? bl : 'f64') : bl === br ? bl : undefined;
    if (base === undefined) return fail(n, 'TSN013', `the two sides of \`${o ? '||' : '&&'}\` have different types (${tyName(tl)} and ${tyName(tr0)}): the result would be a union the language does not have`);
    const tsn = `tsn_a${this.uid++}`;
    const stripOpt = (t: Ty) => (isOpt(t) ? t.opt : t);
    if (o) {
      // The type is that of b (with the common base); if a is i32 and the base f64, it is converted.
      const R: Ty = isOpt(tr0) ? { opt: base, u: tr0.u, n: tr0.n } : base;
      const present = (x: string) => {
        const c = bl !== base ? `(${x} as f64)` : x;
        return isOpt(R) ? optSome(R, c) : c;
      };
      const b = this.want(n.right, R);
      if (isOpt(tl)) {
        const a = this.ex(n.left);
        const x = a.ref ? (isCopy(bl) ? '(*tsn_x)' : '(*tsn_x).clone()') : 'tsn_x';
        return { code: `(match ${a.code} { ${optPattern(tl, 'tsn_x')} if ${truthinessOf(a.ref ? '(*tsn_x)' : 'tsn_x', bl)} => ${present(x)}, _ => ${b} })`, ty: R };
      }
      const a = this.want(n.left, bl);
      return { code: `{ let ${tsn} = ${a}; if ${truthinessOf(tsn, bl)} { ${present(tsn)} } else { ${b} } }`, ty: R };
    }
    // `a && b`: the type is that of a; b has to fit in it.
    if (isOpt(tr0) && !isOpt(tl)) return fail(n, 'TSN013', `\`${n.getText()}\` can be ${tyName(tl)} or ${tyName(tr0)}: the language has no such union; compare explicitly`);
    if (bl !== base && isOpt(tl)) return fail(n, 'TSN013', `\`${n.getText()}\` mixes ${tyName(tl)} and ${tyName(tr0)}: convert the left side first`);
    const R: Ty = isOpt(tl) ? tl : base;
    const b = this.want(n.right, R);
    if (isOpt(tl)) {
      const a = this.ex(n.left);
      const source = a.ref ? `(${a.code}).cloned()` : a.code;
      return { code: `{ let ${tsn} = ${source}; if ${this.truthiness(n.left, { code: `${tsn}.clone()`, ty: tl })} { ${b} } else { ${tsn} } }`, ty: R };
    }
    const a = this.want(n.left, bl);
    return { code: `{ let ${tsn} = ${a}; if ${truthinessOf(tsn, bl)} { ${b} } else { ${bl !== base ? `(${tsn} as f64)` : tsn} } }`, ty: stripOpt(R) };
  }

  /**
   * The common type of several values that JS treats as the same number (the branches of `?:`, the arguments of
   * `Math.max`, the cases of a `switch`, `Object.is`): `t` (that of one of them), unless it is i32 and another is an f64 or a
   * literal that does not fit in i32; then f64 (the i32 is converted losslessly).
   */
  commonNum(xs: readonly ts.Expression[], t: Ty): Ty {
    if (t !== 'i32') return t;
    return xs.some((x) => (isLit(x) ? this.valueType(x, 'i32') === 'f64' : this.ex(x).ty === 'f64')) ? 'f64' : t;
  }

  cache = new Map<ts.Node, Map<string, Ex>>();

  /** The `a?.[i]` that optionalAccess emits as a chain: its index, at the end of the chain, is checked (undefined when out of range). */
  indexInString?: ts.Node;
  /** Nodes that stand for something else while an optional chain is emitted: in `a?.b`, `a` is its present value. */
  substitutes = new Map<ts.Node, Ex>();
  /** The substitutes that can be changed: `m.get(k)` in `m.get(k)?.push(x)` (see getMutOptional). */
  substitutesMut = new Set<ts.Node>();
  /** The expression that is stored elsewhere (moved): a narrowed optional is unwrapped by moving it. */
  toMove?: ts.Node;

  // Memoized by node and expected type: operandTy/want walk the operands several times
  // and without this the cost grows exponentially with the depth of the expression.
  ex(n: ts.Expression, expected?: Ty): Ex {
    const before = this.node;
    this.node = n;
    try {
      return this.exNode(n, expected);
    } finally {
      this.node = before;
    }
  }

  exNode(n: ts.Expression, expected?: Ty): Ex {
    const subs = this.substitutes.get(n);
    if (subs) return subs;
    const moves = this.toMove === n;
    const key = expected === undefined ? '' : tyName(expected);
    let byType = this.cache.get(n);
    const hit = moves ? undefined : byType?.get(key);
    if (hit) return hit;
    let inside: Ex | undefined;
    const code = this.withChain(n, () => (inside = this.exUncached(n, expected)).code);
    let r: Ex = { ...inside!, code };
    if (isOpt(r.ty) && !r.noNarrowing && (ts.isIdentifier(n) || ts.isPropertyAccessExpression(n) || ts.isElementAccessExpression(n)) && !ts.isOptionalChain(n)) r = this.narrow(n, r, moves);
    if (isCls(r.ty)) r = this.narrowClass(n, r);
    // A union that TypeScript narrowed to one variant (`if (x.kind === 'a')`, `case 'a':`): that variant (unions.ts).
    if (isUni(r.ty) && !isUni(expected) && !(isOpt(expected) && isUni(expected.opt)) && (ts.isIdentifier(n) || ts.isPropertyAccessExpression(n) || ts.isElementAccessExpression(n) || ts.isNonNullExpression(n)) && !ts.isOptionalChain(n)) r = narrowUnion(n, r, moves, this.unstable(n) ? () => this.unstableNarrowed(n, 'not the variant TypeScript narrowed it to', true) : undefined);
    if (moves) return r;
    if (!byType) this.cache.set(n, (byType = new Map()));
    byType.set(key, r);
    return r;
  }

  /**
   * A read of an optional with the type TypeScript gives it at that point: after `if (x !== undefined)`, `x ?? …`
   * or `if (x)`, TypeScript knows it is not undefined (nor null), and the read is the present value. If TypeScript is
   * wrong (a callback or a call changed it after the check), it is a panic, not a different value.
   */
  narrow(n: ts.Expression, r: Ex, moves: boolean): Ex {
    const t = r.ty as OptTy;
    const tt = CHECKER?.getTypeAtLocation(n);
    if (!tt || tt.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown | ts.TypeFlags.Never)) return r;
    const parts = tt.isUnion() ? tt.types : [tt];
    const u = t.u && parts.some((p) => (p.flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Void)) !== 0);
    const nn = t.n && parts.some((p) => (p.flags & ts.TypeFlags.Null) !== 0);
    if (u === t.u && nn === t.n) return r;
    if (!u && !nn) {
      if (this.unstable(n)) {
        // A field, or a variable that a local function reassigns: TypeScript keeps the narrowing across a
        // call that may have left it undefined. If it is missing, XTR's TypeError (like a `!`), which a catch captures.
        const failure = this.unstableNarrowed(n, t.u && t.n ? 'undefined or null' : t.n ? 'null' : 'undefined', !usageAsObject(n));
        const si = (c: string) => `match ${c}.tsn_vo() { Some(tsn_x) => tsn_x, None => ${failure} }`;
        const code = r.ref ? `(*${si(`(${r.code})`)})` : optValue(t, r.code, isCopy(t.opt), moves, si);
        return { code, ty: t.opt };
      }
      const code = r.ref ? `(*(${r.code}).tsn_v())` : optValue(t, r.code, isCopy(t.opt), moves);
      return { code, ty: t.opt };
    }
    const a: OptTy = { opt: t.opt, u, n: nn };
    const borrowed = !r.ref && !isCopy(t.opt) && !shared(t.opt) && !moves;
    const base = shared(t.opt) ? `(${r.code}).clone()` : borrowed ? `(${r.code}).as_ref()` : r.code;
    return { code: optConv(base, t, a, n), ty: a, ref: r.ref || borrowed };
  }

  /**
   * An instance that TypeScript narrowed to a subclass (`if (a instanceof Dog) a.bark()`): the same Rc, with the
   * more specific class (to resolve its members and pass it where that subclass is expected).
   */
  narrowClass(n: ts.Expression, r: Ex): Ex {
    const t = CHECKER?.getTypeAtLocation(n);
    const name = t?.getSymbol()?.getName();
    if (!name || !isCls(r.ty) || name === r.ty.cls || !CLASSES.types.has(name) || !CLASSES.subclass(name, r.ty.cls)) return r;
    return { ...r, ty: { cls: name } };
  }

  exUncached(n: ts.Expression, expected?: Ty): Ex {
    if (ts.isParenthesizedExpression(n)) {
      if (this.toMove === n) this.toMove = n.expression;
      const r = this.ex(n.expression, expected);
      return { code: `(${r.code})`, ty: r.ty, ref: r.ref };
    }
    if (n.kind === K.NullKeyword || (ts.isIdentifier(n) && n.text === 'undefined' && !this.lookup('undefined'))) return this.nothing(n, expected);
    if (n.kind === K.ThisKeyword) return exThis(this, n);
    // JSON.stringify / JSON.parse (json.ts), with the whole expected type (undefined/null included).
    if (ts.isCallExpression(n) || ts.isAsExpression(n)) {
      const j = jsonCall(this, n, expected);
      if (j) return j;
    }
    if (ts.isOptionalChain(n) && !(n.parent && ts.isOptionalChain(n.parent) && (n.parent as ts.PropertyAccessExpression).expression === n)) {
      const c = this.optionalChain(n, expected);
      if (c) return c;
    }
    // A value created where undefined/null fits (`const a: f64[] | undefined = []`, `= 1`): it is created with the present
    // type, and `want` wraps it. `?:` and `??` use the whole optional.
    if (isOpt(expected) && !ts.isConditionalExpression(n) && !(ts.isBinaryExpression(n) && n.operatorToken.kind === K.QuestionQuestionToken)) expected = expected.opt;
    if (ts.isNumericLiteral(n)) {
      const t: Ty = expected !== undefined && isNumeric(expected) ? expected : 'f64';
      return { code: numLiteral(n.text, false, t, n), ty: t };
    }
    if (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) return { code: rsStrLit(n.text), ty: 'str' };
    if (ts.isTemplateExpression(n)) return { code: this.concat([n]), ty: 'str' };
    if (n.kind === K.TrueKeyword) return { code: 'true', ty: 'bool' };
    if (n.kind === K.FalseKeyword) return { code: 'false', ty: 'bool' };
    if (ts.isIdentifier(n)) {
      const t = this.lookup(n.text);
      if (t === 'err') {
        fail(n, 'TSN048', `the caught error "${n.text}" can only be tested with \`${n.text} instanceof RangeError\` (or another error class), read with \`${n.text}.message\` and \`${n.text}.name\`, or rethrown with \`throw ${n.text}\`: errors cannot be stored, passed or returned yet`);
      }
      this.notMoved(n);
      for (const c of this.frozen) {
        if (c.kind !== 'usage' || c.root !== n.text || !c.alias || !isAlive(n, c.alias)) continue;
        // Another field of the same record (`f.total` while `const pts = f.pts` is alive) is another Rust place: it can be read.
        let top: ts.Expression = n;
        for (let p = top.parent; p && (ts.isParenthesizedExpression(p) || ts.isNonNullExpression(p) || ((ts.isPropertyAccessExpression(p) || ts.isElementAccessExpression(p)) && p.expression === top)); p = top.parent) top = p as ts.Expression;
        if (overlaps(this.path(top), this.path(c.alias.src))) this.clash(n, n.text, c.alias, 'read');
      }
      // A local holding an unchecked read (`const v = a[i]`): Option<T>, with the substitute for its use.
      const maybe = t !== undefined ? this.info(n.text)?.maybe : undefined;
      if (maybe) {
        const v = ident(n.text);
        const op = () => (t === 'str' ? `${v}.clone()` : v);
        // Checked (`if (v !== undefined)`, `if (v === undefined) return`): the value.
        if (INDICES?.defined(n)) return { code: t === "str" ? `${v}.clone().tsn_v()` : `${v}.tsn_v()`, ty: t! };
        // `v === undefined`, `v ?? d`, `v?.x`: the optional as is.
        {
          const [hh, pp] = climbUse(n);
          const nothing = (x: ts.Expression) => { const y = stripParens(x); return y.kind === K.NullKeyword || (ts.isIdentifier(y) && y.text === 'undefined'); };
          if (pp && ts.isBinaryExpression(pp) && ((pp.left === hh && (pp.operatorToken.kind === K.QuestionQuestionToken || nothing(pp.right))) || (pp.right === hh && nothing(pp.left)))) return { ...this.flatten(op(), t!, false, n), noNarrowing: true };
        }
        if (allowsUndefined(n) && (expected === undefined || isOpt(expected) || tyEq(expected, t!))) return { ...this.flatten(op(), t!, false, n), noNarrowing: true };
        return this.substitute(n, t!, expected, op, (why) => this.noSubstitute(n, why, maybe));
      }
      // A variable shared with a function as a value: it is read from its cell (closures.ts).
      const cell = t !== undefined ? this.info(n.text)?.cell : undefined;
      if (cell) return { code: readCell(ident(n.text), cell), ty: t! };
      // A number stored as an integer (a bounded counter, see `integerCounter`): its value as f64 is exact.
      if (t === 'f64' && this.info(n.text)?.integer) return { code: `(${this.readInt(n.text)} as f64)`, ty: 'f64' };
      // A borrow is a reference: it is used as the place `(*r)`, just like a parameter that changes.
      if (t !== undefined && this.info(n.text)?.alias) return { code: `(*${ident(n.text)})`, ty: t };
      // A string is a value: reading it means sharing it (Arc), and whoever receives it owns it.
      if (t !== undefined && (shared(t) || (isOpt(t) && shared(t.opt)))) return { code: `${this.varRs(n.text)}.clone()`, ty: t };
      // An optional parameter of an object arrives borrowed (Option<&T>, see rustParamTy).
      if (isOpt(t) && this.info(n.text)?.param && !isCopy(t.opt)) return { code: ident(n.text), ty: t, ref: true };
      // A parameter the function changes is a `&mut T`: it is used as the place `(*p)` (read, write, reborrow).
      if (t !== undefined) return { code: byRef(t) && this.info(n.text)?.param ? `(*${ident(n.text)})` : this.varRs(n.text), ty: t };
      // A function (local or from the file) as a value (closures.ts).
      const fv = functionValue(this, n, expected);
      if (fv) return fv;
      if (n.text === 'NaN') return { code: 'tsn_nan()', ty: 'f64' };
      if (n.text === 'Infinity') return { code: 'f64::INFINITY', ty: 'f64' };
      if (enumAsValue(n)) return fail(n, 'TSN099', `the enum "${n.text}" is not a value natively (there is no object): use its members (\`${n.text}.A\`) or the name of a value (\`${n.text}[x]\`)`);
      return fail(n, 'TSN099', `unknown identifier "${n.text}"`);
    }
    {
      // `E.A`, `E['A']`: the member's value, as its literal; `E[x]`, the reverse key (enums.ts).
      const v = memberValue(n);
      if (typeof v === 'string') return { code: rsStrLit(v), ty: 'str' };
      if (typeof v === 'number') return enumNumber(v, expected, n);
      const inv = inverse(n);
      if (inv) return this.inverseKey(n as ts.ElementAccessExpression, inv.members, expected);
    }
    if (ts.isArrayLiteralExpression(n) && isTup(expected)) return literalTuple(this, n.elements, n, expected);
    if (ts.isArrayLiteralExpression(n)) return this.listLiteral(n.elements, n, expected);
    if (ts.isNewExpression(n)) return newDate(this, n) ?? newIntl(this, n) ?? newInstance(this, n) ?? this.newArray(n, expected);
    {
      const c = this.readField(n);
      if (c) return c;
    }
    if (ts.isElementAccessExpression(n) && isTup(this.recvType(n.expression))) return tupleElement(this, n, this.recvType(n.expression) as TupTy);
    if (ts.isElementAccessExpression(n) && isList(this.recvType(n.expression))) {
      const t = this.recvType(n.expression) as ListTy;
      if (!this.inRange(n)) {
        const r = this.untestedRead(n, t.list, expected);
        if (r) return r;
      }
      const b = this.ex(n.expression);
      return { code: `${b.code}[${this.index(n.argumentExpression)}]${shared(t.list) ? '.clone()' : ''}`, ty: t.list };
    }
    if (ts.isElementAccessExpression(n) && this.recvType(n.expression) === 'str') {
      if (!this.inRange(n)) {
        const r = this.untestedRead(n, 'str', expected);
        if (r) return r;
      }
      // A proven index: the unit, without checking anything else (the index may be an integer counter, not just an i32).
      return { code: `(match (${this.strSlice(n.expression)}, ${this.index(n.argumentExpression)}) { (tsn_u, tsn_k) => TsnStr::from_slice(&tsn_u[tsn_k..tsn_k + 1]) })`, ty: 'str' };
    }
    if (ts.isElementAccessExpression(n)) {
      const b0 = isArr(this.recvType(n.expression)) ? (this.recvType(n.expression) as { arr: Elem }).arr : undefined;
      if (b0 !== undefined && !this.inRange(n)) {
        const r = this.untestedRead(n, elemVal(b0), expected);
        if (r) return r;
      }
      const b = this.arrayBase(n.expression, false);
      const v = readElem(b.elem, `${b.code}[${this.index(n.argumentExpression)}]`);
      return { code: b.pre ? `{ ${b.pre} ${v} }` : v, ty: elemVal(b.elem) };
    }
    // `x!` exists only in TypeScript: in JS it does nothing. Natively, on an optional, the present value or a panic (the
    // only difference: in JS the undefined would carry on). a.pop()!, m.get(k)!… are handled by `optional`.
    if (ts.isNonNullExpression(n)) {
      const moves = this.toMove === n;
      if (moves) this.toMove = n.expression;
      const r = this.ex(n.expression, expected);
      if (!isOpt(r.ty)) return r;
      // JS's TypeError when the undefined (or null) is used as an object; otherwise XTR's (JS would carry on with undefined).
      const missing = this.missingNonNull(n) ?? this.assertion(n);
      {
        const t = r.ty;
        const arms = isNu(t) ? `TsnNu::Val(tsn_x) => tsn_x, TsnNu::Null => ${missing.n}, _ => ${missing.u}` : `Some(tsn_x) => tsn_x, None => ${t.u ? missing.u : missing.n}`;
        const ref = r.ref || !(isCopy(t.opt) || moves || shared(t.opt));
        const source = r.ref ? r.code : shared(t.opt) ? `(${r.code}).clone()` : ref ? `(${r.code}).as_ref()` : `(${r.code})`;
        return { code: ref ? `(*match ${source} { ${arms} })` : `(match ${source} { ${arms} })`, ty: t.opt };
      }
    }
    if (ts.isArrowFunction(n) || ts.isFunctionExpression(n)) return functionValue(this, n, expected)!;
    if (ts.isPropertyAccessExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === 'Math' && !this.lookup('Math')) {
      const c = MATH_CONST[n.name.text];
      if (c) return { code: `std::f64::consts::${c}`, ty: 'f64' };
      return fail(n, 'TSN099', `Math.${n.name.text} is not supported`);
    }
    if (ts.isPropertyAccessExpression(n) && this.global(n.expression, 'Number')) {
      const c = NUMBER_CONST[n.name.text];
      if (c) return { code: c, ty: 'f64' };
      return fail(n, 'TSN099', `Number.${n.name.text} is not supported`);
    }
    if (ts.isPropertyAccessExpression(n) && ts.isIdentifier(n.expression) && n.expression.text in ARRAY_ELEM && !this.lookup(n.expression.text)) {
      if (n.name.text === 'BYTES_PER_ELEMENT') return { code: `${ELEM_BYTES[ARRAY_ELEM[n.expression.text]]}_i32`, ty: 'i32' };
      return fail(n, 'TSN099', `${n.expression.text}.${n.name.text} is not supported`);
    }
    if (ts.isPropertyAccessExpression(n) && n.name.text === 'size') {
      const s = tableSize(this, n);
      if (s) return s;
    }
    if (ts.isPropertyAccessExpression(n) && n.name.text === 'size' && (isMap(this.recvType(n.expression)) || isSet(this.recvType(n.expression)))) {
      const r = this.recvCollection(n.expression);
      return { code: `{ ${r.pre.join(' ')} ${r.base}.size() }`, ty: 'i32' };
    }
    if (ts.isPropertyAccessExpression(n) && n.name.text === 'length' && isList(this.recvType(n.expression))) {
      return { code: `((${this.ex(n.expression).code}).len() as i32)`, ty: 'i32' };
    }
    if (ts.isPropertyAccessExpression(n) && ['length', 'byteLength', 'BYTES_PER_ELEMENT'].includes(n.name.text) && isArr(this.recvType(n.expression))) {
      const r = this.recv(n.expression, false);
      const v = n.name.text === 'length' ? `(${lenOf(r)} as i32)` : n.name.text === 'byteLength' ? `((${lenOf(r)} * ${ELEM_BYTES[r.elem]}) as i32)` : `${ELEM_BYTES[r.elem]}_i32`;
      return { code: r.pre.length ? `{ ${r.pre.join(' ')} ${v} }` : v, ty: 'i32' };
    }
    if (ts.isPropertyAccessExpression(n) && n.name.text === 'length' && this.recvType(n.expression) === 'str') {
      // TsnStr::len: without reading a JS string that arrived by reference (cpp/xtr_abi.h, XtrStringRef).
      const x = stripParens(n.expression);
      if (ts.isStringLiteral(x) || ts.isNoSubstitutionTemplateLiteral(x)) return { code: `(${this.strSlice(n.expression)}.len() as i32)`, ty: 'i32' };
      if (ts.isIdentifier(x) && this.lookup(x.text) === 'str' && !this.info(x.text)?.cell) return { code: `(TsnStr::len(&${this.varRs(x.text)}) as i32)`, ty: 'i32' };
      return { code: `(TsnStr::len(&(${this.want(n.expression, 'str')})) as i32)`, ty: 'i32' };
    }
    if (ts.isPropertyAccessExpression(n) && this.errorOf(n.expression)) return this.propError(n, this.errorOf(n.expression)!);
    if (ts.isPropertyAccessExpression(n) && !(ts.isIdentifier(n.expression) && n.expression.text === 'Math' && !this.lookup('Math'))) {
      const m = exMember(this, n);
      if (m) return m;
    }
    if (ts.isObjectLiteralExpression(n) && isUni(expected)) return objectUnion(this, n, expected);
    if (ts.isObjectLiteralExpression(n)) return this.object(n, expected);
    if (ts.isPropertyAccessExpression(n) && !(ts.isIdentifier(n.expression) && n.expression.text === 'Math')) {
      const row = rowField(this, n);
      if (row) return row;
      const b = this.ex(n.expression);
      if (isUni(b.ty)) return unionField(this, n, b);
      if (isRow(b.ty)) return rowField(this, n, b)!;
      if (isTup(b.ty) && n.name.text === 'length') return { code: `${b.ty.tup.length}_i32`, ty: 'i32' };
      if (isRec(b.ty)) {
        const f = field(b.ty, n.name);
        // A field with a single literal (`kind: 'stop'`) is not stored: its value.
        if (f.constVal !== undefined) return { code: rsLit(f.constVal), ty: f.ty };
        // A text field is a value: reading it means sharing it (Arc), like a variable. A Date, likewise: the reference
        // to the same object (previously `const d = r.when` did not compile: it moved the field).
        const comp = (t: Ty) => t === 'str' || t === 'date' || isFn(t);
        const cl = comp(f.ty) || (isOpt(f.ty) && comp(f.ty.opt)) ? '.clone()' : '';
        return { code: `(${b.code}).${ident(f.name)}${cl}`, ty: f.ty };
      }
    }
    if (ts.isConditionalExpression(n)) return this.conditional(n, expected);
    if ((ts.isPrefixUnaryExpression(n) || ts.isPostfixUnaryExpression(n)) && (n.operator === K.PlusPlusToken || n.operator === K.MinusMinusToken)) return this.increment(n);
    if (ts.isPrefixUnaryExpression(n)) return this.prefix(n, expected);
    if (ts.isBinaryExpression(n)) return this.binary(n, expected);
    if (ts.isCallExpression(n)) return this.call(n, expected);
    if (ts.isAwaitExpression(n)) return this.wait(n);
    if (ts.isPropertyAccessExpression(n)) notAsValueIntl(n, this.recvType(n.expression));
    {
      const r = rowAssertion(this, n);
      if (r) return r;
    }
    return fail(n, 'TSN099', `expression not supported by the compiler (${ts.SyntaxKind[n.kind]})`);
  }

  // ---- async/await ----
  // Natively an async function is a plain Rust function that the bridge runs on a worker thread; `await f(x)` of another
  // XTR async function is a plain call on that same thread. Only XTR promises exist: `await` of anything else is TSN010.

  /** The XTR async function that `x` calls (`f(…)` with `f` an async function of the file), or undefined. */
  asyncCall(x: ts.Expression): { call: ts.CallExpression; name: string; sig: Sig } | undefined {
    const c = stripParens(x);
    if (!ts.isCallExpression(c) || !ts.isIdentifier(c.expression) || this.lookup(c.expression.text)) return undefined;
    const sig = this.sigs.get(c.expression.text);
    if (!sig?.async) return undefined;
    this.arity(c, c.expression.text, sig);
    return { call: c, name: c.expression.text, sig };
  }

  /** `Promise.all([…])` (Promise not redefined). */
  isPromiseAll(x: ts.Expression): x is ts.CallExpression {
    const c = stripParens(x);
    return ts.isCallExpression(c) && ts.isPropertyAccessExpression(c.expression) && this.global(c.expression.expression, 'Promise') && c.expression.name.text === 'all';
  }

  /** `await` in an async function: the operand and its code. */
  wait(n: ts.AwaitExpression): Ex {
    if (!this.self.async) fail(n, 'TSN010', '`await` is only allowed in an async function');
    const a = this.asyncCall(n.expression);
    if (a) return { code: this.callCode(a.call, a.name, a.sig), ty: a.sig.ret };
    const x = stripParens(n.expression);
    if (this.isPromiseAll(x)) {
      fail(n, 'TSN010', 'Promise.all is written as a declaration, `const [a, b] = await Promise.all([f(x), g(y)]);`, or as a statement, `await Promise.all([f(x), g(y)]);`');
    }
    if (ts.isNewExpression(x) && this.global(x.expression, 'Promise')) {
      this.wait_ms(x); // shape errors first
      fail(n, 'TSN010', '`await new Promise((r) => setTimeout(r, ms))` is a statement of its own (its value is undefined)');
    }
    if (ts.isCallExpression(x) && ts.isPropertyAccessExpression(x.expression) && this.global(x.expression.expression, 'Promise')) {
      fail(x, 'TSN010', `Promise.${x.expression.name.text} is not supported: only Promise.all over calls to XTR async functions (Promise.race and Promise.any depend on timing, Promise.allSettled and Promise.reject on error values)`);
    }
    return fail(n, 'TSN010', 'only calls to the async functions of the *.xtr.ts files can be awaited (`await f(x)`): awaiting a JavaScript promise or a value needs the JavaScript thread, and native code runs on a worker thread');
  }

  /**
   * `new Promise((r) => setTimeout(r, ms))` (also `new Promise<void>(…)`, with a braced body): the
   * wait. Returns the f64 code of `ms` (0 without `ms`). Natively it sleeps the worker thread.
   */
  wait_ms(x: ts.NewExpression): string {
    const shape = 'the only promise that can be created is the timer `await new Promise((resolve) => setTimeout(resolve, ms));`';
    const fn = x.arguments?.length === 1 ? stripParens(x.arguments[0]) : undefined;
    if (!fn || !(ts.isArrowFunction(fn) || ts.isFunctionExpression(fn)) || fn.parameters.length !== 1 || !ts.isIdentifier(fn.parameters[0].name)) return fail(x, 'TSN010', shape);
    const r = (fn.parameters[0].name as ts.Identifier).text;
    let body: ts.Node = fn.body;
    if (ts.isBlock(body)) {
      if (body.statements.length !== 1 || !ts.isExpressionStatement(body.statements[0])) return fail(fn.body, 'TSN010', shape);
      body = body.statements[0].expression;
    }
    const c = ts.isExpression(body) ? stripParens(body) : body;
    if (!ts.isCallExpression(c) || !this.global(c.expression, 'setTimeout') || c.arguments.length < 1 || c.arguments.length > 2) return fail(fn.body, 'TSN010', shape);
    if (!ts.isIdentifier(c.arguments[0]) || c.arguments[0].text !== r) {
      return fail(c.arguments[0], 'TSN010', `setTimeout calls the promise's resolve function directly: \`setTimeout(${r}, ms)\` (a callback cannot run natively on a timer)`);
    }
    if (c.arguments.length === 1) return '0_f64';
    const ms = c.arguments[1];
    const uses = (n: ts.Node): boolean => (ts.isIdentifier(n) && n.text === r) || !!ts.forEachChild(n, uses);
    if (uses(ms)) fail(ms, 'TSN010', shape);
    const t = this.argType(ms, 'f64');
    if (t === 'i32') return `(${this.want(ms, 'i32')} as f64)`;
    if (t !== 'f64') fail(ms, 'TSN013', `the delay of setTimeout is a number (milliseconds), not ${tyName(t)}`);
    return this.want(ms, 'f64');
  }

  /** An expression that can be evaluated on another thread without side effects: arguments of the calls of a Promise.all. */
  noEffects(e: ts.Expression): boolean {
    const x = stripParens(e);
    if (ts.isIdentifier(x) || ts.isNumericLiteral(x) || x.kind === K.TrueKeyword || x.kind === K.FalseKeyword) return true;
    if (ts.isPrefixUnaryExpression(x)) return x.operator !== K.PlusPlusToken && x.operator !== K.MinusMinusToken && this.noEffects(x.operand);
    if (ts.isBinaryExpression(x)) return !isAssignment(x.operatorToken.kind) && x.operatorToken.kind !== K.CommaToken && this.noEffects(x.left) && this.noEffects(x.right);
    if (ts.isConditionalExpression(x)) return this.noEffects(x.condition) && this.noEffects(x.whenTrue) && this.noEffects(x.whenFalse);
    if (ts.isPropertyAccessExpression(x)) return this.noEffects(x.expression);
    if (ts.isElementAccessExpression(x)) return this.noEffects(x.expression) && this.noEffects(x.argumentExpression);
    if (ts.isNonNullExpression(x)) return this.noEffects(x.expression);
    if (ts.isCallExpression(x)) {
      const f = x.expression;
      const pure =
        (ts.isIdentifier(f) && (f.text === 'f64' || f.text === 'i32') && !this.lookup(f.text) && !this.sigs.has(f.text)) ||
        (ts.isPropertyAccessExpression(f) && ts.isIdentifier(f.expression) && f.expression.text === 'Math' && !this.lookup('Math') && f.name.text !== 'random') ||
        (this.isSubarray(x) && this.noEffects(f as ts.Expression));
      return pure && x.arguments.every((a) => this.noEffects(a));
    }
    return false;
  }

  /**
   * `await Promise.all([f(x), g(y)])` with `f`, `g` XTR async functions. Natively the calls run in parallel
   * (tsn_async::run_all, with the bridge's threads); the first error, in element order, is the one thrown
   * (in JS, without timers, too: each body runs when called and Promise.all looks at the promises in order).
   * Returns the Rust code that leaves the results in `tsn_pN` (Option<T> or Option<Result<T, TsnErr>>) and the
   * results already propagated (the code of each value).
   */
  promiseAll(n: ts.Expression, at: ts.Node): { pre: string; values: Ex[] } {
    const c = stripParens(n) as ts.CallExpression;
    const list = c.arguments.length === 1 ? stripParens(c.arguments[0]) : undefined;
    if (!list || !ts.isArrayLiteralExpression(list) || list.elements.length === 0) {
      return fail(c, 'TSN010', 'Promise.all takes an array literal of calls to XTR async functions: `Promise.all([f(x), g(y)])`');
    }
    const id = this.uid++;
    const jobs: string[] = [];
    const values: Ex[] = [];
    const slots: string[] = [];
    list.elements.forEach((el, k) => {
      const a = this.asyncCall(el);
      if (!a) return fail(el, 'TSN010', 'each element of Promise.all is a call to an async function of the *.xtr.ts files (not awaited): `Promise.all([f(x), g(y)])`');
      a.sig.params.forEach((p, i) => {
        if (isArr(p.ty) && p.ty.mut) fail(a.call.arguments[i], 'TSN010', `"${a.name}" writes its array parameter "${p.name}" in place: in Promise.all the calls run in parallel, so they cannot write arrays`);
        if (byRef(p.ty)) fail(a.call.arguments[i], 'TSN010', `"${a.name}" changes its parameter "${p.name}" (${tyName(p.ty)}): in Promise.all the calls run in parallel, so they cannot change their arguments`);
        if (withClass(p.ty)) fail(a.call.arguments[i], 'TSN063', `"${a.name}" takes ${tyName(p.ty)}: in Promise.all the calls run on other threads, and an instance of a class (a shared reference) cannot move between threads`);
      });
      if (withClass(a.sig.ret)) fail(el, 'TSN063', `"${a.name}" returns ${tyName(a.sig.ret)}: in Promise.all the calls run on other threads, and an instance of a class (a shared reference) cannot move between threads`);
      a.call.arguments.forEach((arg) => {
        if (!this.noEffects(arg)) {
          fail(arg, 'TSN010', 'in Promise.all the arguments are variables, literals, fields, subarrays or arithmetic on them (the calls run in parallel): compute other values into a const before');
        }
      });
      const slot = `tsn_p${id}_${k}`;
      slots.push(`let mut ${slot} = None;`);
      // The cycle mark: cyclic instances the task creates on another thread are emptied when it finishes (classes.ts).
      this.otherThread = true;
      let inThread: string;
      try {
        inThread = this.callCode(a.call, a.name, a.sig, false);
      } finally {
        this.otherThread = false;
      }
      // Inside a try, the limit error that rises while unwinding in the task is caught there (`catchLimit`).
      const caught = this.catchLimit(a.sig);
      if (caught) inThread = this.wrapLimit(inThread, a.sig.throws === true);
      jobs.push(`&mut || { let _tsn_m = tsn_cycles_mark(); ${slot} = Some(${inThread}); }`);
      const v = `${slot}.unwrap()`;
      values.push({ code: caught ? this.prop(v, a.sig.throws ? reallyThrows(a.sig) : false) : a.sig.throws ? this.prop(v) : v, ty: a.sig.ret });
    });
    void at;
    const pre = `${slots.join(' ')} { let mut tsn_j: [&mut (dyn FnMut() + Send); ${jobs.length}] = [${jobs.join(', ')}]; crate::tsn_async::run_all(&mut tsn_j); }`;
    return { pre, values };
  }

  /**
   * `x++`, `--x` as an expression: on a numeric variable, a field of a record or of an instance (or an accessor).
   * Its value is the old one (`x++`) or the new one (`++x`), as in JS; the place is evaluated once. On an i32 it wraps
   * past 2^31, like the statement (documented difference).
   */
  increment(n: ts.PrefixUnaryExpression | ts.PostfixUnaryExpression): Ex {
    const x = incrementOperand(n.operand);
    const op = n.operator === K.PlusPlusToken ? '+' : '-';
    const post = ts.isPostfixUnaryExpression(n);
    if (ts.isPropertyAccessExpression(x)) {
      const m = incrementMember(this, n, true);
      if (m !== undefined) return m;
    }
    let pre = '';
    let place: string;
    let ty: Ty | undefined;
    if (ts.isIdentifier(x)) {
      this.writeAt(x.text, x);
      ty = this.lookup(x.text);
      if (ty === undefined) fail(x, 'TSN099', `unknown identifier "${x.text}"`);
      const cell = this.info(x.text)?.cell;
      if (cell && (ty === 'i32' || ty === 'f64')) {
        const v = ident(x.text);
        const updated = ty === 'i32' ? `tsn_c.${op === '+' ? 'wrapping_add' : 'wrapping_sub'}(1_i32)` : `(tsn_c ${op} 1_f64)`;
        return { code: `{ let tsn_c: ${ty} = ${readCell(v, cell)}; let tsn_n: ${ty} = ${updated}; ${putCell(v, 'tsn_n', cell)}; ${post ? 'tsn_c' : 'tsn_n'} }`, ty };
      }
      place = this.varRs(x.text, x);
    } else if (ts.isPropertyAccessExpression(x) && fieldRoot(this, x.expression)) {
      return this.incrementInField(x, op, post, true);
    } else if (ts.isPropertyAccessExpression(x)) {
      const d = this.targetField(x);
      pre = d.pre.join(' ');
      place = d.code;
      ty = d.ty;
    } else if (ts.isElementAccessExpression(x)) {
      return this.incrementElem(n, true);
    } else {
      return fail(n, 'TSN099', `${op}${op} is supported on a variable, a field or an element of an array; write \`${x.getText()} ${op}= 1\``);
    }
    if (ty !== 'i32' && ty !== 'f64') return fail(n, 'TSN013', `${op}${op} needs a number, not ${tyName(ty!)}`);
    if (ts.isIdentifier(x) && this.info(x.text)?.integer) {
      if (!this.info(x.text)!.integer!.saturates) throw new Error('internal: a bounded counter written outside its step');
      const v = this.readInt(x.text);
      return { code: `{ let tsn_c: i64 = ${v}; ${this.saturatedStep(place, op, this.info(x.text)!.integer!.direction)}; (${post ? 'tsn_c' : v} as f64) }`, ty: 'f64' };
    }
    const updated = ty === 'i32' ? `tsn_c.${op === '+' ? 'wrapping_add' : 'wrapping_sub'}(1_i32)` : `(tsn_c ${op} 1_f64)`;
    return { code: `{ ${pre} let tsn_c: ${ty} = ${place}; ${place} = ${updated}; ${post ? 'tsn_c' : place} }`, ty };
  }

  /** `this.#rows[i].a++`: the field is read with a read borrow and written with a write borrow, each on its own. */
  incrementInField(x: ts.PropertyAccessExpression, op: '+' | '-', post: boolean, value: boolean): Ex {
    const { r: d, lines } = this.deferredLines(() => this.targetField(x));
    if (d.ty !== 'i32' && d.ty !== 'f64') return fail(x, 'TSN013', `${op}${op} needs a number, not ${tyName(d.ty)}`);
    const updated = d.ty === 'i32' ? `tsn_c.${op === '+' ? 'wrapping_add' : 'wrapping_sub'}(1_i32)` : `(tsn_c ${op} 1_f64)`;
    return { code: `{ ${d.pre.join(' ')} let tsn_c: ${d.ty} = { ${read(lines)} ${d.code} }; let tsn_n: ${d.ty} = ${updated}; { ${lines.join(' ')} ${d.code} = tsn_n; }${value ? (post ? ' tsn_c' : ' tsn_n') : ''} }`, ty: d.ty };
  }

  /**
   * `a[i]++`, `--a[i]` on an element of a typed array or of an Array of numbers, as a statement or as a value. As
   * in JS: the array and the index are evaluated once; the new value is the old one ± 1 computed with numbers and stored
   * with the element type's conversion (an Int8Array stores 128 as -128); `a[i]++` is the old value and `++a[i]`
   * the computed one, without the conversion (128). On an i32 it wraps past 2^31, like `x++` (documented difference).
   */
  incrementElem(n: ts.PrefixUnaryExpression | ts.PostfixUnaryExpression, value: boolean): Ex {
    const x = incrementOperand(n.operand) as ts.ElementAccessExpression;
    const op = n.operator === K.PlusPlusToken ? '+' : '-';
    const post = ts.isPostfixUnaryExpression(n);
    // No type (the expression does not compile): `ex` throws the real error.
    const t = this.recvType(x.expression) ?? this.ex(x.expression).ty;
    const mas = (c: string, ty: 'i32' | 'f64') => (ty === 'i32' ? `${c}.${op === '+' ? 'wrapping_add' : 'wrapping_sub'}(1_i32)` : `(${c} ${op} 1_f64)`);
    if (isArr(t) && !this.inRange(x)) {
      // Without a proven index, like Hermes (see tsn_ta_ix): out of range JS reads undefined (NaN) and writes nothing.
      const b = this.arrayBase(x.expression, true);
      const r = this.rawIndex(x.argumentExpression);
      const res = value ? (post ? ' tsn_c' : ' tsn_n') : '';
      const lit = nonNegIntegerLiteral(x.argumentExpression);
      const safe = lit !== undefined ? `${lit}_usize` : INDICES?.bounded(x) ? '(tsn_r as usize)' : undefined;
      const k = safe !== undefined ? `(if ${safe} < ${b.code}.len() { Some(${safe}) } else { None })` : `match tsn_ta_ix${r.f ? '' : 'i'}(tsn_r, ${b.code}.len()) { Ok(tsn_o) => tsn_o, Err(tsn_e) => ${this.throws('tsn_e')} }`;
      return { code: `{ ${b.pre} let tsn_r = ${r.code}; let _ = tsn_r; let tsn_k: Option<usize> = ${k}; let tsn_c: f64 = match tsn_k { Some(tsn_k) => ${readElem(b.elem, `${b.code}[tsn_k]`)} as f64, None => tsn_nan() }; let tsn_n: f64 = tsn_c ${op} 1_f64; if let Some(tsn_k) = tsn_k { ${b.code}[tsn_k] = ${save(b.elem, 'tsn_n', 'f64')}; }${res} }`, ty: 'f64' };
    }
    if (isArr(t)) {
      const b = this.arrayBase(x.expression, true);
      const idx = this.index(x.argumentExpression);
      const cell = `${b.code}[tsn_i]`;
      const vt = elemVal(b.elem);
      // JS computes with numbers: the old value as f64, ± 1, and it is stored with the element's conversion.
      const updated = vt === 'i32' ? mas('tsn_c', 'i32') : '(tsn_c ' + op + ' 1_f64)';
      const keep = vt === 'i32' && b.elem !== 'i32' ? save(b.elem, `(tsn_c as f64 ${op} 1_f64)`, 'f64') : save(b.elem, 'tsn_n', vt);
      const res = value ? (post ? ' tsn_c' : ' tsn_n') : '';
      return { code: `{ ${b.pre} let tsn_i = ${idx}; let tsn_c: ${vt} = ${readElem(b.elem, cell)}; let tsn_n: ${vt} = ${updated}; ${cell} = ${keep};${res} }`, ty: vt };
    }
    if (!isList(t) || (t.list !== 'i32' && t.list !== 'f64')) return fail(n, 'TSN013', `${op}${op} needs a number, not an element of ${tyName(t)}`);
    const ty = t.list;
    this.mutates(x.expression, 'elem', x);
    const pre: string[] = [];
    const res = value ? (post ? ' tsn_c' : ' tsn_n') : '';
    if (fieldRoot(this, x.expression)) {
      // Inside a collection field: the borrow is taken when writing (fields.ts), as in `a[i] += 1`.
      const { r: base, lines } = this.deferredLines(() => this.place(x.expression, pre, true));
      if (!this.inRange(x)) {
        // Without a proven index, as outside a field (below): at length an f64 appends NaN (like JS); beyond it, or at
        // length of an i32[], the holes error, which a catch captures. All with the write borrow taken.
        const io = this.indexOpt(x.argumentExpression);
        const hole = this.throws(`tsn_err_hole(tsn_len)`);
        const inLength = ty === 'f64' ? `if tsn_o == Some(${base}.len()) { let tsn_n = tsn_nan(); ${base}.push(tsn_n); (tsn_nan(), tsn_n) } else ` : '';
        return { code: `{ ${pre.join(' ')} let tsn_o: Option<usize> = ${io}; let (tsn_c, tsn_n): (${ty}, ${ty}) = { ${lines.join(' ')} ${inLength}{ let tsn_len = ${base}.len(); let tsn_i: usize = match tsn_o.filter(|&tsn_k| tsn_k < tsn_len) { Some(tsn_k) => tsn_k, None => ${hole} }; let tsn_c: ${ty} = ${base}[tsn_i]; let tsn_n: ${ty} = ${mas('tsn_c', ty)}; ${base}[tsn_i] = tsn_n; (tsn_c, tsn_n) } };${res} }`, ty };
      }
      const idx = this.index(x.argumentExpression);
      return { code: `{ ${pre.join(' ')} let tsn_i: usize = ${idx}; let tsn_c: ${ty} = { ${read(lines)} ${base}[tsn_i] }; let tsn_n: ${ty} = ${mas('tsn_c', ty)}; { ${lines.join(' ')} ${base}[tsn_i] = tsn_n; }${res} }`, ty };
    }
    const base = this.place(x.expression, pre, true);
    if (!this.inRange(x) && ty === 'f64') {
      // At length: undefined ± 1 is NaN, and it is appended (like JS); beyond it, the holes error.
      const io = this.indexOpt(x.argumentExpression);
      // (`a[0]`: it is either an element or length; never the error.)
      const hole = nonNegIntegerLiteral(x.argumentExpression) === 0 ? 'unreachable!()' : this.throws(`tsn_err_hole(${base}.len())`);
      return { code: `{ ${pre.join(' ')} let tsn_o: Option<usize> = ${io}; let (tsn_c, tsn_n): (f64, f64) = if tsn_o == Some(${base}.len()) { let tsn_n = tsn_nan(); ${base}.push(tsn_n); (tsn_nan(), tsn_n) } else { let tsn_i: usize = match tsn_o${within(base)} { Some(tsn_k) => tsn_k, None => ${hole} }; let tsn_c: f64 = ${base}[tsn_i]; let tsn_n: f64 = ${mas('tsn_c', 'f64')}; ${base}[tsn_i] = tsn_n; (tsn_c, tsn_n) };${res} }`, ty };
    }
    const idx = this.inRange(x) ? this.index(x.argumentExpression) : `match (${this.indexOpt(x.argumentExpression)})${within(base)} { Some(tsn_k) => tsn_k, None => ${this.throws(`tsn_err_hole(${base}.len())`)} }`;
    return { code: `{ ${pre.join(' ')} let tsn_i: usize = ${idx}; let tsn_c: ${ty} = ${base}[tsn_i]; let tsn_n: ${ty} = ${mas('tsn_c', ty)}; ${base}[tsn_i] = tsn_n;${res} }`, ty };
  }

  prefix(n: ts.PrefixUnaryExpression, expected?: Ty): Ex {
    if (n.operator === K.ExclamationToken) {
      return { code: `(!${this.want(n.operand, 'bool')})`, ty: 'bool' };
    }
    if (n.operator === K.TildeToken) {
      return { code: `(!${this.modular(n.operand, n)})`, ty: 'i32' };
    }
    if (n.operator === K.PlusToken) {
      // `+x` on a number is the identity (ToNumber changes nothing).
      const r = this.ex(n.operand, expected);
      if (!isNumeric(r.ty)) fail(n, 'TSN013', `unary + needs a number, not ${tyName(r.ty)} (use Number(x) to convert a boolean)`);
      return r;
    }
    if (n.operator === K.MinusToken) {
      if (ts.isNumericLiteral(n.operand)) {
        const t: Ty = expected !== undefined && isNumeric(expected) ? expected : 'f64';
        return { code: numLiteral(n.operand.text, true, t, n), ty: t };
      }
      const r = this.ex(n.operand, expected);
      if (r.ty === 'f64') return { code: `(-${r.code})`, ty: 'f64' };
      if (r.ty === 'i32' && expected === 'i32') fail(n, 'TSN024', 'i32 negation is written `(-x) | 0` (in JavaScript `-x` can overflow i32 or give -0)');
      // `-x` of an i32 as a number: in f64 (`-0` for 0, 2^31 for -2^31), as in JS.
      if (r.ty === 'i32') return { code: `(-(${r.code} as f64))`, ty: 'f64' };
    }
    return fail(n, 'TSN099', 'operatorFor unario no supported');
  }

  /**
   * `{ x: …, y: … }` of a record: needs the type from the context (annotation, parameter or return) and lists
   * exactly its fields in declaration order (so the JS object has its keys in the same order
   * as the one the bridge creates). Rust evaluates the fields in written order, like JS.
   */
  object(n: ts.ObjectLiteralExpression, expected?: Ty): Ex {
    if (isOpt(expected)) expected = expected.opt;
    if (!isRec(expected)) {
      return fail(n, 'TSN012', 'an object literal needs a record type from its context: annotate the variable (`const p: Point = { … }`)');
    }
    const r = expected;
    const optionals = r.fields.filter((f) => isOpt(f.ty) && f.ty.u).map((f) => f.name);
    const order = r.fields.map((f) => f.name).join(', ');
    const hint = optionals.length ? `, also the optional ones (\`${optionals[0]}: undefined\`): natively every field exists, so the JavaScript object has every key too` : '';
    if (n.properties.some(ts.isSpreadAssignment)) return this.objectSpread(n, r, hint);
    const parts: string[] = [];
    n.properties.forEach((p, i) => {
      let name: ts.Identifier | undefined;
      let value: ts.Expression | undefined;
      if (ts.isPropertyAssignment(p) && ts.isIdentifier(p.name)) [name, value] = [p.name, p.initializer];
      else if (ts.isShorthandPropertyAssignment(p)) [name, value] = [p.name, p.name];
      if (!name || !value) {
        return fail(p, 'TSN047', `only \`field: value\` and \`field\` are allowed in a record literal (no spread, methods, getters or computed names)`);
      }
      const f = r.fields[i];
      if (!f || f.name !== name.text) {
        fail(name, 'TSN047', `a ${r.rec} literal lists its fields in the order of the type declaration: { ${order} }${hint}`);
      }
      if (f.constVal !== undefined) {
        this.constantField(r, f, value);
        return;
      }
      parts.push(`${ident(f.name)}: ${this.value(value, f.ty)}`);
    });
    if (n.properties.length !== r.fields.length) {
      fail(n, 'TSN047', `a ${r.rec} literal lists its fields in the order of the type declaration: { ${order} }${hint}`);
    }
    return { code: `${recRs(r)} { ${parts.join(', ')} }`, ty: r };
  }

  /**
   * `E[x]` of a numeric enum: the name of the last member whose value is `x` (the key is ToString(x): `===`, except that
   * all NaNs are the same key "NaN"), or undefined if there is none, which is used as a read that may not
   * exist (`substitute`): exact where it is compared, concatenated, used as a condition or admits undefined; otherwise TSN135.
   */
  inverseKey(n: ts.ElementAccessExpression, members: { name: string; v: number }[], expected?: Ty): Ex {
    const k = `tsn_e${this.uid++}`;
    const x = this.want(n.argumentExpression, 'f64');
    const arms = [...members].reverse().map((m) => `if ${Number.isNaN(m.v) ? `${k}.is_nan()` : `${k} == ${rsF64Bits(m.v)}`} { Some(${rsStrLit(m.name)}) }`);
    const option = () => `{ let ${k}: f64 = ${x}; ${arms.join(' else ')} else { None } }`;
    const e = n.expression.getText();
    const no = (why?: string): never =>
      fail(n, 'TSN135', `${e}[${n.argumentExpression.getText()}] is undefined in JavaScript when the number is not the value of a member of ${e} (TypeScript says string)${why ? `, and ${why}` : ', and the value is used where native code cannot reproduce undefined'}: give a default (\`${e}[x] ?? '?'\`) or declare the variable \`string | undefined\``);
    const [h, p] = climbUse(n);
    const nothing = (y: ts.Expression) => { const z = stripParens(y); return z.kind === K.NullKeyword || (ts.isIdentifier(z) && z.text === 'undefined'); };
    if (isOpt(expected) || allowsUndefined(n) || (p && ts.isBinaryExpression(p) && ((p.left === h && (p.operatorToken.kind === K.QuestionQuestionToken || nothing(p.right))) || (p.right === h && nothing(p.left))))) {
      return { ...this.flatten(option(), 'str', false, n), noNarrowing: true };
    }
    return this.substitute(n, 'str', expected, option, no);
  }

  /** The value of a constant field in a literal: not stored (it is the literal, which TypeScript already checked); something with side effects, no. */
  constantField(r: RecTy, f: Field, value: ts.Expression) {
    const v = stripParens(value);
    // A member of an enum (`kind: Dir.Up`) is its literal.
    const fromEnum = memberValue(v);
    if (!(isLit(v) || fromEnum !== undefined || ts.isStringLiteral(v) || ts.isNoSubstitutionTemplateLiteral(v) || v.kind === K.TrueKeyword || v.kind === K.FalseKeyword || ts.isIdentifier(v))) {
      fail(value, 'TSN123', `the field "${f.name}" of ${r.rec} has a literal type: write its value as the literal (\`${f.name}: ${JSON.stringify(f.constVal).replace(/"/g, "'")}\`)`);
    }
    // The literal 0: a variable of type 0, or `-0`, may be -0, which natively would read as +0 (1 / x differs).
    if (f.constVal === 0 && !(ts.isNumericLiteral(v) && Number(v.text) === 0) && !Object.is(fromEnum, 0)) {
      fail(value, 'TSN123', `the field "${f.name}" of ${r.rec} has the literal type 0: write it as \`${f.name}: 0\` (a variable or \`-0\` could hold -0, which natively would read as 0)`);
    }
    this.want(value, f.ty);
  }

  /**
   * A literal with spread (`{ ...p, x: 1 }`, `{ id, ...a, ...b }`). In JS each spread copies its object's own
   * keys, in their order; a key that already exists keeps its position and takes the new value, and a new one goes at the end. So
   * the literal is valid if the keys come out in the record's declaration order (that of the object the bridge creates) and
   * cover all its fields. It is evaluated like JS, left to right: each spread reads the fields it supplies (those
   * nobody overrides later) when it is reached, before the values that come after it. It rejects what would not be exact:
   * - a source that may be undefined, an instance of a class (JS copies only its own fields) or a union
   *   that is not narrowed;
   * - a source field the target does not have (JS would copy it);
   * - an optional field that overrides an earlier value (if the object came from JS without that key, JS keeps the earlier one);
   * - an object field (Array, record, Map…) from a source that is not new: in JS it would be the same object in both
   *   records (TSN017). From a new source (a call to a function of the file, a literal) it is moved.
   */
  objectSpread(n: ts.ObjectLiteralExpression, r: RecTy, hint: string): Ex {
    type Source = { rec: RecTy; fresh: boolean };
    const keys: string[] = [];
    const owner = new Map<string, number>();
    const sources = new Map<number, Source>();
    const props = new Map<number, { name: string; value: ts.Expression }>();
    const target = (name: string) => r.fields.find((g) => g.name === name);
    n.properties.forEach((p, k) => {
      if (ts.isSpreadAssignment(p)) {
        const src = p.expression;
        const what = src.getText();
        const t0 = this.ex(src).ty;
        // A row: its record (the twin keeps exactly the declared fields, in order).
        const t = isRow(t0) ? t0.row : t0;
        if (isOpt(t)) fail(p, 'TSN047', `"${what}" may be undefined: JavaScript then spreads no keys at all, while natively every field of ${r.rec} needs a value; check it first (\`if (${what} !== undefined)\`), or spread a record that is always there`);
        if (isCls(t)) fail(p, 'TSN047', `spreading an instance of the class ${t.cls} is not supported: JavaScript copies its own fields only (not its methods, getters or #private fields); write the fields you need (\`{ x: ${what}.x, … }\`)`);
        if (isUni(t)) fail(p, 'TSN047', `spreading the union ${t.uni} is not supported: check "${t.tag}" first, so that TypeScript knows which record it is`);
        if (!isRec(t)) fail(p, 'TSN047', `only a record can be spread into a ${r.rec} literal, not ${tyName(t)}`);
        sources.set(k, { rec: t, fresh: newSource(src) });
        for (const f of t.fields) {
          const g = target(f.name);
          if (!g) fail(p, 'TSN047', `${t.rec} has the field "${f.name}", which ${r.rec} does not have: JavaScript would copy it into the new object, natively a ${r.rec} has only its own fields; write the fields of ${r.rec} instead of spreading ${what}`);
          if (owner.has(f.name) && (isOpt(f.ty) || isOpt(g.ty))) {
            fail(p, 'TSN047', `the optional field "${f.name}" of "${what}" replaces an earlier value: if the object came from JavaScript without that key, JavaScript keeps the earlier value, while natively it would be undefined; write the field after the spreads (\`${f.name}: ${what}.${f.name}\`)`);
          }
          if (!owner.has(f.name)) keys.push(f.name);
          owner.set(f.name, k);
        }
        return;
      }
      let name: ts.Identifier | undefined;
      let value: ts.Expression | undefined;
      if (ts.isPropertyAssignment(p) && ts.isIdentifier(p.name)) [name, value] = [p.name, p.initializer];
      else if (ts.isShorthandPropertyAssignment(p)) [name, value] = [p.name, p.name];
      if (!name || !value) return fail(p, 'TSN047', 'only `field: value`, `field` and `...record` are allowed in a record literal (no methods, getters or computed names)');
      if (!target(name.text)) fail(name, 'TSN047', `${r.rec} has no field "${name.text}"`);
      if (!owner.has(name.text)) keys.push(name.text);
      owner.set(name.text, k);
      props.set(k, { name: name.text, value });
    });
    const order = r.fields.map((f) => f.name);
    if (keys.join(', ') !== order.join(', ')) {
      const missingOnes = order.filter((x) => !keys.includes(x));
      if (missingOnes.length) fail(n, 'TSN047', `this ${r.rec} literal gives no value to ${missingOnes.map((x) => `"${x}"`).join(', ')}: list every field of the type${hint}`);
      fail(n, 'TSN047', `with these spreads the JavaScript object gets its keys in the order { ${keys.join(', ')} } (a spread puts the keys of its record in their order, and a key that is not there yet goes after them), not in the order of the declaration of ${r.rec}, { ${order.join(', ')} }, which is the order of the object the bridge creates; put each field that a spread does not have before or after the spread so that the keys come in the declared order (for example \`{ ${order[0]}: …, ...rest }\`)`);
    }
    // An object that may come from JS may have more own keys, or another order: JS would copy them (origin.ts).
    for (const [k] of sources) {
      const src = (n.properties[k] as ts.SpreadAssignment).expression;
      if (newInXtr(src) || isRow(this.ex(src).ty)) continue;
      const what = src.getText();
      const fields = r.fields.filter((g) => g.constVal === undefined || owner.get(g.name) !== undefined).map((g) => {
        const k2 = owner.get(g.name)!;
        const pr = props.get(k2);
        const source = sources.has(k2) ? (n.properties[k2] as ts.SpreadAssignment).expression.getText() : undefined;
        if (g.constVal !== undefined) return `${g.name}: ${JSON.stringify(g.constVal).replace(/"/g, "'")}`;
        return `${g.name}: ${pr ? pr.value.getText() : `${source}.${g.name}`}`;
      });
      fail(n.properties[k], 'TSN047', `"${what}" may be an object that came from JavaScript (a parameter of an exported function or method, a part of one, a value stored from one, a field or an element, or a parsed JSON value): such an object can have more keys than ${sources.get(k)!.rec.rec} declares, or another key order, and JavaScript would copy them all, in their order, into the new object, while natively ${r.rec} has its declared fields in order; build the record field by field (\`{ ${fields.join(', ')} }\`). A spread is allowed from a record built in XTR: a literal, a local variable that only holds literals, a call to a function of the file that returns one, or a parameter of a function of the file that is not exported and always receives one`);
    }
    const id = this.uid++;
    const lines: string[] = [];
    const values = new Map<string, string>();
    n.properties.forEach((p, k) => {
      const fu = sources.get(k);
      if (fu) {
        const src = (p as ts.SpreadAssignment).expression;
        const what = src.getText();
        const s = `tsn_s${id}_${k}`;
        const usedFields = r.fields.filter((g) => owner.get(g.name) === k && g.constVal === undefined);
        const reads = (g: Field): string => {
          const f = fu.rec.fields.find((x) => x.name === g.name)!;
          if (isObj(g.ty) && !fu.fresh) {
            fail(p, 'TSN017', `the field "${g.name}" of "${what}" is ${tyName(g.ty)}, an object: in JavaScript the new record would hold the same object as ${what} (natively a copy); give the field a new value after the spread (\`{ ...${what}, ${g.name}: ${isList(g.ty) ? `[...${what}.${g.name}]` : isRec(g.ty) ? `{ ...${what}.${g.name} }` : '…'} }\`)`);
          }
          let v = f.constVal !== undefined ? rsLit(f.constVal) : `${s}.${ident(f.name)}${fu.fresh || isCopy(f.ty) ? '' : '.clone()'}`;
          if (!tyEq(f.ty, g.ty)) {
            if (f.ty === 'i32' && g.ty === 'f64') v = `(${v} as f64)`;
            else fail(p, 'TSN013', `the field "${g.name}" is ${tyName(f.ty)} in ${fu.rec.rec} and ${tyName(g.ty)} in ${r.rec}: write it after the spread with the conversion (\`${g.name}: …\`)`);
          }
          return v;
        };
        const code = this.ex(src).code;
        if (fu.fresh) {
          lines.push(`let ${usedFields.length ? s : '_'} = ${code};`);
          for (const g of usedFields) values.set(g.name, reads(g));
        } else if (!usedFields.length) {
          lines.push(`let _ = &(${code});`);
        } else {
          const vs = usedFields.map((g) => `tsn_v${id}_${ident(g.name)}`);
          const readVals = usedFields.map(reads);
          lines.push(`let (${vs.join(', ')},) = { let ${s} = &(${code}); (${readVals.join(', ')},) };`);
          usedFields.forEach((g, i) => values.set(g.name, vs[i]));
        }
        return;
      }
      const { name, value } = props.get(k)!;
      const g = target(name)!;
      if (g.constVal !== undefined) return this.constantField(r, g, value);
      const v = `tsn_v${id}_${ident(name)}`;
      lines.push(`let ${v} = ${this.value(value, g.ty)};`);
      values.set(name, v);
    });
    const parts = r.fields.filter((g) => g.constVal === undefined).map((g) => `${ident(g.name)}: ${values.get(g.name)}`);
    return { code: `{ ${lines.join(' ')} ${recRs(r)} { ${parts.join(', ')} } }`, ty: r };
  }

  /**
   * `c ? a : b` → `if c { a } else { b }`: in both languages only the chosen branch is evaluated. Both branches
   * have the same type (that of the first one that is not a literal; if both are, that of the context). With
   * arrays, the branches cannot be variables (it would be an alias, TSN017).
   */
  conditional(n: ts.ConditionalExpression, expected?: Ty): Ex {
    const c = this.want(n.condition, 'bool');
    const [a, b] = [n.whenTrue, n.whenFalse];
    const nothing = (x: ts.Expression) => stripParens(x).kind === K.NullKeyword || (ts.isIdentifier(stripParens(x)) && (stripParens(x) as ts.Identifier).text === 'undefined' && !this.lookup('undefined'));
    // An undefined or null branch: the type is the optional of the other one (or that of the context, if it admits it).
    if (nothing(a) || nothing(b) || isOpt(expected)) {
      const another = nothing(a) ? b : a;
      const which = (x: ts.Expression) => (nothing(x) ? (stripParens(x).kind === K.NullKeyword ? 'n' : 'u') : undefined);
      let t: Ty;
      if (isOpt(expected)) t = expected;
      else {
        const to = nothing(another) ? undefined : this.ex(another, expected).ty;
        if (to === undefined) return fail(n, 'TSN012', 'the type of this `?:` is unknown: annotate the variable (`const x: f64 | undefined = …`)');
        t = tyOptional(to, which(a) === 'u' || which(b) === 'u', which(a) === 'n' || which(b) === 'n', n);
        // `c ? x : undefined` with x already optional: the type of x plus what the other branch adds.
      }
      if (isObj(t)) this.noAlias(n);
      return { code: `(if ${c} { ${this.want(a, t)} } else { ${this.want(b, t)} })`, ty: t };
    }
    const t0: Ty = !isLit(a)
      ? this.ex(a, expected).ty
      : !isLit(b)
        ? this.ex(b, expected).ty
        : expected !== undefined && isNumeric(expected) ? expected : 'f64';
    const t = expected === 'i32' ? t0 : this.commonNum([a, b], t0);
    if (t === 'void') fail(n, 'TSN013', 'both branches of `?:` must have a value');
    if (isArr(t) || isRec(t)) this.noAlias(n);
    return { code: `(if ${c} { ${this.want(a, t)} } else { ${this.want(b, t)} })`, ty: t };
  }

  binary(n: ts.BinaryExpression, expected?: Ty): Ex {
    const k = n.operatorToken.kind;
    if (k === K.PlusToken && (this.sumType(n.left) === 'str' || this.sumType(n.right) === 'str')) {
      return { code: this.concat([n]), ty: 'str' };
    }
    if (k in ARITH) {
      const t = this.operandTy(n.left, n.right, expected);
      if (!isNumeric(t)) fail(n, 'TSN013', `the operator ${ARITH[k]} needs i32 or f64, not ${tyName(t)}`);
      if (t === 'i32' && expected === 'i32') {
        this.want(n.left, t); // the operands' type errors first (TSN013)
        this.want(n.right, t);
        const [codeOf, msg] = I32_REJECTION[ARITH[k]!];
        fail(n.operatorToken, codeOf, msg);
      }
      // On i32 (without `| 0` or an expected i32): a number, as in JS. The JS operation is on f64 and the i32s are
      // converted losslessly, so it is computed in f64 (`a.length - 1`, `a[0] / 2`, `x * y` with its rounding).
      return { code: `(${this.want(n.left, 'f64')} ${ARITH[k]} ${this.want(n.right, 'f64')})`, ty: 'f64' };
    }
    if (k === K.BarToken && ts.isNumericLiteral(n.right) && n.right.text === '0') {
      return { code: this.coercion(n), ty: 'i32' };
    }
    if (k in BITWISE) {
      const op = BITWISE[k]!;
      const l = this.modular(n.left, n.operatorToken);
      const r = this.modular(n.right, n.operatorToken);
      if (op !== '>>>') return { code: bitCode(op, l, r), ty: 'i32' };
      if (expected === 'i32') {
        fail(n, 'TSN013', '`>>>` gives an unsigned 32-bit value, which does not fit in i32: write `(a >>> b) | 0` for its bits as an i32, or use it as an f64');
      }
      return { code: `(${bitCode(op, l, r)} as f64)`, ty: 'f64' };
    }
    if (k === K.AsteriskAsteriskToken) {
      // On f64, like Math.pow (a JS i32 ** i32 may not fit in i32: it is converted first with f64(x)).
      return { code: `tsn_pow(${this.want(n.left, 'f64')}, ${this.want(n.right, 'f64')})`, ty: 'f64' };
    }
    if (k === K.EqualsEqualsEqualsToken || k === K.ExclamationEqualsEqualsToken || k === K.EqualsEqualsToken || k === K.ExclamationEqualsToken) {
      const c = this.compareNullish(n) ?? compareTag(this, n);
      if (c) return c;
    }
    if (k in COMPARE) {
      // With an integer counter (`i < a.length`, `j <= n - 1`): the comparison of the exact integers, the same as in f64.
      if (this.withInteger(n.left) || this.withInteger(n.right)) {
        const [l, r] = [this.integer(n.left, false), this.integer(n.right, false)];
        if (l && r) return { code: `(${l.code} ${COMPARE[k]} ${r.code})`, ty: 'bool' };
      }
      // `i < n - 1` with i32: the sum, exact in f64 as in JS (sumI32); the other side, converted to f64 (exact).
      {
        const [sl, sr] = [this.sumI32(n.left), this.sumI32(n.right)];
        if (sl !== undefined || sr !== undefined) {
          const side = (x: ts.Expression, s: string | undefined) => {
            if (s !== undefined) return s;
            if (isLit(x)) return this.want(x, 'f64');
            return this.ex(x).ty === 'i32' ? `(${this.want(x, 'i32')} as f64)` : this.want(x, 'f64');
          };
          return { code: `(${side(n.left, sl)} ${COMPARE[k]} ${side(n.right, sr)})`, ty: 'bool' };
        }
      }
      const date = compareDates(this, n);
      if (date) return date;
      const eq = k === K.EqualsEqualsEqualsToken || k === K.ExclamationEqualsEqualsToken;
      if (eq) {
        const c = identity(this, n) ?? this.compareOptional(n);
        if (c) return c;
      }
      let t = this.operandTy(n.left, n.right, undefined);
      if (t === 'str') {
        // Unit by unit, like JS (the order of Rust's u16 slices): not the UTF-8 order nor the code point order.
        const tr = this.sumType(n.right);
        if (tr !== 'str') fail(n, 'TSN013', `a string cannot be compared with ${tyName(tr)} (there is no implicit conversion: use String(x) or Number(s))`);
        // === and !== between two strings that are not literals: TsnStr::eq, which checks the length (and identity) before reading
        // a JS string that arrived by reference.
        const lit = (x: ts.Expression) => ts.isStringLiteral(stripParens(x)) || ts.isNoSubstitutionTemplateLiteral(stripParens(x));
        if (eq && !lit(n.left) && !lit(n.right)) {
          const ref = (x: ts.Expression) => {
            const y = stripParens(x);
            return ts.isIdentifier(y) && this.lookup(y.text) === 'str' && !this.info(y.text)?.cell ? `&${this.varRs(y.text)}` : `&(${this.want(x, 'str')})`;
          };
          return { code: `(${k === K.ExclamationEqualsEqualsToken ? '!' : ''}TsnStr::eq(${ref(n.left)}, ${ref(n.right)}))`, ty: 'bool' };
        }
        return { code: `(${this.strSlice(n.left)} ${COMPARE[k]} ${this.strSlice(n.right)})`, ty: 'bool' };
      }
      if (!isNumeric(t) && !(eq && t === 'bool')) fail(n, 'TSN013', `${tyName(t)} cannot be compared with ${COMPARE[k]}`);
      // An i32 against an f64 (`i < a.length` with `let i = 0`): in JS both are numbers; i32 → f64 is exact.
      if (isNumeric(t) && !isLit(n.left) && !isLit(n.right)) {
        const [tl, tr] = [this.ex(n.left).ty, this.ex(n.right).ty];
        if (isNumeric(tl) && isNumeric(tr) && tl !== tr) {
          t = 'f64';
          const side = (x: ts.Expression, tx: Ty) => (tx === 'i32' ? `(${this.want(x, 'i32')} as f64)` : this.want(x, 'f64'));
          return { code: `(${side(n.left, tl)} ${COMPARE[k]} ${side(n.right, tr)})`, ty: 'bool' };
        }
      }
      return { code: `(${this.want(n.left, t)} ${COMPARE[k]} ${this.want(n.right, t)})`, ty: 'bool' };
    }
    if (k === K.InstanceOfKeyword) return this.instanceOf(n);
    if (k === K.QuestionQuestionToken) return this.coalesce(n, expected);
    if (k === K.AmpersandAmpersandToken || k === K.BarBarToken) {
      const v = expected === 'bool' ? undefined : this.andOrValue(n, k === K.BarBarToken);
      if (v) return v;
      const op = k === K.AmpersandAmpersandToken ? '&&' : '||';
      return { code: `(${this.want(n.left, 'bool')} ${op} ${this.want(n.right, 'bool')})`, ty: 'bool' };
    }
    return fail(n.operatorToken, 'TSN099', `operatorFor no supported (${n.operatorToken.getText()})`);
  }

  /**
   * `x === undefined`, `x !== null`, `x == null` (`==` and `!=` only with null or undefined: both at once), in
   * any order. A value that is not optional is never undefined nor null (it is evaluated anyway).
   */
  compareNullish(n: ts.BinaryExpression): Ex | undefined {
    const k = n.operatorToken.kind;
    const which = (x: ts.Expression): 'u' | 'n' | undefined => {
      x = stripParens(x);
      return x.kind === K.NullKeyword ? 'n' : ts.isIdentifier(x) && x.text === 'undefined' && !this.lookup('undefined') ? 'u' : undefined;
    };
    const [cl, cr] = [which(n.left), which(n.right)];
    const loose = k === K.EqualsEqualsToken || k === K.ExclamationEqualsToken;
    const neg = k === K.ExclamationEqualsEqualsToken || k === K.ExclamationEqualsToken;
    if (!cl && !cr) {
      if (loose) fail(n.operatorToken, 'TSN003', `\`${n.operatorToken.getText()}\` is only allowed against null or undefined (\`x == null\`): use ${neg ? '!==' : '==='}`);
      return undefined;
    }
    if (cl && cr) return { code: String((loose || cl === cr) !== neg), ty: 'bool' };
    const side = cl ? n.right : n.left;
    const r = this.optionalAccess(side) ?? this.ex(side);
    const code = isOpt(r.ty) ? optIs(r.ty, r.code, loose ? 'maybeNull' : (cl ?? cr)!) : `{ let _ = &${r.code}; false }`;
    return { code: neg ? `(!${code})` : `(${code})`, ty: 'bool' };
  }

  /** `x === y` with some optional number, boolean or string: equal if both are missing in the same way or if their values are equal. */
  compareOptional(n: ts.BinaryExpression): Ex | undefined {
    const tl = isLit(n.left) ? undefined : this.ex(n.left).ty;
    const tr = isLit(n.right) ? undefined : this.ex(n.right).ty;
    if (!isOpt(tl) && !isOpt(tr)) return undefined;
    const inside = isOpt(tl) ? tl.opt : (tr as OptTy).opt;
    if (!isScalar(inside) && inside !== 'str') return fail(n, 'TSN013', `${tyName(isOpt(tl) ? tl : tr!)} cannot be compared with ===: JavaScript compares objects by identity`);
    const ot: OptTy = { opt: inside, u: (isOpt(tl) && tl.u) || (isOpt(tr) && tr.u), n: (isOpt(tl) && tl.n) || (isOpt(tr) && tr.n) };
    const op = n.operatorToken.kind === K.EqualsEqualsEqualsToken ? '==' : '!=';
    return { code: `(${this.want(n.left, ot)} ${op} ${this.want(n.right, ot)})`, ty: 'bool' };
  }

  /**
   * `x ?? d`: `d` is evaluated only if `x` is undefined or null, as in JS. After a method that may give undefined
   * (pop, shift, at, find, findLast, Map.get), without creating the optional; otherwise, on any optional. An object that
   * stays in its array or map on the left would be an alias of the element (TSN017).
   */
  coalesce(n: ts.BinaryExpression, expected?: Ty): Ex {
    const l = stripParens(n.left);
    if (!ts.isCallExpression(l) || !this.isOptionalMethod(l)) {
      const r = this.optionalAccess(n.left) ?? this.ex(n.left);
      // A value that is not optional is never undefined nor null: `d` is not evaluated.
      if (!isOpt(r.ty)) return r;
      const t = r.ty;
      // An object on the left that owns its value (not a copy nor a borrow): `??` moves it, so only where it is
      // stored (`const v = x ?? []`); read in place, natively it would be a different object from the variable's.
      if (!isCopy(t.opt) && !shared(t.opt) && !r.ref && this.toMove !== n && !ts.isCallExpression(stripParens(n.left))) {
        fail(n, 'TSN099', `\`${n.getText().slice(0, 40)}\` on an object can only be stored for now: write \`const v = ${n.getText().slice(0, 40)};\` and use v`);
      }
      const d = this.ex(n.right, isOpt(expected) ? expected : t.opt);
      const end: Ty = isOpt(d.ty) ? tyOptional(t.opt, d.ty.u, d.ty.n, n) : t.opt;
      if (!tyEq(isOpt(d.ty) ? d.ty.opt : d.ty, t.opt)) fail(n.right, 'TSN013', `expected ${tyName(t.opt)} but got ${tyName(d.ty)}`);
      const v = `tsn_c${this.uid++}`;
      const value = isOpt(end) ? optSome(end, v) : v;
      const right = this.want(n.right, end);
      const source = r.ref ? `(${r.code}).cloned()` : r.code;
      return { code: `(match ${source} { ${optPattern(t, v)} => ${value}, _ => ${right} })`, ty: end };
    }
    const previous = this.optionMode;
    this.optionMode = l;
    let o: Ex;
    try {
      o = this.call(l);
    } finally {
      this.optionMode = previous;
    }
    if (o.ty === 'void') return fail(n, 'TSN099', '`??` is only supported after a method that can give undefined: a.pop(), a.shift(), a.at(i), a.find(cb), a.findLast(cb), m.get(k)');
    const method = ts.isPropertyAccessExpression(l.expression) ? l.expression.name.text : '';
    if (isObj(o.ty) && !['pop', 'shift'].includes(method)) fail(n, 'TSN017', `\`${l.getText()} ?? …\` gives an element that stays in its ${method === 'get' ? 'map' : 'array'} (the same object in JavaScript): read its fields instead, or use ${method === 'get' ? 'has' : 'findIndex'}`);
    return { code: `(match ${o.code} { Some(tsn_x) => tsn_x, None => ${this.value(n.right, o.ty)} })`, ty: o.ty };
  }

  // ---------------------------------------------------------------- Map and Set

  /**
   * `new Map<K, V>()`, `new Map<K, V>([[k, v], …])` (pairs written in place), `new Map(m)` / `new Map(m.entries())`;
   * `new Set<T>()`, `new Set<T>(a)` (from an Array or a typed array), `new Set(s)`, `new Set(m.keys())`, `new Set(m.values())`.
   */
  newCollection(n: ts.NewExpression, cls: 'Map' | 'Set', expected?: Ty): Ex {
    const ta = n.typeArguments;
    const a = n.arguments ?? [];
    let ty: MapTy | SetTy | undefined;
    const source = a.length === 1 ? this.collectionSource(a[0]) : undefined;
    if (cls === 'Map') {
      if (ta?.length === 2) ty = mapOf(ta[0], ta[1], this.records);
      else if (isMap(expected)) ty = expected;
      else if (source?.mode === 'entries' && isMap(this.recvType(source.recv))) ty = this.recvType(source.recv) as MapTy;
      else if (a.length === 1) {
        // An array of pairs `[K, V][]` (unions.ts): the Map of those types.
        const t = this.recvType(a[0]);
        if (isList(t) && isTup(t.list) && t.list.tup.length === 2) ty = { map: t.list.tup[0], val: t.list.tup[1] } as MapTy;
      }
      if (a.length > 1) return fail(n, 'TSN013', 'new Map takes one argument: a list of [key, value] pairs or another Map');
    } else {
      if (ta?.length === 1) ty = setOf(ta[0], this.records);
      else if (isSet(expected)) ty = expected;
      if (ty === undefined && a.length === 1) {
        const t = this.recvType(a[0]);
        if (isList(t)) ty = { set: t.list };
        else if (isArr(t)) ty = { set: elemVal(t.arr) };
        else if (source && source.mode !== 'entries') ty = { set: this.collectionElem(source, a[0]) };
      }
    }
    if (ty === undefined) return fail(n, 'TSN012', `the type of this ${cls} is unknown: write \`new ${cls}<${cls === 'Map' ? 'K, V' : 'T'}>()\` or annotate the variable`);
    const T = rustTy(ty);
    const updated = `<${T}>::new()`;
    if (a.length === 0) return { code: updated, ty };
    if (isMap(ty)) return this.mapFrom(n, ty, a[0], source);
    if (a.length > 1) return fail(n, 'TSN013', 'new Set takes one array');
    const e = (ty as SetTy).set;
    const src = stripParens(a[0]);
    const t = this.recvType(src);
    const id = this.uid++;
    if (source && source.mode !== 'entries') {
      // Another Set, or the keys or values of a Map: in their order, like the JS iterator.
      const el = this.collectionElem(source, src);
      if (!tyEq(el, e)) fail(src, 'TSN013', `this gives ${tyName(el)} values, not ${tyName(e)}`);
      const r = this.recvCollection(source.recv);
      // Hermes copies the elements of another Set as they are (-0 included); those of an iterator (`s.values()`,
      // `m.keys()`…) it adds with `add`, which stores -0 as 0.
      const add = isSet(this.recvType(src)) ? 'add_raw' : 'add';
      const take = (k: Ex, v: Ex) => `tsn_s${id}.${add}(${source.mode === 'keys' ? k.code : v.code});`;
      return { code: `{ let mut tsn_s${id}: ${T} = ${updated}; ${this.walkCollection(r, `new Set(${src.getText()})`, take)} tsn_s${id} }`, ty };
    }
    if (isArr(t)) {
      if (!tyEq(elemVal(t.arr), e)) fail(src, 'TSN013', `a ${ARRAY_NAME[t.arr]} gives ${elemVal(t.arr)} values, not ${tyName(e)}`);
      const r = this.recv(src, false);
      return { code: `{ ${r.pre.join(' ')} let mut tsn_s${id}: ${T} = ${updated}; for &tsn_x in ${sl(r)}.iter() { tsn_s${id}.add(${readElem(t.arr, 'tsn_x')}); } tsn_s${id} }`, ty };
    }
    if (!isList(t) || !tyEq(t.list, e)) return fail(src, 'TSN013', `new Set<${tyName(e)}> takes an Array<${tyName(e)}> or a typed array, not ${t === undefined ? 'this expression' : tyName(t)}`);
    const r = this.recvList(src);
    const x = e === 'str' ? 'tsn_x.clone()' : '*tsn_x';
    // Hermes stores the elements of an Array as is: new Set([-0]) has -0 (with add, or from a typed array, it would be 0).
    return { code: `{ ${r.pre.join(' ')} let mut tsn_s${id}: ${T} = ${updated}; for tsn_x in ${r.base}.iter() { tsn_s${id}.add_raw(${x}); } tsn_s${id} }`, ty };
  }

  /**
   * `new Map(source)` with the type already known: `[k, v]` pairs written in place (all evaluated first, in order, and
   * then added: a repeated key keeps its first position and the last value, like JS), or another Map or its
   * `entries()` (the live entries in order; with object values, JS would share the objects: TSN017).
   */
  mapFrom(n: ts.NewExpression, ty: MapTy, arg: ts.Expression, source: { recv: ts.Expression; mode: 'keys' | 'values' | 'entries' } | undefined): Ex {
    const src = stripParens(arg);
    const T = rustTy(ty);
    const id = this.uid++;
    const m = `tsn_m${id}`;
    if (source?.mode === 'entries') {
      const t = this.recvType(source.recv);
      if (!isMap(t) || !tyEq(t, ty)) return fail(src, 'TSN013', `expected the entries of a ${tyName(ty)}, not ${t === undefined ? 'this expression' : tyName(t)}`);
      if (isObj(ty.val)) fail(src, 'TSN017', `new Map(m) puts the same objects (${tyName(ty.val)}) in a second map in JavaScript (copies natively): add new objects with set`);
      const r = this.recvCollection(source.recv);
      const take = (k: Ex, v: Ex) => `${m}.set(${k.code}, ${v.code}${ty.val === 'str' ? '.clone()' : ''});`;
      return { code: `{ let mut ${m}: ${T} = <${T}>::new(); ${this.walkCollection(r, `new Map(${src.getText()})`, take)} ${m} }`, ty };
    }
    if (!ts.isArrayLiteralExpression(src)) {
      const t = this.recvType(src);
      if (isList(t) && isTup(t.list)) {
        // An array of pairs (`[K, V]` tuples): in order; a repeated key keeps its first position and the last value.
        const pair: TupTy = { tup: [ty.map, ty.val] };
        if (!tyEq(t.list, pair)) return fail(src, 'TSN013', `new ${tyName(ty)} takes [${tyName(ty.map)}, ${tyName(ty.val)}] pairs, not ${tyName(t.list)}`);
        if (isObj(ty.val)) fail(src, 'TSN017', `new Map(pairs) puts the same objects (${tyName(ty.val)}) in the map in JavaScript (copies natively): add new objects with set`);
        const r = this.recvList(src);
        const cl = (x: Ty) => (isCopy(x) ? '' : '.clone()');
        return { code: `{ ${r.pre.join(' ')} let mut ${m}: ${T} = <${T}>::new(); for tsn_p in ${r.base}.iter() { ${m}.set(tsn_p.0${cl(ty.map)}, tsn_p.1${cl(ty.val)}); } ${m} }`, ty };
      }
      return fail(src, 'TSN099', 'new Map takes a list of pairs written in place, `new Map<K, V>([[k1, v1], [k2, v2]])`, another Map or `m.entries()`: [key, value] tuples are not a type of the language yet');
    }
    const steps: string[] = [];
    const evens: [string, string][] = [];
    for (const el of src.elements) {
      const pair = stripParens(el as ts.Expression);
      if (!ts.isArrayLiteralExpression(pair) || pair.elements.length !== 2 || pair.elements.some((x) => ts.isSpreadElement(x) || ts.isOmittedExpression(x))) {
        return fail(el, 'TSN099', 'each entry of new Map is a pair written in place, `[key, value]`');
      }
      const j = evens.length;
      steps.push(`let tsn_k${id}_${j}: ${rustTy(ty.map)} = ${this.want(pair.elements[0], ty.map)};`, `let tsn_v${id}_${j}: ${rustTy(ty.val)} = ${this.value(pair.elements[1], ty.val)};`);
      evens.push([`tsn_k${id}_${j}`, `tsn_v${id}_${j}`]);
    }
    return { code: `{ ${steps.join(' ')} let mut ${m}: ${T} = <${T}>::new(); ${evens.map(([k, v]) => `${m}.set(${k}, ${v});`).join(' ')} ${m} }`, ty };
  }

  /** A Map or a Set as a receiver: a variable or a place is used in place; any other expression goes to a temporary. */
  recvCollection(e: ts.Expression, kind?: 'elem' | 'shrink'): { pre: string[]; base: string; ty: MapTy | SetTy; fresh: boolean; root?: string } {
    const x = stripParens(e);
    const t = this.recvType(x);
    if (!isMap(t) && !isSet(t)) return fail(x, 'TSN013', `expected a Map or a Set, not ${t === undefined ? 'this expression' : tyName(t)}`);
    if (ts.isIdentifier(x) || isPart(x)) {
      if (kind) this.mutates(x, kind, x);
      const pre: string[] = [];
      return { pre, base: this.place(x, pre, kind !== undefined), ty: t, fresh: false, root: root(x) };
    }
    const tmp = `tsn_t${this.uid++}`;
    return { pre: [`let mut ${tmp}: ${rustTy(t)} = ${this.want(x, t)};`], base: tmp, ty: t, fresh: true };
  }

  /**
   * A traversal of a Map or a Set in insertion order, like its JS iterator: the length is read at each step
   * (it sees added entries), and a deleted entry is a hole that is skipped. `body` receives the key and the value
   * (in a Set, the element twice). With values that are not Copy, the value is a borrow and the collection stays
   * frozen while the body runs (TSN051); with Copy keys and values, the body can change it (as in JS),
   * but not reassign its variable (the JS iterator would carry on with the old collection).
   */
  walkCollection(r: { pre: string[]; base: string; ty: MapTy | SetTy; root?: string }, what: string, body: (k: Ex, v: Ex & { borrow?: boolean }) => string): string {
    const id = this.uid++;
    const [i, e] = [`tsn_i${id}`, `tsn_e${id}`];
    const t = r.ty;
    const copy = isSet(t) || shares(t.val);
    const K = isSet(t) ? t.set : t.map;
    const V = isSet(t) ? t.set : t.val;
    const reads = isSet(t) ? `${r.base}.entry(${i})` : copy ? `${r.base}.entry(${i})` : `${r.base}.entry_ref(${i})`;
    // A string is shared (cloning adds a reference): the body can use the key and the value several times.
    const cl = (x: Ty) => (shares(x) && !isCopy(x) ? '.clone()' : '');
    const k: Ex = { code: `${isSet(t) ? e : `${e}.0`}${cl(K)}`, ty: K };
    const v: Ex & { borrow?: boolean } = { code: isSet(t) ? `${e}${cl(V)}` : copy ? `${e}.1${cl(V)}` : `&${e}.1`, ty: V, borrow: isObj(V) };
    const inside = this.withFrozen(r.root, copy ? 'reassign' : 'all', what, () => body(k, v));
    return `{ ${r.pre.join(' ')} let _tsn_g${id} = ${r.base}.iterating(); let mut ${i}: usize = 0; while ${i} < ${r.base}.slots_len() { if let Some(${e}) = ${reads} { let _ = &${e}; ${inside} } ${i} += 1; } }`;
  }

  /** `s`, `m.keys()`, `m.values()`, `m.entries()`, `s.values()`, `s.keys()` as the source of Array.from or of a spread. */
  collectionSource(x: ts.Expression): { recv: ts.Expression; mode: 'keys' | 'values' | 'entries' } | undefined {
    x = stripParens(x);
    if (ts.isCallExpression(x) && ts.isPropertyAccessExpression(x.expression) && ['keys', 'values', 'entries'].includes(x.expression.name.text) && x.arguments.length === 0) {
      const t = this.recvType(x.expression.expression);
      if (isMap(t) || isSet(t)) return { recv: x.expression.expression, mode: x.expression.name.text as 'keys' | 'values' | 'entries' };
      return undefined;
    }
    const t = this.recvType(x);
    if (isSet(t)) return { recv: x, mode: 'values' };
    if (isMap(t)) return { recv: x, mode: 'entries' };
    return undefined;
  }

  /** The type of what a collectionSource source yields (a Map's entries are pairs: not yet). */
  collectionElem(c: { recv: ts.Expression; mode: 'keys' | 'values' | 'entries' }, at: ts.Node): Ty {
    const t = this.recvType(c.recv) as MapTy | SetTy;
    if (c.mode === 'entries') {
      // `[key, value]` pairs (tuples, unions.ts); those of a Set, [v, v].
      const [k, v] = isSet(t) ? [t.set, t.set] : [t.map, t.val];
      if (isObj(v) && !isCopy(v)) return fail(at, 'TSN017', `the entries of ${tyName(t)} hold its ${tyName(v)} objects, the same objects in JavaScript (copies natively): iterate with for (const [k, v] of m)`);
      return { tup: [k, v] };
    }
    if (isSet(t)) return t.set;
    return c.mode === 'keys' ? t.map : t.val;
  }

  /** `Array.from(s)`, `Array.from(m.keys(), (k, i) => …)`. */
  fromCollection(n: ts.CallExpression, c: { recv: ts.Expression; mode: 'keys' | 'values' | 'entries' }, mapFn: ts.Expression | undefined, expectedTy: Ty | undefined): Ex {
    const el = this.collectionElem(c, n.arguments[0]);
    const id = this.uid++;
    const [o, j] = [`tsn_o${id}`, `tsn_j${id}`];
    const r = this.recvCollection(c.recv);
    if (!mapFn) {
      if (isObj(el) && c.mode !== 'entries') fail(n.arguments[0], 'TSN017', 'Array.from(m.values()) puts the same objects in an array in JavaScript (copies natively): map them to new objects');
      const take = (k: Ex, v: Ex) => `${o}.push(${c.mode === 'entries' ? `(${k.code}, ${v.code.replace(/^&/, '')},)` : c.mode === 'keys' ? k.code : v.code});`;
      return { code: `{ let mut ${o}: Vec<${rustTy(el)}> = Vec::new(); ${this.walkCollection(r, `Array.from(${c.recv.getText()})`, take)} ${o} }`, ty: { list: el } };
    }
    let ty: Ty | undefined;
    const body = (k: Ex, v: Ex & { borrow?: boolean }) => {
      const x = c.mode === 'entries' ? { code: `(${k.code}, ${v.code.replace(/^&/, '')},)`, ty: el } : c.mode === 'keys' ? k : v;
      const cb = this.withFrozen(r.root, 'all', `Array.from(${c.recv.getText()}, …)`, () =>
        this.callback(mapFn, [{ code: x.code, ty: el, borrow: isObj(el) && c.mode !== 'entries' }, { code: `(${j} as i32)`, ty: 'i32' }], { any: expectedTy }));
      if (cb.ty === 'void') fail(mapFn, 'TSN013', 'the map function of Array.from must return a value');
      ty = cb.ty;
      return `${o}.push(${cb.code}); ${j} += 1;`;
    };
    const rec = this.walkCollection(r, `Array.from(${c.recv.getText()}, …)`, body);
    return { code: `{ let mut ${j}: usize = 0; let mut ${o}: Vec<${rustTy(ty!)}> = Vec::new(); ${rec} ${o} }`, ty: { list: ty! } };
  }

  /**
   * `Map.groupBy(items, (x, i) => key)` (ES2024), on an Array or a typed array: a Map from each key to its
   * elements, with the keys in order of first appearance (SameValueZero: -0 is stored as 0) and the elements
   * in their order. The callback receives (element, index) once per element, in order; while it runs, the Array does not
   * change (TSN051: the JS iterator would see the added elements).
   */
  group(n: ts.CallExpression, expected?: Ty): Ex {
    const a = n.arguments;
    if (a.length !== 2) return fail(n, 'TSN013', 'Map.groupBy expects 2 arguments: the elements and a function that returns the key of each one');
    const src = stripParens(a[0]);
    const t = this.recvType(src);
    const id = this.uid++;
    const [o, k, nn, w, q] = [`tsn_o${id}`, `tsn_k${id}`, `tsn_n${id}`, `tsn_w${id}`, `tsn_q${id}`];
    let pre: string[];
    let reads: string;
    let len: string;
    let e: Ty;
    let rootSrc: string | undefined;
    if (isList(t)) {
      const r = this.recvList(src);
      e = r.elem;
      if (isObj(e)) fail(n, 'TSN017', `Map.groupBy puts the same objects (${tyName(e)}) in the groups in JavaScript (copies natively): group their indices or keys, or build new objects with a loop`);
      pre = r.pre;
      len = `${r.base}.len()`;
      reads = `${r.base}[${k}]${shared(e) ? '.clone()' : ''}`;
      rootSrc = r.root;
    } else if (isArr(t)) {
      const r = this.recv(src, false);
      e = elemVal(r.elem);
      pre = r.pre;
      len = lenOf(r);
      reads = readElem(r.elem, elemAt(r, k));
    } else {
      return fail(src, 'TSN013', `Map.groupBy takes an Array or a typed array, not ${t === undefined ? 'this expression' : tyName(t)}`);
    }
    const hint = isMap(expected) ? expected.map : undefined;
    const args = [{ code: `${w}${shared(e) ? '.clone()' : ''}`, ty: e }, { code: `(${k} as i32)`, ty: 'i32' as Ty }];
    const cb = this.withFrozen(rootSrc, 'all', 'the callback of Map.groupBy', () => this.callback(a[1], args, { any: hint }));
    let K: Ty = cb.ty;
    if (isLitTy(K)) K = K.lit;
    if (!isScalar(K) && K !== 'str') return fail(a[1], 'TSN013', `the key of Map.groupBy is a number, a boolean or a string, not ${tyName(K)} (JavaScript compares objects by identity, native code would compare values)`);
    let key = cb.code;
    if (hint !== undefined && !tyEq(hint, K)) {
      if (hint === 'f64' && K === 'i32') key = `((${key}) as f64)`;
      else return fail(a[1], 'TSN013', `this callback gives ${tyName(K)} keys, not ${tyName(hint)}`);
      K = hint;
    }
    const ty: MapTy = { map: K, val: { list: e } };
    const T = rustTy(e);
    return {
      code: `{ ${pre.join(' ')} let mut ${o}: ${rustTy(ty)} = <${rustTy(ty)}>::new(); let ${nn}: usize = ${len}; let mut ${k}: usize = 0; while ${k} < ${nn} { let ${w}: ${T} = ${reads}; let ${q}: ${rustTy(K)} = ${key}; match ${o}.get_mut(${q}.clone()) { Some(tsn_g) => tsn_g.push(${w}), None => ${o}.set(${q}, vec![${w}]) } ${k} += 1; } ${o} }`,
      ty,
    };
  }

  /**
   * The ES2025 set operations (`union`, `intersection`, `difference`, `symmetricDifference`, `isSubsetOf`,
   * `isSupersetOf`, `isDisjointFrom`), with another Set of the same elements as the argument: the algorithms of the
   * specification (which walk one or the other depending on the sizes) in TsnSet, with the elements as they are stored.
   */
  setOperation(n: ts.CallExpression, recvE: ts.Expression, name: string, t0: SetTy): Ex {
    const a = n.arguments;
    if (a.length !== 1) return fail(n, 'TSN013', `${name} expects 1 argument (another Set), got ${a.length}`);
    const other = stripParens(a[0]);
    const t1 = this.recvType(other);
    if (!isSet(t1)) {
      return fail(other, 'TSN013', `${name} takes another Set, not ${t1 === undefined ? 'this expression' : tyName(t1)} (JavaScript also accepts any object with size, has and keys, such as a Map: use new Set(m.keys()))`);
    }
    if (!tyEq(t1.set, t0.set)) return fail(other, 'TSN013', `${name} needs a Set of the same elements: ${recvE.getText()} has ${tyName(t0.set)} elements and ${other.getText()} has ${tyName(t1.set)} (convert one of them)`);
    const r = this.recvCollection(recvE);
    const r1 = this.recvCollection(other);
    const fn = { union: 'tsn_union', intersection: 'tsn_intersection', difference: 'tsn_difference', symmetricDifference: 'tsn_symmetric_difference', isSubsetOf: 'tsn_is_subset_of', isSupersetOf: 'tsn_is_superset_of', isDisjointFrom: 'tsn_is_disjoint_from' }[name]!;
    const ty: Ty = name.startsWith('is') ? 'bool' : { set: t0.set };
    return { code: `{ ${[...r.pre, ...r1.pre].join(' ')} ${r.base}.${fn}(&${r1.base}) }`, ty };
  }

  /** Methods of Map.prototype and Set.prototype. */
  collectionMethod(n: ts.CallExpression, recvE: ts.Expression, name: string, statement: boolean): Ex {
    const a = n.arguments;
    const t0 = this.recvType(recvE) as MapTy | SetTy;
    const map = isMap(t0);
    const nargs = (k: number) => {
      if (a.length !== k) fail(n, 'TSN013', `${name} expects ${k} ${k === 1 ? 'argument' : 'arguments'}, got ${a.length}`);
    };
    const SUPPORTED = map ? ['get', 'set', 'has', 'delete', 'clear', 'forEach'] : ['add', 'has', 'delete', 'clear', 'forEach'];
    if (['keys', 'values', 'entries'].includes(name)) return fail(n, 'TSN099', `${name}() is only supported as the iterable of a for … of, Array.from or a spread`);
    if (!map && SET_OPERATIONS.includes(name)) return this.setOperation(n, recvE, name, t0 as SetTy);
    if (!SUPPORTED.includes(name)) return fail(n, 'TSN099', `${name} is not supported on a ${map ? 'Map' : 'Set'} yet`);
    const MUTATES: Record<string, 'elem' | 'shrink'> = { set: 'elem', add: 'elem', delete: 'shrink', clear: 'shrink' };
    if (name === 'set' && map && isObj((t0 as MapTy).val)) this.fixedObjects(recvE, n.expression, '`set` can replace a value');
    const r = this.recvCollection(recvE, MUTATES[name]);
    const K = map ? (t0 as MapTy).map : (t0 as SetTy).set;
    const id = this.uid++;
    const kv = `tsn_q${id}`;
    const key = () => `let ${kv}: ${rustTy(K)} = ${this.want(a[0], K)};`;
    const blk = (parts: string[], ty: Ty): Ex => ({ code: `{ ${[...r.pre, ...parts].join(' ')} }`, ty });
    switch (name) {
      case 'get': {
        nargs(1);
        const V = (t0 as MapTy).val;
        const opt = isCopy(V) ? `${r.base}.get(${kv}).copied()` : shares(V) ? `${r.base}.get(${kv}).cloned()` : `${r.base}.get(${kv})`;
        return this.optionalBlk(n, [...r.pre, key()], opt, V, 'get(): no such key', statement, !shares(V));
      }
      case 'set':
      case 'add': {
        nargs(map ? 2 : 1);
        const parts = [key()];
        if (map) parts.push(`let tsn_w${id}: ${rustTy((t0 as MapTy).val)} = ${this.value(a[1], (t0 as MapTy).val)};`, `${r.base}.set(${kv}, tsn_w${id});`);
        else parts.push(`${r.base}.add(${kv});`);
        if (statement) return blk(parts, 'void');
        if (!r.fresh) fail(n, 'TSN017', `${name} returns the same ${map ? 'Map' : 'Set'}, which would be an alias: call it as a statement`);
        return blk([...parts, r.base], t0);
      }
      case 'has':
        nargs(1);
        return blk([key(), `${r.base}.has(${kv})`], 'bool');
      case 'delete':
        nargs(1);
        return blk([key(), `${r.base}.delete(${kv})`], 'bool');
      case 'clear':
        nargs(0);
        return blk([`${r.base}.clear();`], 'void');
      case 'forEach': {
        nargs(1);
        if (!statement) fail(n, 'TSN013', 'forEach returns undefined: call it as a statement');
        // JS calls cb(value, key) on a Map and cb(value, value) on a Set; the third argument (the collection) is not passed.
        const code = this.walkCollection(r, `a callback of ${recvE.getText()}.forEach`, (k, v) => `${this.callback(a[0], [v, { ...k, borrow: isObj(k.ty) }], 'void').code};`);
        return { code, ty: 'void' };
      }
    }
    return fail(n, 'TSN099', `${name} is not supported`);
  }

  /** `for (const [k, v] of m)`, `for (const k of m.keys())`, `for (const v of s)`… */
  forOfCollection(n: ts.ForOfStatement, d: Target, source: ts.Expression, mode: string, names: (string | undefined)[], init: ts.VariableDeclarationList) {
    const base0 = this.baseNameList(source);
    if (base0 !== undefined) {
      const reassigns = findReassignment(n.statement, base0);
      if (reassigns) fail(reassigns, 'TSN032', `"${base0}" is reassigned inside the for … of that iterates over it (the JavaScript iterator would keep the old collection): use another variable`);
    }
    const r = this.recvCollection(source);
    const t = r.ty;
    const id = this.uid++;
    const [i, e] = [`tsn_i${id}`, `tsn_e${id}`];
    const copy = isSet(t) || shares(t.val);
    const K = isSet(t) ? t.set : t.map;
    const V = isSet(t) ? t.set : t.val;
    const mut = (init.flags & ts.NodeFlags.Const) !== 0 ? '' : 'mut ';
    this.line('{');
    this.depth++;
    r.pre.forEach((l) => this.line(l));
    this.line(`let _tsn_g${id} = ${r.base}.iterating();`);
    this.line(`let mut ${i}: usize = 0;`);
    this.line(`${d.rust}: loop {`);
    this.withFrozen(r.root, copy ? 'reassign' : 'all', `a for … of over ${source.getText()}`, () =>
      this.scoped(() => {
        this.line(`if ${i} >= ${r.base}.slots_len() { break ${d.rust}; }`);
        const reads = copy ? `${r.base}.entry(${i})` : `${r.base}.entry_ref(${i})`;
        this.line(`let ${e} = match ${reads} { Some(tsn_x) => tsn_x, None => { ${i} += 1; continue ${d.rust}; } };`);
        this.line(`${i} += 1;`);
        const declares = (name: string | undefined, ty: Ty, code: string, borrowed: boolean) => {
          if (name === undefined) return;
          if (borrowed && isObj(ty)) {
            this.line(isCopy(ty) ? `let ${ident(name)}: ${rustTy(ty)} = ${code};` : `let ${ident(name)}: &${rustTy(ty)} = &${code};`);
            this.declare(name, ty, false, true);
          } else {
            this.line(`let ${mut}${ident(name)}: ${rustTy(ty)} = ${code};`);
            this.declare(name, ty);
          }
        };
        const cl = (x: Ty) => (shares(x) && !isCopy(x) ? '.clone()' : '');
        const kc = `${isSet(t) ? e : `${e}.0`}${cl(K)}`;
        const vc = `${isSet(t) ? e : `${e}.1`}${copy ? cl(V) : ''}`;
        if (mode === 'entries') {
          declares(names[0], K, kc, false);
          declares(names[1], V, vc, true);
        } else if (mode === 'keys') declares(names[0], K, kc, false);
        else declares(names[0], V, vc, true);
        this.withTarget(d, () => this.body(n.statement));
      }),
    );
    this.line('}');
    this.depth--;
    this.line('}');
  }

  /** `e instanceof RangeError` on the error of a `catch`: compares its class (every error is an `Error`). */
  instanceOf(n: ts.BinaryExpression): Ex {
    const l = stripParens(n.left);
    const r = stripParens(n.right);
    if (!(ts.isIdentifier(l) && this.lookup(l.text) === 'err')) {
      const c = instanceOfClass(this, n);
      if (c) return c;
    }
    if (!ts.isIdentifier(l) || this.lookup(l.text) !== 'err') {
      return fail(n, 'TSN048', '`instanceof` tests the error of a `catch (e)` against an error class (`e instanceof RangeError`), or an instance of a class of yours: every other value has one static type');
    }
    const own = ts.isIdentifier(r) && !this.lookup(r.text) ? this.classes.get(r.text) : undefined;
    if (own?.error) return { code: `${ident(l.text)}.is_class(${JSON.stringify(own.name)})`, ty: 'bool' };
    if (!ts.isIdentifier(r) || !ERROR_CLASSES.includes(r.text) || !this.global(r, r.text)) {
      return fail(r, 'TSN048', `a caught error can only be tested against ${ERROR_CLASSES.join(', ')}, or a custom error class of this file`);
    }
    return { code: `${ident(l.text)}.is(TsnErrKind::${r.text})`, ty: 'bool' };
  }

  /**
   * `e | 0`: inside, `(a / b)`, `(a % b)` or a chain of `+`, `-`, negation and Math.abs
   * between i32s are allowed. With arithmetic modulo 2^32 the chain gives the same result wrapping at each step (Rust)
   * as computing exactly and applying ToInt32 at the end (JS).
   */
  coercion(n: ts.BinaryExpression): string {
    return this.modular(n.left, n.operatorToken);
  }

  /**
   * Operand of a bitwise operator (or of `| 0`): JS applies ToInt32 to it, so it is worth the same as its modular
   * chain. An f64 (a number) goes through exact ToInt32 (`tsn_to_int32`).
   */
  modular(operand: ts.Expression, at: ts.Node): string {
    const e = stripParens(operand);
    const t = this.stringType(e) ?? 'i32';
    // A number (f64): JS ToInt32 (modulo 2^32, NaN and infinities give 0), exact: `tsn_to_int32`.
    if (t === 'f64') return `tsn_to_int32(${this.want(e, 'f64')})`;
    if (ts.isBinaryExpression(e) && (e.operatorToken.kind === K.SlashToken || e.operatorToken.kind === K.PercentToken)) {
      const f = e.operatorToken.kind === K.SlashToken ? 'tsn_idiv' : 'tsn_irem';
      return `${f}(${this.want(e.left, 'i32')}, ${this.want(e.right, 'i32')})`;
    }
    return this.chain(e);
  }

  /** Type of a modular chain: that of its first non-literal leaf (undefined if all are literals). */
  stringType(e: ts.Expression): Ty | undefined {
    e = stripParens(e);
    if (isAddSub(e)) {
      // If one side is a number (f64), the JS sum is of numbers: it is computed in f64 and then ToInt32.
      const [l, r] = [this.stringType(e.left), this.stringType(e.right)];
      return l === 'f64' || r === 'f64' ? 'f64' : (l ?? r);
    }
    if (isNegation(e)) return this.stringType(e.operand);
    if (isMathAbs(e)) return this.stringType(e.arguments[0]);
    if (isUshr(e)) return 'i32';
    if (ts.isBinaryExpression(e) && (e.operatorToken.kind === K.SlashToken || e.operatorToken.kind === K.PercentToken)) {
      return this.operandTy(e.left, e.right, 'i32');
    }
    if (this.elemU32(e)) return 'i32';
    // `x ^ 1.5`: a literal that is not an i32 is a number; ToInt32 (1).
    if (isLit(e)) return this.valueType(e, 'i32') === 'f64' ? 'f64' : undefined;
    return this.ex(e).ty;
  }

  /** `u[i]` of a Uint32Array: it is an f64, but as an operand of a bitwise operator ToInt32 gives its same bits. */
  elemU32(e: ts.Expression): e is ts.ElementAccessExpression {
    if (!ts.isElementAccessExpression(e) || !ts.isIdentifier(e.expression)) return false;
    const t = this.lookup(e.expression.text);
    return isArr(t) && t.arr === 'u32';
  }

  chain(e: ts.Expression): string {
    e = stripParens(e);
    if (isAddSub(e)) {
      const m = e.operatorToken.kind === K.PlusToken ? 'wrapping_add' : 'wrapping_sub';
      return `(${this.chain(e.left)}).${m}(${this.chain(e.right)})`;
    }
    if (isNegation(e)) return `(${this.chain(e.operand)}).wrapping_neg()`;
    if (isMathAbs(e)) return `(${this.chain(e.arguments[0])}).wrapping_abs()`;
    // `a >>> b` inside a chain: ToInt32 of a uint32 is its same bits.
    if (isUshr(e)) return `(${bitCode('>>>', this.modular(e.left, e.operatorToken), this.modular(e.right, e.operatorToken))} as i32)`;
    if (this.elemU32(e)) {
      // Out of range: ToInt32(undefined) is 0, and here the element is an operand of the chain (it goes through ToInt32).
      const b = this.arrayBase(e.expression, false);
      if (!this.inRange(e)) return `{ ${b.pre} ${this.indexOpt(e.argumentExpression)}.and_then(|tsn_i| ${b.code}.get(tsn_i)).map(|tsn_e| *tsn_e as i32).unwrap_or(0_i32) }`;
      return `{ ${b.pre} (${b.code}[${this.index(e.argumentExpression)}] as i32) }`;
    }
    return this.want(e, 'i32');
  }

  /** `x.subarray(…)` (the view that is only allowed as a receiver or argument). */
  isSubarray(e: ts.Expression): e is ts.CallExpression {
    const x = stripParens(e);
    return ts.isCallExpression(x) && ts.isPropertyAccessExpression(x.expression) && x.expression.name.text === 'subarray';
  }

  /** Type of a receiver without emitting it (a view `a.subarray(…)` has the type of `a`). */
  recvType(e: ts.Expression): Ty | undefined {
    const x = stripParens(e);
    const subs = this.substitutes.get(x);
    if (subs) return subs.ty;
    if (ts.isIdentifier(x) && !isOpt(this.lookup(x.text)) && !isUni(this.lookup(x.text))) return this.lookup(x.text);
    if (this.isSubarray(x)) return this.recvType(((x as ts.CallExpression).expression as ts.PropertyAccessExpression).expression);
    // `a[i]!`: the `!` changes nothing in JS; the type is that of the element.
    if (ts.isNonNullExpression(x) && ts.isElementAccessExpression(stripParens(x.expression))) return this.recvType(x.expression);
    // An element without a proven index: its type (the value depends on the use, which does not matter here).
    if (ts.isElementAccessExpression(x) && !x.questionDotToken && !ts.isOptionalChain(x) && !this.inRange(x)) {
      const t = this.recvType(x.expression);
      if (isList(t)) return t.list;
      if (t === 'str') return 'str';
      if (isArr(t)) return elemVal(t.arr);
    }
    try {
      return this.ex(x).ty;
    } catch (err) {
      if (err instanceof CompileError) return undefined;
      throw err;
    }
  }

  /** The array variable `e` comes from (itself or the base of a view `a.subarray(…)`). */
  baseName(e: ts.Expression): string | undefined {
    const x = stripParens(e);
    if (ts.isIdentifier(x)) return isArr(this.lookup(x.text)) ? x.text : undefined;
    if (this.isSubarray(x)) return this.baseName(((x as ts.CallExpression).expression as ts.PropertyAccessExpression).expression);
    return undefined;
  }

  /**
   * An array used as the receiver of a method, the argument of `set` or the source of a copy. A variable is used in
   * place; `a.subarray(s, e)` is a range of `a` (the same memory, like the JS view); any other expression
   * creates a new array, which is stored in a temporary.
   */
  recv(e: ts.Expression, mutate: boolean): Recv {
    const x = stripParens(e);
    const place = this.typedPlace(x, mutate);
    if (place) return { pre: place.pre, elem: place.elem, base: place.base, fresh: false, fieldRoot: root(x) ?? 'this' };
    if (ts.isIdentifier(x)) {
      const inf = this.info(x.text);
      if (!inf || !isArr(inf.ty)) return fail(x, 'TSN013', `"${x.text}" is not a typed array`);
      this.notMoved(x);
      if (mutate) {
        this.writeAt(x.text, x);
        this.writes(x.text);
      }
      return { pre: [], elem: inf.ty.arr, base: ident(x.text), fresh: false, name: x.text };
    }
    if (this.isSubarray(x)) {
      const c = x as ts.CallExpression;
      const r0 = this.recv((c.expression as ts.PropertyAccessExpression).expression, mutate);
      if (c.arguments.length > 2) fail(c, 'TSN013', 'subarray expects at most 2 arguments (start, end)');
      const id = this.uid++;
      const s0 = c.arguments[0] ? this.want(c.arguments[0], 'i32') : '0_i32';
      const e0 = c.arguments[1] ? this.want(c.arguments[1], 'i32') : 'i32::MAX';
      const q = `tsn_q${id}`;
      const pre = [...r0.pre, `let ${q} = tsn_range(${lenOf(r0)}, ${s0}, ${e0});`];
      return {
        pre,
        elem: r0.elem,
        base: r0.base,
        ini: r0.ini ? `(${r0.ini} + ${q}.start)` : `${q}.start`,
        end: r0.ini ? `(${r0.ini} + ${q}.end)` : `${q}.end`,
        fresh: false,
        name: r0.name,
        fieldRoot: r0.fieldRoot,
      };
    }
    const t = this.ex(x).ty;
    if (!isArr(t)) return fail(x, 'TSN013', `expected a typed array, not ${tyName(t)}`);
    this.noAlias(x);
    const tmp = `tsn_t${this.uid++}`;
    return { pre: [`let mut ${tmp}: ${rustTy(t)} = ${this.want(x, t)};`], elem: t.arr, base: tmp, fresh: true };
  }

  /** Numeric type of a value being stored: an integer literal fits in i32 if the element is an integer. */
  valueType(e: ts.Expression, val: 'i32' | 'f64'): Ty {
    if (!isLit(e)) return this.ex(e).ty;
    if (val === 'f64') return 'f64';
    try {
      this.ex(e, 'i32');
      return 'i32';
    } catch (err) {
      if (err instanceof CompileError && err.diag.code === 'TSN014') return 'f64';
      throw err;
    }
  }

  /**
   * A value stored in an element of type `e`, with the JS conversion. Integer arrays accept an i32
   * or an f64 (which JS converts modulo 2^n, or clamps in Uint8ClampedArray); floating-point ones, an f64.
   */
  savedValue(x: ts.Expression, e: Elem): string {
    const t = this.valueType(x, elemVal(e));
    if (t === 'i32') {
      if (e === 'f64' || e === 'f32') fail(x, 'TSN013', `expected f64 but got i32: a ${ARRAY_NAME[e]} element is an f64 (convert with f64(x))`);
      return save(e, this.want(x, 'i32'), 'i32');
    }
    if (t === 'f64') return save(e, this.want(x, 'f64'), 'f64');
    return fail(x, 'TSN013', `a ${ARRAY_NAME[e]} element is a number, not ${tyName(t)}`);
  }

  /** The result of a callback stored in an element (map, from): like a write. */
  saveRes(e: Elem, r: Ex, at: ts.Node): string {
    if (r.ty === 'i32' && e !== 'f64' && e !== 'f32') return save(e, r.code, 'i32');
    if (r.ty === 'f64') return save(e, r.code, 'f64');
    return fail(at, 'TSN013', `the callback returns ${tyName(r.ty)}, but a ${ARRAY_NAME[e]} element is ${e === 'f64' || e === 'f32' ? 'an f64' : 'a number'}`);
  }

  /** `T.of(…)` and `T.from(source, mapFn?)`. */
  isStatic(n: ts.CallExpression, elem: Elem, name: string, expected?: Ty): Ex {
    const a = n.arguments;
    const ty: Ty = { arr: elem };
    const T = ELEM_RUST[elem];
    if (name === 'of') return { code: this.literalArr(a, elem), ty };
    if (name !== 'from') return fail(n, 'TSN030', `${ARRAY_NAME[elem]}.${name} is not supported`);
    if (a.length < 1 || a.length > 2) fail(n, 'TSN013', `${ARRAY_NAME[elem]}.from expects a source and an optional map function`);
    const src = stripParens(a[0]);
    if (a.length === 1) {
      if (ts.isArrayLiteralExpression(src)) return { code: this.literalArr(src.elements, elem), ty };
      const dl = this.fromList(src, elem);
      if (dl) return { code: dl, ty };
      if (!isArr(this.recvType(src))) fail(a[0], 'TSN013', `${ARRAY_NAME[elem]}.from copies a typed array, an Array of numbers or an array literal`);
      return { code: this.copy(src, elem), ty };
    }
    // With mapFn, JS first reads all the values of the source (its iterator) and then calls mapFn(v, k) for each one.
    const id = this.uid++;
    const [s, k, v, o] = [`tsn_s${id}`, `tsn_k${id}`, `tsn_v${id}`, `tsn_o${id}`];
    const pre: string[] = [];
    let vt: 'i32' | 'f64';
    let reads: string;
    if (ts.isArrayLiteralExpression(src)) {
      for (const x of src.elements) {
        if (ts.isSpreadElement(x) || ts.isOmittedExpression(x)) fail(x, 'TSN028', 'only plain elements are allowed in this array literal (no spread or holes)');
      }
      const types = src.elements.map((x) => this.valueType(x, 'i32'));
      types.forEach((t, i) => isNumeric(t) || fail(src.elements[i], 'TSN013', `expected a number, not ${tyName(t)}`));
      vt = types.every((t) => t === 'i32') ? 'i32' : 'f64';
      const codes = src.elements.map((x, i) => (vt === 'i32' || types[i] === 'f64' ? this.want(x, types[i]) : `(${this.want(x, 'i32')} as f64)`));
      pre.push(`let ${s}: Vec<${vt}> = vec![${codes.join(', ')}];`);
      reads = `${s}[${k}]`;
    } else {
      const r = this.recv(src, false);
      pre.push(...r.pre, `let ${s}: Vec<${ELEM_RUST[r.elem]}> = ${sl(r)}.to_vec();`);
      vt = elemVal(r.elem);
      reads = readElem(r.elem, `${s}[${k}]`);
    }
    const cb = this.callback(a[1], [{ code: v, ty: vt }, { code: `(${k} as i32)`, ty: 'i32' }], { num: elemVal(elem) });
    const code = `{ ${pre.join(' ')} let mut ${o}: Vec<${T}> = Vec::with_capacity(${s}.len()); let mut ${k}: usize = 0; while ${k} < ${s}.len() { let ${v} = ${reads}; ${o}.push(${this.saveRes(elem, cb, a[1])}); ${k} += 1; } ${o} }`;
    void expected;
    return { code, ty };
  }

  /** Methods of %TypedArray%.prototype. `statement`: the call is a statement (its value is not used). */
  method(n: ts.CallExpression, recvE: ts.Expression, name: string, expected: Ty | undefined, statement: boolean): Ex {
    const a = n.arguments;
    const nargs = (min: number, max: number) => {
      if (a.length < min || a.length > max) fail(n, 'TSN013', `${name} expects ${min === max ? min : `${min} to ${max}`} arguments, got ${a.length}`);
    };
    if (name === 'subarray') {
      return fail(n, 'TSN017', 'a.subarray(…) is a view that shares memory with a: use it directly as the receiver of a method (a.subarray(1, 3).fill(0)) or as a function argument; to copy, use a.slice(…)');
    }
    if (name === 'toLocaleString') return fail(n, 'TSN099', 'toLocaleString depends on the locale (Intl): use join()');
    if (name === 'join' || name === 'toString') {
      // Each element with Number::toString (a Float32Array, its value widened to f64, like JS) and the separator in between.
      if (a.length > (name === 'join' ? 1 : 0)) fail(n, 'TSN013', `${name} expects ${name === 'join' ? 'at most 1 argument (the separator)' : 'no arguments'}`);
      if (a[0] && this.sumType(a[0]) !== 'str') fail(a[0], 'TSN013', 'the separator of join is a string');
      const r = this.recv(recvE, false);
      const id = this.uid++;
      const sep = a[0] ? this.strSlice(a[0]) : rsUnits(',');
      const push = elemVal(r.elem) === 'f64' ? 'f' : 'i';
      return {
        // Hermes's RangeErrors if it does not fit (TypedArray.cpp: a separator that is too long, before anything else; afterwards, creating
        // the string).
        code: `{ ${r.pre.join(' ')} let tsn_s${id}: &[u16] = ${sep}; ${this.propLimit(`TsnBuf::sep_join(tsn_s${id}, ${sl(r)}.len())`)}; ${this.propLimit(`TsnBuf::fits_join(&${sl(r)}, tsn_s${id}.len(), 32, |&tsn_x| tsn_num_len_${push}(${readElem(r.elem, 'tsn_x')}), 1)`)}; let mut tsn_b${id} = TsnBuf::new(); for (tsn_k, &tsn_x) in ${sl(r)}.iter().enumerate() { if tsn_k > 0 { tsn_b${id}.s(tsn_s${id}); } tsn_b${id}.${push}(${readElem(r.elem, 'tsn_x')}); } ${this.propLimit(`tsn_b${id}.end_long()`)} }`,
        ty: 'str',
      };
    }
    if (['toSorted', 'toReversed', 'with'].includes(name)) {
      return fail(n, 'TSN099', `${name} is not supported: Hermes does not implement it on typed arrays (copy with slice() and then sort, reverse or write the element)`);
    }
    if (['keys', 'entries', 'values'].includes(name)) return fail(n, 'TSN099', `${name}() is only supported as the iterable of a for … of`);
    const WITH_CB = ['forEach', 'map', 'filter', 'reduce', 'reduceRight', 'some', 'every', 'find', 'findIndex', 'findLast', 'findLastIndex'];
    if (![...WITH_CB, 'fill', 'slice', 'set', 'copyWithin', 'indexOf', 'lastIndexOf', 'includes', 'reverse', 'sort', 'at'].includes(name)) {
      return fail(n, 'TSN099', `${name} is not supported on typed arrays`);
    }
    const r = this.recv(recvE, ['fill', 'reverse', 'sort', 'set', 'copyWithin'].includes(name));
    const e = r.elem;
    const T = ELEM_RUST[e];
    const val = elemVal(e);
    const id = this.uid++;
    const blk = (parts: string[], ty: Ty): Ex => ({ code: `{ ${[...r.pre, ...parts].join(' ')} }`, ty });
    // fill, reverse, sort and copyWithin return the same array: as a value only if it is new (otherwise it would be an alias).
    const same = (parts: string[]): Ex => {
      if (statement) return blk(parts, 'void');
      if (!r.fresh || r.ini) fail(n, 'TSN017', `${name} returns the same array, which would be an alias: call it as a statement (\`a.${name}(…);\`)`);
      return blk([...parts, r.base], { arr: e });
    };
    const statementOnly = () => {
      if (!statement) fail(n, 'TSN013', `${name} returns undefined: call it as a statement`);
    };
    const i32Opt = (i: number, def: string) => (a[i] ? this.want(a[i], 'i32') : def);
    const [nn, k, v, w, o] = [`tsn_n${id}`, `tsn_k${id}`, `tsn_v${id}`, `tsn_w${id}`, `tsn_o${id}`];
    const args = [{ code: v, ty: val as Ty }, { code: `(${k} as i32)`, ty: 'i32' as Ty }];
    const reads = `let ${w}: ${T} = ${elemAt(r, k)}; let ${v}: ${val} = ${readElem(e, w)};`;
    // JS traversals: the length is read at the start and each element on its iteration (the callback may write the array).
    const forward = (body: string) => [`let ${nn}: usize = ${lenOf(r)};`, `let mut ${k}: usize = 0;`, `while ${k} < ${nn} { ${reads} ${body} ${k} += 1; }`];
    const backwards = (body: string) => [`let mut ${k}: usize = ${lenOf(r)};`, `while ${k} > 0 { ${k} -= 1; ${reads} ${body} }`];
    const label = `'tsn_m${id}`;
    const search = (steps: string[], end: string, ty: Ty): Ex => ({ code: `(${label}: { ${[...r.pre, ...steps, end].join(' ')} })`, ty });
    switch (name) {
      case 'fill':
        nargs(1, 3);
        return same([
          `let ${v}: ${T} = ${this.savedValue(a[0], e)};`,
          `let tsn_q${id} = tsn_range(${lenOf(r)}, ${i32Opt(1, '0_i32')}, ${i32Opt(2, 'i32::MAX')});`,
          `${sl(r)}[tsn_q${id}].fill(${v});`,
        ]);
      case 'slice':
        nargs(0, 2);
        return blk([`let tsn_q${id} = tsn_range(${lenOf(r)}, ${i32Opt(0, '0_i32')}, ${i32Opt(1, 'i32::MAX')});`, `${sl(r)}[tsn_q${id}].to_vec()`], { arr: e });
      case 'reverse':
        nargs(0, 0);
        return same([`${sl(r)}.reverse();`]);
      case 'copyWithin':
        nargs(2, 3);
        return same([`tsn_copy_within(&mut ${sl(r)}, ${this.want(a[0], 'i32')}, ${this.want(a[1], 'i32')}, ${i32Opt(2, 'i32::MAX')});`]);
      case 'at': {
        nargs(1, 1);
        // Out of range, undefined (T | undefined); with `!`, a panic.
        const o = blk([`tsn_at_opt(${this.want(a[0], 'i32')}, ${lenOf(r)}).map(|tsn_i${id}| ${readElem(e, elemAt(r, `tsn_i${id}`))})`], val);
        return this.optional(n, o.code, val, 'at(): index out of range', statement);
      }
      case 'indexOf':
      case 'lastIndexOf':
      case 'includes': {
        nargs(1, 2);
        const t = this.valueType(a[0], val);
        if (!isNumeric(t)) fail(a[0], 'TSN013', `${name} searches for a number, not ${tyName(t)}`);
        // JS numbers are compared: in f64 if the value or the element is.
        const ct = t === 'f64' || val === 'f64' ? 'f64' : 'i32';
        const x = `tsn_x${id}`;
        const xs = this.want(a[0], t);
        const y = ct === val ? readElem(e, 'tsn_e') : `(${readElem(e, 'tsn_e')} as f64)`;
        // includes: SameValueZero (finds NaN); indexOf/lastIndexOf: === (never finds NaN). Both: -0 === +0.
        const eq = name === 'includes' && ct === 'f64' ? `{ let tsn_y = ${y}; tsn_y == ${x} || (tsn_y.is_nan() && ${x}.is_nan()) }` : `${y} == ${x}`;
        const fn = name === 'lastIndexOf' ? 'tsn_last_index_of' : 'tsn_index_of';
        const call = `${fn}(&${sl(r)}, ${i32Opt(1, name === 'lastIndexOf' ? 'i32::MAX' : '0_i32')}, |&tsn_e: &${T}| ${eq})`;
        return blk([`let ${x}: ${ct} = ${ct === t ? xs : `(${xs} as f64)`};`, name === 'includes' ? `(${call} >= 0)` : call], name === 'includes' ? 'bool' : 'i32');
      }
      case 'set': {
        nargs(1, 2);
        statementOnly();
        const off = i32Opt(1, '0_i32');
        const src = stripParens(a[0]);
        const s = `tsn_s${id}`;
        if (ts.isArrayLiteralExpression(src)) {
          return blk([
            `let ${s}: Vec<${T}> = ${this.literalArr(src.elements, e)};`,
            `let ${o} = ${this.prop(`tsn_set_offset(${off}, ${s}.len(), ${lenOf(r)}, false)`)};`,
            `${sl(r)}[${o}..${o} + ${s}.len()].copy_from_slice(&${s});`,
          ], 'void');
        }
        if (!isArr(this.recvType(src))) fail(a[0], 'TSN013', 'set copies from a typed array or an array literal');
        let rs = this.recv(src, false);
        // A field of the same root (`b.xs.set(b.xs.subarray(1))`, `bs[i].xs.set(bs[j].xs)`): it may be the same array;
        // the source is copied first, as JS does (the result is the same as copy_within).
        if (r.fieldRoot !== undefined && rs.fieldRoot === r.fieldRoot) {
          const tmp = `tsn_c${id}`;
          rs = { pre: [...rs.pre, `let ${tmp}: Vec<${ELEM_RUST[rs.elem]}> = ${sl(rs)}.to_vec();`], elem: rs.elem, base: tmp, fresh: true };
        }
        if (r.name !== undefined && rs.name === r.name) {
          // The same array (or views of it): JS copies as if the source were cloned first, just like copy_within.
          return blk([
            ...rs.pre,
            `let ${nn} = ${lenOf(rs)};`,
            `let ${o} = ${this.prop(`tsn_set_offset(${off}, ${nn}, ${lenOf(r)}, true)`)};`,
            `${r.base}.copy_within(${rs.ini ?? '0'}..${rs.ini ?? '0'} + ${nn}, ${r.ini ? `${r.ini} + ` : ''}${o});`,
          ], 'void');
        }
        const copy =
          ELEM_RUST[rs.elem] === T
            ? `${sl(r)}[${o}..${o} + ${nn}].copy_from_slice(&${sl(rs)});`
            : `for tsn_j in 0..${nn} { ${elemAt(r, `${o} + tsn_j`)} = ${save(e, readElem(rs.elem, elemAt(rs, 'tsn_j')), elemVal(rs.elem))}; }`;
        return blk([...rs.pre, `let ${nn} = ${lenOf(rs)};`, `let ${o} = ${this.prop(`tsn_set_offset(${off}, ${nn}, ${lenOf(r)}, true)`)};`, copy], 'void');
      }
      case 'sort': {
        nargs(0, 1);
        if (a.length === 0) {
          const c = e === 'f64' ? `${sl(r)}.sort_by(|x, y| tsn_num_cmp(*x, *y));` : e === 'f32' ? `${sl(r)}.sort_by(|x, y| tsn_num_cmp(*x as f64, *y as f64));` : `${sl(r)}.sort_unstable();`;
          return same([c]);
        }
        // Like the specification (and Hermes): a copy of the values is sorted and then written into the array.
        const cb = this.callback(a[0], [{ code: readElem(e, 'tsn_a'), ty: val }, { code: readElem(e, 'tsn_b'), ty: val }], 'cmp', true);
        // A comparator that may throw (a throw, or a function that throws): its closure returns Result and the error
        // leaves the sort before anything is written into the array, as in the specification.
        return same([
          `let mut ${o}: Vec<${T}> = ${sl(r)}.to_vec();`,
          cb.throws
            ? `${this.prop(`tsn_sort_by_try(&mut ${o}, |tsn_a: ${T}, tsn_b: ${T}| -> Result<f64, TsnErr> { Ok(${cb.code}) })`)};`
            : `tsn_sort_by(&mut ${o}, |tsn_a: ${T}, tsn_b: ${T}| -> f64 { ${cb.code} });`,
          `${sl(r)}.copy_from_slice(&${o});`,
        ]);
      }
      case 'forEach': {
        nargs(1, 1);
        statementOnly();
        const cb = this.callback(a[0], args, 'void');
        return blk(forward(`${cb.code};`), 'void');
      }
      case 'map': {
        nargs(1, 1);
        const cb = this.callback(a[0], args, { num: val });
        return blk([`let ${nn}: usize = ${lenOf(r)};`, `let mut ${o}: Vec<${T}> = vec![0_${T}; ${nn}];`, `let mut ${k}: usize = 0;`,
          `while ${k} < ${nn} { ${reads} ${o}[${k}] = ${this.saveRes(e, cb, a[0])}; ${k} += 1; }`, o], { arr: e });
      }
      case 'filter': {
        nargs(1, 1);
        const cb = this.callback(a[0], args, 'bool');
        return blk([`let mut ${o}: Vec<${T}> = Vec::new();`, ...forward(`if ${cb.code} { ${o}.push(${w}); }`), o], { arr: e });
      }
      case 'some':
      case 'every': {
        nargs(1, 1);
        const cb = this.callback(a[0], args, 'bool');
        const some = name === 'some';
        return search(forward(`if ${some ? '' : '!'}${cb.code} { break ${label} ${some}; }`), `${!some}`, 'bool');
      }
      case 'find':
      case 'findLast':
      case 'findIndex':
      case 'findLastIndex': {
        nargs(1, 1);
        const cb = this.callback(a[0], args, 'bool');
        const walk = name.startsWith('findLast') ? backwards : forward;
        if (name.endsWith('Index')) return search(walk(`if ${cb.code} { break ${label} (${k} as i32); }`), '-1_i32', 'i32');
        return this.optional(n, search(walk(`if ${cb.code} { break ${label} Some(${v}); }`), 'None', val).code, val, `${name}(): no element matches`, statement);
      }
      case 'reduce':
      case 'reduceRight': {
        nargs(1, 2);
        const f = stripParens(a[0]);
        const p0 = (ts.isArrowFunction(f) || ts.isFunctionExpression(f)) && f.parameters[0]?.type;
        let acc: Ty | undefined = p0 ? tyOfAnnotation(p0, this.records) : undefined;
        const ac = `tsn_acc${id}`;
        const steps: string[] = [];
        if (a.length === 2) {
          const init = a[1];
          if (acc === undefined) {
            if (isLit(init)) acc = expected !== undefined && isNumeric(expected) ? expected : val;
            else if (ts.isObjectLiteralExpression(stripParens(init))) acc = isRec(expected) ? expected : undefined;
            else acc = this.ex(init).ty;
          }
          if (acc === undefined) return fail(init, 'TSN012', 'the type of this accumulator is unknown: annotate the first parameter of the callback (`(acc: Name, v) => …`)');
          if (isArr(acc) || acc === 'void') fail(init, 'TSN013', `the accumulator of ${name} is a number, a boolean or a record, not ${tyName(acc)}`);
          this.noAlias(init);
          steps.push(`let ${nn}: usize = ${lenOf(r)};`, `let mut ${ac}: ${rustTy(acc)} = ${this.want(init, acc)};`);
          steps.push(name === 'reduce' ? `let mut ${k}: usize = 0;` : `let mut ${k}: usize = ${nn};`);
        } else {
          acc ??= val;
          if (!tyEq(acc, val)) fail(a[0], 'TSN013', `without an initial value the accumulator is the first element (${val}), not ${tyName(acc)}`);
          steps.push(
            `let ${nn}: usize = ${lenOf(r)};`,
            `if ${nn} == 0 { ${this.throws(`TsnErr::new(TsnErrKind::TypeError, "reduce needs to provide an initial value for an empty TypedArray")`)}; }`,
            name === 'reduce'
              ? `let mut ${ac}: ${val} = ${readElem(e, elemAt(r, '0'))}; let mut ${k}: usize = 1;`
              : `let mut ${ac}: ${val} = ${readElem(e, elemAt(r, `${nn} - 1`))}; let mut ${k}: usize = ${nn} - 1;`,
          );
        }
        const cb = this.callback(a[0], [{ code: ac, ty: acc }, ...args], acc);
        steps.push(
          name === 'reduce'
            ? `while ${k} < ${nn} { ${reads} ${ac} = ${cb.code}; ${k} += 1; }`
            : `while ${k} > 0 { ${k} -= 1; ${reads} ${ac} = ${cb.code}; }`,
          ac,
        );
        return blk(steps, acc);
      }
    }
    return fail(n, 'TSN099', `${name} is not supported on typed arrays`);
  }

  /**
   * A callback written in place (`(v, i) => …`, `function (v) { … }`) or the name of a function of the file,
   * called with `args` (Rust code already evaluated). It is compiled inside the method's loop: a labeled block in
   * which `return x` is `break 'label x`. It reads and writes outer variables like JS (it runs in the same
   * order), except a sort comparator (`closure`), which cannot write them (TSN034).
   * `ret`: the type it must return; `{ num }`: a number (i32 or f64, its own; `num` for a literal); `cmp`: the
   * result of a comparator, an f64.
   */
  callback(fn: ts.Expression, args: { code: string; ty: Ty; borrow?: boolean }[], ret: Ty | { num: 'i32' | 'f64' } | { any: Ty | undefined } | 'cmp', closure = false): Ex & { throws?: boolean } {
    const f = stripParens(fn);
    const receive = () => `this callback receives ${args.length} ${args.length === 1 ? 'argument' : 'arguments'} (${args.map((x) => tyName(x.ty)).join(', ')})`;
    const loc = ts.isIdentifier(f) ? localOf(f) : undefined;
    if (ts.isIdentifier(f) && (loc || (!this.lookup(f.text) && this.sigs.has(f.text)))) {
      const sig = loc ? lift(this, loc, fn) : this.sigs.get(f.text)!;
      const ownList = sig.params.slice(0, sig.local ?? sig.params.length);
      if (sig.async) fail(fn, 'TSN010', `"${f.text}" is async: it cannot be a callback (it would return a promise); await it in a loop instead`);
      if (ownList.length > args.length) fail(fn, 'TSN013', `"${f.text}" has ${ownList.length} parameters, but ${receive()}; the array itself is not passed`);
      ownList.forEach((p, i) => {
        if (!tyEq(p.ty, args[i].ty)) fail(fn, 'TSN013', `the parameter "${p.name}" of "${f.text}" is ${tyName(p.ty)}, but ${receive()}`);
        if (byRef(p.ty)) fail(fn, 'TSN046', `"${f.text}" changes its parameter "${p.name}", but a callback receives the elements being iterated, which are read-only (in JavaScript the same objects, natively borrowed copies): write \`a[i]…\` by index in a loop`);
      });
      // An object that is not Copy is borrowed (the parameter is &T); a borrowed element is already a reference.
      const arg = (i: number) => ((isObj(args[i].ty) && !isCopy(args[i].ty) && !args[i].borrow) || isCls(args[i].ty) ? `&${args[i].code}` : args[i].code);
      if (!loc) addCall(this.self, sig);
      const direct = !loc && this.self.stack && sig.stack && !this.self.panic === !sig.panic;
      let callCode = `${direct ? rsStack(sig.rs ?? ident(f.text)) : (sig.rs ?? ident(f.text))}(${[...ownList.map((_, i) => arg(i)), ...(direct ? ['tsn_pn'] : [])].join(', ')})`;
      if (direct) callCode = stackCall(callCode, sig.panic === true);
      if (loc && closure) {
        // A sort comparator: writes nothing outside (TSN034), not even through a local function.
        sig.params.slice(ownList.length).forEach((p) => {
          if (p.capture === 'mut' || (p.capture === 'cell' && p.writes) || byRef(p.ty) || (isArr(p.ty) && p.ty.mut)) {
            fail(fn, 'TSN034', `a sort comparator cannot write "${p.name.replace(/^tsn_k\d+_/, '')}", which is declared outside it ("${f.text}" changes it): the number and order of comparator calls differ between engines; compute it before or after sorting`);
          }
        });
      }
      if (loc) {
        // A local function: the callback's values in temporaries and the call with its captures, like `f(v, i)`.
        const pre: string[] = [];
        this.scopes.push(new Map());
        try {
          const ids = ownList.map((_, i) => {
            const nm = `tsn_cba${this.uid++}`;
            this.declare(nm, args[i].ty, false, args[i].borrow);
            pre.push(`let ${nm} = ${args[i].code};`);
            return synthetic(nm, fn);
          });
          const c = ts.factory.createCallExpression(f, undefined, ids);
          ts.setTextRange(c, { pos: fn.getStart(), end: fn.getEnd() });
          (c as { parent: ts.Node }).parent = fn.parent;
          callCode = `{ ${pre.join(' ')} ${this.callCode(c, f.text, sig, false, loc.usesThis ? 'this' : undefined, captureArgs(this, loc, fn))} }`;
        } finally {
          this.scopes.pop();
        }
      }
      // A function that throws: inside a comparator's closure, `?` leaves it; otherwise the error is thrown here. One
      // that may release the limit error while unwinding, inside a try: it is caught at the call (`catchLimit`).
      const withResult = sig.throws === true && !(direct && sig.panic);
      const caught = this.catchLimit(sig);
      if (caught) {
        if (escapesClosure(callCode)) fail(fn, 'TSN118', 'an argument of this callback can throw, and the callback can throw the string length error while unwinding: compute the argument into a local first');
        callCode = this.wrapLimit(callCode, withResult);
      }
      const noError = !withResult && !caught;
      const r: Ex = { code: noError ? callCode : closure && !this.self.panic ? this.propSite(callCode) : this.prop(callCode, withResult ? reallyThrows(sig) : false), ty: sig.ret };
      if (typeof ret === 'object' && 'any' in ret) {
        if (ret.any !== undefined && !tyEq(r.ty, ret.any)) fail(fn, 'TSN013', `the callback must return ${tyName(ret.any)}, not ${tyName(r.ty)}`);
        return r;
      }
      if (ret === 'cmp') {
        const throws = !noError && !this.self.panic;
        if (r.ty === 'i32') return { code: `(${r.code} as f64)`, ty: 'f64', throws };
        if (r.ty === 'f64') return { ...r, throws };
        return fail(fn, 'TSN013', `a comparator returns a number, not ${tyName(r.ty)}`);
      }
      if (typeof ret === 'object' && 'num' in ret) {
        if (!isNumeric(r.ty)) fail(fn, 'TSN013', `the callback must return a number, not ${tyName(r.ty)}`);
        return r;
      }
      if (ret === 'void') return { code: r.code, ty: 'void' };
      if (!tyEq(r.ty, ret)) fail(fn, 'TSN013', `the callback must return ${tyName(ret)}, not ${tyName(r.ty)}`);
      return r;
    }
    if (!ts.isArrowFunction(f) && !ts.isFunctionExpression(f)) {
      // A function value (a parameter, a variable, a field): it is called at each step (closures.ts).
      const tf = this.recvType(f);
      if (isFn(tf)) return this.callbackValue(fn, f, tf, args, ret, closure);
      return fail(fn, 'TSN013', 'expected a callback: an arrow function `(v, i) => …`, a function expression, the name of a function of this file or a function value');
    }
    if (ts.isFunctionExpression(f) && (f.name || f.asteriskToken)) fail(f, 'TSN007', 'a callback function expression cannot have a name or be a generator');
    if (f.typeParameters) fail(f, 'TSN011', 'generic callbacks are not supported');
    if (f.parameters.length > args.length) {
      fail(f.parameters[args.length], 'TSN099', `${receive()}: the array itself is not passed to the callback, use its variable`);
    }
    let rt: Ty | undefined = ret === 'cmp' ? 'f64' : typeof ret === 'object' && 'num' in ret ? undefined : typeof ret === 'object' && 'any' in ret ? ret.any : ret;
    if (f.type && ret !== 'cmp') {
      const at = tyOfAnnotation(f.type, this.records);
      if (rt !== undefined && !tyEq(at, rt)) fail(f.type, 'TSN013', `this callback must return ${tyName(rt)}, not ${tyName(at)}`);
      rt = at;
    }
    const id = this.uid++;
    const label = `'tsn_cb${id}`;
    const saved = {
      lines: this.lines, depth: this.depth, targets: this.targets, labels: this.labels, cb: this.cb, boundary: this.boundary,
      frames: this.frames, cbBase: this.cbBase, closure: this.closure, closureThrows: this.closureThrows, cbScope: this.cbScope, loopBase: this.loopBase,
      closureInTry: this.closureInTry,
    };
    this.loopBase = this.loopDepth() + 1;
    this.lines = [];
    this.depth = 0;
    this.targets = [];
    this.labels = [];
    this.scopes.push(new Map());
    this.cbScope = this.scopes.length - 1;
    if (closure) this.boundary = this.scopes.length - 1;
    // The callback goes inside the method's loop: an error jumps to the outer try blocks. A comparator is a Rust
    // closure: its errors leave it with `return Err` (and the sort throws them outside).
    if (closure) {
      this.closureInTry = this.frames.length > 0 || (this.closure && this.closureInTry);
      this.frames = [];
      this.closure = true;
      this.closureThrows = false;
    }
    this.cbBase = this.frames.length;
    try {
      f.parameters.forEach((p, i) => {
        if (!ts.isIdentifier(p.name) || p.initializer || p.dotDotDotToken || p.questionToken) {
          fail(p, 'TSN099', 'callback parameters are plain names (no default values, rest parameters or destructuring)');
        }
        const t = args[i].ty;
        if (p.type) {
          const at = tyOfAnnotation(p.type, this.records);
          if (!tyEq(at, t)) fail(p.type, 'TSN013', `this parameter receives ${tyName(t)}, not ${tyName(at)}`);
        }
        if (args[i].borrow) {
          // An element of the array being traversed: in JS the same object; here a read-only borrow (or a copy, if it is Copy).
          this.declare(p.name.text, t, false, true);
          this.line(isCopy(t) ? `let ${ident(p.name.text)}: ${rustTy(t)} = ${args[i].code};` : `let ${ident(p.name.text)}: &${rustTy(t)} = ${args[i].code};`);
        } else {
          this.declare(p.name.text, t);
          this.line(`let mut ${ident(p.name.text)}: ${rustTy(t)} = ${args[i].code};`);
        }
      });
      if (rt === undefined && typeof ret === 'object' && 'any' in ret) {
        // map, Array.from without an annotation: the type of what it returns (a numeric literal, f64).
        const sample = ts.isBlock(f.body) ? firstReturn(f.body) : f.body;
        if (!sample) rt = 'void';
        else if (isLit(sample)) rt = 'f64';
        else {
          try {
            rt = this.ex(sample).ty;
          } catch (err) {
            if (!(err instanceof CompileError)) throw err;
            return fail(f, 'TSN012', `the type this callback returns is unknown: annotate it (\`(v): Point => …\`), or the variable that receives the result`);
          }
        }
      }
      if (rt === undefined) {
        // map / from without an annotation: the type of what it returns (an integer literal, that of the element).
        const num = (ret as { num: 'i32' | 'f64' }).num;
        const sample = ts.isBlock(f.body) ? firstReturn(f.body) : f.body;
        try {
          rt = sample ? this.valueType(sample, num) : num;
        } catch (err) {
          if (!(err instanceof CompileError)) throw err;
          rt = num;
        }
        if (!isNumeric(rt)) fail(sample ?? f, 'TSN013', `the callback must return a number, not ${tyName(rt)}`);
      }
      this.cb = { label, ret: rt, cmp: ret === 'cmp' };
      let code: string;
      if (!ts.isBlock(f.body)) {
        if (rt === 'void') {
          this.line(this.discard(f.body) + ';');
          code = `{ ${this.lines.join('\n')} }`;
        } else {
          const value = this.callbackBodyValue(f.body);
          code = `{ ${this.lines.join('\n')} ${value} }`;
        }
      } else {
        f.body.statements.forEach((s) => this.stmt(s));
        const latest = f.body.statements[f.body.statements.length - 1];
        // No return at the end: JS returns undefined (falsy in a predicate).
        let queue = rt === 'void' ? '' : rt === 'bool' ? 'false' : latest && ts.isReturnStatement(latest) ? '' : 'unreachable!()';
        if (queue === 'unreachable!()') {
          // TypeScript knows whether the end is reachable: then the callback returns undefined in JavaScript (in a `map`, an
          // undefined element), which this type does not have. It used to be a panic at runtime.
          const tr = CHECKER?.getSignatureFromDeclaration(f)?.getReturnType();
          const parts = tr ? (tr.isUnion() ? tr.types : [tr]) : [];
          if (parts.some((p) => p.flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Void))) {
            fail(f, 'TSN013', `this callback can end without returning a value (JavaScript then gives undefined), and it must return ${tyName(rt)}: add a final \`return\` with a value (\`return 0;\`)`);
          }
        }
        code = `(${label}: { ${this.lines.join('\n')} ${queue} })`;
      }
      return { code, ty: rt, throws: this.closureThrows };
    } finally {
      this.scopes.pop();
      // A callback inside a comparator throws from the same closure: that is not lost on return.
      const threw = this.closureThrows;
      Object.assign(this, saved);
      if (!closure) this.closureThrows ||= threw;
    }
  }

  /**
   * A function value as a method callback (`xs.map(f)`, `ys.sort(cmp)`): `(f.0)(v, i)` at each step. It receives the
   * first arguments of the callback (those its type declares); objects, borrowed.
   */
  callbackValue(fn: ts.Expression, f: ts.Expression, t: FnTy, args: { code: string; ty: Ty; borrow?: boolean }[], ret: Ty | { num: 'i32' | 'f64' } | { any: Ty | undefined } | 'cmp', closure: boolean): Ex & { throws?: boolean } {
    if (t.fn.length > args.length) fail(fn, 'TSN013', `the function type ${tyName(t)} has ${t.fn.length} parameters, but this callback receives ${args.length}`);
    t.fn.forEach((p, i) => {
      if (!tyEq(p, args[i].ty)) fail(fn, 'TSN013', `the parameter ${i + 1} of ${tyName(t)} is ${tyName(p)}, but the callback receives ${tyName(args[i].ty)}`);
    });
    const arg = (i: number) => ((isObj(args[i].ty) && !isCopy(args[i].ty) && !args[i].borrow) || isCls(args[i].ty) ? `&${args[i].code}` : args[i].code);
    const callee = ts.isIdentifier(f) && this.lookup(f.text) !== undefined && !this.info(f.text)?.cell ? this.varRs(f.text) : `(${this.ex(f).code})`;
    const raw = `(${callee}.0)(${t.fn.map((_, i) => arg(i)).join(', ')})`;
    let code = this.catchValue(fn, raw, t, closure);
    // A value that may release the limit error while unwinding: inside a try, it is caught at the call.
    if (code === raw && this.catchLimit({ params: [], ret: t.ret, limit: limitValue(rustTy(t)) })) {
      if (escapesClosure(raw)) fail(fn, 'TSN118', 'reading this function value can throw, and the call can throw the string length error while unwinding: read it into a local first');
      code = closure ? this.propSite(this.wrapLimit(raw, false)) : this.prop(this.wrapLimit(raw, false), false);
    }
    const r: Ex = { code, ty: t.ret };
    const throws = closure && r.code !== raw;
    if (ret === 'cmp') {
      if (r.ty === 'i32') return { code: `(${r.code} as f64)`, ty: 'f64', throws };
      if (r.ty === 'f64') return { ...r, throws };
      return fail(fn, 'TSN013', `a comparator returns a number, not ${tyName(r.ty)}`);
    }
    if (typeof ret === 'object' && 'any' in ret) {
      if (ret.any !== undefined && !tyEq(r.ty, ret.any)) fail(fn, 'TSN013', `the callback must return ${tyName(ret.any)}, not ${tyName(r.ty)}`);
      return r;
    }
    if (typeof ret === 'object' && 'num' in ret) {
      if (!isNumeric(r.ty)) fail(fn, 'TSN013', `the callback must return a number, not ${tyName(r.ty)}`);
      return r;
    }
    if (ret === 'void') return { code: r.code, ty: 'void' };
    if (!tyEq(r.ty, ret)) fail(fn, 'TSN013', `the callback must return ${tyName(ret)}, not ${tyName(r.ty)}`);
    return r;
  }

  /** The value of `return x` (or of an arrow's body) in the current callback. */
  callbackBodyValue(e: ts.Expression): string {
    const cb = this.cb!;
    if (!cb.cmp) {
      // A returned object has to be new, or a variable of the callback itself (it is moved: `return acc`).
      const x = stripParens(e);
      const inf = ts.isIdentifier(x) ? this.info(x.text) : undefined;
      const own = ts.isIdentifier(x) && !inf?.borrow && !inf?.param && this.scopes.slice(this.cbScope).some((m) => m.has(x.text));
      if (isObj(cb.ret) && !own) this.noAlias(e);
      return this.want(e, cb.ret);
    }
    // Comparator: a JS number. `a - b` between i32s is computed in f64, exact as in JS (in i32 it could overflow).
    const x = stripParens(e);
    if (ts.isBinaryExpression(x) && (x.operatorToken.kind === K.MinusToken || x.operatorToken.kind === K.PlusToken) && !isLit(x)) {
      if (this.operandTy(x.left, x.right, 'f64') === 'i32') {
        return `((${this.want(x.left, 'i32')}) as f64 ${ARITH[x.operatorToken.kind]} (${this.want(x.right, 'i32')}) as f64)`;
      }
    }
    const t = this.valueType(x, 'f64');
    if (t === 'i32') return `(${this.want(x, 'i32')} as f64)`;
    if (t !== 'f64') fail(e, 'TSN013', `a comparator returns a number, not ${tyName(t)}`);
    return this.want(x, 'f64');
  }

  /** An expression whose value is discarded (body of a forEach arrow, `return x` in a void callback). */
  discard(e: ts.Expression): string {
    const x = stripParens(e);
    const op = ts.isPrefixUnaryExpression(x) || ts.isPostfixUnaryExpression(x) ? x.operator : undefined;
    if (ts.isCallExpression(x) || (ts.isBinaryExpression(x) && (isAssignment(x.operatorToken.kind) || x.operatorToken.kind === K.CommaToken)) || op === K.PlusPlusToken || op === K.MinusMinusToken) {
      return this.exprStmt(x);
    }
    return `let _ = ${this.ex(x).code}`;
  }

  /**
   * `[a, b, ...c]` as an Array: the element type comes from the context (annotation, parameter, return) or from the first
   * element that is not a literal (with none, f64 or boolean). The elements are evaluated in order, as in JS; those that
   * are objects have to be new (TSN017). `...c` copies the values of another Array or typed array (of numbers or
   * booleans; one of objects only if it is new, `[...f()]`).
   */
  listLiteral(els: readonly ts.Expression[], at: ts.Node, expected?: Ty): Ex {
    if (isArr(expected)) {
      return fail(at, 'TSN028', `an array literal is an Array, not a ${tyName(expected)}: use \`new ${tyName(expected)}([…])\` or \`${tyName(expected)}.of(…)\``);
    }
    let elem: Ty | undefined = isList(expected) ? expected.list : undefined;
    for (const x of els) if (ts.isOmittedExpression(x)) fail(x, 'TSN028', 'holes in an array literal (`[1, , 2]`) are not supported: an array has no empty slots natively');
    if (elem === undefined) {
      for (const x of els) {
        if (ts.isSpreadElement(x)) {
          const c = this.collectionSource(x.expression);
          const t = c ? undefined : this.recvType(x.expression);
          if (c) elem = this.collectionElem(c, x);
          else if (isList(t)) elem = t.list;
          else if (isArr(t)) elem = elemVal(t.arr);
          else if (t === 'str') elem = 'str';
        } else if (!isLit(x) && !ts.isObjectLiteralExpression(stripParens(x)) && !ts.isArrayLiteralExpression(stripParens(x))) elem = this.ex(x).ty;
        else if (isLit(x)) continue;
        if (elem !== undefined) break;
      }
      if (elem === undefined && els.length > 0 && els.every((x) => isLit(x))) elem = 'f64';
      if (elem === undefined && els.length > 0 && els.every((x) => x.kind === K.TrueKeyword || x.kind === K.FalseKeyword)) elem = 'bool';
      if (elem === undefined && els.length > 0 && ts.isArrayLiteralExpression(stripParens(els[0]))) elem = this.ex(els[0]).ty;
      if (elem === undefined) return fail(at, 'TSN012', 'the element type of this array is unknown: annotate the variable (`const a: f64[] = []`, `const ps: Point[] = [{ … }]`)');
    }
    if (elem === 'void') return fail(at, 'TSN013', 'an array of void is not supported');
    if (isArr(elem)) return fail(at, 'TSN011', insideTyped(elem, 'an array element'));
    const ty: ListTy = { list: elem };
    const T = rustTy(elem);
    if (els.length === 0) return { code: `Vec::<${T}>::new()`, ty };
    if (!els.some(ts.isSpreadElement)) return { code: `{ let tsn_l: Vec<${T}> = vec![${els.map((x) => this.value(x, elem)).join(', ')}]; tsn_l }`, ty };
    const id = this.uid++;
    const l = `tsn_l${id}`;
    const steps = els.map((x) => {
      if (!ts.isSpreadElement(x)) return `${l}.push(${this.value(x, elem)});`;
      const src = stripParens(x.expression);
      const col = this.collectionSource(src);
      if (col) {
        const el = this.collectionElem(col, x);
        if (!tyEq(el, elem)) fail(x, 'TSN013', `spreading ${src.getText()} gives ${tyName(el)} values, not ${tyName(elem)}`);
        // The entries are new pairs at each step (in JS too): only their values could be shared objects.
        if (isObj(el) && col.mode !== 'entries') fail(x, 'TSN017', `spreading ${src.getText()} puts the same objects in an array in JavaScript (copies natively): map them to new objects`);
        return this.walkCollection(this.recvCollection(col.recv), `a spread of ${src.getText()}`, (k, v) => `${l}.push(${col.mode === 'entries' ? `(${k.code}, ${v.code.replace(/^&/, '')},)` : col.mode === 'keys' ? k.code : v.code});`);
      }
      const t = this.recvType(src);
      if (t === 'str') {
        // A string is iterated by code points (its iterator): a surrogate pair is one element, a lone surrogate too.
        if (elem !== 'str') fail(x, 'TSN013', `spreading a string gives strings (one per code point), not ${tyName(elem)}`);
        return `{ let tsn_s: TsnStr = ${this.want(src, 'str')}; let mut tsn_i: usize = 0; while tsn_i < tsn_s.len() { let tsn_w: usize = tsn_cp_len(&tsn_s, tsn_i); ${l}.push(TsnStr::from_slice(&tsn_s[tsn_i..tsn_i + tsn_w])); tsn_i += tsn_w; } }`;
      }
      if (isArr(t)) {
        if (!tyEq(elemVal(t.arr), elem)) fail(x, 'TSN013', `spreading a ${ARRAY_NAME[t.arr]} gives ${elemVal(t.arr)} values, not ${tyName(elem)}`);
        const r = this.recv(src, false);
        return `{ ${r.pre.join(' ')} ${l}.extend(${sl(r)}.iter().map(|&tsn_x| ${readElem(t.arr, 'tsn_x')})); }`;
      }
      if (!isList(t) || !tyEq(t.list, elem)) return fail(x, 'TSN013', `expected an Array<${tyName(elem)}> to spread, not ${t === undefined ? 'this expression' : tyName(t)}`);
      if (isObj(elem)) {
        if (isPart(src) || ts.isIdentifier(src)) fail(x, 'TSN017', `spreading "${src.getText()}" would put the same objects in two arrays in JavaScript (copies natively): spread a new array, or map(…) to new objects`);
        return `${l}.extend(${this.want(src, t)});`;
      }
      return `${l}.extend_from_slice(&${this.want(src, t)}[..]);`;
    });
    return { code: `{ let mut ${l}: Vec<${T}> = Vec::new(); ${steps.join(' ')} ${l} }`, ty };
  }

  /** A value that is stored (element, field, push argument…): `want` and, if it is an object, that it is new. */
  value(x: ts.Expression, t: Ty): string {
    if (isObj(t)) this.noAlias(x);
    return this.keep(x, t);
  }

  /** `want` of a value stored elsewhere: a narrowed optional that owns an object is moved. */
  keep(x: ts.Expression, t: Ty): string {
    return this.keepWith(x, () => this.want(x, t));
  }
  keepWith<R>(x: ts.Expression, f: () => R): R {
    const previous = this.toMove;
    this.toMove = stripParens(x);
    try {
      return f();
    } finally {
      this.toMove = previous;
    }
  }

  /** `[a, b, c]` as the contents of a new typed array (`new T([…])`, `T.of`, `T.from([…])`). */
  literalArr(els: readonly ts.Expression[], e: Elem): string {
    for (const x of els) {
      if (ts.isSpreadElement(x) || ts.isOmittedExpression(x)) fail(x, 'TSN028', 'only plain elements are allowed in this array literal (no spread or holes)');
    }
    if (els.length === 0) return `Vec::<${ELEM_RUST[e]}>::new()`;
    return `{ let tsn_l: Vec<${ELEM_RUST[e]}> = vec![${els.map((x) => this.savedValue(x, e)).join(', ')}]; tsn_l }`;
  }

  /** `Float64Array.from(xs)`, `new Int8Array(xs)` with an Array of numbers: each value is stored with the JS conversion. */
  fromList(src: ts.Expression, e: Elem): string | undefined {
    const t = this.recvType(src);
    if (!isList(t) || (t.list !== 'i32' && t.list !== 'f64')) return undefined;
    const r = this.recvList(src);
    return `{ ${r.pre.join(' ')} ${r.base}.iter().map(|&tsn_x| ${save(e, 'tsn_x', t.list)}).collect::<Vec<${ELEM_RUST[e]}>>() }`;
  }

  /** Copy of a typed array into another element type: each value read is stored with the JS conversion. */
  copy(src: ts.Expression, e: Elem): string {
    const r = this.recv(src, false);
    const v =
      r.elem === e || (ELEM_RUST[r.elem] === ELEM_RUST[e] && e !== 'u8c')
        ? `${sl(r)}.to_vec()`
        : `${sl(r)}.iter().map(|&tsn_x| ${save(e, readElem(r.elem, 'tsn_x'), elemVal(r.elem))}).collect::<Vec<${ELEM_RUST[e]}>>()`;
    return `{ ${[...r.pre, v].join(' ')} }`;
  }

  /** `new T(n)` (zeros), `new T(otherTypedArray)` (copy with conversion) and `new T([…])` (literal). */
  newArray(n: ts.NewExpression, expected?: Ty): Ex {
    const c = n.expression;
    if (ts.isIdentifier(c) && (ERROR_CLASSES.includes(c.text) || c.text === 'AggregateError') && this.global(c, c.text)) {
      this.noErrorValue(n);
    }
    if (this.global(c, 'Array')) return this.newList(n, expected);
    if (this.global(c, 'Map') || this.global(c, 'Set')) return this.newCollection(n, (c as ts.Identifier).text as 'Map' | 'Set', expected);
    if (!ts.isIdentifier(c) || !(c.text in ARRAY_ELEM) || this.lookup(c.text)) {
      return fail(n, 'TSN099', '`new` is only supported for typed arrays (new Float64Array(n), new Int32Array(n)…)');
    }
    const elem = ARRAY_ELEM[c.text];
    const ty: Ty = { arr: elem };
    if (!n.arguments?.length) return { code: `Vec::<${ELEM_RUST[elem]}>::new()`, ty };
    if (n.arguments.length !== 1) {
      return fail(n, 'TSN030', `a view over an ArrayBuffer is not supported (it would alias another array): create it with new ${c.text}(n) (n: i32, the length), new ${c.text}(otherTypedArray) or new ${c.text}([…])`);
    }
    const a = stripParens(n.arguments[0]);
    if (ts.isArrayLiteralExpression(a)) return { code: this.literalArr(a.elements, elem), ty };
    if (isArr(this.recvType(a))) return { code: this.copy(a, elem), ty };
    const dl = this.fromList(a, elem);
    if (dl) return { code: dl, ty };
    // A negative length throws RangeError; a literal or the length of another array cannot be negative.
    const x = stripParens(n.arguments[0]);
    const len =
      ts.isNumericLiteral(x) || (ts.isPropertyAccessExpression(x) && x.name.text === 'length' && isArr(this.recvType(x.expression)))
        ? `(${this.want(n.arguments[0], 'i32')}) as usize`
        : this.prop(`tsn_len(${this.want(n.arguments[0], 'i32')})`);
    return { code: `vec![0_${ELEM_RUST[elem]}; ${len}]`, ty };
  }

  /** The type of an Array being created: the type argument (`new Array<f64>()`) or that of the context. */
  newListType(n: ts.NewExpression | ts.CallExpression, expected?: Ty): ListTy {
    const ta = n.typeArguments;
    if (ta?.length === 1) return { list: tyOfAnnotation(ta[0], this.records) };
    if (isList(expected)) return expected;
    return fail(n, 'TSN012', 'the element type of this array is unknown: write `new Array<f64>()` or annotate the variable');
  }

  /**
   * `new Array<T>()` (empty). `new Array<T>(n)` creates n holes in JS (no elements), which do not exist in a Vec: it is only
   * allowed as `new Array<T>(n).fill(v)` (see `listMethod`), TSN052 otherwise.
   */
  newList(n: ts.NewExpression | ts.CallExpression, expected?: Ty): Ex {
    const ty = this.newListType(n, expected);
    const a = n.arguments ?? [];
    if (a.length === 0) return { code: `Vec::<${rustTy(ty.list)}>::new()`, ty };
    return fail(n, 'TSN052', `\`${n.getText()}\` creates an array of empty slots (holes) in JavaScript, which native arrays do not have: write \`new Array<${tyName(ty.list)}>(n).fill(v)\`, \`Array.from({ length: n }, (_, i) => …)\` or an array literal`);
  }

  /**
   * An Array as the receiver of a method: a variable or a place (`p.items`, `a[i]`) is used in place (the indices
   * are evaluated once, into temporaries); any other expression creates a new Array, which goes to a temporary. `kind`: the
   * method writes to it (see `mutates`).
   */
  recvList(e: ts.Expression, kind?: 'elem' | 'shrink'): { pre: string[]; base: string; elem: Ty; fresh: boolean; root?: string } {
    const x = stripParens(e);
    const t = this.recvType(x);
    if (!isList(t)) return fail(x, 'TSN013', `expected an array, not ${t === undefined ? 'this expression' : tyName(t)}`);
    if (ts.isIdentifier(x) || isPart(x) || this.substitutes.has(x) || (ts.isNonNullExpression(x) && isOpt(this.declaredType(x)))) {
      if (kind) this.mutates(x, kind, x);
      const pre: string[] = [];
      return { pre, base: this.place(x, pre, kind !== undefined), elem: t.list, fresh: false, root: root(x) };
    }
    const tmp = `tsn_t${this.uid++}`;
    return { pre: [`let mut ${tmp}: ${rustTy(t)} = ${this.want(x, t)};`], base: tmp, elem: t.list, fresh: true };
  }

  /**
   * Rust code for a place (`a`, `p.items`, `a[i].pts`) with the indices already evaluated into temporaries of `pre`. `mut`: the
   * place is going to be written; `m.get(k)!` and `a.at(i)!` then give the value that is in the map or the array (not a copy
   * nor a read-only borrow), like the JS object.
   */
  place(x: ts.Expression, pre: string[], mut = false): string {
    x = stripParens(x);
    // The receiver of `x?.m()` (its value already checked) or a narrowed optional: the inner value, borrowed.
    if (this.substitutes.has(x)) return this.ex(x).code;
    // A collection field of an instance: its borrow, in `pre` (fields.ts).
    if (collectionField(this, x)) return borrowExpr(this, x, pre, mut, this.fieldRegion);
    // (`x!` of an optional: the value, or the panic if it is missing.)
    if ((ts.isIdentifier(x) || ts.isPropertyAccessExpression(x) || ts.isElementAccessExpression(x) || ts.isNonNullExpression(x)) && isOpt(this.declaredType(x))) return this.ex(x).code;
    if (mut && ts.isNonNullExpression(x) && partCall(stripParens(x.expression))) return this.partMut(stripParens(x.expression) as ts.CallExpression, pre);
    if (ts.isNonNullExpression(x)) return this.place(x.expression, pre, mut);
    if (ts.isPropertyAccessExpression(x) && isRec(this.recvType(x.expression))) {
      const r = this.recvType(x.expression) as RecTy;
      return `${this.place(x.expression, pre, mut)}.${ident(field(r, x.name).name)}`;
    }
    if (ts.isElementAccessExpression(x) && isList(this.recvType(x.expression))) {
      const i = `tsn_ix${this.uid++}`;
      const b = this.place(x.expression, pre, mut);
      if (!this.inRange(x)) {
        // Without a proven index: out of range JS reads undefined and whatever is done with it (`.x = v`, `[j]`) is
        // Hermes's TypeError; if it cannot be reproduced (the message depends on a value), TSN135.
        const deferred = this.deferred;
        const missing = this.undeferred(() => this.missingNonNull(x, deferred !== undefined));
        if (!missing) { this.noSubstitute(x, 'the element is then changed or read through, and native code cannot give the exact TypeError of JavaScript here'); }
        if (deferred) {
          // The borrow of a collection field taken right at the write (fields.ts): `b` does not exist yet. The index
          // is evaluated now, in order, and checked once the borrow is taken: after the value of `=`, where JS throws
          // (PutValue), and before the value of `op=`, `??=` and `++`, which read first.
          const o = `tsn_o${this.uid++}`;
          const check = `match ${o}${within(b)} { Some(tsn_k) => tsn_k, None => ${missing!.u} }`;
          pre.push(`let ${o}: Option<usize> = ${this.undeferred(() => this.indexOpt(x.argumentExpression))};`);
          // A read on the way to the target of `=` (`this.#grid[i][j].b = v` with `i` outside): JS throws while
          // evaluating the target, before the value; checked here with a read borrow that ends before it.
          if (!missing!.put && plainTarget(x)) pre.push(`{ ${read(deferred)} let _: usize = ${check}; }`);
          deferred.push(`let ${i}: usize = ${check};`);
          return `${b}[${i}]`;
        }
        pre.push(`let ${i}: usize = match (${this.indexOpt(x.argumentExpression)})${within(b)} { Some(tsn_k) => tsn_k, None => ${missing!.u} };`);
        return `${b}[${i}]`;
      }
      // (The length, from the borrow already taken; with the deferred borrow, `pre` runs before taking it and is read separately.)
      const len = this.deferred === undefined ? b : undefined;
      pre.push(`let ${i}: usize = ${this.undeferred(() => this.index(x.argumentExpression, len))};`);
      return `${b}[${i}]`;
    }
    const r = this.ex(x);
    return mut && r.mutCode ? r.mutCode : r.code;
  }

  /**
   * `m.get(k)!` or `a.at(i)!` as a place being written: the value inside the map (`get_mut`) or the array, with the key or
   * the index evaluated in `pre` (after the receiver, like JS); if it is missing, the `!` panic (undefined in JS).
   * `a.find(cb)!` is rejected: the callback reads the array while the element would be looked up to write it.
   */
  partMut(c: ts.CallExpression, pre: string[]): string {
    const callee = c.expression as ts.PropertyAccessExpression;
    const recvE = callee.expression;
    const name = callee.name.text;
    const t = this.recvType(recvE);
    const id = this.uid++;
    if (name === 'get' && isMap(t) && c.arguments.length === 1) {
      const b = this.place(recvE, pre, true);
      pre.push(`let tsn_q${id}: ${rustTy(t.map)} = ${this.want(c.arguments[0], t.map)};`);
      const missing = c.parent && ts.isNonNullExpression(c.parent) ? this.missingNonNull(c.parent) ?? this.assertion(c.parent) : undefined;
      // The place may appear twice in the code (`m.get(k)!.x += 1`): a key that is not Copy is cloned (TsnStr: Rc).
      return `(*(match ${b}.get_mut(tsn_q${id}${isCopy(t.map) ? '' : '.clone()'}) { Some(tsn_x) => tsn_x, None => ${(missing ?? this.assertion(c)).u} }))`;
    }
    if (name === 'at' && isList(t) && c.arguments.length === 1) {
      const b = this.place(recvE, pre, true);
      const missing = c.parent && ts.isNonNullExpression(c.parent) ? this.missingNonNull(c.parent) ?? this.assertion(c.parent) : undefined;
      pre.push(missing
        ? `let tsn_ix${id}: usize = match tsn_at_opt(${this.want(c.arguments[0], 'i32')}, ${b}.len()) { Some(tsn_x) => tsn_x, None => ${missing.u} };`
        : `let tsn_ix${id}: usize = tsn_at(${this.want(c.arguments[0], 'i32')}, ${b}.len());`);
      return `${b}[tsn_ix${id}]`;
    }
    return fail(c, 'TSN099', `the element found by ${name}() cannot be changed through the call yet: take its index, \`const i = a.${name === 'findLast' ? 'findLastIndex' : 'findIndex'}(…);\`, and change \`a[i]\``);
  }

  /** While `f` is emitted, the array `root` cannot be changed (TSN051): a callback of one of its methods or a for … of is running. */
  withFrozen<R>(root: string | undefined, kind: 'reassign' | 'shrink' | 'all', what: string, f: () => R): R {
    if (root === undefined) return f();
    const n = this.frozen.length;
    this.frozen.push({ root, kind, what });
    try {
      return f();
    } finally {
      this.frozen.length = n;
    }
  }

  /**
   * The result of a method that in JS may be `undefined` (pop, shift, at, find, findLast, Map.get), as
   * `Option<T>` in `opt`: with `!` in front, the value (panic if there is none: a JS `undefined`, documented difference);
   * on the left of `??`, the Option (resolved by `binary`); as a statement, it is discarded; otherwise, a value of type
   * `T | undefined`. `ref`: the Option is of a reference to the element, which stays in its array or map.
   */
  optional(n: ts.CallExpression, opt: string, ty: Ty, what: string, statement: boolean, ref = false): Ex {
    if (this.optionMode === n) return { code: opt, ty };
    if (statement) return { code: `{ let _ = ${opt}; }`, ty: 'void' };
    let p = n.parent;
    while (p && ts.isParenthesizedExpression(p)) p = p.parent;
    if (p && ts.isNonNullExpression(p)) return { code: `(match ${opt} { Some(tsn_x) => tsn_x, None => ${(this.missingNonNull(p) ?? this.assertion(p)).u} })`, ty };
    return this.flatten(opt, ty, ref, n);
  }

  /** A Rust `Option<T>` (`ref`: `Option<&T>`) as a value of type `T | undefined`; if T is already optional, a single one. */
  flatten(opt: string, ty: Ty, ref: boolean, n: ts.Node): Ex {
    if (!isOpt(ty)) return { code: opt, ty: tyOptional(ty, true, false, n), ref };
    // An element that is already optional: Option<Option<T>> (or of TsnNu) into a single one, with undefined if there is no element.
    const end = tyOptional(ty, true, false, n);
    const x = `tsn_x${this.uid++}`;
    const inside = ref ? `${x}.as_ref()` : x;
    const code = !isNu(end) ? (ref ? `(${opt}).and_then(|${x}| ${x}.as_ref())` : `(${opt}).flatten()`)
      : isNu(ty) ? `(match ${opt} { Some(${x}) => ${inside}, None => TsnNu::Undef })`
      : `(match ${opt} { Some(${x}) => TsnNu::from_n(${inside}), None => TsnNu::Undef })`;
    return { code, ty: end, ref };
  }

  /**
   * `a[i]` of an Array or a typed array on the left of `??` or compared with undefined: out of range (or with an
   * f64 index that is not a non-negative integer) it is undefined, as in JS; elsewhere it would be a panic.
   */
  optionalAccess(x: ts.Expression): Ex | undefined {
    x = stripParens(x);
    if (!ts.isElementAccessExpression(x)) return undefined;
    // `a?.[i]`, `r?.pts[i]`: the optional chain, with this index checked at its end (with no `?.` following an
    // optional, the chain is a normal access and continues below).
    if (ts.isOptionalChain(x) && this.indexInString !== x) {
      const previous = this.indexInString;
      this.indexInString = x;
      try {
        const c = this.optionalChain(x);
        if (c) return c;
      } finally {
        this.indexInString = previous;
      }
    }
    // The optional read of `readOption`: the array before the index (like JS) and outside the closure.
    const t = this.recvType(x.expression);
    if (t === 'str') return this.flatten(this.readOption(x), 'str', false, x);
    if (isArr(t)) return this.flatten(this.readOption(x), elemVal(t.arr), false, x);
    if (!isList(t)) return undefined;
    const copy = isCopy(t.list) || t.list === 'str';
    return this.flatten(this.readOption(x, copy), t.list, !copy, x);
  }

  /** `a.pop()`, `a.shift()`, `a.at(i)`, `a.find(cb)`, `a.findLast(cb)` of an Array and `m.get(k)`: they give T | undefined (see `optional`). */
  isOptionalMethod(c: ts.CallExpression): boolean {
    const f = c.expression;
    if (!ts.isPropertyAccessExpression(f)) return false;
    const t = this.recvType(f.expression);
    if (isList(t)) return !isOpt(t.list) && ['pop', 'shift', 'at', 'find', 'findLast'].includes(f.name.text);
    return isMap(t) && !isOpt(t.val) && f.name.text === 'get';
  }

  /** `new Array<T>(n).fill(v)`: n copies of v (a number or a boolean); a negative n is a RangeError, as in JS. */
  fullList(n: ts.CallExpression, updated: ts.NewExpression | ts.CallExpression, expected?: Ty): Ex {
    if (n.arguments.length !== 1) fail(n, 'TSN052', '`new Array<T>(n).fill(v)` takes only the value: fill a range of a filled array afterwards');
    // Without `<T>` or an expected type (`const g = new Array(n).fill(0)`): the type of the value, as in `const x = 0`.
    const ty = updated.typeArguments?.length === 1 || isList(expected) ? this.newListType(updated, expected) : { list: this.keepWith(n.arguments[0], () => this.ex(n.arguments[0]).ty) };
    if (ty.list === 'void') fail(n.arguments[0], 'TSN012', 'the element type of this array is unknown: write `new Array<f64>(n).fill(v)` or annotate the variable');
    if (isObj(ty.list)) fail(n.arguments[0], 'TSN017', 'fill puts the same object in every slot in JavaScript (copies natively): build the array with Array.from({ length: n }, () => ({ … }))');
    const len = this.prop(`tsn_new_len(${this.want(updated.arguments![0], 'i32')})`);
    return { code: `{ let tsn_n = ${len}; vec![${this.want(n.arguments[0], ty.list)}; tsn_n] }`, ty };
  }

  /** `Array.of(…)`, `Array.from(source, mapFn?)`. */
  staticList(n: ts.CallExpression, name: string, expected?: Ty): Ex {
    const a = n.arguments;
    if (name === 'of') {
      const r = this.listLiteral(a, n, n.typeArguments?.length === 1 ? { list: tyOfAnnotation(n.typeArguments[0], this.records) } : expected);
      if (!a.some(ts.isSpreadElement)) return r;
      const id = this.uid++;
      return { ...r, code: `{ let tsn_o${id} = ${r.code}; ${this.argsLimit(`tsn_o${id}.len()`, 'of')}; tsn_o${id} }` };
    }
    if (name === 'isArray') return fail(n, 'TSN099', 'Array.isArray: every value has one static type');
    if (name !== 'from') return fail(n, 'TSN099', `Array.${name} is not supported`);
    if (a.length < 1 || a.length > 2) fail(n, 'TSN013', 'Array.from expects a source and an optional map function');
    const src = stripParens(a[0]);
    const id = this.uid++;
    const [o, k, nn] = [`tsn_o${id}`, `tsn_k${id}`, `tsn_n${id}`];
    const result = (cb: Ex): ListTy => {
      if (cb.ty === 'void') fail(a[1], 'TSN013', 'the map function of Array.from must return a value');
      return { list: cb.ty };
    };
    const expectedTy = isList(expected) ? expected.list : n.typeArguments?.length === 1 ? tyOfAnnotation(n.typeArguments[0], this.records) : undefined;
    // { length: n }: JS calls mapFn(undefined, k) for k < ToLength(n) (a negative n gives 0).
    if (ts.isObjectLiteralExpression(src)) {
      const p = src.properties;
      if (p.length !== 1 || !ts.isPropertyAssignment(p[0]) || !ts.isIdentifier(p[0].name) || p[0].name.text !== 'length') {
        return fail(src, 'TSN013', 'Array.from takes an array, a typed array, a Set or `{ length: n }`');
      }
      if (a.length < 2) return fail(n, 'TSN052', '`Array.from({ length: n })` is an array of undefined: pass a map function, `Array.from({ length: n }, (_, i) => …)`');
      const len = this.want(p[0].initializer, 'i32');
      const cb = this.callback(a[1], [{ code: '()', ty: 'void' }, { code: `(${k} as i32)`, ty: 'i32' }], { any: expectedTy });
      const ty = result(cb);
      return { code: `{ let ${nn}: usize = (${len}).max(0) as usize; let mut ${o}: Vec<${rustTy(ty.list)}> = Vec::with_capacity(${nn}); let mut ${k}: usize = 0; while ${k} < ${nn} { ${o}.push(${cb.code}); ${k} += 1; } ${o} }`, ty };
    }
    const col = this.collectionSource(src);
    if (col) return this.fromCollection(n, col, a[1], expectedTy);
    const t = this.recvType(src);
    if (isArr(t)) {
      const r = this.recv(src, false);
      const val = elemVal(r.elem);
      if (a.length === 1) return { code: `{ ${r.pre.join(' ')} ${sl(r)}.iter().map(|&tsn_x| ${readElem(r.elem, 'tsn_x')}).collect::<Vec<${val}>>() }`, ty: { list: val } };
      // The typed array's iterator: the length and each element are read at each step.
      const cb = this.callback(a[1], [{ code: `tsn_v${id}`, ty: val }, { code: `(${k} as i32)`, ty: 'i32' }], { any: expectedTy });
      const ty = result(cb);
      return { code: `{ ${r.pre.join(' ')} let mut ${o}: Vec<${rustTy(ty.list)}> = Vec::new(); let mut ${k}: usize = 0; while ${k} < ${lenOf(r)} { let tsn_v${id}: ${val} = ${readElem(r.elem, elemAt(r, k))}; ${o}.push(${cb.code}); ${k} += 1; } ${o} }`, ty };
    }
    if (isList(t)) {
      const r = this.recvList(src);
      if (a.length === 1) {
        if (isObj(r.elem)) fail(src, 'TSN017', 'Array.from(a) puts the same objects in a second array in JavaScript (copies natively): map them to new objects, `Array.from(a, (p) => ({ … }))`');
        return { code: `{ ${r.pre.join(' ')} ${r.base}.to_vec() }`, ty: { list: r.elem } };
      }
      const borrow = !isCopy(r.elem);
      const v = `tsn_v${id}`;
      const reads = borrow ? '' : `let ${v}: ${rustTy(r.elem)} = ${r.base}[${k}];`;
      const cb = this.withFrozen(r.root, isObj(r.elem) ? 'all' : 'shrink', `Array.from(${src.getText()}, …)`, () =>
        this.callback(a[1], [{ code: borrow ? `&${r.base}[${k}]` : v, ty: r.elem, borrow: isObj(r.elem) }, { code: `(${k} as i32)`, ty: 'i32' }], { any: expectedTy }));
      const ty = result(cb);
      return { code: `{ ${r.pre.join(' ')} let mut ${o}: Vec<${rustTy(ty.list)}> = Vec::new(); let mut ${k}: usize = 0; while ${k} < ${r.base}.len() { ${reads} ${o}.push(${cb.code}); ${k} += 1; } ${o} }`, ty };
    }
    return fail(src, 'TSN013', `Array.from takes an array, a typed array, a Set or \`{ length: n }\`, not ${t === undefined ? 'this expression' : tyName(t)}`);
  }

  /** Methods of Array.prototype on an Array<T> (a Vec<T>). `statement`: the value is not used. */
  listMethod(n: ts.CallExpression, recvE: ts.Expression, name: string, expected: Ty | undefined, statement: boolean): Ex {
    const a = n.arguments;
    const nargs = (min: number, max: number) => {
      if (a.length < min || a.length > max) fail(n, 'TSN013', `${name} expects ${min === max ? min : `${min} to ${max}`} arguments, got ${a.length}`);
    };
    if (name === 'toLocaleString') return fail(n, 'TSN099', 'toLocaleString depends on the locale (Intl): use join()');
    if (name === 'join' || name === 'toString') {
      // Each element with the JS conversion (Number::toString, 'true'/'false', the string itself) and the separator in between.
      if (a.length > (name === 'join' ? 1 : 0)) fail(n, 'TSN013', `${name} expects ${name === 'join' ? 'at most 1 argument (the separator)' : 'no arguments'}`);
      if (a[0] && this.sumType(a[0]) !== 'str') fail(a[0], 'TSN013', 'the separator of join is a string');
      const r = this.recvList(recvE);
      const push = TEXT_ELEM[r.elem as string];
      if (!push) return fail(n, 'TSN099', `${name} of an array of ${tyName(r.elem)} is not supported: map the elements to strings first`);
      const id = this.uid++;
      const sep = a[0] ? this.strSlice(a[0]) : rsUnits(',');
      return {
        // (Hermes's "String is too long" if it does not fit.)
        code: `{ ${r.pre.join(' ')} let tsn_s${id}: &[u16] = ${sep}; ${this.propLimit(`TsnBuf::fits_join(&${r.base}, tsn_s${id}.len(), ${push === 's' ? 'u64::MAX / 2' : push === 'b' ? '5' : '32'}, |tsn_x| ${push === 's' ? 'tsn_x.len() as u64' : push === 'b' ? 'if *tsn_x { 4 } else { 5 }' : `tsn_num_len_${push}(*tsn_x)`}, 3)`)}; let mut tsn_b${id} = TsnBuf::new(); for (tsn_k, tsn_x) in ${r.base}.iter().enumerate() { if tsn_k > 0 { tsn_b${id}.s(tsn_s${id}); } tsn_b${id}.${push}(${push === 's' ? '&tsn_x[..]' : '*tsn_x'}); } ${this.propLimit(`tsn_b${id}.end_join()`)} }`,
        ty: 'str',
      };
    }
    if (['keys', 'entries', 'values'].includes(name)) return fail(n, 'TSN099', `${name}() is only supported as the iterable of a for … of`);
    if (name === 'toSorted') {
      return fail(n, 'TSN099', 'toSorted is not supported: Hermes (React Native 0.88/0.89) does not implement Array.prototype.toSorted, so the JavaScript side would throw a TypeError; copy and sort (`const b = a.slice(); b.sort(cmp);`)');
    }
    const SUPPORTED = ['push', 'pop', 'shift', 'unshift', 'splice', 'slice', 'concat', 'indexOf', 'lastIndexOf', 'includes', 'reverse', 'fill', 'sort', 'at',
      'forEach', 'map', 'filter', 'reduce', 'reduceRight', 'some', 'every', 'find', 'findIndex', 'findLast', 'findLastIndex',
      'copyWithin', 'flat', 'flatMap', 'toReversed', 'toSpliced', 'with'];
    if (!SUPPORTED.includes(name)) return fail(n, 'TSN099', `${name} is not supported on arrays yet`);
    const MUTATES: Record<string, 'elem' | 'shrink'> = { push: 'elem', unshift: 'elem', pop: 'shrink', shift: 'shrink', splice: 'shrink', reverse: 'elem', fill: 'elem', sort: 'elem', copyWithin: 'elem' };
    if (MUTATES[name] && name !== 'push' && isObj((this.recvType(recvE) as ListTy).list)) {
      this.fixedObjects(recvE, n.expression, `${name} ${MUTATES[name] === 'shrink' ? 'removes' : 'moves'} the elements`);
    }
    const r = this.recvList(recvE, MUTATES[name]);
    const e = r.elem;
    const T = rustTy(e);
    const base = r.base;
    const id = this.uid++;
    const blk = (parts: string[], ty: Ty): Ex => ({ code: `{ ${[...r.pre, ...parts].join(' ')} }`, ty });
    const same = (parts: string[]): Ex => {
      if (statement) return blk(parts, 'void');
      if (!r.fresh) fail(n, 'TSN017', `${name} returns the same array, which would be an alias: call it as a statement (\`a.${name}(…);\`)`);
      return blk([...parts, base], { list: e });
    };
    const scalarsOnly = (reason: string) => {
      if (isObj(e)) fail(n, 'TSN017', `${name} on an array of objects (${tyName(e)}) ${reason}`);
    };
    const i32Opt = (i: number, def: string) => (a[i] ? this.want(a[i], 'i32') : def);
    const [nn, k, w, o] = [`tsn_n${id}`, `tsn_k${id}`, `tsn_w${id}`, `tsn_o${id}`];
    // A string is a value (like a number): it is shared (Arc) instead of borrowed.
    const copy = isCopy(e) || shared(e);
    const cl = shared(e) ? '.clone()' : '';
    // Element k for a callback: a copy if it is Copy; otherwise, a (read-only) borrow.
    const reads = copy ? `let ${w}: ${T} = ${base}[${k}]${cl};` : '';
    const elemArg = { code: copy ? `${w}${cl}` : `&${base}[${k}]`, ty: e, borrow: isObj(e) };
    const args = [elemArg, { code: `(${k} as i32)`, ty: 'i32' as Ty }];
    const forward = (body: string) => [`let ${nn}: usize = ${base}.len();`, `let mut ${k}: usize = 0;`, `while ${k} < ${nn} { ${reads} ${body} ${k} += 1; }`];
    const backwards = (body: string) => [`let mut ${k}: usize = ${base}.len();`, `while ${k} > 0 { ${k} -= 1; ${reads} ${body} }`];
    const label = `'tsn_m${id}`;
    const search = (steps: string[], end: string, ty: Ty): Ex => ({ code: `(${label}: { ${[...r.pre, ...steps, end].join(' ')} })`, ty });
    // Callbacks: while they run, the array is not shortened (JS would skip the indices that no longer exist) and, if its
    // elements are objects (the callbacks receive them borrowed), it is not written.
    const cb = (fn: ts.Expression, as: { code: string; ty: Ty; borrow?: boolean }[], ret: Parameters<FnEmitter['callback']>[2]) =>
      this.withFrozen(r.root, isObj(e) ? 'all' : 'shrink', `a callback of ${recvE.getText()}.${name}`, () => this.callback(fn, as, ret));
    switch (name) {
      case 'push':
      case 'unshift': {
        // JS evaluates all the arguments before appending (with spread, `a.push(...b)`, like a literal [...b]).
        if (a.some(ts.isSpreadElement)) {
          const all = this.listLiteral(a, n, { list: e });
          const puts = name === 'push' ? `${base}.extend(tsn_p${id});` : `${base}.splice(0..0, tsn_p${id});`;
          return blk([`let tsn_p${id}: Vec<${T}> = ${all.code};`, `${this.argsLimit(`tsn_p${id}.len()`, 'motor')};`, puts, statement ? '' : `(${base}.len() as i32)`], statement ? 'void' : 'i32');
        }
        const ts_ = a.map((x, i) => `let tsn_p${id}_${i}: ${T} = ${this.value(x, e)};`);
        const vs = a.map((_, i) => `tsn_p${id}_${i}`);
        const puts = name === 'push' ? vs.map((v) => `${base}.push(${v});`) : [`${base}.splice(0..0, [${vs.join(', ')}]);`];
        return blk([...ts_, ...puts, statement ? '' : `(${base}.len() as i32)`], statement ? 'void' : 'i32');
      }
      case 'pop':
        nargs(0, 0);
        return this.optionalBlk(n, r.pre, `${base}.pop()`, e, 'pop(): the array is empty', statement);
      case 'shift':
        nargs(0, 0);
        return this.optionalBlk(n, r.pre, `(if ${base}.is_empty() { None } else { Some(${base}.remove(0)) })`, e, 'shift(): the array is empty', statement);
      case 'splice': {
        const items = a.slice(2).map((x) => this.value(x, e));
        const dc = a.length === 0 ? 'Some(0)' : a.length === 1 ? 'None' : `Some(${this.want(a[1], 'i32')})`;
        return blk([`tsn_splice(&mut ${base}, ${i32Opt(0, '0_i32')}, ${dc}, vec![${items.join(', ')}])`], { list: e });
      }
      case 'slice':
        nargs(0, 2);
        scalarsOnly('puts the same objects in a second array in JavaScript (copies natively): map them to new objects (`a.map((p) => ({ … }))`)');
        return blk([`let tsn_q${id} = tsn_range(${base}.len(), ${i32Opt(0, '0_i32')}, ${i32Opt(1, 'i32::MAX')});`, `${base}[tsn_q${id}].to_vec()`], { list: e });
      case 'concat': {
        scalarsOnly('puts the same objects in a second array in JavaScript (copies natively): use a loop with push of new objects');
        const parts = a.map((x) => {
          const t = this.recvType(x);
          if (isList(t) && tyEq(t.list, e)) {
            const rr = this.recvList(x);
            return `{ ${rr.pre.join(' ')} ${o}.extend_from_slice(&${rr.base}[..]); }`;
          }
          return `${o}.push(${this.want(x, e)});`;
        });
        return blk([`let mut ${o}: Vec<${T}> = ${base}.to_vec();`, ...parts, o], { list: e });
      }
      case 'indexOf':
      case 'lastIndexOf':
      case 'includes': {
        nargs(1, 2);
        const x = `tsn_x${id}`;
        if (isCls(e)) {
          // Class instances: identity, as in JS (the same Rc).
          const fn = name === 'lastIndexOf' ? 'tsn_last_index_of' : 'tsn_index_of';
          const call = `${fn}(&${base}[..], ${i32Opt(1, name === 'lastIndexOf' ? 'i32::MAX' : '0_i32')}, |tsn_e: &${T}| ::std::rc::Rc::ptr_eq(tsn_e, &${x}))`;
          return blk([`let ${x}: ${T} = ${this.want(a[0], e)};`, name === 'includes' ? `(${call} >= 0)` : call], name === 'includes' ? 'bool' : 'i32');
        }
        if (!isScalar(e) && e !== 'str') fail(n, 'TSN013', `${name} on an array of ${tyName(e)} compares object identity in JavaScript: use findIndex/some with a condition on the fields`);
        let eq: string;
        let pre: string;
        if (e === 'str') {
          // Strings: === and SameValueZero are unit-by-unit equality.
          if (this.sumType(a[0]) !== 'str') fail(a[0], 'TSN013', `${name} searches for a string, not ${tyName(this.sumType(a[0]))}`);
          pre = `let ${x}: TsnStr = ${this.want(a[0], 'str')};`;
          const fn = name === 'lastIndexOf' ? 'tsn_last_index_of' : 'tsn_index_of';
          const call = `${fn}(&${base}[..], ${i32Opt(1, name === 'lastIndexOf' ? 'i32::MAX' : '0_i32')}, |tsn_e: &TsnStr| tsn_e[..] == ${x}[..])`;
          return blk([pre, name === 'includes' ? `(${call} >= 0)` : call], name === 'includes' ? 'bool' : 'i32');
        }
        if (e === 'bool') {
          pre = `let ${x}: bool = ${this.want(a[0], 'bool')};`;
          eq = `tsn_e == ${x}`;
        } else {
          const t = this.valueType(a[0], e);
          if (!isNumeric(t)) fail(a[0], 'TSN013', `${name} searches for a number, not ${tyName(t)}`);
          const ct = t === 'f64' || e === 'f64' ? 'f64' : 'i32';
          const xs = this.want(a[0], t);
          pre = `let ${x}: ${ct} = ${ct === t ? xs : `(${xs} as f64)`};`;
          const y = ct === e ? 'tsn_e' : '(tsn_e as f64)';
          eq = name === 'includes' && ct === 'f64' ? `{ let tsn_y = ${y}; tsn_y == ${x} || (tsn_y.is_nan() && ${x}.is_nan()) }` : `${y} == ${x}`;
        }
        const fn = name === 'lastIndexOf' ? 'tsn_last_index_of' : 'tsn_index_of';
        const call = `${fn}(&${base}[..], ${i32Opt(1, name === 'lastIndexOf' ? 'i32::MAX' : '0_i32')}, |&tsn_e: &${T}| ${eq})`;
        return blk([pre, name === 'includes' ? `(${call} >= 0)` : call], name === 'includes' ? 'bool' : 'i32');
      }
      case 'reverse':
        nargs(0, 0);
        return same([`${base}.reverse();`]);
      case 'copyWithin':
        // In JS it copies the references: with objects, two positions would be the same object (copies here).
        nargs(2, 3);
        scalarsOnly('puts the same object in two positions in JavaScript (copies natively): copy the fields in a loop');
        return same([`tsn_copy_within_list(&mut ${base}[..], ${this.want(a[0], 'i32')}, ${this.want(a[1], 'i32')}, ${i32Opt(2, 'i32::MAX')});`]);
      case 'toReversed':
        nargs(0, 0);
        scalarsOnly('puts the same objects in a second array in JavaScript (copies natively): map them to new objects and reverse');
        return blk([`${base}.iter().rev().cloned().collect::<Vec<${T}>>()`], { list: e });
      case 'toSpliced': {
        scalarsOnly('puts the same objects in a second array in JavaScript (copies natively): use splice on a new array of new objects');
        // Like splice, on a copy: with no arguments it removes nothing; with only the start, up to the end.
        const items = a.slice(2).map((x) => this.value(x, e));
        const dc = a.length === 0 ? 'Some(0)' : a.length === 1 ? 'None' : `Some(${this.want(a[1], 'i32')})`;
        return blk([`let tsn_s${id}: i32 = ${i32Opt(0, '0_i32')};`, `let tsn_d${id}: Option<i32> = ${dc};`, `let tsn_i${id}: Vec<${T}> = vec![${items.join(', ')}];`,
          `let mut ${o}: Vec<${T}> = ${base}.to_vec();`, `let _ = tsn_splice(&mut ${o}, tsn_s${id}, tsn_d${id}, tsn_i${id});`, o], { list: e });
      }
      case 'with': {
        nargs(2, 2);
        scalarsOnly('puts the same objects in a second array in JavaScript (copies natively): build the new array with map');
        // Relative index (negative from the end); out of range, RangeError (Hermes's message).
        return blk([`let tsn_j${id}: i32 = ${this.want(a[0], 'i32')};`, `let tsn_v${id}: ${T} = ${this.value(a[1], e)};`,
          `let tsn_k${id}: usize = match tsn_at_opt(tsn_j${id}, ${base}.len()) { Some(tsn_x) => tsn_x, None => ${this.throws('TsnErr::new(TsnErrKind::RangeError, "invalid or out-of-range index")')} };`,
          `let mut ${o}: Vec<${T}> = ${base}.to_vec();`, `${o}[tsn_k${id}] = tsn_v${id};`, o], { list: e });
      }
      case 'flat':
        return this.flat(n, r, statement);
      case 'flatMap': {
        nargs(1, 1);
        // The callback returns an array (its elements are appended: it is a new value, which is moved) or a single element.
        // The expected type for a literal: that of the result if it returns an array literal, that of the element if it returns an object.
        const f0 = stripParens(a[0]);
        const sample = ts.isArrowFunction(f0) || ts.isFunctionExpression(f0) ? (ts.isBlock(f0.body) ? firstReturn(f0.body) : f0.body) : undefined;
        const m0 = sample && stripParens(sample);
        const expectedTy = !isList(expected) || !m0 ? undefined : ts.isArrayLiteralExpression(m0) ? expected : ts.isObjectLiteralExpression(m0) ? expected.list : undefined;
        const c = cb(a[0], args, { any: expectedTy });
        if (c.ty === 'void') fail(a[0], 'TSN013', 'the callback of flatMap must return a value');
        const u = isList(c.ty) ? c.ty.list : c.ty;
        const puts = isList(c.ty) ? `${o}.extend(tsn_r${id});` : `${o}.push(tsn_r${id});`;
        return blk([`let ${nn}: usize = ${base}.len();`, `let mut ${o}: Vec<${rustTy(u)}> = Vec::new();`, `let mut ${k}: usize = 0;`,
          `while ${k} < ${nn} { ${reads} let tsn_r${id} = ${c.code}; ${puts} ${k} += 1; }`, o], { list: u });
      }
      case 'fill': {
        nargs(1, 3);
        if (isObj(e)) fail(a[0], 'TSN017', 'fill puts the same object in every slot in JavaScript (copies natively): write a loop that stores a new object in each');
        return same([`let tsn_v${id}: ${T} = ${this.want(a[0], e)};`, `let tsn_q${id} = tsn_range(${base}.len(), ${i32Opt(1, '0_i32')}, ${i32Opt(2, 'i32::MAX')});`, `${base}[tsn_q${id}].fill(tsn_v${id});`]);
      }
      case 'sort': {
        nargs(0, 1);
        if (a.length === 0) {
          // Like JS: by each element's string conversion, UTF-16 unit by unit, stable (`[10, 9, 1]` → `[1, 10, 9]`).
          const push = TEXT_ELEM[e as string];
          if (!push) {
            return fail(n, 'TSN053', `sort() without a comparator sorts by string conversion in JavaScript, which for ${tyName(e)} is not supported: pass a comparator`);
          }
          return same([push === 's' ? `${base}.sort();` : `tsn_sort_text(&mut ${base}, |tsn_x: &${T}, tsn_o: &mut TsnBuf| tsn_o.${push}(*tsn_x));`]);
        }
        const ca = copy ? { code: `(*tsn_a)${cl}`, ty: e } : { code: 'tsn_a', ty: e, borrow: true };
        const cbb = copy ? { code: `(*tsn_b)${cl}`, ty: e } : { code: 'tsn_b', ty: e, borrow: true };
        const c = this.withFrozen(r.root, 'all', `the comparator of ${recvE.getText()}.sort`, () => this.callback(a[0], [ca, cbb], 'cmp', true));
        return same([
          c.throws
            ? `${this.prop(`tsn_sort_list_try(&mut ${base}, |tsn_a: &${T}, tsn_b: &${T}| -> Result<f64, TsnErr> { Ok(${c.code}) })`)};`
            : `tsn_sort_list(&mut ${base}, |tsn_a: &${T}, tsn_b: &${T}| -> f64 { ${c.code} });`,
        ]);
      }
      case 'at': {
        nargs(1, 1);
        const i = `tsn_i${id}`;
        const v = copy ? `${base}[${i}]${cl}` : `&${base}[${i}]`;
        const len = `${base}.len()`;
        if (statement) return blk([`let _ = tsn_at_opt(${this.want(a[0], 'i32')}, ${len});`], 'void');
        let p = n.parent;
        while (p && ts.isParenthesizedExpression(p)) p = p.parent;
        if (this.optionMode !== n && p && ts.isNonNullExpression(p)) {
          const missing = this.missingNonNull(p) ?? this.assertion(p);
          return blk([`let ${i} = match tsn_at_opt(${this.want(a[0], 'i32')}, ${len}) { Some(tsn_x) => tsn_x, None => ${missing.u} };`, v], e);
        }
        const o = blk([`tsn_at_opt(${this.want(a[0], 'i32')}, ${len}).map(|${i}| ${v})`], e);
        return this.optional(n, o.code, e, 'at(): index out of range', false, !copy);
      }
      case 'forEach': {
        nargs(1, 1);
        if (!statement) fail(n, 'TSN013', 'forEach returns undefined: call it as a statement');
        const c = cb(a[0], args, 'void');
        return blk(forward(`${c.code};`), 'void');
      }
      case 'map': {
        nargs(1, 1);
        const c = cb(a[0], args, { any: isList(expected) ? expected.list : undefined });
        if (c.ty === 'void') fail(a[0], 'TSN013', 'the callback of map must return a value');
        return blk([`let ${nn}: usize = ${base}.len();`, `let mut ${o}: Vec<${rustTy(c.ty)}> = Vec::with_capacity(${nn});`, `let mut ${k}: usize = 0;`,
          `while ${k} < ${nn} { ${reads} let tsn_r${id} = ${c.code}; ${o}.push(tsn_r${id}); ${k} += 1; }`, o], { list: c.ty });
      }
      case 'filter': {
        nargs(1, 1);
        scalarsOnly('puts the same objects in a second array in JavaScript (copies natively): use findIndex/some, or build new objects with a loop');
        const c = cb(a[0], args, 'bool');
        return blk([`let mut ${o}: Vec<${T}> = Vec::new();`, ...forward(`if ${c.code} { ${o}.push(${w}); }`), o], { list: e });
      }
      case 'some':
      case 'every': {
        nargs(1, 1);
        const c = cb(a[0], args, 'bool');
        const some = name === 'some';
        return search(forward(`if ${some ? '' : '!'}${c.code} { break ${label} ${some}; }`), `${!some}`, 'bool');
      }
      case 'find':
      case 'findLast':
      case 'findIndex':
      case 'findLastIndex': {
        nargs(1, 1);
        const c = cb(a[0], args, 'bool');
        const walk = name.startsWith('findLast') ? backwards : forward;
        if (name.endsWith('Index')) return search(walk(`if ${c.code} { break ${label} (${k} as i32); }`), '-1_i32', 'i32');
        const found = copy ? w : `&${base}[${k}]`;
        const opt = `(${label}: { ${[...r.pre, ...walk(`if ${c.code} { break ${label} Some(${found}); }`), 'None'].join(' ')} })`;
        return this.optional(n, opt, e, `${name}(): no element matches`, statement, !copy);
      }
      case 'reduce':
      case 'reduceRight': {
        nargs(1, 2);
        const f = stripParens(a[0]);
        const p0 = (ts.isArrowFunction(f) || ts.isFunctionExpression(f)) && f.parameters[0]?.type;
        let acc: Ty | undefined = p0 ? tyOfAnnotation(p0, this.records) : undefined;
        const ac = `tsn_acc${id}`;
        const steps: string[] = [];
        if (a.length === 2) {
          const init = a[1];
          const x = stripParens(init);
          if (acc === undefined) {
            if (isLit(init)) acc = expected !== undefined && isNumeric(expected) ? expected : isNumeric(e) ? e : 'f64';
            else if (ts.isObjectLiteralExpression(x) || ts.isArrayLiteralExpression(x)) acc = isObj(expected) ? expected : ts.isArrayLiteralExpression(x) && x.elements.length ? this.ex(x).ty : undefined;
            else acc = this.ex(init).ty;
          }
          if (acc === undefined) return fail(init, 'TSN012', 'the type of this accumulator is unknown: annotate the first parameter of the callback (`(acc: Name, v) => …`)');
          if (acc === 'void' || isArr(acc)) fail(init, 'TSN013', `the accumulator of ${name} cannot be ${tyName(acc)}`);
          steps.push(`let ${nn}: usize = ${base}.len();`, `let mut ${ac}: ${rustTy(acc)} = ${this.value(init, acc)};`);
          steps.push(name === 'reduce' ? `let mut ${k}: usize = 0;` : `let mut ${k}: usize = ${nn};`);
        } else {
          acc ??= e;
          if (!tyEq(acc, e)) fail(a[0], 'TSN013', `without an initial value the accumulator is the first element (${tyName(e)}), not ${tyName(acc)}`);
          if (isObj(e)) fail(a[0], 'TSN017', `without an initial value the accumulator is the first element, the same object in JavaScript (a copy natively): pass an initial value`);
          steps.push(
            `let ${nn}: usize = ${base}.len();`,
            `if ${nn} == 0 { ${this.throws(`TsnErr::new(TsnErrKind::TypeError, "Array.prototype.reduce() requires an initial value with empty array")`)}; }`,
            name === 'reduce' ? `let mut ${ac}: ${T} = ${base}[0]; let mut ${k}: usize = 1;` : `let mut ${ac}: ${T} = ${base}[${nn} - 1]; let mut ${k}: usize = ${nn} - 1;`,
          );
        }
        const c = cb(a[0], [{ code: ac, ty: acc }, ...args], acc);
        steps.push(
          name === 'reduce' ? `while ${k} < ${nn} { ${reads} ${ac} = ${c.code}; ${k} += 1; }` : `while ${k} > 0 { ${k} -= 1; ${reads} ${ac} = ${c.code}; }`,
          ac,
        );
        return blk(steps, acc);
      }
    }
    return fail(n, 'TSN099', `${name} is not supported on arrays yet`);
  }

  /**
   * `a.flat(depth?)`: `depth` is a numeric literal, because the result's type depends on it; it flattens
   * `min(depth, levels)` levels of arrays, like JS's FlattenIntoArray. If what remains are objects, in JS the
   * result shares them with `a` (TSN017), unless `a` is a new value: then they are moved.
   */
  flat(n: ts.CallExpression, r: { pre: string[]; base: string; elem: Ty; fresh: boolean }, statement: boolean): Ex {
    const a = n.arguments;
    if (a.length > 1) fail(n, 'TSN013', `flat expects at most 1 argument (the depth), got ${a.length}`);
    let depth = 1;
    if (a.length === 1) {
      const d = stripParens(a[0]);
      const neg = ts.isPrefixUnaryExpression(d) && d.operator === K.MinusToken ? stripParens(d.operand) : undefined;
      const lit = neg ?? d;
      if (ts.isNumericLiteral(lit)) depth = neg ? 0 : Math.trunc(Number(lit.text));
      else return fail(a[0], 'TSN099', 'the depth of flat is a number literal, `a.flat(2)` (the type of the result depends on it; TypeScript cannot type `flat(Infinity)` either)');
    }
    let leaf: Ty = r.elem;
    let levels = 0;
    while (levels < depth && isList(leaf)) {
      leaf = leaf.list;
      levels++;
    }
    if (isObj(leaf) && !r.fresh) {
      fail(n, 'TSN017', `flat puts the same objects (${tyName(leaf)}) in a second array in JavaScript (copies natively): flatten a new array (\`a.map(…).flat()\`), or flatten more levels`);
    }
    const id = this.uid++;
    const o = `tsn_o${id}`;
    const moves = isObj(leaf);
    const take = moves ? 'into_iter()' : 'iter()';
    const puts = moves || isCopy(leaf) ? (moves ? 'tsn_x' : '*tsn_x') : 'tsn_x.clone()';
    let body = `${o}.push(${puts});`;
    let source = r.base;
    const vars: string[] = [];
    for (let i = 0; i <= levels; i++) vars.push(i === levels ? 'tsn_x' : `tsn_l${id}_${i}`);
    // Nested loops: the outer one walks `a`, each inner one the array of the previous level; the last, the elements.
    let code = '';
    const opening: string[] = [];
    for (let i = 0; i <= levels; i++) {
      opening.push(`for ${vars[i]} in ${source}.${take} {`);
      source = vars[i];
    }
    code = `${opening.join(' ')} ${body} ${'}'.repeat(levels + 1)}`;
    body = code;
    const res: Ex = { code: `{ ${[...r.pre, `let mut ${o}: Vec<${rustTy(leaf)}> = Vec::new();`, body, o].join(' ')} }`, ty: { list: leaf } };
    return statement ? { code: `{ let _ = ${res.code}; }`, ty: 'void' } : res;
  }

  /** `optional` with prior statements (those of the receiver). */
  optionalBlk(n: ts.CallExpression, pre: string[], opt: string, ty: Ty, what: string, statement: boolean, ref = false): Ex {
    return this.optional(n, pre.length ? `{ ${pre.join(' ')} ${opt} }` : opt, ty, what, statement, ref);
  }

  call(n: ts.CallExpression, expected?: Ty, statement = false): Ex {
    const f = n.expression;
    if (ts.isIdentifier(f) && (f.text === 'f64' || f.text === 'i32') && n.arguments.length === 1) {
      const a = this.ex(n.arguments[0]);
      if (!isNumeric(a.ty)) fail(n.arguments[0], 'TSN013', `${f.text}() needs a number, not ${tyName(a.ty)}`);
      return { code: `(${a.code} as ${f.text})`, ty: f.text };
    }
    if (ts.isPropertyAccessExpression(f) && ts.isIdentifier(f.expression) && f.expression.text === 'Math') {
      return this.math(n, f.name.text, expected);
    }
    if (ts.isPropertyAccessExpression(f) && this.global(f.expression, 'console')) return this.consoleLog(n, f.name.text);
    if (ts.isIdentifier(f) && (ERROR_CLASSES.includes(f.text) || f.text === 'AggregateError') && this.global(f, f.text)) this.noErrorValue(n);
    const builtin = intlCall(this, n) ?? dateCall(this, n) ?? this.globalsStr(n) ?? this.globals(n, expected);
    if (builtin) return builtin;
    const member = invokeMember(this, n);
    if (member) return member;
    if (ts.isIdentifier(f)) {
      // A local function (closures.ts): its Rust function, with the outer variables it uses passed as arguments.
      const loc = localOf(f);
      if (loc) {
        const sig = lift(this, loc, n);
        this.arity(n, f.text, sig);
        return { code: this.callCode(n, f.text, sig, true, loc.usesThis ? 'this' : undefined, captureArgs(this, loc, n)), ty: sig.ret };
      }
      // A function value in a variable or a parameter: `(f.0)(…)`.
      const tf = this.lookup(f.text);
      if (isFn(tf)) return callValue(this, n, tf, this.info(f.text)?.cell ? `(${this.ex(f).code})` : this.varRs(f.text), f.text);
      // An optional function, narrowed by TypeScript (`if (cb) cb(x)`).
      if (isOpt(tf) && isFn(tf.opt)) {
        const r = this.ex(f);
        if (!isFn(r.ty)) fail(f, 'TSN013', `"${f.text}" can be ${tf.u ? 'undefined' : 'null'} here: check it first (\`if (${f.text}) ${f.text}(…)\`), or call it with \`${f.text}?.(…)\``);
        return callValue(this, n, r.ty, `(${r.code})`, f.text);
      }
      const sig = this.sigs.get(f.text);
      if (!sig) return fail(f, 'TSN099', `unknown function "${f.text}"`);
      if (sig.async) {
        fail(n, 'TSN010', `"${f.text}" is async: call it with \`await ${f.text}(…)\` inside an async function (or in Promise.all); a promise cannot be stored or returned`);
      }
      this.arity(n, f.text, sig);
      return { code: this.callCode(n, f.text, sig), ty: sig.ret };
    }
    if (ts.isPropertyAccessExpression(f) && f.name.text === 'groupBy' && this.global(f.expression, 'Map')) return this.group(n, expected);
    if (this.global(f, 'Array')) return this.newList(n, expected);
    if (ts.isPropertyAccessExpression(f) && this.global(f.expression, 'Array')) return this.staticList(n, f.name.text, expected);
    if (ts.isPropertyAccessExpression(f) && f.name.text === 'fill' && isNewArray(f.expression, this)) return this.fullList(n, f.expression as ts.NewExpression | ts.CallExpression, expected);
    {
      const t = tableCall(this, n, expected, statement);
      if (t) return t;
    }
    if (ts.isPropertyAccessExpression(f) && isList(this.recvType(f.expression))) return this.withEvalAhead(n, f.expression, f.name.text, () => this.listMethod(n, f.expression, f.name.text, expected, statement));
    if (ts.isPropertyAccessExpression(f) && (isMap(this.recvType(f.expression)) || isSet(this.recvType(f.expression)))) {
      return this.withEvalAhead(n, f.expression, f.name.text, () => this.collectionMethod(n, f.expression, f.name.text, statement));
    }
    if (ts.isPropertyAccessExpression(f) && f.name.text === 'push' && isArr(this.recvType(f.expression))) {
      return fail(n, 'TSN029', '`push` does not exist: arrays have a fixed length; allocate with new Float64Array(n) and write by index');
    }
    if (ts.isPropertyAccessExpression(f) && ts.isIdentifier(f.expression) && f.expression.text in ARRAY_ELEM && !this.lookup(f.expression.text)) {
      return this.isStatic(n, ARRAY_ELEM[f.expression.text], f.name.text, expected);
    }
    if (ts.isPropertyAccessExpression(f) && isArr(this.recvType(f.expression))) {
      return this.method(n, f.expression, f.name.text, expected, statement);
    }
    if (ts.isPropertyAccessExpression(f)) {
      const rt = isLit(f.expression) ? 'f64' : this.recvType(f.expression);
      if (rt === 'str') return this.strMethod(n, f.expression, f.name.text);
      if (rt === 'f64' || rt === 'i32' || rt === 'bool') return this.numMethod(n, f.expression, f.name.text, rt);
      // The receiver does not compile (recvType swallows its error): that error says more than «call not supported»
      // (`a.map((v) => v).flat()` is TSN017; `xs.map((x) => [{ … }]).flat()` without annotation, TSN012).
      if (rt === undefined) this.ex(f.expression);
    }
    // A function value produced by another expression (a record field, an element, a call, an inline `(…) => …`).
    if (!ts.isIdentifier(f)) {
      const r = this.ex(f);
      if (isFn(r.ty)) return callValue(this, n, r.ty, r.code, f.getText().slice(0, 40));
    }
    return fail(n, 'TSN099', 'call not supported by the compiler');
  }

  /**
   * Call to a function of the file. An argument for a writable parameter is passed as `&mut x[..]`
   * (the same memory: the writes are visible to the caller, as in JS); it cannot also be another array argument
   * of the same call (TSN016). An argument for an Array/Map/Set/record parameter that the function changes
   * (`byRef`) is passed as `&mut place` (the variable or a part of it: `p.items`, `ps[i]`), and it cannot share a
   * variable with another object argument either (TSN016). With any `&mut`, the arguments that are not a place are
   * evaluated first, in order, into temporaries: that way the mutable borrow does not overlap their computation.
   */
  callCode(n: ts.CallExpression, name: string, sig: Sig, propagate = true, recv?: string, extra: ts.Expression[] = []): string {
    // The positional arguments: the ones written, undefined for the missing ones and, in a local function, its captures.
    const ownList = sig.local ?? sig.params.length;
    // A rest parameter (the last one of its own): a new Array with the leftover arguments, like the literal `[a, ...b]`.
    const rest = sig.params.slice(0, ownList).findIndex((p) => p.rest);
    const fixedOnes = rest >= 0 ? n.arguments.slice(0, rest) : n.arguments;
    const list: (ts.Expression | undefined)[] = [...fixedOnes, ...Array<undefined>(Math.max(0, ownList - fixedOnes.length)).fill(undefined), ...extra];
    // Without spreads and without changes in the function, the values on the stack (`&[a, b]`, a `&[T]`): no allocation.
    const restCode = rest < 0 ? '' : this.argsRest(n.arguments.slice(rest), n, sig.params[rest].ty as ListTy, rest);
    const isMut = (i: number) => {
      const t = sig.params[i].ty;
      return isArr(t) && t.mut === true;
    };
    const isRef = (i: number) => byRef(sig.params[i].ty);
    // The array variable of an argument (the variable itself or the base of a view a.subarray(…)).
    const variable = (a: ts.Expression) => this.baseName(a);
    const hasMut = sig.params.some((_, i) => isMut(i) || isRef(i));
    for (let i = 0; i < list.length; i++) {
      const a0 = list[i];
      const v = a0 && variable(a0);
      if (!a0 || !isMut(i) || v === undefined) continue;
      this.writeAt(v, a0);
      this.writes(v);
      list.forEach((b, j) => {
        if (b && j !== i && isArr(sig.params[j].ty) && variable(b) === v) {
          fail(b, 'TSN016', `"${v}" is passed to "${sig.params[i].name}", which ${name} writes, and also to "${sig.params[j].name}": pass a different array (in JavaScript both would be the same array)`);
        }
      });
    }
    // The variable an object argument that is a place comes from (`a`, `p.items`, `ps[i].q`), if it is one.
    const placeRoot = (a: ts.Expression) => (isPlace(a) ? root(a) : undefined);
    for (let i = 0; i < list.length; i++) {
      if (!isRef(i) || !list[i]) continue;
      const a = stripParens(list[i]!);
      if (fieldRoot(this, a)) continue;
      if (!isPlace(a)) {
        // m.get(k)!, a.find(…)!: a part that is not a Rust place (the JS place cannot be passed in order to change it).
        if (isPart(a)) fail(a, 'TSN046', `"${a.getText()}" is passed to "${sig.params[i].name}", which ${name} changes: only a variable or a part of one written with fields and indices (\`ps[i]\`, \`r.items\`) can be changed this way`);
        continue;
      }
      const v = root(a)!;
      this.mutates(a, isList(sig.params[i].ty) ? 'shrink' : 'elem', a);
      list.forEach((b, j) => {
        if (b && j !== i && isObj(sig.params[j].ty) && placeRoot(stripParens(b)) === v) {
          fail(b, 'TSN016', `"${v}" is passed (or a part of it) to "${sig.params[i].name}", which ${name} changes, and also to "${sig.params[j].name}": pass a different object (in JavaScript a change through one would show through the other)`);
        }
      });
    }
    const prevPre: string[] = [];
    const args = list.map((a0, i) => {
      const pt = sig.params[i].ty;
      if (i === rest) return restCode;
      // The missing ones are undefined (parameters `x?: T` and those with a default value).
      if (!a0) return optNone(pt as OptTy, 'u');
      const a = a0;
      // A capture in a shared cell: the cell's Rc, borrowed (closures.ts).
      if (sig.params[i].capture === 'cell' && ts.isIdentifier(a)) {
        if (sig.params[i].writes) this.writeAt(a.text, a);
        return `&${ident(a.text)}`;
      }
      // A capture that the local function reassigns: the variable itself, `&mut` (closures.ts).
      if (sig.params[i].capture === 'mut' && ts.isIdentifier(a)) {
        this.writeAt(a.text, a);
        return `&mut ${this.varRs(a.text)}`;
      }
      // A collection field of an instance (or a part of it): borrowed for the duration of the call (fields.ts).
      if (isObj(pt) && !isArr(pt) && !isOpt(pt) && fieldRoot(this, a)) {
        const t = this.recvType(a);
        if (t === undefined || !tyEq(t, pt)) return this.want(a, pt);
        const l = this.placeIn(stripParens(a), prevPre, isRef(i), n);
        return isRef(i) ? `&mut ${l}` : isCopy(pt) ? l : `&${l}`;
      }
      // A typed array that is a field or a borrow (`b.xs`, `this.counts`): its place, the same memory (writable if
      // the function writes it: its root changes).
      if (isArr(pt)) {
        const lt = this.placeInCall(stripParens(a), isMut(i), n, prevPre);
        if (lt) {
          if (lt.elem !== pt.arr) fail(a, 'TSN013', `expected ${tyName(pt)} but got ${ARRAY_NAME[lt.elem]}`);
          if (isMut(i)) {
            const v = root(stripParens(a));
            list.forEach((b, j) => {
              if (b && j !== i && v !== undefined && isObj(this.recvType(b)) && root(stripParens(b)) === v) {
                fail(b, 'TSN016', `"${stripParens(a).getText()}" is passed to "${sig.params[i].name}", which ${name} writes, and "${v}" (or a part of it) also to "${sig.params[j].name}": pass different objects (in JavaScript a write through one would show through the other)`);
              }
            });
          }
          return `&${isMut(i) ? 'mut ' : ''}${lt.base}[..]`;
        }
      }
      if (isArr(pt) && this.isSubarray(a)) {
        // A view: the range of the original array, the same memory (as in JS).
        const r = this.recv(a, isMut(i));
        if (r.elem !== pt.arr) fail(a, 'TSN013', `expected ${tyName(pt)} but got ${ARRAY_NAME[r.elem]}`);
        prevPre.push(...r.pre);
        return `&${isMut(i) ? 'mut ' : ''}${sl(r)}`;
      }
      if (isRef(i)) {
        const x = stripParens(a);
        const t = this.recvType(x);
        if (t === undefined || !tyEq(t, pt)) return this.want(a, pt);
        // The place itself (indices in temporaries before the call): the changes stay in the caller's object.
        if (isPlace(x)) return `&mut ${this.place(x, prevPre, true)}`;
        // A new value: in JS nobody else sees it, so a temporary is enough.
        const tmp = `tsn_a${this.uid++}`;
        prevPre.push(`let mut ${tmp}: ${rustTy(pt)} = ${this.value(a, pt)};`);
        return `&mut ${tmp}`;
      }
      if (hasMut && isObj(pt) && !isArr(pt) && !isOpt(pt) && isPlace(stripParens(a)) && tyEq(this.recvType(stripParens(a)) ?? 'void', pt)) {
        // An object that is only read, in place (not moved into a temporary).
        const l = this.place(stripParens(a), prevPre);
        return isCopy(pt) ? l : `&${l}`;
      }
      if (isOpt(pt) && !isCopy(pt.opt) && !shared(pt.opt)) {
        // An optional object is borrowed (Option<&T>, see rustParamTy): the caller's object, as in JS.
        const r = this.ex(a, pt);
        if (!isOpt(r.ty)) {
          if (!tyEq(r.ty, pt.opt)) fail(a, 'TSN013', `expected ${tyName(pt)} but got ${tyName(r.ty)}`);
          return optSome(pt, `&${r.code}`);
        }
        return optConv(r.ref ? r.code : `(${r.code}).as_ref()`, r.ty, pt, a);
      }
      // A class instance is borrowed (`&Rc<…>`): a variable or `this`, without touching the reference count.
      if (isCls(pt) && !this.substitutes.has(stripParens(a))) {
        const x = stripParens(a);
        const inf = ts.isIdentifier(x) ? this.info(x.text) : undefined;
        if (x.kind === K.ThisKeyword && this.cls && CLASSES.subclass(this.cls.name, pt.cls)) {
          exThis(this, x); // in a constructor, `this` only escapes once the object is complete (TSN060)
          return 'this';
        }
        if (inf && isCls(inf.ty) && CLASSES.subclass(inf.ty.cls, pt.cls) && !hasMut) return inf.param ? this.varRs((x as ts.Identifier).text) : `&${ident((x as ts.Identifier).text)}`;
      }
      // A row where a function of the file only reads the record (store.ts, `readsOnly`): the record inside the row,
      // borrowed for the call (by value if it is Copy), not a copy of it. By its TypeScript type first, so that files
      // without tables keep the same Rust.
      if (isRec(pt) && CHECKER && tableKindOf(CHECKER, a) === 'Row') {
        const r = this.ex(a, pt);
        if (isRow(r.ty) && recRs(r.ty.row) === recRs(pt)) {
          let row = `(${r.code})`;
          if (hasMut) {
            row = `tsn_a${this.uid++}`;
            prevPre.push(`let ${row}: TsnRow<${recRs(pt)}> = ${r.code};`);
          }
          return isCopy(pt) ? `*${row}` : `&*${row}`;
        }
      }
      let c = this.want(a, sig.params[i].ty);
      if (hasMut && variable(a) === undefined) {
        const tmp = `tsn_a${this.uid++}`;
        prevPre.push(`let mut ${tmp} = ${c};`);
        c = tmp;
      }
      if (isMut(i)) return `&mut (${c})[..]`;
      const pt2 = sig.params[i].ty;
      return isArr(pt2) || (isObj(pt2) && !isCopy(pt2)) || isCls(pt2) ? `&${c}` : c;
    });
    // A method: the receiver (`this`, `&x` or an already evaluated temporary) goes first.
    addCall(this.self, sig);
    // Inside a recursion cycle, to the other half with the stack limit it already has (recursion.ts); not in a
    // Promise.all task, which runs on another thread (another stack).
    // Only between functions of the same mode (with Result or with the marked panic, recursion.ts): a recursive function with Result calls
    // one without Result through its wrapper, which catches the panic and returns the error, and conversely the wrapper's error becomes
    // the panic (prop).
    const direct = this.self.stack && sig.stack && !this.otherThread && !sig.targets && !sig.rs?.startsWith('(') && !this.self.panic === !sig.panic;
    const targetRs = direct ? rsStack(sig.rs ?? ident(name)) : (sig.rs ?? ident(name));
    let values = [...(recv !== undefined ? [recv] : []), ...args];
    // Inside a try, a function that can release the limit error by unwinding: the call is caught in a
    // closure (`catchLimit`). If an argument can exit (`?`, `break` to a catch), all of them go into locals first, in order.
    const capture = propagate ? this.catchLimit(sig) : (sig.limit && this.limits(), false);
    if (capture && values.some(escapesClosure)) {
      values = values.map((v) => {
        const t = `tsn_h${this.uid++}`;
        prevPre.push(`let ${t} = ${v};`);
        return t;
      });
    }
    let callCode = `${targetRs}(${[...values, ...(direct ? ['tsn_pn'] : [])].join(', ')})`;
    if (direct) callCode = stackCall(callCode, sig.panic === true);
    const throws = sig.throws === true && !(direct && sig.panic);
    if (capture) callCode = this.prop(this.wrapLimit(callCode, throws), throws ? reallyThrows(sig) : false);
    else if (throws && propagate) callCode = this.prop(callCode, reallyThrows(sig));
    return prevPre.length ? `{ ${prevPre.join(' ')} ${callCode} }` : callCode;
  }

  /**
   * The argument of a rest parameter: a new Array with `els` (like the literal `[…els]`, with its rules for spreads).
   * If the function does not change it, there are no spreads and the elements are values, a Rust array on the stack (`&[a, b]`): the
   * same `&[T]`, without new memory.
   */
  argsRest(els: readonly ts.Expression[], at: ts.Node, t: ListTy, fixedOnes: number): string {
    const [el, change] = [t.list, byRef(t)];
    if (!els.some(ts.isSpreadElement)) {
      // Only numbers, booleans, strings and records of scalars: an object follows the single-owner rules of the literal.
      if (!change && (isCopy(el) || el === 'str')) return `&[${els.map((x) => this.value(x, el)).join(', ')}]`;
      return `&${change ? 'mut ' : ''}${this.listLiteral(els, at, { list: el }).code}`;
    }
    // With spread, Hermes's argument limit for a JS function (tsn_args): the fixed ones plus the rest ones.
    const id = this.uid++;
    const list = this.listLiteral(els, at, { list: el }).code;
    return `&${change ? 'mut ' : ''}{ let tsn_r${id} = ${list}; ${this.argsLimit(`${fixedOnes} + tsn_r${id}.len()`, 'func')}; tsn_r${id} }`;
  }

  /**
   * The check (a comparison) of the argument count `n` (usize code) of a call with spread: Hermes's
   * RangeError where Hermes always fails (tsn_args). `func`: a JS function (its frame counts); `motor`:
   * Math.max/min/hypot, push and unshift; `of`: Array.of. Measured on Hermes 0.5 and 0.9 (tests/spread.test.ts).
   */
  argsLimit(n: string, shape: 'func' | 'motor' | 'of'): string {
    const [frame, copy] = shape === 'func' ? [130991, 131004] : shape === 'of' ? [130994, 130994] : [131003, 131003];
    return this.prop(`tsn_args(${n}, ${frame}, ${copy})`);
  }

  /** The arguments of a call: all of them, or fewer if the missing ones accept undefined (`x?: T`, `x = d`). */
  arity(n: ts.CallExpression, name: string, sig: Sig) {
    const k = n.arguments.length;
    const params = sig.params.slice(0, sig.local ?? sig.params.length);
    const rest = params.findIndex((p) => p.rest);
    if (rest >= 0) {
      // With rest: the leftover arguments (spreads included) are its Array; a spread earlier, among the fixed parameters, is not allowed.
      const spread = n.arguments.findIndex(ts.isSpreadElement);
      if (spread >= 0 && spread < rest) {
        fail(n.arguments[spread], 'TSN099', `a spread argument can only fill the rest parameter "...${params[rest].name}" of "${name}" (arguments from position ${rest + 1} on): spreading into fixed parameters depends on the length of the array at run time; pass those arguments one by one`);
      }
      const minimum = params.slice(0, rest).reduce((m, p, i) => (isOpt(p.ty) && p.ty.u ? m : i + 1), 0);
      if (k < minimum) fail(n, 'TSN013', `"${name}" expects at least ${minimum} ${minimum === 1 ? 'argument' : 'arguments'}, got ${k}`);
      return;
    }
    const spread = n.arguments.find(ts.isSpreadElement);
    if (spread) fail(spread, 'TSN099', `"${name}" has no rest parameter: a spread argument (\`...a\`) would fill its parameters depending on the length of the array at run time; pass the arguments one by one, or declare the last parameter \`...xs: T[]\``);
    const minimum = params.reduce((m, p, i) => (isOpt(p.ty) && p.ty.u ? m : i + 1), 0);
    if (k > params.length || k < minimum) {
      const expectedValues = minimum === params.length ? `${minimum}` : `${minimum} to ${params.length}`;
      fail(n, 'TSN013', `"${name}" expects ${expectedValues} ${params.length === 1 ? 'argument' : 'arguments'}, got ${k}`);
    }
  }

  /**
   * The parameters at function entry: a parameter with a default value that arrives as undefined takes its value (which
   * is evaluated then, in order, and may use the previous ones), as in JS.
   */
  /**
   * The top-level constants that `node` (the body of a function or a member) uses, as local variables at
   * entry: `let R: f64 = tsn_c_R;`, `let NAME: TsnStr = TsnStr::from_slice(…);`. That way they are read like any variable.
   * A constant with the name of a parameter is not visible inside (the parameter shadows it, as in JS).
   */
  constants(node: ts.Node, params: Param[]) {
    const usedNames = new Set<string>();
    const visit = (n: ts.Node) => {
      if (ts.isIdentifier(n) && CONSTANTS.has(n.text) && !params.some((p) => p.name === n.text) && isGlobalConstant(n)) usedNames.add(n.text);
      ts.forEachChild(n, visit);
    };
    visit(node);
    for (const name of usedNames) {
      const k = CONSTANTS.get(name)!;
      this.declare(name, k.ty);
      this.line(`let ${ident(name)}: ${rustTy(k.ty)} = ${k.code};`);
    }
  }

  parameters(sig: Sig) {
    this.parametersWithDefault(sig);
    // A parameter shared with a function value that changes it: moves into a cell at entry (closures.ts).
    for (const p of sig.params) {
      const cell = p.decl && !p.capture ? inCell(p.decl, p.ty) : undefined;
      if (!cell) continue;
      this.info(p.name)!.cell = cell;
      this.line(`let ${ident(p.name)} = ${newCell(ident(p.name), cell)};`);
      if (isFn(p.ty)) this.line(`tsn_cycles_cell(&${ident(p.name)}, ${emptyFunc(p.ty)});`);
    }
    // `function f({ a, b }: P)`: the hidden parameter, destructured at entry (as JS does on the call).
    for (const p of sig.params) if (p.pattern) this.destructure(p.pattern, ident(p.name), p.ty, true);
  }

  /**
   * Destructuring (`const { a, b: c = 1 } = rec`, `const [x, , y] = arr`, in parameters and in `for … of`): `base` is
   * a Rust place (or a reference) of the value `ty`, already evaluated once. Each name is a new variable with a
   * copy of the field or the element: numbers, booleans and strings (shared, as in JS). A field or element that is
   * an object (array, record with objects, Map, Set) would be, in JS, the same object that stays inside: TSN017. A default
   * value is evaluated only if the value is `undefined` (a field `x?: T`, an element past the end); without one, an
   * element past the end is `undefined` in JS and a panic natively, like `a[i]`.
   */
  destructure(pat: ts.BindingPattern, base: string, ty: Ty, mutable: boolean) {
    const mut = mutable ? 'mut ' : '';
    const declares = (el: ts.BindingElement, t: Ty, code: string) => {
      if (!ts.isIdentifier(el.name)) fail(el.name, 'TSN099', 'nested destructuring is not supported yet: destructure in two steps');
      this.line(`let ${mut}${ident(el.name.text)}: ${rustTy(t)} = ${code};`);
      this.declare(el.name.text, t);
    };
    const clonable = (t: Ty) => shared(t) || t === 'str' || (isOpt(t) && (t.opt === 'str' || shared(t.opt)));
    const value = (t: Ty, place: string, at: ts.Node, what: string): string => {
      if (isCopy(t)) return place;
      if (clonable(t)) return `${place}.clone()`;
      return fail(at, 'TSN017', `${what} is ${tyName(t)}: in JavaScript the new variable would be the same object as ${what}, natively a copy; read it in place (\`${what}\`), or name it in its own declaration (\`const ${ts.isBindingElement(at) && ts.isIdentifier(at.name) ? at.name.text : 'x'} = ${ts.isVariableDeclaration(pat.parent) && pat.parent.initializer ? pat.parent.initializer.getText().slice(0, 40) : '<value>'}${what.startsWith('element ') ? `[${what.slice(8)}]` : `.${what.split('.').pop()}`}\`), which is the same object as in JavaScript`);
    };
    const rest = (el: ts.BindingElement) => {
      if (el.dotDotDotToken) fail(el, 'TSN099', 'a rest element (`...rest`) in destructuring is not supported: read the fields or elements you need');
    };
    // A row of a table (`const { price } = r`): the fields of its record, read in place like `r.price`.
    if (isRow(ty) && ts.isObjectBindingPattern(pat)) ty = ty.row;
    if (ts.isObjectBindingPattern(pat)) {
      if (!isRec(ty)) return fail(pat, 'TSN099', `object destructuring works on records and rows, not on ${tyName(ty)}`);
      for (const el of pat.elements) {
        rest(el);
        if (!ts.isIdentifier(el.name)) fail(el.name, 'TSN099', 'nested destructuring is not supported yet: destructure in two steps');
        const prop = el.propertyName ?? el.name;
        if (!ts.isIdentifier(prop)) return fail(prop, 'TSN099', 'destructuring names a field (`{ a, b: alias }`), not a computed or quoted key');
        const f = field(ty, prop);
        const place = `${base}.${ident(f.name)}`;
        // A constant field (`kind: 'stop'`): its literal.
        if (f.constVal !== undefined) {
          if (el.initializer) fail(el.initializer, 'TSN099', `a default value in destructuring is only supported for a field that can be undefined (\`${f.name}?: T\`), not ${tyName(f.ty)}`);
          declares(el, f.ty, rsLit(f.constVal));
          continue;
        }
        if (el.initializer && isOpt(f.ty) && f.ty.u && !f.ty.n) {
          const t = f.ty.opt;
          declares(el, t, `match ${clonable(f.ty) ? `${place}.clone()` : place} { Some(tsn_v) => tsn_v, None => ${this.keep(el.initializer, t)} }`);
        } else {
          if (el.initializer) fail(el.initializer, 'TSN099', `a default value in destructuring is only supported for a field that can be undefined (\`${f.name}?: T\`), not ${tyName(f.ty)}`);
          declares(el, f.ty, value(f.ty, place, el, `${base.startsWith('tsn_') ? '' : `${base}.`}${f.name}`));
        }
      }
      return;
    }
    if (isTup(ty)) {
      // A tuple: each name, its element (unions.ts).
      pat.elements.forEach((el, k) => {
        if (ts.isOmittedExpression(el)) return;
        rest(el);
        if (k >= ty.tup.length) fail(el, 'TSN122', `${tyName(ty)} has ${ty.tup.length} elements`);
        if (el.initializer) fail(el.initializer, 'TSN099', `a default value in tuple destructuring is not supported: the element ${k} of ${tyName(ty)} is always there`);
        declares(el, ty.tup[k], value(ty.tup[k], `${base}.${k}`, el, `element ${k}`));
      });
      return;
    }
    const elem: Ty | undefined = isList(ty) ? ty.list : isArr(ty) ? elemVal(ty.arr) : undefined;
    if (elem === undefined) return fail(pat, 'TSN099', `array destructuring works on an Array, a typed array or a tuple, not on ${tyName(ty)}`);
    pat.elements.forEach((el, k) => {
      if (ts.isOmittedExpression(el)) return;
      rest(el);
      if (!ts.isIdentifier(el.name)) fail(el.name, 'TSN099', 'nested destructuring is not supported yet: destructure in two steps');
      const place = isArr(ty) ? readElem(ty.arr, `${base}[${k}]`) : `${base}[${k}]`;
      const v = value(elem, place, el, `element ${k}`);
      if (el.initializer) {
        if (isOpt(elem)) fail(el.initializer, 'TSN099', `a default value in array destructuring is not supported for elements that can be undefined (${tyName(elem)})`);
        declares(el, elem, `if ${k} < ${base}.len() { ${v} } else { ${this.keep(el.initializer, elem)} }`);
      } else if (isOpt(elem) && elem.u) {
        // An element that can be undefined: past the end it is too, as in JS.
        declares(el, elem, `if ${k} < ${base}.len() { ${v} } else { ${optNone(elem, 'u')} }`);
      } else {
        // Past the end JS gives undefined, which this type does not have: an XTR TypeError (never a panic).
        const sf = el.getSourceFile();
        const loc = `${sf.fileName.split('/').pop()}:${sf.getLineAndCharacterOfPosition(pat.getStart()).line + 1}`;
        const name = ts.isIdentifier(el.name) ? el.name.text : `element ${k}`;
        const err = this.throws(`tsn_err_assert(${rustStr(`XTR: destructuring past the end: ${name} is undefined (${loc})`)})`);
        declares(el, elem, `if ${k} < ${base}.len() { ${v} } else { ${err} }`);
      }
    });
  }

  parametersWithDefault(sig: Sig) {
    for (const p of sig.params) {
      this.declare(p.name, p.ty, true);
      if (!p.def || !p.inside || !isOpt(p.ty)) continue;
      const x = ident(p.name);
      const d = p.inside;
      if (!isCopy(d) && !shared(d)) {
        if (isOpt(d)) fail(p.def, 'TSN099', 'a default value for an optional object parameter is not supported yet');
        // Borrowed (Option<&T>): the default value lives in a local of the function.
        const tmp = `tsn_def_${p.name}`;
        this.line(`let ${tmp}: ${rustTy(d)};`);
        this.line(`let mut ${x}: &${rustTy(d)} = match ${x} { Some(tsn_v) => tsn_v, None => { ${tmp} = ${this.value(p.def, d)}; &${tmp} } };`);
      } else if (isOpt(d)) {
        this.line(`let mut ${x}: ${rustTy(d)} = match ${x} { TsnNu::Undef => ${this.value(p.def, d)}, tsn_v => tsn_v.no_undef() };`);
      } else {
        this.line(`let mut ${x}: ${rustTy(d)} = match ${x} { Some(tsn_v) => tsn_v, None => ${this.value(p.def, d)} };`);
      }
      this.declare(p.name, d, true);
    }
  }

  /** The file calls console (the registry then publishes set_host). */
  consoleUsed = false;

  /**
   * `console.log(…)` (and info, warn, error, debug): a call to tsn_console::call, which goes back to the
   * runtime's console through the bridge host. The arguments are evaluated in order, as in JS: numbers and booleans, when
   * evaluated; an array or a record that is a variable is read when the console is called (in JS, the console receives
   * the same object and formats it then).
   */
  consoleLog(n: ts.CallExpression, method: string): Ex {
    const m = CONSOLE_METHODS.indexOf(method);
    if (m < 0) {
      return fail(n, 'TSN099', `console.${method} is not supported: only console.log, console.info, console.warn, console.error and console.debug`);
    }
    if (this.boundary !== undefined) {
      fail(n, 'TSN050', 'console cannot be called inside a sort comparator: how many times the comparator runs, and with which pairs, depends on the engine');
    }
    this.consoleUsed = true;
    const pre: string[] = [];
    const args = n.arguments.map((a) => this.consoleArg(a, pre));
    // The console can throw (a replaced console): it is just another error, caught by the surrounding catch.
    const callCode = this.prop(`tsn_console::call(${m}, &[${args.join(', ')}])`);
    return { code: pre.length ? `{ ${pre.join(' ')} ${callCode} }` : callCode, ty: 'void' };
  }

  consoleArg(a: ts.Expression, pre: string[]): string {
    const no = (what: string) => fail(a, 'TSN050', `${what} cannot be passed to console in native code; pass numbers, booleans, strings, typed arrays or records`);
    const x = stripParens(a);
    if (ts.isSpreadElement(x)) return no('a spread argument (`...a`)');
    if (ts.isStringLiteral(x) || ts.isNoSubstitutionTemplateLiteral(x)) {
      // With a lone surrogate (no UTF-8 form), in UTF-16 like any string.
      if (/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(x.text)) return `tsn_console::s16(${rsUnits(x.text)})`;
      return `tsn_console::s(${rustStr(x.text)})`;
    }
    if (ts.isArrowFunction(x) || ts.isFunctionExpression(x)) return no('a function');
    if (ts.isIdentifier(x) && !this.lookup(x.text)) {
      if (this.sigs.has(x.text)) return no(`the function "${x.text}"`);
      if (x.text === 'undefined') return no('`undefined`');
    }
    if (x.kind === K.NullKeyword) return no('`null`');
    if (this.isSubarray(x)) {
      const r = this.recv(x, false);
      pre.push(...r.pre);
      return `tsn_console::arr(${ABI_ARRAY[r.elem]}, &${sl(r)})`;
    }
    const t = this.ex(x).ty;
    if (t === 'void') return no('a value of type void (`undefined` in JavaScript)');
    if (isOpt(t)) return no(`${tyName(t)} (a value that can be undefined or null: check it first, \`if (x !== undefined) console.log(x)\`)`);
    if (isCls(t)) return no(`an instance of ${t.cls} (JavaScript's console receives the object itself, with its class; log its fields)`);
    if (isIntl(t)) return no(`an ${tyName(t)} object (JavaScript's console receives the object itself)`);
    const tmp = () => `tsn_c${this.uid++}`;
    if (t === 'str') {
      const v = tmp();
      pre.push(`let ${v}: TsnStr = ${this.want(x, 'str')};`);
      return `tsn_console::s16(&${v}[..])`;
    }
    const plain = (f: Field) => isScalar(f.ty) || f.ty === 'str';
    const flat = (r: RecTy) => r.fields.every(plain);
    const whyNot = consoleWhyNot(t, ts.isIdentifier(x) ? x.text : undefined, flat, plain);
    if (whyNot) return fail(a, 'TSN050', `${tyName(t)} cannot be passed to console in native code: ${whyNot}`);
    if (isArr(t)) {
      if (ts.isIdentifier(x)) return `tsn_console::arr(${ABI_ARRAY[t.arr]}, &${ident(x.text)}[..])`;
      const v = tmp();
      pre.push(`let ${v}: ${rustTy(t)} = ${this.want(x, t)};`);
      return `tsn_console::arr(${ABI_ARRAY[t.arr]}, &${v}[..])`;
    }
    if (isRow(t)) {
      // A row: its record, read in place, as an XTR_ROW (130), which the bridge freezes as the twin's row is.
      const [r, v] = [tmp(), tmp()];
      pre.push(`let ${r} = ${this.want(x, t)};`, `let ${v} = &*${r};`);
      return `tsn_console::Arg { ty: 130, ..${recConsole(this, t.row, v, pre)} }`;
    }
    if (isRec(t) || isUni(t)) {
      // Borrowed: the fields are read in place for the duration of the console call.
      const v = tmp();
      pre.push(`let ${v} = &(${this.want(x, t)});`);
      if (isRec(t)) return recConsole(this, t, v, pre);
      // A union: the record of its variant, the one JS would pass to the console.
      return `(match ${v} { ${t.vars.map((r, k) => `${t.rs}::V${k}(tsn_x) => ${recConsole(this, r, 'tsn_x', pre)}`).join(', ')} })`;
    }
    const v = tmp();
    pre.push(`let ${v}: ${rustTy(t)} = ${this.want(x, t)};`);
    return `tsn_console::${t === 'bool' ? 'b' : t}(${v})`;
  }

  /** Type of a standalone numeric argument: its own, or the context's if it is a literal (f64 without context). */
  argType(a: ts.Expression, expected?: Ty): Ty {
    return isLit(a) ? (expected !== undefined && isNumeric(expected) ? expected : 'f64') : this.ex(a).ty;
  }

  /** `Number(x)`, `Number.isNaN(x)`…, `isNaN(x)`, `isFinite(x)`, `Boolean(x)`, `Object.is(a, b)`; undefined if it is none of them. */
  globals(n: ts.CallExpression, expected?: Ty): Ex | undefined {
    const f = n.expression;
    const a = n.arguments;
    const number = (x: ts.Expression, what: string): Ty => {
      const t = this.argType(x);
      if (!isNumeric(t)) fail(x, 'TSN013', `${what} needs a number, not ${tyName(t)}`);
      return t;
    };
    let pred: string | undefined;
    if (ts.isPropertyAccessExpression(f) && this.global(f.expression, 'Number')) {
      if (!(f.name.text in NUMBER_PRED)) return fail(n, 'TSN099', `Number.${f.name.text} is not supported yet`);
      pred = f.name.text;
    } else if (ts.isIdentifier(f) && (f.text === 'isNaN' || f.text === 'isFinite') && this.global(f, f.text)) {
      // No coercion: TypeScript already requires a number, and on a number they are the same as Number.isNaN/isFinite.
      pred = f.text;
    }
    if (pred !== undefined) {
      if (a.length !== 1) fail(n, 'TSN013', `${f.getText()} expects 1 argument`);
      const what = f.getText();
      const t = number(a[0], what);
      const [tmpl, onI32] = NUMBER_PRED[pred];
      // On an i32 the result is fixed, but the argument is evaluated anyway (it may be a call).
      const code = t === 'f64' ? tmpl.replace('{}', this.want(a[0], 'f64')) : `{ let _ = ${this.want(a[0], 'i32')}; ${onI32} }`;
      return { code: `(${code})`, ty: 'bool' };
    }
    if (this.global(f, 'Number')) {
      if (a.length === 0) return { code: '0.0_f64', ty: 'f64' };
      if (a.length !== 1) fail(n, 'TSN013', 'Number() expects 1 argument');
      const t = this.argType(a[0], 'f64');
      if (t === 'str') return { code: `tsn_to_number(${this.strSlice(a[0])})`, ty: 'f64' };
      if (t === 'bool') return { code: `(if ${this.want(a[0], 'bool')} { 1.0_f64 } else { 0.0_f64 })`, ty: 'f64' };
      if (t === 'i32') return { code: `(${this.want(a[0], 'i32')} as f64)`, ty: 'f64' };
      if (t === 'f64') return { code: this.want(a[0], 'f64'), ty: 'f64' };
      return fail(a[0], 'TSN013', `Number() converts an i32, an f64, a boolean or a string, not ${tyName(t)}`);
    }
    if (this.global(f, 'Boolean')) {
      if (a.length === 0) return { code: 'false', ty: 'bool' };
      if (a.length !== 1) fail(n, 'TSN013', 'Boolean() expects 1 argument');
      const t = this.argType(a[0]);
      if (t === 'bool') return { code: this.want(a[0], 'bool'), ty: 'bool' };
      if (t === 'i32') return { code: `(${this.want(a[0], 'i32')} != 0)`, ty: 'bool' };
      if (t === 'f64') return { code: `tsn_truthy(${this.want(a[0], 'f64')})`, ty: 'bool' };
      return fail(a[0], 'TSN013', `Boolean() converts an i32, an f64 or a boolean, not ${tyName(t)} (in JavaScript an object is always true)`);
    }
    if (ts.isPropertyAccessExpression(f) && this.global(f.expression, 'Object')) {
      if (f.name.text === 'groupBy') {
        return fail(n, 'TSN099', 'Object.groupBy is not supported: it builds an object with dynamic keys (out of the subset); use Map.groupBy, which gives a Map in the same order');
      }
      if (f.name.text !== 'is') return fail(n, 'TSN099', `Object.${f.name.text} is not supported`);
      if (a.length !== 2) fail(n, 'TSN013', 'Object.is expects 2 arguments');
      const t = this.commonNum([a[0], a[1]], this.operandTy(a[0], a[1], undefined));
      const l = this.want(a[0], t);
      const r = this.want(a[1], t);
      if (t === 'f64') return { code: `tsn_same_value(${l}, ${r})`, ty: 'bool' };
      if (t === 'i32' || t === 'bool') return { code: `(${l} == ${r})`, ty: 'bool' };
      return fail(n, 'TSN013', `Object.is compares numbers or booleans, not ${tyName(t)} (arrays and records are compared by identity in JavaScript)`);
    }
    return undefined;
  }

  math(n: ts.CallExpression, name: string, expected?: Ty): Ex {
    const a = n.arguments;
    if (a.some(ts.isSpreadElement)) {
      // `Math.max(...xs)`, `Math.min(0, ...a, ...b)`, `Math.hypot(...v)`: all the numbers in order (JS evaluates every
      // argument and every spread before comparing), and the same fold as with standalone arguments.
      if (name !== 'min' && name !== 'max' && name !== 'hypot') {
        return fail(a.find(ts.isSpreadElement)!, 'TSN099', `Math.${name} with a spread argument is not supported: it takes a fixed number of arguments; pass them one by one`);
      }
      if (name === 'hypot') {
        const l = `tsn_l${this.uid++}`;
        return { code: `{ let mut ${l}: Vec<f64> = Vec::new(); ${this.numbersWithSpread(a, (v) => `${l}.push(${v});`)} ${this.argsLimit(`${l}.len()`, 'motor')}; tsn_hypot(&${l}) }`, ty: 'f64' };
      }
      // A fold over each number, without copying them into a Vec first; JS evaluates all the arguments before the limit.
      const id = this.uid++;
      const [m, c] = [`tsn_m${id}`, `tsn_c${id}`];
      return { code: `{ let mut ${m}: f64 = ${name === 'max' ? 'f64::NEG_INFINITY' : 'f64::INFINITY'}; let mut ${c}: usize = 0; ${this.numbersWithSpread(a, (v) => `${m} = tsn_${name}(${m}, ${v}); ${c} += 1;`)} ${this.argsLimit(c, 'motor')}; ${m} }`, ty: 'f64' };
    }
    if (name === 'abs' && a.length === 1) {
      const t = isLit(a[0]) ? (expected !== undefined && isNumeric(expected) ? expected : 'f64') : this.ex(a[0]).ty;
      if (t === 'f64') return { code: `(${this.want(a[0], t)}).abs()`, ty: 'f64' };
      // As a number: Math.abs(-2147483648) is 2147483648, in f64.
      if (t === 'i32' && expected !== 'i32') return { code: `((${this.want(a[0], 'i32')} as f64).abs())`, ty: 'f64' };
      if (t === 'i32') fail(n, 'TSN025', 'Math.abs of an i32 is written `Math.abs(x) | 0` (in JavaScript Math.abs(-2147483648) is 2147483648)');
    }
    if (name === 'imul' && a.length === 2) {
      // ToInt32 of each argument, as in JS (an f64 number: modulo 2^32).
      return { code: `(${this.int32Arg(a[0])}).wrapping_mul(${this.int32Arg(a[1])})`, ty: 'i32' };
    }
    if (name in MATH_1 && a.length === 1) {
      const t = isLit(a[0]) ? (expected !== undefined && isNumeric(expected) ? expected : 'f64') : this.ex(a[0]).ty;
      if (t === 'i32') {
        const x = this.want(a[0], 'i32');
        return { code: name === 'sign' ? `(${x}).signum()` : x, ty: 'i32' };
      }
      return { code: MATH_1[name].replace('{}', this.want(a[0], 'f64')), ty: 'f64' };
    }
    if (name === 'hypot' && a.length >= 1) {
      return { code: `tsn_hypot(&[${a.map((x) => this.want(x, 'f64')).join(', ')}])`, ty: 'f64' };
    }
    if (name === 'sqrt' && a.length === 1) {
      return { code: `(${this.want(a[0], 'f64')}).sqrt()`, ty: 'f64' };
    }
    if (name === 'min' || name === 'max') {
      // Math.max() is -Infinity and Math.min() is Infinity; with arguments, a left fold of the two-argument
      // version (associative: NaN always wins and +0 > -0). All the arguments are evaluated, in order, as in JS.
      if (a.length === 0) return { code: name === 'max' ? 'f64::NEG_INFINITY' : 'f64::INFINITY', ty: 'f64' };
      const noLit = a.find((x) => !isLit(x));
      const t0: Ty = noLit ? this.ex(noLit).ty : expected !== undefined && isNumeric(expected) ? expected : 'f64';
      if (!isNumeric(t0)) fail(noLit!, 'TSN013', `Math.${name} needs numbers, not ${tyName(t0)}`);
      const t = expected === 'i32' ? t0 : this.commonNum(a, t0);
      const codes = a.map((x) => this.want(x, t));
      const code = codes.slice(1).reduce((acc, x) => (t === 'f64' ? `tsn_${name}(${acc}, ${x})` : `(${acc}).${name}(${x})`), codes[0]);
      return { code, ty: t };
    }
    if (name === 'fround' && a.length === 1) {
      // f64 → f32 rounds to the nearest even (IEEE 754), same as Math.fround.
      const t = this.argType(a[0], 'f64');
      if (!isNumeric(t)) fail(a[0], 'TSN013', `Math.fround needs a number, not ${tyName(t)}`);
      return { code: `((${this.want(a[0], t)}) as f64 as f32 as f64)`, ty: 'f64' };
    }
    if (name === 'clz32' && a.length === 1) {
      // ToUint32 of the argument: on an i32 it is its bits; on an f64, JS's modulo 2^32 conversion.
      const t = this.argType(a[0], 'f64');
      if (!isNumeric(t)) fail(a[0], 'TSN013', `Math.clz32 needs a number, not ${tyName(t)}`);
      const x = t === 'i32' ? this.want(a[0], 'i32') : `tsn_to_int32(${this.want(a[0], 'f64')})`;
      return { code: `((${x}) as u32).leading_zeros() as i32`, ty: 'i32' };
    }
    if (name === 'random' && a.length === 0) return { code: 'tsn_random()', ty: 'f64' };
    if (MATH_LIBM_1.has(name) && a.length === 1) {
      return { code: `tsn_m1(tsn_libm::${name}, ${this.want(a[0], 'f64')})`, ty: 'f64' };
    }
    if (name === 'atan2' && a.length === 2) {
      return { code: `tsn_m2(tsn_libm::atan2, ${this.want(a[0], 'f64')}, ${this.want(a[1], 'f64')})`, ty: 'f64' };
    }
    if (name === 'pow' && a.length === 2) {
      return { code: `tsn_pow(${this.want(a[0], 'f64')}, ${this.want(a[1], 'f64')})`, ty: 'f64' };
    }
    return fail(n, 'TSN099', `Math.${name} is not supported`);
  }

  /**
   * The numeric arguments of a call with spread (`Math.max(a, ...xs)`), in order and as f64 (the JS number): the
   * code that does `action(v)` with each one. Standalone arguments, Arrays and typed arrays of numbers, and `Map`/`Set` (their keys
   * or values).
   */
  numbersWithSpread(args: readonly ts.Expression[], action: (v: string) => string): string {
    const num = (t: Ty | undefined, at: ts.Node) => {
      if (t !== 'f64' && t !== 'i32') fail(at, 'TSN013', `expected numbers to spread, not ${t === undefined ? 'this expression' : tyName(t)}`);
    };
    const steps = args.map((x) => {
      if (!ts.isSpreadElement(x)) {
        const t = isLit(x) ? 'f64' : this.ex(x).ty;
        num(t, x);
        return action(this.want(x, 'f64'));
      }
      const src = stripParens(x.expression);
      const col = this.collectionSource(src);
      if (col) {
        num(this.collectionElem(col, x), x);
        return this.walkCollection(this.recvCollection(col.recv), `a spread of ${src.getText()}`, (k, v) => action(`((${col.mode === 'keys' ? k.code : v.code}) as f64)`));
      }
      const t = this.recvType(src);
      if (isArr(t)) {
        const r = this.recv(src, false);
        return `{ ${r.pre.join(' ')} for &tsn_x in ${sl(r)}.iter() { ${action(`((${readElem(t.arr, 'tsn_x')}) as f64)`)} } }`;
      }
      if (!isList(t)) return fail(x, 'TSN013', `expected an array of numbers to spread, not ${t === undefined ? 'this expression' : tyName(t)}`);
      num(t.list, x);
      return `for &tsn_x in (${this.want(src, t)})[..].iter() { ${action('(tsn_x as f64)')} }`;
    });
    return steps.join(' ');
  }

  // ---- strings ----

  /** The operation uses the bridge host (case mapping with non-ASCII letters, normalize, e.message of a host error). */
  hostUsed = false;

  /** Dates that are only read as an argument of `DateTimeFormat.prototype.format` (their time; dates-ffi.ts, async). */
  datesReadByIntl = new Set<ts.Node>();

  /** Type of a `+` operand: a numeric literal is f64 (otherwise, its own). */
  sumType(e: ts.Expression): Ty {
    return isLit(e) ? 'f64' : this.ex(e).ty;
  }

  /** Rust code of type `&[u16]` with the units of a string, without copying it if it is a variable or a literal. */
  strSlice(e: ts.Expression): string {
    const x = stripParens(e);
    if (ts.isStringLiteral(x) || ts.isNoSubstitutionTemplateLiteral(x)) return rsUnits(x.text);
    if (ts.isIdentifier(x) && this.lookup(x.text) === 'str' && !this.info(x.text)?.cell && !this.info(x.text)?.maybe) return `(&${this.varRs(x.text)}[..])`;
    return `(&(${this.want(e, 'str')})[..])`;
  }

  /**
   * Concatenation: `a + b` with some string, a template `` `a${x}b` ``, String(x), `s.concat(…)` (`method`). Nested
   * string sums and templates are flattened into a single buffer; each piece is converted like JS's ToString
   * (a number with Number::toString, a boolean "true"/"false") and appended in JS order (left to right).
   *
   * Hermes's length limit (TSN_STR_MAX): each JS operation that joins pieces records, when it finishes, the error that
   * Hermes would give for its own length (`mas` for a `+`, which Hermes does two at a time; `tmpl` for a template
   * and concat, which evaluate all their pieces before joining them), and the recorded error is thrown before evaluating a piece
   * with side effects (Hermes would already have thrown) and at the end. If the pieces cannot exceed the limit (at most one string
   * that is not a literal and nothing else, or only literals, numbers and booleans), none of that.
   */
  concat(parts: readonly ts.Expression[], method = false): string {
    const b = `tsn_b${this.uid++}`;
    const steps: string[] = [];
    const isSum = (x: ts.Expression): x is ts.BinaryExpression =>
      ts.isBinaryExpression(x) && x.operatorToken.kind === K.PlusToken && (this.sumType(x.left) === 'str' || this.sumType(x.right) === 'str');
    // How many string pieces without a bound there are and how much the others add up to (a bound on their length).
    let freeCount = 0;
    let bound = 0;
    const measure = (e: ts.Expression) => {
      const x = stripParens(e);
      if (isSum(x)) { measure(x.left); measure(x.right); return; }
      if (ts.isTemplateExpression(x)) {
        bound += x.head.text.length;
        for (const sp of x.templateSpans) { measure(sp.expression); bound += sp.literal.text.length; }
        return;
      }
      if (ts.isStringLiteral(x) || ts.isNoSubstitutionTemplateLiteral(x)) { bound += x.text.length; return; }
      const t = this.sumType(x);
      if (t === 'str') freeCount++;
      else bound += t === 'date' ? 128 : 32;
    };
    parts.forEach(measure);
    const bounded = freeCount === 0 || (freeCount === 1 && bound === 0);
    let empty = true;
    let annotated = false;
    const start = (): string => {
      if (bounded) return '';
      if (empty) return '0';
      const v = `tsn_i${this.uid++}`;
      steps.push(`let ${v} = ${b}.units();`);
      return v;
    };
    const annotate = (what: 'mas' | 'tmpl', ini: string) => {
      if (bounded) return;
      steps.push(`${b}.${what}(${ini});`);
      annotated = true;
    };
    const piece = (e: ts.Expression) => {
      const x = stripParens(e);
      if (isSum(x)) {
        const ini = start();
        piece(x.left);
        piece(x.right);
        annotate('mas', ini);
        return;
      }
      if (ts.isTemplateExpression(x)) {
        const ini = start();
        if (x.head.text) { steps.push(`${b}.s(${rsUnits(x.head.text)});`); empty = false; }
        for (const sp of x.templateSpans) {
          piece(sp.expression);
          if (sp.literal.text) steps.push(`${b}.s(${rsUnits(sp.literal.text)});`);
        }
        annotate('tmpl', ini);
        return;
      }
      if (annotated && !this.noEffects(x)) {
        steps.push(`${this.propLimit(`${b}.err()`)};`);
        annotated = false;
      }
      const t = this.sumType(x);
      if (t === 'str') steps.push(`${b}.s(${this.strSlice(x)});`);
      else if (t === 'f64') steps.push(`${b}.f(${this.want(x, 'f64')});`);
      else if (t === 'i32') steps.push(`${b}.i(${this.want(x, 'i32')});`);
      else if (t === 'bool') steps.push(`${b}.b(${this.want(x, 'bool')});`);
      else if (t === 'date') steps.push(`${b}.s(${dateText(this, x)});`);
      else if (isArr(t)) fail(x, 'TSN013', `a ${tyName(t)} is not converted to a string implicitly: write a.join(",") (that is what JavaScript does)`);
      else fail(x, 'TSN013', `${tyName(t)} cannot be converted to a string${isRec(t) ? ' (JavaScript gives "[object Object]")' : ''}`);
      empty = false;
    };
    if (method) {
      const ini = start();
      parts.forEach(piece);
      annotate('tmpl', ini);
    } else parts.forEach(piece);
    if (bounded) return `{ let mut ${b} = TsnBuf::new(); ${steps.join(' ')} ${b}.done() }`;
    return `{ let mut ${b} = TsnBuf::new(); ${steps.join(' ')} ${this.propLimit(`${b}.end()`)} }`;
  }

  /**
   * The error of a `catch (e)` as the base of `e.message`: `e` (TypeScript requires it already narrowed, with
   * `if (e instanceof Error)`) or `(e as Error)` (or `RangeError`…). Returns its name.
   */
  errorOf(x: ts.Expression): string | undefined {
    x = stripParens(x);
    if (ts.isAsExpression(x) && ts.isTypeReferenceNode(x.type) && ts.isIdentifier(x.type.typeName) && (ERROR_CLASSES.includes(x.type.typeName.text) || this.classes.get(x.type.typeName.text)?.error)) {
      x = stripParens(x.expression);
    }
    return ts.isIdentifier(x) && this.lookup(x.text) === 'err' ? x.text : undefined;
  }

  /** `e.message` and `e.name` of the error of a `catch (e)`. */
  propError(n: ts.PropertyAccessExpression, name: string): Ex {
    const e = ident(name);
    const p = n.name.text;
    const own = errorClass(this, n.expression);
    const field = own && p !== 'message' && p !== 'name' ? errorField(this, own, n, e) : undefined;
    if (field) return field;
    if (p !== 'message' && p !== 'name') {
      return fail(n, 'TSN048', `${p} of a caught error is not supported: only \`e.message\` and \`e.name\` (and \`e instanceof C\`)`);
    }
    this.hostUsed = true;
    return { code: `tsn_err_${p}(&${e})`, ty: 'str' };
  }

  /** An optional `i32` argument (an index): its value or `def`. */
  i32Arg(a: readonly ts.Expression[], i: number, def: string): string {
    return a[i] ? this.want(a[i], 'i32') : def;
  }

  /**
   * The receiver of `toUpperCase`/`toLowerCase`/`normalize` as a string that nobody uses afterwards, so it can be changed
   * in place (`tsn_case_own`: no second copy if nobody else shares it), or undefined. That is the case for a temporary (a call,
   * `a + b`, a template) and for a variable of this same function in `x = x.toUpperCase()` (statement) or in
   * `return x.toUpperCase()` outside a `try` with `finally`; in neither case inside a `for … of`,
   * `for … in` or `switch` over it (Rust has it borrowed there). Strings are values in JS: it is not observable.
   */
  consumableReceiver(n: ts.CallExpression, recvE: ts.Expression): string | undefined {
    const x = stripParens(recvE);
    if (ts.isCallExpression(x) || ts.isTemplateExpression(x) || (ts.isBinaryExpression(x) && x.operatorToken.kind === K.PlusToken)) {
      return this.want(recvE, 'str');
    }
    if (!ts.isIdentifier(x) || this.lookup(x.text) !== 'str' || !CHECKER) return undefined;
    // Only a variable that is Rust's own place: not a cell shared with a closure, nor a reference.
    const inf = this.info(x.text);
    if (!inf || inf.cell || inf.deref || inf.borrow || inf.alias) return undefined;
    const sym = CHECKER.getSymbolAtLocation(x);
    const decl = sym?.valueDeclaration;
    if (!sym || !decl || !(ts.isParameter(decl) || ts.isVariableDeclaration(decl))) return undefined;
    const func = (m: ts.Node) => ts.findAncestor(m, (y) => ts.isFunctionLike(y) || ts.isSourceFile(y) || ts.isClassStaticBlockDeclaration(y));
    const f = func(n);
    if (!f || !ts.isFunctionLike(f) || func(decl) !== f) return undefined;
    let top: ts.Node = n;
    while (ts.isParenthesizedExpression(top.parent)) top = top.parent;
    const parent = top.parent;
    const emitReturn = ts.isReturnStatement(parent) && parent.expression !== undefined;
    const assignment =
      ts.isBinaryExpression(parent) && parent.operatorToken.kind === K.EqualsToken && parent.right === top && ts.isExpressionStatement(parent.parent) &&
      ts.isIdentifier(stripParens(parent.left)) && CHECKER.getSymbolAtLocation(stripParens(parent.left)) === sym;
    if (!emitReturn && !assignment) return undefined;
    const mentions = (e: ts.Node): boolean =>
      (ts.isIdentifier(e) && CHECKER!.getSymbolAtLocation(e) === sym) || ts.forEachChild(e, (c) => (mentions(c) ? true : undefined)) === true;
    for (let y: ts.Node = parent; y !== f; y = y.parent) {
      if (emitReturn && ts.isTryStatement(y) && y.finallyBlock) return undefined;
      if ((ts.isForOfStatement(y) || ts.isForInStatement(y)) && mentions(y.expression)) return undefined;
      if (ts.isSwitchStatement(y) && mentions(y.expression)) return undefined;
    }
    return emitReturn ? this.varRs(x.text) : `::std::mem::take(&mut ${this.varRs(x.text)})`;
  }

  /** Methods of String.prototype. */
  strMethod(n: ts.CallExpression, recvE: ts.Expression, name: string): Ex {
    const a = n.arguments;
    const nargs = (min: number, max: number) => {
      if (a.length < min || a.length > max) fail(n, 'TSN013', `${name} expects ${min === max ? min : `${min} to ${max}`} arguments, got ${a.length}`);
    };
    const s = () => this.strSlice(recvE);
    const str = (i: number) => this.strSlice(a[i]);
    const strType = (i: number) => {
      const t = this.sumType(a[i]);
      if (t !== 'str') fail(a[i], 'TSN013', `${name} expects a string, not ${tyName(t)} (there is no implicit conversion: use String(x))`);
    };
    switch (name) {
      case 'at':
        nargs(1, 1);
        return this.optional(n, `(match ${s()} { tsn_u => tsn_at_opt(${this.want(a[0], 'i32')}, tsn_u.len()).map(|tsn_k| TsnStr::from_slice(&tsn_u[tsn_k..tsn_k + 1])) })`, 'str', 'at(): index out of range', false);
      case 'charAt':
        nargs(0, 1);
        return { code: `tsn_char_at(${s()}, ${this.i32Arg(a, 0, '0_i32')})`, ty: 'str' };
      case 'charCodeAt':
        nargs(0, 1);
        return { code: `tsn_char_code_at(${s()}, ${this.i32Arg(a, 0, '0_i32')})`, ty: 'f64' };
      case 'codePointAt': {
        nargs(1, 1);
        const i = this.want(a[0], 'i32');
        return this.optional(n, `(match (${s()}, ${i}) { (tsn_u, tsn_i) => if tsn_i < 0 || tsn_i as usize >= tsn_u.len() { None } else { Some(tsn_code_point_at(tsn_u, tsn_i)) } })`, 'i32', `codePointAt(): index out of range`, false);
      }
      case 'indexOf':
      case 'includes':
      case 'startsWith':
      case 'endsWith':
      case 'lastIndexOf': {
        nargs(1, 2);
        strType(0);
        const fn = { indexOf: 'tsn_str_index_of', includes: 'tsn_includes', startsWith: 'tsn_starts_with', endsWith: 'tsn_ends_with', lastIndexOf: 'tsn_str_last_index_of' }[name];
        const def = name === 'endsWith' || name === 'lastIndexOf' ? 'i32::MAX' : '0_i32';
        return { code: `${fn}(${s()}, ${str(0)}, ${this.i32Arg(a, 1, def)})`, ty: name === 'indexOf' || name === 'lastIndexOf' ? 'i32' : 'bool' };
      }
      case 'slice':
      case 'substring':
        nargs(0, 2);
        return { code: `tsn_${name}(${s()}, ${this.i32Arg(a, 0, '0_i32')}, ${this.i32Arg(a, 1, 'i32::MAX')})`, ty: 'str' };
      case 'trim':
      case 'trimStart':
      case 'trimEnd':
        nargs(0, 0);
        return { code: `tsn_trim(${s()}, ${name !== 'trimEnd'}, ${name !== 'trimStart'})`, ty: 'str' };
      case 'padStart':
      case 'padEnd':
        nargs(1, 2);
        if (a[1]) strType(1);
        return { code: this.propLimit(`tsn_pad(${s()}, ${this.want(a[0], 'i32')}, ${a[1] ? str(1) : rsUnits(' ')}, ${name === 'padStart'})`), ty: 'str' };
      case 'repeat':
        nargs(1, 1);
        return { code: this.prop(`tsn_repeat(${s()}, ${this.want(a[0], 'i32')})`), ty: 'str' };
      case 'concat':
        return { code: this.concat([recvE, ...a], true), ty: 'str' };
      case 'replace':
      case 'replaceAll': {
        nargs(2, 2);
        const p = stripParens(a[0]);
        if (ts.isRegularExpressionLiteral(p)) fail(p, 'TSN008', 'regular expressions are not supported: replace with a string pattern');
        strType(0);
        if (ts.isArrowFunction(a[1]) || ts.isFunctionExpression(a[1])) fail(a[1], 'TSN099', `${name} with a replacer function is not supported yet: use a string replacement`);
        strType(1);
        return { code: this.propLimit(`tsn_replace(${s()}, ${str(0)}, ${str(1)}, ${name === 'replaceAll'})`), ty: 'str' };
      }
      case 'toUpperCase':
      case 'toLowerCase': {
        nargs(0, 0);
        this.hostUsed = true;
        const ownField = this.consumableReceiver(n, recvE);
        // (It can throw: uppercasing can lengthen the string, and beyond Hermes's limit it does not fit.)
        if (ownField) return { code: this.propLimit(`tsn_case_own(${ownField}, ${name === 'toUpperCase'})`), ty: 'str' };
        return { code: this.propLimit(`tsn_case(${s()}, ${name === 'toUpperCase'})`), ty: 'str' };
      }
      case 'normalize': {
        nargs(0, 1);
        if (a[0]) strType(0);
        this.hostUsed = true;
        const shape = a[0] ? str(0) : rsUnits('NFC');
        const ownField = this.consumableReceiver(n, recvE);
        const callCode = ownField ? `tsn_normalize_own(${ownField}, ${shape})` : `tsn_normalize(${s()}, ${shape})`;
        // Without a form, or with one whose type only admits valid forms ('NFD', 'NFC' | 'NFKD'…), it can only fail on
        // Hermes's length limit (propLimit: the function does not become throwing and can be a value, TSN118).
        if (!a[0] || validForms(a[0])) return { code: this.propLimit(callCode), ty: 'str' };
        return { code: this.prop(callCode), ty: 'str' };
      }
      case 'isWellFormed':
        nargs(0, 0);
        return { code: `tsn_is_well_formed(${s()})`, ty: 'bool' };
      case 'toWellFormed': {
        // Without lone surrogates, the same string (shared, not copied); otherwise, a copy with U+FFFD in their place.
        nargs(0, 0);
        const id = this.uid++;
        return { code: `{ let tsn_s${id}: TsnStr = ${this.want(recvE, 'str')}; if tsn_is_well_formed(&tsn_s${id}) { tsn_s${id} } else { tsn_to_well_formed(&tsn_s${id}) } }`, ty: 'str' };
      }
      case 'toString':
      case 'valueOf':
        nargs(0, 0);
        return { code: this.want(recvE, 'str'), ty: 'str' };
      case 'split': {
        // split(sep?, limit?) with a text separator: a new Array<string> (unit by unit with '').
        nargs(0, 2);
        if (a[0] && ts.isRegularExpressionLiteral(stripParens(a[0]))) fail(a[0], 'TSN008', 'regular expressions are not supported: split with a string separator');
        if (a[0]) strType(0);
        let lim = 'u32::MAX';
        if (a[1]) {
          // ToUint32, as in JS: -1 is 2^32 − 1, NaN is 0.
          const t = this.sumType(a[1]);
          if (t === 'i32') lim = `(${this.want(a[1], 'i32')} as u32)`;
          else if (t === 'f64') lim = `(tsn_to_int32(${this.want(a[1], 'f64')}) as u32)`;
          else fail(a[1], 'TSN013', `the limit of split is a number, not ${tyName(t)}`);
        }
        return { code: `tsn_split(${s()}, ${a[0] ? `Some(${str(0)})` : 'None'}, ${lim})`, ty: { list: 'str' } };
      }
      case 'match':
      case 'matchAll':
      case 'search':
        return fail(n, 'TSN008', `${name} needs regular expressions, which are not supported: use indexOf, includes or startsWith`);
      case 'localeCompare':
      case 'toLocaleUpperCase':
      case 'toLocaleLowerCase':
        return fail(n, 'TSN099', `${name} depends on the locale (Intl): compare with < and > (code-unit order) or use toUpperCase/toLowerCase`);
      case 'substr':
        return fail(n, 'TSN099', 'substr is legacy (Annex B): use slice(start, start + length)');
    }
    return fail(n, 'TSN099', `String.prototype.${name} is not supported`);
  }

  /** Methods of Number.prototype and Boolean.prototype: toString, toFixed, toExponential, toPrecision, valueOf. */
  numMethod(n: ts.CallExpression, recvE: ts.Expression, name: string, t: 'f64' | 'i32' | 'bool'): Ex {
    const a = n.arguments;
    const x = () => (t === 'f64' ? this.want(recvE, 'f64') : t === 'i32' ? `(${this.want(recvE, 'i32')} as f64)` : '');
    if (name === 'valueOf' && a.length === 0) return { code: this.want(recvE, t), ty: t };
    if (name === 'toString') {
      if (t === 'bool') {
        if (a.length) fail(n, 'TSN013', 'toString of a boolean takes no arguments');
        return { code: `tsn_bool_str(${this.want(recvE, 'bool')})`, ty: 'str' };
      }
      if (a.length > 1) fail(n, 'TSN013', 'toString expects at most 1 argument (the radix)');
      const r = a[0] ? stripParens(a[0]) : undefined;
      if (!r || (ts.isNumericLiteral(r) && r.text === '10')) {
        return { code: t === 'i32' ? `tsn_i32_str(${this.want(recvE, 'i32')})` : `tsn_f64_str(${this.want(recvE, 'f64')})`, ty: 'str' };
      }
      if (t === 'f64') {
        return fail(n, 'TSN099', 'toString(radix) of an f64 is not supported (the digits of a fraction in another base are implementation-defined): convert an integer with i32(x) first');
      }
      return { code: this.prop(`tsn_i32_radix(${this.want(recvE, 'i32')}, ${this.want(a[0], 'i32')})`), ty: 'str' };
    }
    if (t !== 'bool' && (name === 'toFixed' || name === 'toExponential' || name === 'toPrecision')) {
      if (a.length > 1) fail(n, 'TSN013', `${name} expects at most 1 argument`);
      if (name === 'toFixed') return { code: this.prop(`tsn_to_fixed(${x()}, ${this.i32Arg(a, 0, '0_i32')})`), ty: 'str' };
      if (name === 'toExponential') return { code: this.prop(`tsn_to_exponential(${x()}, ${a[0] ? `Some(${this.want(a[0], 'i32')})` : 'None'})`), ty: 'str' };
      if (!a[0]) return { code: `tsn_f64_str(${x()})`, ty: 'str' };
      return { code: this.prop(`tsn_to_precision(${x()}, ${this.want(a[0], 'i32')})`), ty: 'str' };
    }
    if (name === 'toLocaleString') return fail(n, 'TSN099', 'toLocaleString depends on the locale (Intl)');
    return fail(n, 'TSN099', `${t === 'bool' ? 'Boolean' : 'Number'}.prototype.${name} is not supported`);
  }

  /** A radix or code argument: a number (i32, or f64 converted with ToInt32 as in JS). */
  int32Arg(e: ts.Expression): string {
    const t = this.sumType(e);
    if (t === 'f64') return `tsn_to_int32(${this.want(e, 'f64')})`;
    return this.want(e, 'i32');
  }

  /** String(x), String.fromCharCode, String.fromCodePoint, parseInt, parseFloat, Number.parseInt/parseFloat; undefined if it is none of them. */
  globalsStr(n: ts.CallExpression): Ex | undefined {
    const f = n.expression;
    const a = n.arguments;
    if (this.global(f, 'String')) {
      if (a.length === 0) return { code: 'TsnStr::new()', ty: 'str' };
      if (a.length > 1) fail(n, 'TSN013', 'String() expects 1 argument');
      return { code: this.concat([a[0]]), ty: 'str' };
    }
    if (ts.isPropertyAccessExpression(f) && this.global(f.expression, 'String')) {
      const m = f.name.text;
      if (m === 'fromCharCode') {
        // ToUint16 of each number: modulo 2^16 (an i32 is truncated to its low 16 bits, likewise).
        const cs = a.map((x) => (this.sumType(x) === 'f64' ? `tsn_to_uint16(${this.want(x, 'f64')})` : `(${this.want(x, 'i32')} as u16)`));
        return { code: `TsnStr::from_vec(vec![${cs.join(', ')}])`, ty: 'str' };
      }
      if (m === 'fromCodePoint') {
        const b = `tsn_v${this.uid++}`;
        const steps = a.map((x) => {
          const t = this.sumType(x);
          const v = t === 'i32' ? `(${this.want(x, 'i32')} as f64)` : this.want(x, 'f64');
          return `${this.prop(`tsn_code_point_push(&mut ${b}, ${v})`)};`;
        });
        return { code: `{ let mut ${b}: Vec<u16> = Vec::new(); ${steps.join(' ')} TsnStr::from_vec(${b}) }`, ty: 'str' };
      }
      if (m === 'raw') return fail(n, 'TSN008', 'String.raw is a tag for templates, which are not supported: write the text directly');
      return fail(n, 'TSN099', `String.${m} is not supported`);
    }
    if (ts.isIdentifier(f) && URI_FNS.includes(f.text) && this.global(f, f.text)) {
      if (a.length !== 1) fail(n, 'TSN013', `${f.text} expects 1 argument`);
      if (this.sumType(a[0]) !== 'str') fail(a[0], 'TSN013', `${f.text} expects a string, not ${tyName(this.sumType(a[0]))} (there is no implicit conversion: use String(x))`);
      // URIError with a lone surrogate (encode) or a % that is not valid UTF-8 (decode), as in JS.
      const fn = f.text.startsWith('encode') ? 'tsn_encode_uri' : 'tsn_decode_uri';
      return { code: this.prop(`${fn}(${this.strSlice(a[0])}, ${!f.text.endsWith('Component')})`), ty: 'str' };
    }
    let parse: string | undefined;
    if (ts.isIdentifier(f) && (f.text === 'parseInt' || f.text === 'parseFloat') && this.global(f, f.text)) parse = f.text;
    else if (ts.isPropertyAccessExpression(f) && this.global(f.expression, 'Number') && (f.name.text === 'parseInt' || f.name.text === 'parseFloat')) parse = f.name.text;
    if (parse === 'parseFloat') {
      if (a.length !== 1) fail(n, 'TSN013', 'parseFloat expects 1 argument');
      return { code: `tsn_parse_float(${this.strSlice(a[0])})`, ty: 'f64' };
    }
    if (parse === 'parseInt') {
      if (a.length < 1 || a.length > 2) fail(n, 'TSN013', 'parseInt expects 1 or 2 arguments');
      return { code: `tsn_parse_int(${this.strSlice(a[0])}, ${a[1] ? this.int32Arg(a[1]) : '0_i32'})`, ty: 'f64' };
    }
    return undefined;
  }

  // ---- statements ----

  /** The last line of the .xtr.ts marked in this function's Rust (see `mark`). */
  markedLine = -1;

  /**
   * `/* xtr: areaOf @ src/geometry.xtr.ts:12 *\/` before the Rust of the first statement of each line of the .xtr.ts: the
   * lib.rs line of a native frame (dSYM, unstripped .so) is mapped to the .xtr.ts line of the preceding mark
   * (`xtr symbolicate`, docs/crash-reporting.md). A block comment: it also works inside an expression.
   */
  mark(n: ts.Statement) {
    if (n.pos < 0 || ts.isBlock(n)) return;
    const sf = n.getSourceFile();
    if (!sf) return;
    const l = sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1;
    if (l === this.markedLine) return;
    this.markedLine = l;
    this.line(markOf(frameName(n), sf.fileName, l));
  }

  stmt(n: ts.Statement) {
    this.mark(n);
    const before = this.node;
    this.node = n;
    try {
      this.stmtWithout(n);
    } finally {
      this.node = before;
    }
    // The borrow of a collection field that took a local borrow (`const f = this.rows[i]`) ends here.
    for (const g of this.release.get(n) ?? []) this.line(`drop(${g});`);
  }

  stmtWithout(n: ts.Statement) {
    if (ts.isEmptyStatement(n)) {
      // A stray `;`: does nothing, as in JavaScript.
    } else if (ts.isEnumDeclaration(n)) {
      enumLocal(n);
    } else if (ts.isFunctionDeclaration(n)) {
      // A local function: hoisted to a Rust function where it is first used (closures.ts).
      if (!n.body) fail(n, 'TSN099', 'a function declaration needs a body');
    } else if (ts.isBlock(n)) {
      this.line('{');
      this.scoped(() => n.statements.forEach((s) => this.stmt(s)));
      this.line('}');
    } else if (ts.isVariableStatement(n)) {
      this.varList(n.declarationList);
    } else if (ts.isReturnStatement(n) && this.cb) {
      // Inside a callback, `return` exits its labeled block.
      const cb = this.cb;
      if (!n.expression) this.line(`${this.emitReturn()};`);
      else if (cb.ret === 'void') this.line(`{ ${this.discard(n.expression)}; ${this.emitReturn()}; }`);
      else this.line(`${this.emitReturn(this.callbackBodyValue(n.expression))};`);
    } else if (ts.isReturnStatement(n)) {
      if (n.expression) {
        const x = n.expression;
        if (isObj(this.ret)) this.noReturnParam(x);
        if (isObj(this.ret) && fieldRoot(this, x)) {
          const rc = fieldRoot(this, x)!;
          notAsValue(x, collectionField(this, rc)!.field);
        }
        // A part of a local object (`a[i]`, `p.items`): a copy (the local dies on return, nobody else sees it).
        const part = isObj(this.ret) && !isArr(this.ret) && (isPart(stripParens(x)) || borrowedRoot(this, x));
        this.line(`${this.emitReturn(part ? `(${this.want(x, this.ret)}).clone()` : this.keep(x, this.ret))};`);
      }
      // `return;` in a function that returns T | undefined: undefined.
      else if (isOpt(this.ret)) this.line(`${this.emitReturn(optNone(this.ret, 'u'))};`);
      else this.line(`${this.emitReturn()};`);
    } else if (ts.isTryStatement(n)) {
      this.tryStmt(n);
    } else if (ts.isThrowStatement(n)) {
      this.throwStmt(n);
    } else if (ts.isIfStatement(n)) {
      this.ifStmt(n);
    } else if (ts.isWhileStatement(n)) {
      const d = this.target('loop');
      this.line(`${d.rust}: while ${this.want(n.expression, 'bool')} {`);
      this.withTarget(d, () => this.body(n.statement));
      this.line('}');
    } else if (ts.isForStatement(n)) {
      this.forStmt(n);
    } else if (ts.isDoStatement(n)) {
      this.doStmt(n);
    } else if (ts.isForOfStatement(n)) {
      // `for (const v of this.m.get(k)!)`: the field borrow lives for the whole loop (see `withChain`).
      const node = borrowedString(this, stripParens(n.expression));
      if (!node || this.strings.has(node)) return this.forOf(n);
      // Before emitting: forOf looks at the iterable's type (recvType), which swallows errors.
      verifyTemporal(node as ts.PropertyAccessExpression, n);
      const from = this.lines.length;
      this.strings.set(node, n);
      try {
        this.forOf(n);
      } finally {
        this.strings.delete(node);
        this.forgetString(stripParens(n.expression), node);
      }
      const p = this.stringBorrows.get(node);
      if (p) {
        this.lines.splice(from, 0, `${'    '.repeat(this.depth)}{ ${stringLines(p)}`);
        this.line('}');
      }
    } else if (ts.isSwitchStatement(n)) {
      this.switchStmt(n);
    } else if (ts.isLabeledStatement(n)) {
      this.labeled(n);
    } else if (ts.isBreakStatement(n) || ts.isContinueStatement(n)) {
      this.jump(n);
    } else if (ts.isExpressionStatement(n)) {
      this.line(this.exprStmt(n.expression) + ';');
    } else {
      fail(n, 'TSN099', `statement not supported by the compiler (${ts.SyntaxKind[n.kind]})`);
    }
  }

  body(s: ts.Statement) {
    this.scoped(() => (ts.isBlock(s) ? s.statements.forEach((x) => this.stmt(x)) : this.stmt(s)));
  }

  ifStmt(n: ts.IfStatement) {
    this.line(`if ${this.want(n.expression, 'bool')} {`);
    this.body(n.thenStatement);
    if (n.elseStatement) {
      this.line('} else {');
      this.body(n.elseStatement);
    }
    this.line('}');
  }

  varList(list: ts.VariableDeclarationList, counter?: Counter) {
    const isConst = (list.flags & ts.NodeFlags.Const) !== 0;
    for (const d of list.declarations) {
      const ini = d.initializer && stripParens(d.initializer);
      if (ts.isArrayBindingPattern(d.name) && ini && ts.isAwaitExpression(ini) && this.self.async && this.isPromiseAll(ini.expression)) {
        this.destructureAll(d.name, ini.expression);
        continue;
      }
      if (!ts.isIdentifier(d.name)) {
        // `const { a, b } = rec`, `const [x, y] = arr`: the value is evaluated once (a reference) and its parts are copied.
        if (!d.initializer) return fail(d, 'TSN012', 'destructuring needs a value');
        if (d.type) fail(d.type, 'TSN099', 'annotate the value, not the destructuring pattern (`const { a } = p` with `p: P`)');
        const v = this.ex(d.initializer);
        const tmp = `tsn_d${this.uid++}`;
        this.line(`let ${tmp} = &(${v.code});`);
        this.destructure(d.name, tmp, v.ty, !isConst);
        continue;
      }
      if (this.localBorrow(d, isConst)) continue;
      // `const f = (…) => …`: a local function, hoisted where it is used (closures.ts).
      if (localOf(d.name)) continue;
      if (!d.initializer) {
        // `let x: f64 | undefined;` is undefined, as in JS.
        const t0 = d.type ? tyOfAnnotation(d.type, this.records) : undefined;
        if (!isOpt(t0) || !t0.u) fail(d, 'TSN012', `"${d.name.text}" must be initialized where it is declared`);
        this.declare(d.name.text, t0);
        this.line(`let mut ${ident(d.name.text)}: ${rustTy(t0)} = ${optNone(t0, 'u')};`);
        continue;
      }
      if (this.maybeLocal(d, isConst)) continue;
      this.noAlias(d.initializer);
      const ini0 = d.initializer;
      const ty = d.type ? tyOfAnnotation(d.type, this.records) : this.keepWith(ini0, () => this.ex(ini0).ty);
      // A number stored as an integer: the counter of a `for` (forStmt decides at the end whether it is one) or a `const`
      // whose value is an exact integer (`const j = i + 1`).
      // Not if a local function or a function value uses it: they receive it as f64 (closures.ts).
      const asInt = ty === 'f64' && !usedInOtherFunction(d) ? this.integer(ini0, true) : undefined;
      const saturates = asInt && !isConst && this.saturable(d);
      if (asInt && (counter?.decl === d || isConst || saturates)) {
        const code = `let ${isConst ? '' : 'mut '}${ident(d.name.text)}: i64 = ${asInt.code};`;
        this.declare(d.name.text, ty);
        if (counter?.decl === d) {
          counter.ini = { lo: asInt.lo, hi: asInt.hi };
          counter.line = this.lines.length;
          counter.saturates = saturates || false;
          counter.f64 = '    '.repeat(this.depth) + `let mut ${ident(d.name.text)}: f64 = ${this.keep(ini0, ty)};`;
        } else {
          this.info(d.name.text)!.integer = saturates ? saturated(saturates) : { lo: asInt.lo, hi: asInt.hi };
        }
        this.line(code);
        continue;
      }
      const code = this.keep(d.initializer, ty);
      this.declare(d.name.text, ty);
      const cell = inCell(d, ty);
      if (cell) {
        // Shared with a function value that writes it, or that reads it and changes (closures.ts).
        this.info(d.name.text)!.cell = cell;
        this.line(`let ${ident(d.name.text)} = ${newCell(code, cell)};`);
        // A function cell can be in a cycle (the function it stores can store the cell): it is registered.
        if (isFn(ty)) this.line(`tsn_cycles_cell(&${ident(d.name.text)}, ${emptyFunc(ty)});`);
        continue;
      }
      // Arrays and records: `const` fixes the name, not the contents (elements and fields can be written).
      this.line(`let ${isConst && !isObj(ty) ? '' : 'mut '}${ident(d.name.text)}: ${rustTy(ty)} = ${code};`);
    }
  }

  /** `const [a, b] = await Promise.all([f(x), g(y)]);` (holes `[, b]` allowed; without annotation: the types are those of f and g). */
  destructureAll(pat: ts.ArrayBindingPattern, all: ts.Expression) {
    if (pat.parent && ts.isVariableDeclaration(pat.parent) && pat.parent.type) fail(pat.parent.type, 'TSN010', 'the results of Promise.all take the return types of the functions: remove the annotation');
    const r = this.promiseAll(all, pat);
    if (pat.elements.length > r.values.length) fail(pat, 'TSN010', `Promise.all has ${r.values.length} ${r.values.length === 1 ? 'call' : 'calls'}, but ${pat.elements.length} names`);
    const names: (string | undefined)[] = pat.elements.map((b) => {
      if (ts.isOmittedExpression(b)) return undefined;
      if (b.dotDotDotToken || b.initializer || !ts.isIdentifier(b.name)) return fail(b, 'TSN099', 'only names can be bound to the results of Promise.all (no defaults, rest or nested patterns)');
      return b.name.text;
    });
    this.line(`let (${r.values.map((_, k) => `tsn_r${k}`).join(', ')},) = { ${r.pre} (${r.values.map((v) => v.code).join(', ')},) };`);
    names.forEach((nm, k) => {
      if (nm === undefined) return;
      const ty = r.values[k].ty;
      if (ty === 'void') fail(pat.elements[k], 'TSN010', 'this call returns void: leave a hole for it (`[, b]`)');
      this.declare(nm, ty);
      this.line(`let mut ${ident(nm)}: ${rustTy(ty)} = tsn_r${k};`);
    });
  }

  /**
   * `target op= rhs` (and `target = rhs` on fields and elements) as a statement. `cell` is a Rust place that can be
   * read and written several times. JavaScript reads the target before evaluating `rhs`: if `rhs` calls something (which
   * could change it, like a local function that reassigns it), it is read first into `tsn_l`.
   */
  assigns(e: ts.BinaryExpression, cell0: string, ty: Ty): string {
    const k = e.operatorToken.kind;
    const before = (k in COMPOUND || k in BIT_COMPOUND || k === K.AsteriskAsteriskEqualsToken) && (isCopy(ty) || ty === 'str') && hasCall(e.right);
    const cell = before ? 'tsn_l' : cell0;
    const r = this.assignWith(e, cell, ty);
    if (!before) return r;
    // `tsn_l` is a copy of the value: the final write goes to the real place.
    return `{ let mut tsn_l = ${isCopy(ty) ? cell0 : `${cell0}.clone()`}; ${r} ${cell0} = tsn_l; }`;
  }

  assignWith(e: ts.BinaryExpression, cell: string, ty: Ty): string {
    const k = e.operatorToken.kind;
    if (k === K.EqualsToken) return `{ let tsn_v = ${this.want(e.right, ty)}; ${cell} = tsn_v; }`;
    if (k === K.QuestionQuestionEqualsToken) {
      // `x ??= d`: d is evaluated and assigned only if x is undefined or null.
      if (!isOpt(ty)) {
        this.want(e.right, ty);
        return '{}';
      }
      if (isObj(ty)) this.noAlias(e.right);
      return `if ${optIs(ty, cell, 'maybeNull')} { ${cell} = ${this.keep(e.right, ty)}; }`;
    }
    if (k === K.AmpersandAmpersandEqualsToken || k === K.BarBarEqualsToken) {
      // `x &&= y` assigns (and evaluates y) only if x is true; `x ||= y`, only if it is false.
      if (ty !== 'bool') fail(e.operatorToken, 'TSN013', `${e.operatorToken.getText()} needs a boolean, not ${tyName(ty)}`);
      return `if ${k === K.BarBarEqualsToken ? '!' : ''}${cell} { ${cell} = ${this.want(e.right, 'bool')}; }`;
    }
    if (k in BIT_COMPOUND) {
      const op = BIT_COMPOUND[k]!;
      if (ty === 'f64') {
        // On a number: ToInt32 of both sides (exact), and the result becomes a number again.
        const bits = bitCode(op, `tsn_to_int32(${cell})`, 'tsn_v');
        return `{ let tsn_v = ${this.modular(e.right, e.operatorToken)}; ${cell} = (${bits} as f64); }`;
      }
      if (ty !== 'i32') fail(e.operatorToken, 'TSN013', `${op}= needs an i32, not ${tyName(ty)}`);
      if (op === '>>>') fail(e.operatorToken, 'TSN027', '`>>>=` on an i32 is not allowed (`>>>` gives an unsigned value that does not fit in i32): write `x = (x >>> y) | 0`');
      return `{ let tsn_v = ${this.modular(e.right, e.operatorToken)}; ${cell} = ${bitCode(op, cell, 'tsn_v')}; }`;
    }
    if (ty === 'str') {
      if (k !== K.PlusEqualsToken) fail(e.operatorToken, 'TSN013', `${e.operatorToken.getText()} on a string is not allowed: only \`+=\` (concatenation)`);
      // Appended in place (TsnStr::push): a loop doing \`s += x\` does not copy s on every iteration.
      return `{ let tsn_v: TsnStr = ${this.concat([e.right])}; ${this.propLimit(`${cell}.push(&tsn_v)`)}; }`;
    }
    if (k === K.AsteriskAsteriskEqualsToken) {
      if (ty !== 'f64') fail(e.operatorToken, 'TSN013', `**= needs an f64, not ${tyName(ty)}`);
      return `{ let tsn_v = ${this.want(e.right, 'f64')}; ${cell} = tsn_pow(${cell}, tsn_v); }`;
    }
    if (ty === 'i32') {
      this.want(e.right, 'i32'); // first the operand's errors
      this.compoundI32(e);
    }
    if (ty !== 'f64') fail(e.operatorToken, 'TSN013', `${COMPOUND[k] ?? e.operatorToken.getText()}= needs a number`);
    return `{ let tsn_v = ${this.want(e.right, 'f64')}; ${cell} = (${cell} ${COMPOUND[k]} tsn_v); }`;
  }

  /**
   * `a[i] = x` and `a[i] op= x` on an element that is not f64 (nor the compound arithmetic of Int32Array): JS computes
   * with numbers (f64) and stores with the element type's conversion, and that is exactly what is emitted.
   */
  assignElem(e: ts.BinaryExpression, cell: string, elem: Elem): string {
    const k = e.operatorToken.kind;
    if (k === K.EqualsToken) return `{ let tsn_v = ${this.savedValue(e.right, elem)}; ${cell} = tsn_v; }`;
    const integer = elem !== 'f32';
    if (k in BIT_COMPOUND) {
      const op = BIT_COMPOUND[k]!;
      // ToInt32 of the element: its bits (a Uint32 is reinterpreted as i32, which is what ToInt32 does); of a
      // Float32Array, ToInt32 of its value (modulo 2^32), and the result is stored as a number. JavaScript reads the
      // element before evaluating the right-hand side (which may call something that changes it).
      const cur0 = elem === 'u32' ? `(${cell} as i32)` : integer ? readElem(elem, cell) : `tsn_to_int32(${readElem(elem, cell)})`;
      const before = hasCall(e.right);
      const bits = bitCode(op, before ? 'tsn_l' : cur0, 'tsn_v');
      const res = op === '>>>' || !integer ? save(elem, `(${bits} as f64)`, 'f64') : save(elem, bits, 'i32');
      return `{ ${before ? `let tsn_l = ${cur0}; ` : ''}let tsn_v = ${this.modular(e.right, e.operatorToken)}; ${cell} = ${res}; }`;
    }
    if (!(k in COMPOUND) && k !== K.AsteriskAsteriskEqualsToken) fail(e.operatorToken, 'TSN013', `${e.operatorToken.getText()} needs a boolean`);
    const t = this.valueType(e.right, 'f64');
    if (t === 'i32' && !integer) fail(e.right, 'TSN013', 'expected f64 but got i32: a Float32Array element is an f64 (convert with f64(x))');
    if (!isNumeric(t)) fail(e.right, 'TSN013', `expected a number, not ${tyName(t)}`);
    const rhs = t === 'i32' ? `(${this.want(e.right, 'i32')} as f64)` : this.want(e.right, 'f64');
    const cur0 = elemVal(elem) === 'f64' ? readElem(elem, cell) : `(${readElem(elem, cell)} as f64)`;
    // JavaScript reads the element before evaluating the right-hand side (which may call something that changes it).
    const before = hasCall(e.right);
    const cur = before ? 'tsn_l' : cur0;
    const res = k === K.AsteriskAsteriskEqualsToken ? `tsn_pow(${cur}, tsn_v)` : `(${cur} ${COMPOUND[k]} tsn_v)`;
    return `{ ${before ? `let tsn_l: f64 = ${cur0}; ` : ''}let tsn_v: f64 = ${rhs}; ${cell} = ${save(elem, res, 'f64')}; }`;
  }

  compoundI32(e: ts.BinaryExpression): never {
    const op = COMPOUND[e.operatorToken.kind]!;
    const shape = op === '*' ? 'x = Math.imul(x, y)' : `x = (x ${op} y) | 0`;
    return fail(e.operatorToken, 'TSN027', `\`${op}=\` on an i32 is not allowed: write \`${shape}\``);
  }

  /**
   * `p.x`, `a[i].x`, `p.q.x` as the target of a write: a field of a record that comes from a variable (from a
   * parameter, which is then received by reference; the elements being iterated are read-only). `pre`: the
   * indices, evaluated first.
   */
  /** Is there an element without a proven index on the way to `x` (`rs[i]`, `rs[i].p`)? */
  uncheckedElement(x: ts.Expression): boolean {
    const t = stripParens(x);
    if (ts.isNonNullExpression(t)) return this.uncheckedElement(t.expression);
    if (ts.isElementAccessExpression(t)) return !this.inRange(t) || this.uncheckedElement(t.expression);
    return ts.isPropertyAccessExpression(t) && this.uncheckedElement(t.expression);
  }

  targetField(e: ts.PropertyAccessExpression): { code: string; ty: Ty; pre: string[] } {
    const base = stripParens(e.expression);
    const t = this.recvType(base);
    if (!isRec(t)) return fail(e, 'TSN099', 'expression not supported as an assignment target');
    if (ts.isIdentifier(base)) {
      this.writeAt(base.text, base);
    } else if (!isPart(base) || (root(base) === undefined && !fieldRoot(this, base))) {
      fail(e, 'TSN099', 'only fields of a local record variable (or of an element of a local array) can be written');
    }
    this.mutates(base, 'elem', e);
    const f = field(t, e.name);
    if (f.constVal !== undefined) fail(e, 'TSN123', `the field "${f.name}" of ${t.rec} has a literal type (${JSON.stringify(f.constVal).replace(/"/g, "'")}): it is a constant natively and cannot be assigned; build a new ${t.rec}`);
    const pre: string[] = [];
    return { code: `${this.place(base, pre, true)}.${ident(f.name)}`, ty: f.ty, pre };
  }

  /**
   * `[a, b] = [b, a]`: the only destructuring assignment supported. Two distinct variables of the same type swap their
   * values; arrays (and records) are swapped without copying, with `std::mem::swap`.
   */
  swap(e: ts.BinaryExpression, at: ts.Node = e.left): string {
    const shape = 'destructuring is not supported; the only form allowed is the swap `[a, b] = [b, a]` of two variables';
    const l = e.left;
    const r = stripParens(e.right);
    const names = (x: ts.Expression) =>
      ts.isArrayLiteralExpression(x) && x.elements.length === 2 && x.elements.every(ts.isIdentifier) ? (x.elements as ts.NodeArray<ts.Identifier>).map((i) => i.text) : undefined;
    const left = names(l);
    const right = names(r);
    if (!left || !right || left[0] === left[1] || right[0] !== left[1] || right[1] !== left[0]) return fail(at, 'TSN099', shape);
    const [a, b] = (l as ts.ArrayLiteralExpression).elements as ts.NodeArray<ts.Identifier>;
    for (const x of [a, b]) {
      const inf = this.info(x.text);
      if (!inf) fail(x, 'TSN099', `unknown identifier "${x.text}"`);
      this.writeAt(x.text, x);
      if ((isArr(inf.ty) || byRef(inf.ty)) && inf.param) {
        fail(x, 'TSN015', `"${x.text}" is ${isArr(inf.ty) ? 'an array parameter' : 'a parameter that the function changes'}: it cannot be reassigned (write its elements, or use a local variable)`);
      }
    }
    const ta = this.lookup(a.text)!;
    const tb = this.lookup(b.text)!;
    if (!tyEq(ta, tb)) fail(l, 'TSN013', `a swap needs two variables of the same type, not ${tyName(ta)} and ${tyName(tb)}`);
    const ca = this.info(a.text)?.cell;
    const cb = this.info(b.text)?.cell;
    if (ca || cb) {
      // Variables in shared cells (closures.ts): both are read and written crosswise.
      const reads = (x: ts.Identifier, c: typeof ca) => (c ? readCell(ident(x.text), c) : this.varRs(x.text));
      const put = (x: ts.Identifier, c: typeof ca, v: string) => (c ? putCell(ident(x.text), v, c) : `${this.varRs(x.text)} = ${v}`);
      return `{ let tsn_sa = ${reads(a, ca)}; let tsn_sb = ${reads(b, cb)}; ${put(a, ca, 'tsn_sb')}; ${put(b, cb, 'tsn_sa')}; }`;
    }
    return `::std::mem::swap(&mut ${this.varRs(a.text)}, &mut ${this.varRs(b.text)})`;
  }

  exprStmt(e: ts.Expression): string {
    return this.withChain(e, () => this.exprStmtBare(e));
  }

  exprStmtBare(e: ts.Expression): string {
    if (ts.isAwaitExpression(e)) {
      const x = stripParens(e.expression);
      if (this.self.async && this.isPromiseAll(x)) {
        const r = this.promiseAll(x, e);
        return `{ ${r.pre} ${r.values.map((v) => `let _ = ${v.code};`).join(' ')} }`;
      }
      if (this.self.async && ts.isNewExpression(x) && this.global(x.expression, 'Promise')) return `tsn_sleep(${this.wait_ms(x)})`;
      return this.wait(e).code;
    }
    // `i++, j--` (mostly in the incrementor of a for): both statements, in order.
    if (ts.isBinaryExpression(e) && e.operatorToken.kind === K.CommaToken) return `${this.exprStmt(e.left)}; ${this.exprStmt(e.right)}`;
    if (ts.isBinaryExpression(e) && e.operatorToken.kind === K.EqualsToken && (ts.isArrayLiteralExpression(e.left) || ts.isObjectLiteralExpression(e.left))) {
      return this.swap(e);
    }
    if (ts.isParenthesizedExpression(e) && ts.isBinaryExpression(stripParens(e)) && ts.isObjectLiteralExpression((stripParens(e) as ts.BinaryExpression).left)) {
      return this.swap(stripParens(e) as ts.BinaryExpression, e);
    }
    if (ts.isBinaryExpression(e) && ts.isPropertyAccessExpression(e.left) && isAssignment(e.operatorToken.kind)) {
      const m = assignMember(this, e);
      if (m !== undefined) return m;
    }
    if ((ts.isPostfixUnaryExpression(e) || ts.isPrefixUnaryExpression(e)) && ts.isPropertyAccessExpression(e.operand) && (e.operator === K.PlusPlusToken || e.operator === K.MinusMinusToken)) {
      const m = incrementMember(this, e);
      if (m !== undefined) return m.code;
    }
    if (ts.isBinaryExpression(e) && ts.isPropertyAccessExpression(e.left) && isAssignment(e.operatorToken.kind) && !(e.left.name.text === 'length' && isList(this.recvType(e.left.expression)))) {
      if (fieldRoot(this, e.left.expression)) {
        // A field of a record inside a collection field: the borrow is taken when writing (fields.ts).
        const l = e.left;
        const { r: d, lines } = this.deferredLines(() => this.targetField(l));
        const T = rustTy(d.ty);
        if (e.operatorToken.kind === K.EqualsToken) return `{ ${d.pre.join(' ')} let tsn_v: ${T} = ${this.value(e.right, d.ty)}; { ${lines.join(' ')} ${d.code} = tsn_v; } }`;
        if (isObj(d.ty) && e.operatorToken.kind !== K.QuestionQuestionEqualsToken) fail(e.operatorToken, 'TSN013', `${e.operatorToken.getText()} needs a number or a boolean`);
        return `{ ${d.pre.join(' ')} let mut tsn_c: ${T} = { ${read(lines)} ${d.code}${isCopy(d.ty) ? '' : '.clone()'} }; ${this.assigns(e, 'tsn_c', d.ty)} { ${lines.join(' ')} ${d.code} = tsn_c; } }`;
      }
      const value = stripParens(e.right);
      // (A literal or a variable cannot throw: checking the index first is the same. A value with effects is TSN135.)
      if (e.operatorToken.kind === K.EqualsToken && !ts.isLiteralExpression(value) && !ts.isIdentifier(value) && this.noEffects(value) && this.uncheckedElement(e.left.expression)) {
        const l = e.left;
        const { r: d, lines } = this.deferredLines(() => this.targetField(l));
        if (isOpt(d.ty)) this.noNarrowOutside(root(l) ?? '', l);
        if (isObj(d.ty)) this.fixedObjects(l.expression, l, `"${l.getText()} = …" replaces an object`);
        return `{ ${d.pre.join(' ')} let tsn_v: ${rustTy(d.ty)} = ${this.value(e.right, d.ty)}; { ${lines.join(' ')} ${d.code} = tsn_v; } }`;
      }
      const d = this.targetField(e.left);
      if (isOpt(d.ty)) this.noNarrowOutside(root(e.left) ?? '', e.left);
      if (isObj(d.ty) && e.operatorToken.kind !== K.QuestionQuestionEqualsToken) {
        if (e.operatorToken.kind !== K.EqualsToken) fail(e.operatorToken, 'TSN013', `${e.operatorToken.getText()} needs a number or a boolean`);
        this.fixedObjects(e.left.expression, e.left, `"${e.left.getText()} = …" replaces an object`);
        return `{ ${d.pre.join(' ')} let tsn_v: ${rustTy(d.ty)} = ${this.value(e.right, d.ty)}; ${d.code} = tsn_v; }`;
      }
      return `{ ${d.pre.join(' ')} ${this.assigns(e, d.code, d.ty)} }`;
    }
    if ((ts.isPostfixUnaryExpression(e) || ts.isPrefixUnaryExpression(e)) && ts.isPropertyAccessExpression(e.operand) && (e.operator === K.PlusPlusToken || e.operator === K.MinusMinusToken) && fieldRoot(this, e.operand.expression)) {
      return this.incrementInField(e.operand, e.operator === K.PlusPlusToken ? '+' : '-', false, false).code;
    }
    if ((ts.isPostfixUnaryExpression(e) || ts.isPrefixUnaryExpression(e)) && ts.isPropertyAccessExpression(e.operand)) {
      const d = this.targetField(e.operand);
      const op = e.operator === K.PlusPlusToken ? '+' : e.operator === K.MinusMinusToken ? '-' : undefined;
      const pre = d.pre.join(' ');
      if (op && d.ty === 'i32') return `{ ${pre} ${d.code} = ${d.code}.${op === '+' ? 'wrapping_add' : 'wrapping_sub'}(1_i32); }`;
      if (op && d.ty === 'f64') return `{ ${pre} ${d.code} = (${d.code} ${op} 1_f64); }`;
    }
    if (ts.isBinaryExpression(e) && ts.isElementAccessExpression(e.left) && isAssignment(e.operatorToken.kind) && isList(this.recvType(e.left.expression))) {
      // a[i] = x on an Array: inside it writes, at i == length it appends, beyond that (holes in JS) panic.
      const lt = this.recvType(e.left.expression) as ListTy;
      if (isObj(lt.list) && e.operatorToken.kind === K.EqualsToken) this.fixedObjects(e.left.expression, e.left, `"${e.left.getText()} = …" replaces an element`);
      this.mutates(e.left.expression, 'elem', e.left);
      const pre: string[] = [];
      if (fieldRoot(this, e.left.expression)) {
        // Inside a collection field: the borrow is taken when writing (the value may read the field, fields.ts).
        const l = e.left;
        const { r: base, lines } = this.deferredLines(() => this.place(l.expression, pre, true));
        const T = rustTy(lt.list);
        if (!this.inRange(l)) {
          const io = this.indexOpt(l.argumentExpression);
          if (e.operatorToken.kind === K.EqualsToken) return `{ ${pre.join(' ')} let tsn_i: Option<usize> = ${io}; let tsn_v: ${T} = ${this.value(e.right, lt.list)}; { ${lines.join(' ')} ${this.prop(`tsn_put_ix(&mut ${base}, tsn_i, tsn_v)`)}; } }`;
          if (!isScalar(lt.list)) fail(e.operatorToken, 'TSN013', `${e.operatorToken.getText()} needs a number or a boolean`);
          return `{ ${pre.join(' ')} let tsn_o: Option<usize> = ${io}; let tsn_i: usize = { ${read(lines)} match tsn_o${within(base)} { Some(tsn_k) => tsn_k, None => ${this.throws(`tsn_err_hole(${base}.len())`)} } }; let mut tsn_c: ${T} = { ${read(lines)} ${base}[tsn_i] }; ${this.assigns(e, 'tsn_c', lt.list)} { ${lines.join(' ')} ${this.prop(`tsn_put_ix(&mut ${base}, Some(tsn_i), tsn_c)`)}; } }`;
        }
        const idx = this.index(l.argumentExpression);
        if (e.operatorToken.kind === K.EqualsToken) return `{ ${pre.join(' ')} let tsn_i: usize = ${idx}; let tsn_v: ${T} = ${this.value(e.right, lt.list)}; { ${lines.join(' ')} tsn_put(&mut ${base}, tsn_i, tsn_v); } }`;
        if (!isScalar(lt.list)) fail(e.operatorToken, 'TSN013', `${e.operatorToken.getText()} needs a number or a boolean`);
        return `{ ${pre.join(' ')} let tsn_i: usize = ${idx}; let mut tsn_c: ${T} = { ${read(lines)} ${base}[tsn_i] }; ${this.assigns(e, 'tsn_c', lt.list)} { ${lines.join(' ')} ${base}[tsn_i] = tsn_c; } }`;
      }
      const base = this.place(e.left.expression, pre, true);
      if (!this.inRange(e.left)) {
        // Without a proven index: inside it writes, at length it appends; otherwise, a catchable error (see tsn_put_ix).
        const io = this.indexOpt(e.left.argumentExpression);
        // (`a[a.length] = v`, with a value that calls nothing: it always appends.)
        {
          const ix = stripParens(e.left.argumentExpression);
          if (e.operatorToken.kind === K.EqualsToken && ts.isPropertyAccessExpression(ix) && ix.name.text === 'length' && stripParens(ix.expression).getText() === stripParens(e.left.expression).getText() && this.noEffects(e.left.expression) && !hasCall(e.right)) {
            return `{ ${pre.join(' ')} let tsn_v: ${rustTy(lt.list)} = ${this.value(e.right, lt.list)}; ${base}.push(tsn_v); }`;
          }
        }
        // (`a[0] = v`: either it is an element or it is length; never the error.)
        if (e.operatorToken.kind === K.EqualsToken && nonNegIntegerLiteral(e.left.argumentExpression) === 0) return `{ ${pre.join(' ')} let tsn_v: ${rustTy(lt.list)} = ${this.value(e.right, lt.list)}; tsn_put(&mut ${base}, 0, tsn_v); }`;
        if (e.operatorToken.kind === K.EqualsToken) return `{ ${pre.join(' ')} let tsn_i: Option<usize> = ${io}; let tsn_v: ${rustTy(lt.list)} = ${this.value(e.right, lt.list)}; ${this.prop(`tsn_put_ix(&mut ${base}, tsn_i, tsn_v)`)}; }`;
        if (!isScalar(lt.list)) fail(e.operatorToken, 'TSN013', `${e.operatorToken.getText()} needs a number or a boolean`);
        // A right-hand side that calls something can change the array (`a[i] += a.pop()!`): as in JS, the old value is read
        // first, and the write checks the length again (at length it appends; beyond, the holes error).
        if (hasCall(e.right)) {
          const inLength = lt.list === 'f64' ? `if tsn_o == Some(${base}.len()) { tsn_nan() } else { ${this.throws(`tsn_err_hole(${base}.len())`)} }` : this.throws(`tsn_err_hole(${base}.len())`);
          return `{ ${pre.join(' ')} let tsn_o: Option<usize> = ${io}; let mut tsn_c: ${rustTy(lt.list)} = match tsn_o${within(base)} { Some(tsn_k) => ${base}[tsn_k], None => ${inLength} }; ${this.assigns(e, 'tsn_c', lt.list)} ${this.prop(`tsn_put_ix(&mut ${base}, tsn_o, tsn_c)`)}; }`;
        }
        // At length JS reads undefined (NaN in the computation) and appends the result: in an Array of f64, the same.
        if (lt.list === 'f64') return `{ ${pre.join(' ')} let tsn_o: Option<usize> = ${io}; if tsn_o == Some(${base}.len()) { let mut tsn_c: f64 = tsn_nan(); ${this.assigns(e, 'tsn_c', 'f64')} ${base}.push(tsn_c); } else { let tsn_i: usize = match tsn_o${within(base)} { Some(tsn_k) => tsn_k, None => ${nonNegIntegerLiteral(e.left.argumentExpression) === 0 ? 'unreachable!()' : this.throws(`tsn_err_hole(${base}.len())`)} }; ${this.assigns(e, `${base}[tsn_i]`, lt.list)} } }`;
        return `{ ${pre.join(' ')} let tsn_i: usize = match (${io})${within(base)} { Some(tsn_k) => tsn_k, None => ${this.throws(`tsn_err_hole(${base}.len())`)} }; ${this.assigns(e, `${base}[tsn_i]`, lt.list)} }`;
      }
      const idx = this.index(e.left.argumentExpression);
      if (e.operatorToken.kind === K.EqualsToken) return `{ ${pre.join(' ')} let tsn_i: usize = ${idx}; let tsn_v: ${rustTy(lt.list)} = ${this.value(e.right, lt.list)}; tsn_put(&mut ${base}, tsn_i, tsn_v); }`;
      if (!isScalar(lt.list)) fail(e.operatorToken, 'TSN013', `${e.operatorToken.getText()} needs a number or a boolean`);
      return `{ ${pre.join(' ')} let tsn_i: usize = ${idx}; ${this.assigns(e, `${base}[tsn_i]`, lt.list)} }`;
    }
    if (ts.isBinaryExpression(e) && e.operatorToken.kind === K.EqualsToken && ts.isPropertyAccessExpression(e.left) && e.left.name.text === 'length' && isList(this.recvType(e.left.expression))) {
      if (isObj((this.recvType(e.left.expression) as ListTy).list)) this.fixedObjects(e.left.expression, e.left, '`length = …` removes elements');
      this.mutates(e.left.expression, 'shrink', e.left);
      const pre: string[] = [];
      const base = this.place(e.left.expression, pre, true);
      return `{ ${pre.join(' ')} let tsn_v: i32 = ${this.want(e.right, 'i32')}; ${this.prop(`tsn_set_len(&mut ${base}, tsn_v)`)}; }`;
    }
    if (ts.isBinaryExpression(e) && ts.isElementAccessExpression(e.left) && isAssignment(e.operatorToken.kind) && isArr(this.recvType(e.left.expression)) && !this.inRange(e.left)) {
      // A typed array with an unproven index, as in Hermes: an element is written; an array index ≥ length
      // writes nothing; any other index is an error (JS would add a property). The new value is computed on a copy.
      const k = e.operatorToken.kind;
      const b = this.arrayBase(e.left.expression, true);
      const r = this.rawIndex(e.left.argumentExpression);
      const vt = ELEM_RUST[b.elem];
      const cell = 'tsn_t';
      const calc = b.elem === 'f64' || (b.elem === 'i32' && k in BIT_COMPOUND) ? this.assigns(e, cell, b.elem) : this.assignElem(e, cell, b.elem);
      // A non-negative integer literal (`a[0] = v`) or an integer in [0, 2^31 + c) (`out[i]` with `i < a.length`): an
      // array index, never an error (out of range, it writes nothing).
      const lit = nonNegIntegerLiteral(e.left.argumentExpression);
      const bound = lit === undefined ? INDICES?.bounded(e.left) : undefined;
      const safe = lit !== undefined ? `${lit}_usize` : bound ? '(tsn_r as usize)' : undefined;
      const chk = safe !== undefined ? `Ok::<Option<usize>, TsnErr>(if ${safe} < ${b.code}.len() { Some(${safe}) } else { None })` : `tsn_ta_ix${r.f ? '' : 'i'}(tsn_r, ${b.code}.len())`;
      const errArm = safe !== undefined ? 'Err(_) => {}' : `Err(tsn_e) => ${this.throws('tsn_e')}`;
      if (bound && k === K.EqualsToken) {
        // `out[i] = v` with `i ≤ a.length + B`: if `out` is longer than that (the usual case), all the writes land
        // inside; that condition does not change in the loop, and LLVM splits the loop in two (the fast one, vectorized, like a
        // proven write). Otherwise each one is checked (out of range, it writes nothing).
        const ly = this.want(bound.y, 'i32');
        return `{ let tsn_ly: i64 = (${ly}) as i64; ${b.pre} let tsn_r = ${r.code}; let tsn_v: ${vt} = ${this.savedValue(e.right, b.elem)}; let tsn_k: usize = tsn_r as usize; if (${b.code}.len() as i64) > tsn_ly + (${bound.b}_i64) { ${b.code}[tsn_k] = tsn_v; } else if tsn_k < ${b.code}.len() { ${b.code}[tsn_k] = tsn_v; } }`;
      }
      if (safe !== undefined && k === K.EqualsToken) return `{ ${b.pre} let tsn_r = ${lit !== undefined ? '0' : r.code}; let _ = tsn_r; let tsn_v: ${vt} = ${this.savedValue(e.right, b.elem)}; let tsn_k: usize = ${safe}; if tsn_k < ${b.code}.len() { ${b.code}[tsn_k] = tsn_v; } }`;
      // `=`: the value first (JS evaluates it before storing), and a single check.
      if (k === K.EqualsToken) return `{ ${b.pre} let tsn_r = ${r.code}; let tsn_v: ${vt} = ${this.savedValue(e.right, b.elem)}; match ${chk} { Ok(Some(tsn_k)) => { ${b.code}[tsn_k] = tsn_v; } Ok(None) => {} ${errArm} } }`;
      return `{ ${b.pre} let tsn_r = ${r.code}; let _ = tsn_r; let mut tsn_t: ${vt} = match ${chk} { Ok(Some(tsn_k)) => ${b.code}[tsn_k], _ => Default::default() }; ${calc} match ${chk} { Ok(Some(tsn_k)) => { ${b.code}[tsn_k] = tsn_t; } Ok(None) => {} ${errArm} } }`;
    }
    if (ts.isBinaryExpression(e) && ts.isElementAccessExpression(e.left)) {
      const k = e.operatorToken.kind;
      const b = this.arrayBase(e.left.expression, true);
      const idx = this.index(e.left.argumentExpression);
      if (isAssignment(k)) {
        const cell = `${b.code}[tsn_i]`;
        if (b.elem === 'f64' || (b.elem === 'i32' && k in BIT_COMPOUND)) return `{ ${b.pre} let tsn_i = ${idx}; ${this.assigns(e, cell, b.elem)} }`;
        return `{ ${b.pre} let tsn_i = ${idx}; ${this.assignElem(e, cell, b.elem)} }`;
      }
    }
    if (ts.isBinaryExpression(e)) {
      const k = e.operatorToken.kind;
      if (ts.isIdentifier(e.left)) {
        const ty = this.lookup(e.left.text);
        if (ty === undefined) fail(e.left, 'TSN099', `unknown identifier "${e.left.text}"`);
        const cell = this.info(e.left.text)?.cell;
        if (cell && isAssignment(k)) {
          // A variable in a shared cell (closures.ts): the value is computed on a copy and stored at the end.
          this.mutates(e.left, 'reassign');
          const v = ident(e.left.text);
          if (k === K.EqualsToken) return `{ let tsn_v: ${rustTy(ty)} = ${this.keep(e.right, ty)}; ${putCell(v, 'tsn_v', cell)}; }`;
          return `{ let mut tsn_w: ${rustTy(ty)} = ${readCell(v, cell)}; ${this.assigns(e, 'tsn_w', ty)} ${putCell(v, 'tsn_w', cell)}; }`;
        }
        const name = this.varRs(e.left.text, e.left);
        if (isAssignment(k)) this.mutates(e.left, 'reassign');
        if (isObj(ty) && !isRec(ty) && this.info(e.left.text)?.param) {
          fail(e.left, 'TSN015', `"${e.left.text}" is an array parameter: it cannot be reassigned (write its elements, or use a local array)`);
        }
        if (isOpt(ty) && isAssignment(k)) this.noNarrowOutside(e.left.text, e.left);
        if (byRef(ty) && this.info(e.left.text)?.param) {
          fail(e.left, 'TSN015', `"${e.left.text}" is a parameter that the function changes: it cannot be reassigned (in JavaScript later changes would go to the new object, natively to the caller's); use a local variable`);
        }
        const sat = this.info(e.left.text)?.integer;
        if (sat?.saturates && isAssignment(k)) {
          // A saturated counter (see `saturable`): `= <integer>`, `+= 1`, `-= 1`.
          if (k === K.PlusEqualsToken || k === K.MinusEqualsToken) return this.saturatedStep(name, k === K.PlusEqualsToken ? '+' : '-', sat.direction);
          const v = this.integer(e.right, true);
          if (k !== K.EqualsToken || !v || Math.max(-v.lo, v.hi) > TWO53) throw new Error('internal: a saturated counter written another way');
          return `${name} = ${v.code}`;
        }
        if (k === K.EqualsToken) {
          this.noAlias(e.right);
          const code = `${name} = ${this.keep(e.right, ty)}`;
          const inf = this.info(e.left.text);
          if (inf) inf.moved = undefined;
          return code;
        }
        if (isAssignment(k)) return this.assigns(e, name, ty);
      }
    }
    if ((ts.isPostfixUnaryExpression(e) || ts.isPrefixUnaryExpression(e)) && ts.isIdentifier(e.operand)) {
      this.writeAt(e.operand.text, e.operand);
      const ty = this.lookup(e.operand.text);
      const cell = this.info(e.operand.text)?.cell;
      if (cell && (ty === 'i32' || ty === 'f64') && (e.operator === K.PlusPlusToken || e.operator === K.MinusMinusToken)) return this.increment(e).code;
      const name = this.varRs(e.operand.text, e.operand);
      const op = e.operator === K.PlusPlusToken ? '+' : e.operator === K.MinusMinusToken ? '-' : undefined;
      if (op && this.info(e.operand.text)?.integer?.saturates) return this.saturatedStep(name, op, this.info(e.operand.text)!.integer!.direction);
      // ++/-- on i32 wrap in Rust; in JS they only diverge past 2^31 (documented exception).
      if (op && ty === 'i32') return `${name} = ${name}.${op === '+' ? 'wrapping_add' : 'wrapping_sub'}(1_i32)`;
      if (op && ty === 'f64') return `${name} = (${name} ${op} 1_f64)`;
    }
    if ((ts.isPostfixUnaryExpression(e) || ts.isPrefixUnaryExpression(e)) && ts.isElementAccessExpression(incrementOperand(e.operand)) && (e.operator === K.PlusPlusToken || e.operator === K.MinusMinusToken)) {
      return this.incrementElem(e, false).code;
    }
    if (ts.isCallExpression(e) && ts.isOptionalChain(e)) {
      const c = this.optionalChain(e, undefined, true);
      if (c) return c.code;
    }
    if (ts.isCallExpression(e)) return this.call(e, undefined, true).code;
    return fail(e, 'TSN099', 'expression not supported as a statement');
  }

  forStmt(n: ts.ForStatement) {
    const d = this.target('loop');
    const first = `tsn_first_${this.uid++}`;
    this.line('{');
    this.scoped(() => {
      let c = this.integerCounter(n);
      if (n.initializer) {
        if (ts.isVariableDeclarationList(n.initializer)) this.varList(n.initializer, c);
        else this.line(this.exprStmt(n.initializer) + ';');
      }
      // The integer counter: its range comes from the initial value and the bound (which does not read it). If the bound is not an integer, the
      // counter goes back to being an f64 (its declaration is rewritten).
      let ranges: { everything: IntRange; body: IntRange } | undefined;
      if (c?.ini && c.line !== undefined) {
        const E = this.integer(c.bound.E, false);
        if (E) {
          const { ini, step, bound } = c;
          const k = Math.abs(step);
          const r =
            bound.rel === '<' ? { everything: { lo: ini.lo, hi: Math.max(ini.hi, E.hi - 1 + k) }, body: { lo: ini.lo, hi: E.hi - 1 } }
            : bound.rel === '<=' ? { everything: { lo: ini.lo, hi: Math.max(ini.hi, E.hi + k) }, body: { lo: ini.lo, hi: E.hi } }
            : bound.rel === '>' ? { everything: { lo: Math.min(ini.lo, E.lo + 1 - k), hi: ini.hi }, body: { lo: E.lo + 1, hi: ini.hi } }
            : { everything: { lo: Math.min(ini.lo, E.lo - k), hi: ini.hi }, body: { lo: E.lo, hi: ini.hi } };
          if (Math.max(-r.everything.lo, r.everything.hi) <= 2 ** 53) ranges = r;
        }
        // Without an integer bound: a saturated counter if it only changes in steps of 1; otherwise, an f64.
        if (!ranges && c.saturates) this.info(c.name)!.integer = saturated(c.saturates);
        else if (!ranges) this.lines[c.line] = c.f64!;
      }
      if (!ranges) c = undefined;
      const fixed = (r: IntRange) => c && (this.info(c.name)!.integer = r);
      this.line(`let mut ${first} = true;`);
      this.line(`${d.rust}: loop {`);
      this.scoped(() => {
        if (c) {
          this.line(`if ${first} { ${first} = false; } else { ${ident(c.name)} ${c.step > 0 ? '+' : '-'}= ${Math.abs(c.step)}_i64; }`);
        } else if (n.incrementor) {
          this.line(`if ${first} { ${first} = false; } else { ${this.exprStmt(n.incrementor)}; }`);
        } else {
          this.line(`${first} = false;`);
        }
        fixed(ranges?.everything as IntRange);
        if (n.condition) this.line(`if !${this.want(n.condition, 'bool')} { break ${d.rust}; }`);
        fixed(ranges?.body as IntRange);
        this.withTarget(d, () => this.body(n.statement));
      });
      this.line('}');
    });
    this.line('}');
  }

  /** `do … while (c)`: the condition is checked at the start of each iteration except the first, so `continue` evaluates it. */
  doStmt(n: ts.DoStatement) {
    const d = this.target('loop');
    const first = `tsn_first_${this.uid++}`;
    this.line('{');
    this.depth++;
    this.line(`let mut ${first} = true;`);
    this.line(`${d.rust}: loop {`);
    this.scoped(() => {
      this.line(`if !${first} && !${this.want(n.expression, 'bool')} { break ${d.rust}; }`);
      this.line(`${first} = false;`);
      this.withTarget(d, () => this.body(n.statement));
    });
    this.line('}');
    this.depth--;
    this.line('}');
  }

  /**
   * `for (const v of a)` over a typed array: like the JS iterator, it reads the length and the element on each iteration
   * (writes to `a` in the body are visible). The iterator keeps the original array, so the body cannot
   * reassign the variable `a` (TSN032); an expression that is not a variable is evaluated once into a temporary.
   */
  forOf(n: ts.ForOfStatement) {
    const d = this.target('loop');
    if (n.awaitModifier) fail(n.awaitModifier, 'TSN010', '`for await` is not supported');
    const init = n.initializer;
    if (!ts.isVariableDeclarationList(init) || init.declarations.length !== 1) {
      return fail(init, 'TSN099', 'for … of declares its variable: write `for (const v of a)`');
    }
    const decl = init.declarations[0];
    const it = stripParens(n.expression);
    // `a.keys()` (indices), `a.entries()` ([i, v] pairs) and `a.values()` (the same as `a`).
    let mode = 'values';
    let source: ts.Expression = it;
    if (
      ts.isCallExpression(it) && ts.isPropertyAccessExpression(it.expression) && ['keys', 'entries', 'values'].includes(it.expression.name.text) &&
      it.arguments.length === 0 && [isArr, isList, isMap, isSet].some((f) => f(this.recvType((it.expression as ts.PropertyAccessExpression).expression)))
    ) {
      mode = it.expression.name.text;
      source = it.expression.expression;
    } else if (isMap(this.recvType(it))) mode = 'entries';
    let names: (string | undefined)[];
    if (mode === 'entries') {
      const p = decl.name;
      const ok = ts.isArrayBindingPattern(p) && p.elements.length === 2 &&
        p.elements.every((x) => ts.isOmittedExpression(x) || (ts.isIdentifier(x.name) && !x.initializer && !x.dotDotDotToken));
      if (!ok) return fail(decl.name, 'TSN099', 'iterate over entries with `for (const [i, v] of a.entries())`, `for (const [k, v] of m)`');
      names = (p as ts.ArrayBindingPattern).elements.map((x) => (ts.isOmittedExpression(x) ? undefined : ((x as ts.BindingElement).name as ts.Identifier).text));
    } else if (!ts.isIdentifier(decl.name)) {
      // `for (const { a, b } of ps)`, `for (const [x, y] of evens)`: one hidden name per element, destructured at the
      // start of each iteration (forOfList).
      const hidden = `tsn_o${this.uid++}`;
      this.forOfPatterns.set(n, { pat: decl.name, name: hidden });
      names = [hidden];
    } else names = [decl.name.text];
    const t = this.recvType(source);
    // `for (const r of this.#t.rows())`: a walk over the table, if the body cannot write it (table-emit.ts).
    if (mode === 'values' && isList(t) && isRow(t.list) && names[0] !== undefined) {
      if (forOfTable(this, n, d.rust, source, names[0], (init.flags & ts.NodeFlags.Const) !== 0, () => this.withTarget(d, () => this.body(n.statement)))) return;
    }
    if (this.forOfPatterns.has(n) && !(isList(t) && mode === 'values')) {
      return fail(decl.name, 'TSN099', 'destructuring in for … of works over an Array of records or of arrays (`for (const { a, b } of ps)`), or as `for (const [i, v] of a.entries())`');
    }
    if (t === 'str' && mode === 'values') return this.forOfString(n, d, source, names[0], init);
    if (isList(t)) return this.forOfList(n, d, source, mode, names, init);
    if (isMap(t) || isSet(t)) return this.forOfCollection(n, d, source, mode, names, init);
    if (!isArr(t)) return fail(n.expression, 'TSN013', `for … of iterates over a typed array, not ${t === undefined ? 'this expression' : tyName(t)}`);
    // The JS iterator keeps the original array: the body cannot reassign the variable it comes from (TSN032).
    const base = this.baseName(source);
    if (base !== undefined) {
      const reassigns = findReassignment(n.statement, base);
      if (reassigns) {
        fail(reassigns, 'TSN032', `"${base}" is reassigned inside the for … of that iterates over it (the JavaScript iterator would keep the old array): iterate by index, or use another variable`);
      }
    }
    const i = `tsn_i${this.uid++}`;
    this.line('{');
    this.depth++;
    const r = this.recv(source, false);
    r.pre.forEach((l) => this.line(l));
    this.line(`let mut ${i}: usize = 0;`);
    this.line(`${d.rust}: loop {`);
    this.scoped(() => {
      // Like the JS iterator: the length and the element are read on each iteration.
      this.line(`if ${i} >= ${lenOf(r)} { break ${d.rust}; }`);
      const mut = (init.flags & ts.NodeFlags.Const) !== 0 ? '' : 'mut ';
      const val = elemVal(r.elem);
      const declares = (name: string | undefined, ty: Ty, code: string) => {
        if (name === undefined) return;
        this.line(`let ${mut}${ident(name)}: ${rustTy(ty)} = ${code};`);
        this.declare(name, ty);
      };
      if (mode === 'keys') declares(names[0], 'i32', `${i} as i32`);
      else if (mode === 'entries') {
        declares(names[0], 'i32', `${i} as i32`);
        declares(names[1], val, readElem(r.elem, elemAt(r, i)));
      } else declares(names[0], val, readElem(r.elem, elemAt(r, i)));
      this.line(`${i} += 1;`);
      this.withTarget(d, () => this.body(n.statement));
    });
    this.line('}');
    this.depth--;
    this.line('}');
  }

  /**
   * `for (const c of s)` over a string: the String.prototype iterator yields code points, a surrogate pair
   * together and a lone surrogate alone. As in JS, it walks the string that was there at the start (reassigning the variable does not
   * change it: strings are immutable).
   */
  forOfString(n: ts.ForOfStatement, d: Target, source: ts.Expression, name: string | undefined, init: ts.VariableDeclarationList) {
    const id = this.uid++;
    const [sv, i, w] = [`tsn_s${id}`, `tsn_i${id}`, `tsn_w${id}`];
    this.line('{');
    this.depth++;
    this.line(`let ${sv}: TsnStr = ${this.want(source, 'str')};`);
    this.line(`let mut ${i}: usize = 0;`);
    this.line(`${d.rust}: loop {`);
    this.scoped(() => {
      this.line(`if ${i} >= ${sv}.len() { break ${d.rust}; }`);
      this.line(`let ${w}: usize = tsn_cp_len(&${sv}, ${i});`);
      if (name !== undefined) {
        const mut = (init.flags & ts.NodeFlags.Const) !== 0 ? '' : 'mut ';
        this.line(`let ${mut}${ident(name)}: TsnStr = TsnStr::from_slice(&${sv}[${i}..${i} + ${w}]);`);
        this.declare(name, 'str');
      }
      this.line(`${i} += ${w};`);
      this.withTarget(d, () => this.body(n.statement));
    });
    this.line('}');
    this.depth--;
    this.line('}');
  }

  /**
   * `for (const v of a)` over an Array: like the JS iterator, the length and the element are read on each iteration (the
   * body can add or remove elements). If the elements are objects, `v` is the same object in JS: here a
   * read-only borrow, and the body cannot change the array (TSN051).
   */
  forOfList(n: ts.ForOfStatement, d: Target, source: ts.Expression, mode: string, names: (string | undefined)[], init: ts.VariableDeclarationList) {
    const base0 = this.baseNameList(source);
    if (base0 !== undefined) {
      const reassigns = findReassignment(n.statement, base0);
      if (reassigns) fail(reassigns, 'TSN032', `"${base0}" is reassigned inside the for … of that iterates over it (the JavaScript iterator would keep the old array): iterate by index, or use another variable`);
    }
    const i = `tsn_i${this.uid++}`;
    // Over a collection field of values (numbers, strings, instances): a short borrow on each step, like the
    // JS iterator (which reads the length and the element on each step): the body can change the field (fields.ts).
    const step = this.fieldStep(n, source);
    if (step) {
      this.line('{');
      this.depth++;
      step.pre.forEach((l) => this.line(l));
      this.line(`let mut ${i}: usize = 0;`);
      this.line(`${d.rust}: loop {`);
      this.scoped(() => {
        const mut = (init.flags & ts.NodeFlags.Const) !== 0 ? '' : 'mut ';
        const e = `tsn_e${this.uid++}`;
        this.line(`let ${e}: ${rustTy(step.elem)} = { let tsn_g = ${step.keep}; if ${i} >= (*tsn_g).len() { break ${d.rust}; } (*tsn_g)[${i}]${isCopy(step.elem) ? '' : '.clone()'} };`);
        const declares = (name: string | undefined, ty: Ty, code: string) => {
          if (name === undefined) return;
          this.line(`let ${mut}${ident(name)}: ${rustTy(ty)} = ${code};`);
          this.declare(name, ty);
        };
        if (mode === 'keys') declares(names[0], 'i32', `${i} as i32`);
        else if (mode === 'entries') {
          declares(names[0], 'i32', `${i} as i32`);
          declares(names[1], step.elem, e);
        } else declares(names[0], step.elem, e);
        this.line(`${i} += 1;`);
        this.forOfPattern(n, init);
        this.withTarget(d, () => this.body(n.statement));
      });
      this.line('}');
      this.depth--;
      this.line('}');
      return;
    }
    this.line('{');
    this.depth++;
    const r = this.recvList(source);
    r.pre.forEach((l) => this.line(l));
    this.line(`let mut ${i}: usize = 0;`);
    this.line(`${d.rust}: loop {`);
    const objects = isObj(r.elem);
    this.withFrozen(objects ? r.root : undefined, 'all', `a for … of over ${source.getText()}`, () =>
      this.scoped(() => {
        this.line(`if ${i} >= ${r.base}.len() { break ${d.rust}; }`);
        const mut = (init.flags & ts.NodeFlags.Const) !== 0 ? '' : 'mut ';
        const declares = (name: string | undefined, ty: Ty, code: string, elem: boolean) => {
          if (name === undefined) return;
          if (elem && objects) {
            this.line(isCopy(ty) ? `let ${ident(name)}: ${rustTy(ty)} = ${code};` : `let ${ident(name)}: &${rustTy(ty)} = &${code};`);
            this.declare(name, ty, false, true);
          } else {
            this.line(`let ${mut}${ident(name)}: ${rustTy(ty)} = ${code};`);
            this.declare(name, ty);
          }
        };
        const el = `${r.base}[${i}]${shared(r.elem) ? '.clone()' : ''}`;
        if (mode === 'keys') declares(names[0], 'i32', `${i} as i32`, false);
        else if (mode === 'entries') {
          declares(names[0], 'i32', `${i} as i32`, false);
          declares(names[1], r.elem, el, true);
        } else declares(names[0], r.elem, el, true);
        this.line(`${i} += 1;`);
        this.forOfPattern(n, init);
        this.withTarget(d, () => this.body(n.statement));
      }),
    );
    this.line('}');
    this.depth--;
    this.line('}');
  }

  forOfPatterns = new Map<ts.ForOfStatement, { pat: ts.BindingPattern; name: string }>();

  /** The element of `for (const { a, b } of ps)`, already declared with its hidden name: its parts. */
  forOfPattern(n: ts.ForOfStatement, init: ts.VariableDeclarationList) {
    const p = this.forOfPatterns.get(n);
    if (!p) return;
    this.destructure(p.pat, ident(p.name), this.lookup(p.name)!, (init.flags & ts.NodeFlags.Const) === 0);
  }

  /** `for (… of this.items)` over an Array field of values: how to take the borrow on each step (fields.ts). */
  fieldStep(n: ts.ForOfStatement, source: ts.Expression): { pre: string[]; keep: string; elem: Ty } | undefined {
    const cc = collectionField(this, source);
    if (!cc || !isList(cc.field.ty)) return undefined;
    const elem = cc.field.ty.list;
    // Values: numbers, booleans, strings, instances (and their optionals); a record or an array would be a copy.
    if (isObj(elem) || (isOpt(elem) && isObj(elem.opt))) return undefined;
    const pre: string[] = [];
    const g = walkField(this, stripParens(source), pre, n);
    return { pre, keep: g, elem };
  }

  /** The variable an iterated Array comes from (for TSN032). */
  baseNameList(e: ts.Expression): string | undefined {
    const x = stripParens(e);
    return ts.isIdentifier(x) ? x.text : undefined;
  }

  /**
   * `switch` on i32, f64 or boolean: the discriminant is evaluated once; the `case`s are compared with `===` in order,
   * up to the first that matches (if none, `default` wherever it is); from that clause on, the following ones
   * run in order (*fall-through*) until a `break`. In Rust: the index of the entry clause and
   * `if k <= i { … }` per clause inside a labeled block.
   */
  switchStmt(n: ts.SwitchStatement) {
    const d = this.target('switch');
    const clauses = n.caseBlock.clauses;
    for (const c of clauses) {
      for (const s of c.statements) {
        if (ts.isVariableStatement(s)) {
          fail(s, 'TSN031', 'a `case` clause cannot declare a variable directly (in JavaScript it would be visible in the other clauses): wrap the clause in braces, `case 1: { const x = …; break; }`');
        }
      }
    }
    const noLit = [n.expression, ...clauses.flatMap((c) => (ts.isCaseClause(c) ? [c.expression] : []))].find((x) => !isLit(x));
    const t0: Ty = noLit ? this.ex(noLit).ty : 'f64';
    if (!isNumeric(t0) && t0 !== 'bool' && t0 !== 'str') fail(n.expression, 'TSN013', `switch works on numbers, booleans or strings, not ${tyName(t0)}`);
    // `===` between numbers: an i32 and an f64 are compared as numbers (f64).
    const t = this.commonNum([n.expression, ...clauses.flatMap((c) => (ts.isCaseClause(c) ? [c.expression] : []))], t0);
    const id = this.uid++;
    const [dv, k] = [`tsn_d${id}`, `tsn_k${id}`];
    this.line('{');
    this.depth++;
    this.line(`let ${dv}: ${rustTy(t)} = ${this.want(n.expression, t)};`);
    const def = clauses.findIndex((c) => ts.isDefaultClause(c));
    const testCase = (c: ts.CaseClause) => {
      if (t !== 'str') return `${dv} == ${this.want(c.expression, t)}`;
      if (this.sumType(c.expression) !== 'str') fail(c.expression, 'TSN013', `expected string but got ${tyName(this.sumType(c.expression))}`);
      return `&${dv}[..] == ${this.strSlice(c.expression)}`;
    };
    const tests = clauses.flatMap((c, i) => (ts.isCaseClause(c) ? [`if ${testCase(c)} { ${i}_u32 }`] : []));
    const noMatch = `${def < 0 ? clauses.length : def}_u32`;
    this.line(`let ${k}: u32 = ${tests.length ? `${tests.join(' else ')} else { ${noMatch} }` : noMatch};`);
    this.line(`${d.rust}: {`);
    this.withTarget(d, () =>
      this.scoped(() =>
        clauses.forEach((c, i) => {
          if (c.statements.length === 0) return;
          this.line(`if ${k} <= ${i} {`);
          this.scoped(() => c.statements.forEach((s) => this.stmt(s)));
          this.line('}');
        }),
      ),
    );
    this.line('}');
    this.depth--;
    this.line('}');
  }

  /** `label: statement`. A loop or a `switch` takes the label as its own; any other statement becomes a labeled block. */
  labeled(n: ts.LabeledStatement) {
    this.labels.push(n.label.text);
    const s = n.statement;
    if (ts.isLabeledStatement(s) || ts.isIterationStatement(s, false) || ts.isSwitchStatement(s)) {
      this.stmt(s);
      return;
    }
    const d = this.target('block');
    this.line(`${d.rust}: {`);
    this.withTarget(d, () => this.body(s));
    this.line('}');
  }

  /** `break`/`continue` (with or without a label): always with the Rust label of its target. */
  jump(n: ts.BreakStatement | ts.ContinueStatement) {
    const brk = ts.isBreakStatement(n);
    const label = n.label?.text;
    const d = [...this.targets].reverse().find((x) => (label !== undefined ? x.labels.includes(label) : brk ? x.kind !== 'block' : x.kind === 'loop'));
    if (!d || (!brk && d.kind !== 'loop')) return fail(n, 'TSN099', `${brk ? 'break' : 'continue'} without a matching ${brk ? 'loop, switch or label' : 'loop'}`);
    this.line(`${this.jumpTo(brk ? 'break' : 'continue', d)};`);
  }
}

/**
 * Rust string literal with the text of an error message. Rust does not admit lone UTF-16 surrogates, and the
 * message crosses the C boundary NUL-terminated: both cases are rejected.
 */
/**
 * The console argument of a flat record (numbers, booleans, strings) held in `v` (a reference or a place):
 * its (static) shape and its values, in declaration order; a constant field (`kind: 'stop'`), its literal.
 */
function recConsole(fe: FnEmitter, t: RecTy, v: string, pre: string[]): string {
  const k = fe.uid++;
  const cc = '::std::ffi::c_char';
  // UTF-8 bytes of the name (a TS identifier may not be ASCII), NUL-terminated.
  const lit = (s: string) => `b"${[...new TextEncoder().encode(s)].map((c) => `\\x${c.toString(16).padStart(2, '0')}`).join('')}\\0".as_ptr() as *const ${cc}`;
  const fields = { i32: 1, f64: 2, bool: 3, str: 36 } as const;
  pre.push(
    `static TSN_CRN${k}: [tsn_console::S<*const ${cc}>; ${t.fields.length}] = [${t.fields.map((f) => `tsn_console::S(${lit(f.name)})`).join(', ')}];`,
    `static TSN_CRT${k}: [u8; ${t.fields.length}] = [${t.fields.map((f) => fields[f.ty as keyof typeof fields]).join(', ')}];`,
    `static TSN_CR${k}: tsn_console::S<tsn_console::RecordType> = tsn_console::S(tsn_console::RecordType { name: ${lit(t.rec)}, count: ${t.fields.length}, field_names: TSN_CRN${k}.as_ptr() as *const *const ${cc}, field_types: TSN_CRT${k}.as_ptr(), fields: ::std::ptr::null() });`,
  );
  // A text field (XTR_STRING16): its units, which live for the duration of the console call.
  const values = t.fields.map((f, j) => {
    if (f.constVal !== undefined && typeof f.constVal === 'string') {
      pre.push(`static TSN_CRS${k}_${j}: [u16; ${f.constVal.length}] = [${Array.from({ length: f.constVal.length }, (_, i) => `${(f.constVal as string).charCodeAt(i)}_u16`).join(', ')}];`);
      return `tsn_console::Value { array: tsn_console::Arr { ptr: TSN_CRS${k}_${j}.as_ptr() as *const ::std::ffi::c_void, len: ${f.constVal.length} } }`;
    }
    if (f.constVal !== undefined) return `tsn_console::Value { ${f.ty === 'bool' ? 'b' : f.ty}: ${rsLit(f.constVal)} }`;
    return f.ty === 'str'
      ? `tsn_console::Value { array: tsn_console::Arr { ptr: ${v}.${ident(f.name)}.as_ptr() as *const ::std::ffi::c_void, len: ${v}.${ident(f.name)}.len() } }`
      : `tsn_console::Value { ${f.ty === 'bool' ? 'b' : f.ty}: ${v}.${ident(f.name)} }`;
  });
  return `tsn_console::rec(&TSN_CR${k}, &[${values.join(', ')}])`;
}

function rsStr(text: string, at: ts.Node): string {
  let out = '"';
  for (const ch of text) {
    const cp = ch.codePointAt(0)!;
    if (cp >= 0xd800 && cp <= 0xdfff) fail(at, 'TSN049', 'an error message cannot contain a lone UTF-16 surrogate (it has no UTF-8 form)');
    if (cp === 0) fail(at, 'TSN049', 'an error message cannot contain a NUL character (\\0): the message crosses the native boundary as a C string');
    if (ch === '"') out += '\\"';
    else if (ch === '\\') out += '\\\\';
    else if (cp < 0x20 || cp === 0x7f) out += `\\u{${cp.toString(16)}}`;
    else out += ch;
  }
  return out + '"';
}

/** `Option<usize>.filter(…)`: kept if below `list.len()`. A `list` that can leave (`m.get(k)!`: `return`, or `break` out
 * of a try) cannot go inside the closure: its length is taken first. */
function within(list: string): string {
  return /\b(return|break) /.test(list) ? `.filter({ let tsn_len = ${list}.len(); move |&tsn_k| tsn_k < tsn_len })` : `.filter(|&tsn_k| tsn_k < ${list}.len())`;
}

/** `x` is on the way to the target of a plain `=` (`this.#grid[i][j].b = v`): JS reads through it before the value. */
function plainTarget(x: ts.Expression): boolean {
  let t: ts.Node = x;
  for (let p = t.parent; p && (ts.isPropertyAccessExpression(p) || ts.isElementAccessExpression(p) || ts.isNonNullExpression(p) || ts.isParenthesizedExpression(p)) && p.expression === t; p = t.parent) t = p;
  const a = t.parent;
  return a !== undefined && ts.isBinaryExpression(a) && a.left === t && a.operatorToken.kind === K.EqualsToken;
}

/** The lines of deferred (write) borrows as read borrows (to read the previous value). */
function read(lines: string[]): string {
  return lines.map((l) => l.replace(/^let mut /, 'let ').replace(/\.tsn_mut_/, '.tsn_ref_')).join(' ');
}

/** `new Array<T>(n)` / `Array<T>(n)` with one argument (the receiver of `.fill(v)`). */
function isNewArray(x: ts.Expression, fe: FnEmitter): boolean {
  x = stripParens(x);
  return (ts.isNewExpression(x) || ts.isCallExpression(x)) && fe.global(x.expression, 'Array') && (x.arguments?.length ?? 0) === 1;
}

/** Methods that return an element that stays inside its object (in JS, the same object). */
const RETURNS_PART = new Set(['find', 'findLast', 'at', 'get']);
/** Methods that change their receiver: of Array and of Map/Set. */
const MUTATES_LIST = new Set(['push', 'pop', 'shift', 'unshift', 'splice', 'reverse', 'fill', 'sort', 'copyWithin']);
const MUTATES_COLLECTION = new Set(['set', 'add', 'delete', 'clear']);

function partCall(x: ts.Expression): x is ts.CallExpression {
  return ts.isCallExpression(x) && ts.isPropertyAccessExpression(x.expression) && RETURNS_PART.has(x.expression.name.text);
}

/** `p.items`, `a[i]`, `a.find(cb)!`, `m.get(k)!`: a part of another object (not a new value). */
function isPart(x: ts.Expression): boolean {
  x = stripParens(x);
  if (ts.isNonNullExpression(x)) return isPart(x.expression) || partCall(stripParens(x.expression));
  return ts.isPropertyAccessExpression(x) || ts.isElementAccessExpression(x) || partCall(x);
}

/** Two places with the same root (see `path`) overlap: one contains the other. */
function overlaps(a: (string | null)[], b: (string | null)[]): boolean {
  for (let k = 0; k < Math.min(a.length, b.length); k++) {
    if (a[k] === null || b[k] === null) return true;
    if (a[k] !== b[k]) return false;
  }
  return true;
}

/** `x` goes through `get`/`find`/`at` (`m.get(k)!.pts`). */
function containsPartCall(x: ts.Expression): boolean {
  x = stripParens(x);
  if (partCall(x)) return true;
  if (ts.isPropertyAccessExpression(x) || ts.isElementAccessExpression(x) || ts.isNonNullExpression(x)) return containsPartCall(x.expression);
  return false;
}

/** `x` is a borrow (`const r = rows[i]`) or a part of one. */
function borrowedRoot(fe: FnEmitter, x: ts.Expression): boolean {
  const r = root(x);
  return r !== undefined && fe.info(r)?.alias !== undefined;
}

/** A Rust place: a variable, or fields and indices on one (`a`, `p.items`, `ps[i].q`); no `get`/`find`/`at`. */
export function isPlace(x: ts.Expression): boolean {
  x = stripParens(x);
  if (ts.isIdentifier(x)) return true;
  if (ts.isNonNullExpression(x)) return isPlace(x.expression);
  if (ts.isPropertyAccessExpression(x) || ts.isElementAccessExpression(x)) return isPlace(x.expression);
  return false;
}

/** The variable a place comes from (`a` in `a[i].pts[j]`, `p` in `p.q.x`), if it comes from one. */
function root(x: ts.Expression): string | undefined {
  x = stripParens(x);
  if (ts.isIdentifier(x)) return x.text;
  if (ts.isPropertyAccessExpression(x) || ts.isElementAccessExpression(x) || ts.isNonNullExpression(x)) return root(x.expression);
  if (partCall(x)) return root((x.expression as ts.PropertyAccessExpression).expression);
  return undefined;
}

/** The first `return x` of a body (without entering nested functions), to know which type a callback returns. */
function firstReturn(n: ts.Node): ts.Expression | undefined {
  return ts.forEachChild(n, (c) => (ts.isReturnStatement(c) ? c.expression : ts.isFunctionLike(c) ? undefined : firstReturn(c)));
}

/** The first assignment to the variable `name` inside `n` (`name = …` or a swap that names it), if there is one. */
function findReassignment(n: ts.Node, name: string): ts.Node | undefined {
  if (ts.isBinaryExpression(n) && n.operatorToken.kind === K.EqualsToken) {
    const l = stripParens(n.left);
    if (ts.isIdentifier(l) && l.text === name) return l;
    if (ts.isArrayLiteralExpression(l)) {
      const x = l.elements.find((e) => ts.isIdentifier(e) && e.text === name);
      if (x) return x;
    }
  }
  return ts.forEachChild(n, (c) => findReassignment(c, name));
}

const PRELUDE_RUST = new Set(['TsnErr', 'TsnErrKind', 'Vec', 'Box', 'String', 'Option', 'Result', 'Some', 'None', 'Ok', 'Err', 'Copy', 'Clone', 'Debug', 'PartialEq', 'Default', 'Send', 'Sync', 'Sized', 'Drop', 'Fn', 'FnMut', 'FnOnce', 'Iterator', 'IntoIterator', 'ToString', 'Into', 'From']);

/** The field `name` of a record (TS already checks that it exists; this is a safety net). */
function field(r: RecTy, name: ts.MemberName): Field {
  const f = r.fields.find((x) => x.name === name.text);
  return f ?? fail(name, 'TSN013', `${r.rec} has no field "${name.text}"`);
}

type RecDecl = ts.TypeAliasDeclaration | ts.InterfaceDeclaration;

/** The keys of Pick/Omit: a string literal or a union of them. */
function keysOf(t: ts.TypeNode): { text: string; node: ts.Node }[] {
  const parts = ts.isUnionTypeNode(t) ? t.types : [t];
  return parts.map((p) => {
    if (ts.isLiteralTypeNode(p) && ts.isStringLiteral(p.literal)) return { text: p.literal.text, node: p };
    return fail(p, 'TSN045', `the keys of Pick and Omit are field names written as strings ('a' | 'b'), not "${p.getText()}"`);
  });
}

/**
 * The records of the file: top-level aliases `type Name = { field: f64 | i32 | boolean; … }`. Each one
 * is a Rust struct, `#[repr(C)]` and `Copy`. The names are shared by all the files (a single lib.rs).
 */
function collectRecords(sf: ts.SourceFile, diags: Diagnostic[], out: string[], importedNames: Map<string, RecTy>, rsOf: (name: string) => string | undefined, importedAliases: Map<string, Ty> = new Map()): Map<string, RecTy> {
  const records = new Map<string, RecTy>(importedNames);
  // 1: the names (a record can use another one declared further down); 2: the fields; 3: no cycles; 4: the structs.
  const decls: [RecDecl, RecTy][] = [];
  // Aliases of unions and literals (`type Mode = 'a' | 'b'`, `type Leg = { kind: 'a'; … } | …`): unions.ts. The
  // imported ones are the same types (the same Rust enum).
  const alias = new AliasUnion(records, rsOf);
  for (const [n, t] of importedAliases) ALIAS.types.set(n, t);
  alias.learn(sf, new Set([...importedAliases].filter(([, t]) => !isUni(t) && !(isOpt(t) && isUni(t.opt))).map(([n]) => n)));
  for (const s of sf.statements) {
    if (!ts.isTypeAliasDeclaration(s) && !ts.isInterfaceDeclaration(s)) continue;
    if (ts.isTypeAliasDeclaration(s) && isAliasUnion(s)) {
      alias.declare(s, diags);
      continue;
    }
    try {
      const name = s.name.text;
      if (s.typeParameters) fail(s, 'TSN045', `generic ${ts.isInterfaceDeclaration(s) ? 'interfaces' : 'type aliases'} are not supported`);
      // An interface that is a list of fields is the same JS object as the alias: a record. Declaring it twice
      // (TypeScript merges them) is not allowed.
      if (records.has(name) && !importedNames.has(name)) fail(s.name, 'TSN045', `"${name}" is declared twice: declare each record once`);
      if (ts.isTypeAliasDeclaration(s) && !ts.isTypeLiteralNode(s.type) && !derived(s.type)) {
        fail(s.type, 'TSN045', `only records can be declared: \`type ${name} = { field: f64; … }\` (fields of type f64, i32, boolean, a record, Array<T>, Map or Set), or \`Pick<R, 'a' | 'b'>\`, \`Omit<R, 'c'>\`, \`Partial<R>\`, \`Readonly<R>\` of a record R`);
      }
      if (PRELUDE_RUST.has(name)) fail(s.name, 'TSN045', `"${name}" cannot be a record name: it is a Rust type that the generated code uses`);
      const r: RecTy = { rec: name, fields: [], rs: rsOf(name) ?? ident(name) };
      records.set(name, r);
      // With `extends`, the name is declared (no cascading errors where it is used) but it is not a record.
      if (ts.isInterfaceDeclaration(s) && s.heritageClauses?.length) {
        fail(s.heritageClauses[0], 'TSN045', 'an interface that extends another is not supported: list all the fields (`interface Name { x: f64; … }` or `type Name = { x: f64; … }`)');
      }
      decls.push([s, r]);
    } catch (e) {
      if (e instanceof CompileError) diags.push(e.diag);
      else throw e;
    }
  }
  alias.resolver(diags);
  const valid: [RecDecl, RecTy][] = [];
  // Derived ones (`type B = Pick<A, 'x'>`): their fields come from those of the base record, which may be further down.
  const byName = new Map(decls.map(([s, r]) => [r.rec, s]));
  const facts = new Set<RecTy>();
  const inProgress = new Set<RecTy>();
  const derivedFields = (t: ts.TypeNode): Field[] => {
    const d = derived(t);
    if (!d) {
      // The base record: one from this file (with its fields already computed) or an imported one.
      const n = ts.isTypeReferenceNode(t) && ts.isIdentifier(t.typeName) && !t.typeArguments ? t.typeName.text : undefined;
      const r = n ? records.get(n) : undefined;
      if (!r) return fail(t, 'TSN045', `${t.getText()} is not a record: Pick, Omit, Partial and Readonly take a record of the file (or an imported one)`);
      const s = byName.get(r.rec);
      if (s && !facts.has(r) && records.get(r.rec) === r) calculate(s, r);
      return r.fields;
    }
    const base = derivedFields(d.base);
    if (d.op === 'Partial') return base.map((f) => ({ name: f.name, ty: isOpt(f.ty) && f.ty.u ? f.ty : tyOptional(f.ty, true, false, t) }));
    if (d.op === 'Readonly') return base.map((f) => ({ ...f }));
    const keys = keysOf(d.keys!);
    for (const c of keys) if (!base.some((f) => f.name === c.text)) fail(c.node, 'TSN045', `"${c.text}" is not a field of ${d.base.getText()}`);
    const inside = (f: Field) => keys.some((c) => c.text === f.name);
    return base.filter((f) => (d.op === 'Pick' ? inside(f) : !inside(f))).map((f) => ({ ...f }));
  };
  const calculate = (s: RecDecl, r: RecTy) => {
    if (facts.has(r)) return;
    if (inProgress.has(r)) fail(s.name, 'TSN045', `the record "${r.rec}" is derived from itself`);
    inProgress.add(r);
    try {
      if (ts.isTypeAliasDeclaration(s) && derived(s.type)) {
        r.fields.push(...derivedFields(s.type));
        if (r.fields.length === 0) fail(s, 'TSN045', 'a record needs at least one field');
      } else ownFields(s, r);
    } finally {
      inProgress.delete(r);
      facts.add(r);
    }
  };
  const ownFields = (s: RecDecl | ts.TypeLiteralNode, r: RecTy) => {
      for (const m of ts.isInterfaceDeclaration(s) ? s.members : ts.isTypeLiteralNode(s) ? s.members : (s.type as ts.TypeLiteralNode).members) {
        if (!ts.isPropertySignature(m) || !ts.isIdentifier(m.name) || !m.type) {
          fail(m, 'TSN045', 'a record field is written `name: type` or `name?: type` (no methods, index signatures or quoted names)');
        }
        const t = m.type;
        let ty: Ty;
        try {
          ty = tyOfAnnotation(t, records);
        } catch (e) {
          if (e instanceof CompileError && e.diag.code === 'TSN011') fail(t, 'TSN045', `record fields are f64, i32, boolean, string, a record, Array<T>, Map or Set (not "${t.getText()}")`);
          throw e;
        }
        if (ty === 'void' || ty === 'err') fail(t, 'TSN045', `a record field cannot be ${t.getText()}`);
        if (isIntl(ty)) fail(t, 'TSN081', `a record field cannot be ${t.getText()} yet: keep the Intl object in a local, a parameter or a class field`);
        // `kind: 'stop'`: a single-valued field, which is not stored (unions.ts).
        const constVal = m.questionToken ? undefined : literalOf(t);
        // `a?: T` is `T | undefined` (without exactOptionalPropertyTypes): a literal always writes it (TSN047).
        if (m.questionToken) ty = tyOptional(ty, true, false, m);
        // A typed array is a field with a single owner, like an Array (see language.md, Typed arrays inside other objects).
        if (withClass(ty)) fail(t, 'TSN045', `an instance of a class inside a record is not supported yet (not "${t.getText()}"): use a field of a class instead`);
        const nm = (m.name as ts.Identifier).text;
        if (r.fields.some((f) => f.name === nm)) fail(m.name, 'TSN045', `duplicate field "${nm}"`);
        const field: Field = { name: nm, ty };
        if (constVal !== undefined) field.constVal = constVal;
        const fr = annotationBoundary(ty, t);
        if (fr) field.boundary = fr;
        // JSON.parse also checks the members of a numeric enum (the boundary does not: json.ts).
        const fj = constVal === undefined ? annotationBoundary(ty, t, true) : undefined;
        if (fj && withEnum(fj)) field.json = fj;
        r.fields.push(field);
      }
      if (r.fields.length === 0) fail(s, 'TSN045', 'a record needs at least one field');
  };
  for (const [s, r] of decls) {
    try {
      calculate(s, r);
      valid.push([s, r]);
    } catch (e) {
      if (e instanceof CompileError) diags.push(e.diag);
      else throw e;
    }
  }
  // The variants written inside a union alias (`{ kind: 'a'; … } | …`): records without a name of their own.
  for (const [s, r] of alias.variants) {
    try {
      ownFields(s, r);
      valid.push([s as unknown as RecDecl, r]);
    } catch (e) {
      if (e instanceof CompileError) diags.push(e.diag);
      else throw e;
    }
  }
  alias.complete(diags);
  // A record that contains itself (directly, or inside an Array, Map or Set among its fields): in JS it would be an
  // object graph; not yet.
  const cycle = (r: RecTy, path: string[]): string[] | undefined => {
    if (path.includes(r.rec)) return [...path, r.rec];
    const inside = (t: Ty): RecTy[] => (isRec(t) ? [t] : isList(t) ? inside(t.list) : isMap(t) ? inside(t.val) : isOpt(t) ? inside(t.opt) : isTup(t) ? t.tup.flatMap(inside) : isUni(t) ? t.vars : []);
    for (const f of r.fields) for (const x of inside(f.ty)) {
      const c = cycle(x, [...path, r.rec]);
      if (c) return c;
    }
    return undefined;
  };
  for (const [s, r] of valid) {
    try {
      const c = cycle(r, []);
      if (c) fail(ts.isTypeLiteralNode(s as ts.Node) ? (s as ts.Node) : s.name, 'TSN045', `the record "${r.rec}" contains itself (${c.join(' → ')}): recursive records are not supported yet`);
      // A record of scalars (or of Copy records) is Copy, by value; with an Array, Map or Set inside, it owns
      // them (Clone), and the single-owner rules (TSN017) prevent a copy from standing in for a JS reference.
      const copy = isCopy(r);
      out.push(
        ...(isFlatRec(r) ? ['#[repr(C)]'] : []),
        copy ? '#[derive(Clone, Copy, Debug, PartialEq)]' : '#[derive(Clone, Debug)]',
        `pub struct ${recRs(r)} { ${r.fields.filter((f) => f.constVal === undefined).map((f) => `pub ${ident(f.name)}: ${rustTy(f.ty)}`).join(', ')} }`,
        ...implsRecord(recRs(r), r),
        '',
      );
    } catch (e) {
      if (e instanceof CompileError) diags.push(e.diag);
      else throw e;
    }
  }
  return records;
}

function collectSigs(sf: ts.SourceFile, diags: Diagnostic[], records: Map<string, RecTy>, importedNames: Map<string, Sig>, rsOf: (name: string, exported: boolean) => string | undefined): Map<string, Sig> {
  const sigs = new Map<string, Sig>(importedNames);
  for (const s of sf.statements) {
    if (!ts.isFunctionDeclaration(s) || !s.name) continue;
    try {
      if (!s.type) fail(s.name, 'TSN012', `"${s.name.text}" needs a return type annotation`);
      const async = s.modifiers?.some((m) => m.kind === K.AsyncKeyword) ?? false;
      if (s.asteriskToken) fail(s.name, 'TSN099', 'generator functions are not supported');
      if (s.typeParameters) {
        fail(s.typeParameters[0], 'TSN011', `generic functions are not supported yet (natively each type argument would need its own copy of "${s.name.text}"): write one function per type you use, or take an Array/Map/record whose element type is fixed`);
      }
      let retNode: ts.TypeNode = s.type;
      const promise = ts.isTypeReferenceNode(s.type) && ts.isIdentifier(s.type.typeName) && s.type.typeName.text === 'Promise' && s.type.typeArguments?.length === 1;
      if (async) {
        if (!promise) fail(s.type, 'TSN010', 'an async function returns `Promise<T>`');
        retNode = (s.type as ts.TypeReferenceNode).typeArguments![0];
      } else if (promise) {
        fail(s.type, 'TSN010', `"${s.name.text}" returns a Promise: declare it \`async function\` (natively only XTR async functions make promises)`);
      }
      const params = paramsOf(s, records, async);
      const exported = s.modifiers?.some((m) => m.kind === K.ExportKeyword) ?? false;
      sigs.set(s.name.text, { params, ret: tyOfAnnotation(retNode, records), async, rs: rsOf(s.name.text, exported) ?? ident(s.name.text) });
    } catch (e) {
      if (e instanceof CompileError) diags.push(e.diag);
      else throw e;
    }
  }
  return sigs;
}

/** The parameters of a function (top-level or local, closures.ts), with their types. */
export function paramsOf(s: ts.SignatureDeclarationBase, records: Map<string, RecTy>, async: boolean): Param[] {
  return s.parameters.map((p, k): Param => {
    if (p.dotDotDotToken) {
      if (!ts.isIdentifier(p.name)) fail(p, 'TSN099', 'a rest parameter is a name (`...xs: T[]`), not a destructuring pattern');
      if (!p.type) fail(p, 'TSN012', `the rest parameter "${p.name.text}" needs a type annotation (\`...${p.name.text}: f64[]\`)`);
      const ty = tyOfAnnotation(p.type!, records);
      if (!isList(ty)) fail(p.type!, 'TSN011', `a rest parameter is an Array (\`...${p.name.text}: T[]\`), not ${tyName(ty)}`);
      return { name: p.name.text, ty, decl: p, rest: true };
    }
    if (!ts.isIdentifier(p.name)) {
      // `{ a, b }: P`: a parameter with a hidden name that is destructured at entry.
      if (!p.type) fail(p, 'TSN012', 'a destructured parameter needs a type annotation (`{ a, b }: P`)');
      if (p.initializer || p.questionToken) fail(p, 'TSN099', 'a destructured parameter cannot be optional or have a default value yet');
      return { name: `tsn_p${k}`, ty: tyOfAnnotation(p.type!, records), pattern: p.name };
    }
    // `x = 1` without annotation: the type of the literal (like that of `const x = 1`).
    const lit = p.initializer && stripParens(p.initializer);
    const fromLiteral: Ty | undefined = !lit ? undefined : isLit(lit) ? 'f64' : lit.kind === K.TrueKeyword || lit.kind === K.FalseKeyword ? 'bool' : ts.isStringLiteral(lit) || ts.isNoSubstitutionTemplateLiteral(lit) ? 'str' : undefined;
    if (!p.type && !fromLiteral) fail(p, 'TSN012', `the parameter "${p.name.text}" needs a type annotation`);
    let ty = p.type ? tyOfAnnotation(p.type, records) : fromLiteral!;
    if (p.questionToken) ty = tyOptional(ty, true, false, p);
    if (!p.initializer) return { name: p.name.text, ty, decl: p };
    if (async && !isCopy(ty) && ty !== 'str') fail(p, 'TSN010', 'an async function cannot have a default value for an object parameter');
    return { name: p.name.text, ty: tyOptional(ty, true, false, p), def: p.initializer, inside: ty };
  });
}

/**
 * The end of a function: TypeScript already requires every exit path to return a value (TS2366), but rustc does not see that a
 * `switch` with `default` or a `while (true)` never finish (the end is unreachable); a function that returns
 * T | undefined can finish without a return (undefined).
 */
export function queue(fe: FnEmitter, sig: Sig, latest: ts.Statement | undefined) {
  if (isOpt(sig.ret) && sig.ret.u && !(latest && ts.isReturnStatement(latest))) fe.line(sig.throws ? `Ok(${optNone(sig.ret, 'u')})` : optNone(sig.ret, 'u'));
  else if (sig.ret !== 'void' && !(latest && ts.isReturnStatement(latest))) fe.line((endWithoutDefault(latest), 'unreachable!()'));
  else if (sig.ret === 'void' && sig.throws) fe.line('Ok(())');
}

/**
 * Marks the writable array parameters (see `Marker`) and the throwing functions (see `Thrower`) of each signature.
 * The errors are reported in the final emission.
 */
function inferWritables(sf: ts.SourceFile, sigs: Map<string, Sig>, records: Map<string, RecTy>, classes: Classes, cs: Body[]) {
  let change = true;
  const markFn: Marker = (fn, param) => {
    // An overridden method: all its implementations change the same parameter (by position; the dispatcher
    // has a single signature).
    const i = fn.params.findIndex((x) => x.name === param);
    for (const f of fn.family ?? [fn]) {
      const p = f.params[i];
      if ((isArr(p.ty) || isList(p.ty) || isMap(p.ty) || isSet(p.ty) || isRec(p.ty) || isUni(p.ty)) && !p.ty.mut) p.ty = { ...p.ty, mut: true };
    }
    change = true;
  };
  // `real`: an error that is not the stack one (recursion.ts). A function that only throws the stack one can be a function
  // value (closures.ts) and not carry Result internally (`panic`); if it later turns out to throw another one, it no longer can.
  const thrower: Thrower = (fn, real = true) => {
    if (real && !fn.real) {
      fn.real = true;
      if (fn.panic) fn.panic = false;
      change = true;
    }
    if (fn.throws) return;
    fn.throws = true;
    change = true;
  };
  // First the usual fixed point; then the functions that may recurse are marked (recursion.ts), which throw the
  // stack RangeError, and it is repeated so that their callers see it. That error is not `real`: a function that only
  // throws the stack one can still be a function value (closures.ts).
  let stack = false;
  FILE_SIGS.clear();
  while (change || !stack) {
    if (!change) {
      stack = true;
      const cycle = new Set(recursive());
      for (const f of cycle) {
        if (f.stack || !FILE_SIGS.has(f)) continue;
        f.stack = true;
        thrower(f, false);
      }
      // Without Result internally (recursion.ts, «two modes»): a top-level function that throws nothing else, without `try` and
      // not async. The others (methods, local functions, those that throw or catch) carry the error as a value.
      for (const st of sf.statements) {
        const f = ts.isFunctionDeclaration(st) && st.name && st.body ? sigs.get(st.name.text) : undefined;
        if (f && f.stack && cycle.has(f) && f.panic === undefined) f.panic = !f.real && !f.async && !withTry(st);
      }
      // The same for methods and accessors (not the constructors of error classes, which return the error).
      for (const c of cs) {
        const f = c.sig;
        if (f.stack && cycle.has(f) && f.panic === undefined) f.panic = !f.real && !f.async && !c.error && !withTry(c.at.parent ?? c.at);
      }
      if (!change) break;
    }
    change = false;
    aliasChanged = false;
    CHANGE_LIMIT = false;
    startPass(markFn, thrower);
    for (const s of sf.statements) {
      const sig = ts.isFunctionDeclaration(s) && s.name && s.body ? sigs.get(s.name.text) : undefined;
      if (!sig) continue;
      const fe = new FnEmitter(sigs, records, sig, markFn, thrower);
      fe.classes = classes;
      try {
        fe.constants(s, sig.params);
        fe.parameters(sig);
        (s as ts.FunctionDeclaration).body!.statements.forEach((st) => fe.stmt(st));
      } catch (e) {
        if (!(e instanceof CompileError)) throw e;
      }
    }
    for (const c of cs) {
      try {
        emitBody(c, sigs, records, classes, markFn, thrower);
      } catch (e) {
        if (!(e instanceof CompileError)) throw e;
      }
    }
    if (aliasChanged) change = true;
    // A new function type whose values can exit with the stack panic: the calls to values of that type already
    // emitted in this pass did not catch it (recursion.ts).
    if (stackValuesGrew()) change = true;
    if (CHANGE_LIMIT) change = true;
  }
}

/**
 * `#[inline(always)]` for a function or method whose body is a single `return` statement and that can throw: Rust
 * returns its `Result<T, TsnErr>` through memory (a pointer to the stack), not in registers, and in a small helper called in
 * a loop (`#stopOf`, `#timeAt` in the trip search of a transit app: 6 % of the search) that round trip costs more than
 * the body; inside the caller it disappears. `#[inline]` alone is not enough (measured: LLVM does not inline it). It does not change any
 * result or error; a recursive function cannot be inlined into itself, and LLVM leaves it as a call.
 */
export function inlined(sig: Sig, body: readonly ts.Statement[] | undefined): string[] {
  if (!sig.throws || sig.async || body?.length !== 1) return [];
  const st = body[0];
  return ts.isReturnStatement(st) && st.expression ? ['#[inline(always)]'] : [];
}

/** A constructor, method or accessor of a class (classes.ts) as a Rust function, with the same ending as a function. */
function emitBody(c: Body, sigs: Map<string, Sig>, records: Map<string, RecTy>, classes: Classes, markFn?: Marker, thrower?: Thrower): { lines: string[]; host: boolean } {
  const sig = c.sig;
  const fe = new FnEmitter(sigs, records, sig, markFn, thrower);
  fe.classes = classes;
  if (c.error) fe.line(`${errorArgs(sig)} let mut tsn_e: TsnErr;`);
  // `at` is the name of the method or the constructor: its parent is the method or the class (with the field initializers).
  fe.constants(c.at.parent ?? c.at, sig.params);
  if (c.noDefaults) for (const p of sig.params) fe.declare(p.name, p.ty, true);
  else fe.parameters(sig);
  c.emit(fe);
  fe.verifyMarks();
  if (c.error) {
    fe.line('tsn_e.set_args(tsn_args);');
    fe.line(sig.throws ? 'Ok(tsn_e)' : 'tsn_e');
    const params = sig.params.map((p) => `mut ${ident(p.name)}: ${rustParamTy(p.ty)}`).join(', ');
    // The constructor of an error class that may recurse: checks the stack against the thread's limit (recursion.ts).
    const keep = sig.stack ? [`    ${stackGuard('tsn_stack_lim()')}`] : [];
    return { lines: [`fn ${c.rust}(${params}) -> ${sig.throws ? 'Result<TsnErr, TsnErr>' : 'TsnErr'} {`, ...keep, ...fe.lines, '}', ''], host: fe.consoleUsed || fe.hostUsed };
  }
  const latest = c.latest;
  const withResult = sig.throws && !sig.panic;
  if (isOpt(sig.ret) && sig.ret.u && !(latest && ts.isReturnStatement(latest))) fe.line(withResult ? `Ok(${optNone(sig.ret, 'u')})` : optNone(sig.ret, 'u'));
  else if (sig.ret !== 'void' && !(latest && ts.isReturnStatement(latest))) fe.line((endWithoutDefault(latest), 'unreachable!()'));
  else if (sig.ret === 'void' && withResult) fe.line('Ok(())');
  const list = [...(c.recv ? [`this: &${rustTy({ cls: c.cls.name })}`] : []), ...sig.params.map((p) => `mut ${ident(p.name)}: ${rustParamTy(p.ty)}`)];
  const params = list.join(', ');
  const ret = sig.throws ? ` -> Result<${rustTy(sig.ret)}, TsnErr>` : sig.ret === 'void' ? '' : ` -> ${rustTy(sig.ret)}`;
  if (sig.stack) {
    const args = [...(c.recv ? ['this'] : []), ...sig.params.map((p) => ident(p.name))];
    const retInside = sig.panic ? (sig.ret === 'void' ? '' : ` -> ${rustTy(sig.ret)}`) : undefined;
    return { lines: partition('', c.rust, list, args, ret, sig.panic ? [] : inlined(sig, c.statements), fe.lines, retInside), host: fe.consoleUsed || fe.hostUsed };
  }
  return { lines: [...inlined(sig, c.statements), `fn ${c.rust}(${params})${ret} {`, ...fe.lines, '}', ''], host: fe.consoleUsed || fe.hostUsed };
}

/**
 * `root`: the app folder; the error sites (TSN_SITES, docs/crash-reporting.md) carry the path of each
 * .xtr.ts relative to it (without it, or outside it, the file name).
 */
export function emitRust(program: ts.Program, opts: { root?: string } = {}): { code: string; diagnostics: Diagnostic[]; exports: ExportedFn[]; json: JsonJs; classes: Classes } {
  const r = emitRustNoJson(program, opts);
  return { ...r, diagnostics: [...r.diagnostics, ...jsonConflicts(r.json)] };
}

/** The JSON.parse sites of the JavaScript version (json.ts) at the positions of the original program. */
function remapJson(json: JsonJs, remap: (d: Diagnostic) => Diagnostic): JsonJs {
  return {
    fns: json.fns,
    sites: json.sites.map((s) => {
      const d = remap({ file: s.file, line: s.line, col: s.col, code: '', message: '' });
      return { ...s, file: d.file, line: d.line, col: d.col };
    }),
  };
}

const NO_JSON = (): JsonJs => ({ sites: [], fns: new Map() });

function emitRustNoJson(program: ts.Program, opts: { root?: string }): { code: string; diagnostics: Diagnostic[]; exports: ExportedFn[]; json: JsonJs; classes: Classes } {
  // `import * as geo`: the program with named imports (namespaces.ts); the positions do not change.
  const flat = noNamespaces(program);
  if (flat) {
    if (!flat.program || flat.diagnostics.length) return { code: '', diagnostics: flat.diagnostics, exports: [], json: NO_JSON(), classes: new Map() };
    const r = emitRustNoJson(flat.program, opts);
    return { ...r, diagnostics: r.diagnostics.map(flat.remap), json: remapJson(r.json, flat.remap) };
  }
  // Generics: the program with one copy per type-argument list (generics.ts), and the diagnostics at the
  // positions of the original.
  const generics = exportedGenerics(program);
  if (generics.length) return { code: '', diagnostics: generics, exports: [], json: NO_JSON(), classes: new Map() };
  const mono = monomorphize(program);
  if (!mono) {
    const r = emitProgram(program);
    return { code: resolveMarks(r.code, opts.root) + siteTable(r.sites, opts.root), diagnostics: r.diagnostics, exports: r.exports, json: r.json, classes: r.classes };
  }
  if (!mono.program || mono.diagnostics.length) return { code: '', diagnostics: mono.diagnostics, exports: [], json: NO_JSON(), classes: new Map() };
  const r = emitProgram(mono.program);
  const loc = (l: ExportedFn['loc']) => {
    const d = mono.remap({ ...l, code: '', message: '' });
    return { file: d.file, line: d.line, col: d.col };
  };
  // The sites, in the original file, with the name of the generic function (`first`, as in JS; not `first<string>`).
  const original = (x: Site): Site => {
    const d = mono.remap({ file: x.file, line: x.line, col: x.col, code: '', message: x.f });
    let f = d.message.replace(/ \(in [^]*$/, '');
    while (/<[^<>]*>/.test(f)) f = f.replace(/<[^<>]*>/g, '');
    return { f, file: d.file, line: d.line, col: d.col };
  };
  return {
    code: resolveMarks(r.code, opts.root, original) + siteTable(r.sites.map(original), opts.root),
    diagnostics: r.diagnostics.map(mono.remap),
    exports: r.exports.map((e) => ({ ...e, loc: loc(e.loc) })),
    json: remapJson(r.json, mono.remap),
    classes: r.classes,
  };
}

/** An error site: the XTR function that contains it, the file and the position (line and column, from 1). */
type Site = { f: string; file: string; line: number; col: number };
/** The sites of the current emission, without repeats (the inference passes emit the same ones). */
let SITES: Site[] = [];
let SITES_IX = new Map<string, number>();

/**
 * The name of the XTR function that contains `n`, for a stack frame: that of the function (`areaOf`, also a
 * local function), `Class.method`, `get Class.x`/`set Class.x`, `Class` in its constructor and its field
 * initializers. An arrow function or a function expression (a callback) counts as the function that contains it.
 */
function frameName(n: ts.Node): string {
  for (let p: ts.Node | undefined = n; p; p = p.parent) {
    if (ts.isFunctionDeclaration(p) && p.name) return p.name.text;
    if ((ts.isMethodDeclaration(p) || ts.isGetAccessorDeclaration(p) || ts.isSetAccessorDeclaration(p) || ts.isConstructorDeclaration(p) || ts.isPropertyDeclaration(p)) && ts.isClassLike(p.parent)) {
      const c = p.parent.name?.text ?? 'anonymous';
      if (ts.isConstructorDeclaration(p) || ts.isPropertyDeclaration(p)) return c;
      const k = p.name.getText();
      return ts.isGetAccessorDeclaration(p) ? `get ${c}.${k}` : ts.isSetAccessorDeclaration(p) ? `set ${c}.${k}` : `${c}.${k}`;
    }
  }
  return '<module>';
}

/** `&TSN_SITES[k]`, the site of `n` in the table (a constant: the code does nothing with it if there is no error). */
function siteOf(n: ts.Node): string | undefined {
  let m: ts.Node | undefined = n;
  while (m && m.pos < 0) m = m.parent;
  if (!m) return undefined;
  const sf = m.getSourceFile();
  if (!sf) return undefined;
  const { line, character } = sf.getLineAndCharacterOfPosition(m.getStart(sf));
  const s: Site = { f: frameName(m), file: sf.fileName, line: line + 1, col: character + 1 };
  const k = `${s.f}\0${s.file}\0${s.line}\0${s.col}`;
  let i = SITES_IX.get(k);
  if (i === undefined) {
    i = SITES.push(s) - 1;
    SITES_IX.set(k, i);
  }
  return `&TSN_SITES[${i}]`;
}

/** The path of a .xtr.ts in a frame: relative to `root` with `/`, or the file name. */
function sitePath(file: string, root?: string): string {
  if (root) {
    const r = relative(root, file);
    if (r && !r.startsWith('..') && !isAbsolute(r)) return r.split(sep).join('/');
  }
  return basename(file);
}

/** The mark of a .xtr.ts line in the Rust (see FnEmitter.mark); the path and the line are fixed in `resolveMarks`. */
function markOf(f: string, file: string, line: number): string {
  return `/* xtr: ${f} @ ${file}:${line} */`;
}
const MARK_RE = /\/\* xtr: (.*?) @ (.*?):(\d+) \*\//g;

/** The marks with the path relative to `root` and, in a program with generic copies, the original line and name. */
function resolveMarks(code: string, root: string | undefined, remap?: (s: Site) => Site): string {
  return code.replace(MARK_RE, (_, f: string, file: string, l: string) => {
    const s = remap ? remap({ f, file, line: Number(l), col: 1 }) : { f, file, line: Number(l), col: 1 };
    return markOf(s.f, sitePath(s.file, root), s.line);
  });
}

function siteTable(sites: Site[], root?: string): string {
  const rows = sites.map((x) => `    TsnSite { f: ${rustStr(x.f)}, a: ${rustStr(sitePath(x.file, root))}, l: ${x.line}, c: ${x.col} },`);
  return [
    '',
    '// The sites of JS errors (docs/crash-reporting.md): where each one is created and each call it can propagate through.',
    '// An error keeps the address of the sites it passes through; the bridge adds them to its `stack`.',
    `static TSN_SITES: [TsnSite; ${sites.length}] = [`,
    ...rows,
    '];',
    '',
  ].join('\n');
}

function emitProgram(program: ts.Program): { code: string; diagnostics: Diagnostic[]; exports: ExportedFn[]; sites: Site[]; json: JsonJs; classes: Classes } {
  SITES = [];
  SITES_IX = new Map();
  const diagnostics: Diagnostic[] = [];
  const exports: ExportedFn[] = [];
  const out: string[] = [HELPERS, STACK_RUNTIME, OPT_RUNTIME, CLASSES_RUNTIME, MEMORY_RUNTIME, DATE_RUNTIME, INTL_RUNTIME, UNION_RUNTIME];
  CHECKER = program.getTypeChecker();
  useCheckerEnums(CHECKER);
  useCheckerOrigin(CHECKER);
  INDICES = new Indices({ checker: CHECKER });
  let consoleLog = false;
  resetDispatches();
  resetLocals();
  resetStack();
  EMITTED.clear();
  resetUnions();
  resetJson();
  resetTable();
  resetPersist();

  // Class names are shared by all the files; those of records and functions belong to each file (modules.ts).
  const seenClasses = new Map<string, string>();
  // Each file after the ones it imports: their records and signatures (already inferred) are used with the same objects.
  const sources = sortItems(program, xtrSources(program), diagnostics);
  const rsOf = rustNames(sources);
  const exportsByFile = new Map<ts.SourceFile, Exports>();
  // The classes of every file (their names are unique across files): the stores' rules look at all of them (store.ts).
  const every: Classes = new Map();
  for (const sf of sources) {
    STORE_NAMES.types = storeNames(sf);
    const imp = importModule(program, sf, exportsByFile, diagnostics);
    // Classes: first their names (they are types in the annotations of records and functions), then their members.
    // `classes` are the file's own (the ones emitted here); `all` also includes the imported ones (with their local name and
    // their own), already compiled in their file: the emitter looks them up for `new C`, their methods and `instanceof`.
    const classes = prepareClasses(sf, diagnostics, seenClasses);
    validateEnums(sf, diagnostics);
    const all: Classes = new Map(classes);
    for (const [local, c] of imp.classes) {
      for (const n of new Set([local, c.name])) {
        if (all.has(n)) continue;
        all.set(n, c);
        if (!c.error) CLASSES.types.set(n, { cls: c.name });
      }
    }
    CLASSES.root = (n) => all.get(n)?.root.name ?? n;
    CLASSES.subclass = (a, b) => {
      for (let c = all.get(a); c; c = c.parent) if (c.name === b) return true;
      return false;
    };
    const records = collectRecords(sf, diagnostics, out, imp.records, (n) => rsOf(sf, n, 'typ', false), imp.alias);
    const ownAliases = new Map([...ALIAS.types].filter(([n]) => !imp.alias.has(n)));
    classMembers(classes, records, diagnostics);
    validateExported(classes, diagnostics, all);
    for (const [n, c] of classes) every.set(n, c);
    prepareFields(classes);
    const sigs = collectSigs(sf, diagnostics, records, imp.sigs, (n, exported) => rsOf(sf, n, 'value', exported));
    CONSTANTS = constantsOf(sf, diagnostics, out, imp.constants, (n) => rsOf(sf, n, 'value', false));
    exportsByFile.set(sf, {
      records: new Map([...records].filter(([n, r]) => !imp.records.has(n) && isExported(sf, n) && r)),
      sigs: new Map([...sigs].filter(([n]) => !imp.sigs.has(n) && isExported(sf, n))),
      constants: new Map([...CONSTANTS].filter(([n]) => !imp.constants.has(n) && isExported(sf, n))),
      alias: new Map([...ownAliases].filter(([n]) => isExported(sf, n))),
      classes: new Map([...classes].filter(([n]) => isExported(sf, n))),
    });
    const cs = bodies(classes);
    inferWritables(sf, sigs, records, all, cs);
    // The final emission: the local functions (closures.ts) are hoisted here, at the end of the file.
    const lifted: string[] = [];
    startPass(undefined, undefined, lifted);
    for (const c of classes.values()) if (c.root === c && !c.error) out.push(...structOf(c), '');
    for (const c of cs) {
      try {
        const r = emitBody(c, sigs, records, all);
        out.push(...r.lines);
        consoleLog ||= r.host;
      } catch (e) {
        if (e instanceof CompileError) diagnostics.push(e.diag);
        else throw e;
      }
    }
    for (const c of classes.values()) out.push(...newOf(c));
    // Exported classes (state.ts): their constructor, methods and accessors are registry functions.
    const fromClasses = classExports(classes, locate);
    // TSN096 also in their members: the bridge writes back just as in an exported function.
    for (const e of fromClasses) {
      const w = e.params.findIndex((t) => byRef(t) && withTyped(t));
      if (w >= 0) {
        const c = e.cls!;
        const what = c.typ === 'new' ? `the constructor of "${c.name}"` : `the method "${c.name}.${c.key}"`;
        diagnostics.push({ ...e.loc, code: 'TSN096', message: `${what} changes its parameter "${e.paramNames[w]}" (${tyName(e.params[w])}), which holds a typed array: the bridge copies a typed array that is inside another object, so writing it back would give JavaScript a new array instead of changing the caller's buffer (which other views may share); pass the typed array as its own parameter (written in place, with no copy), or return the new values` });
      }
    }
    for (const e of fromClasses) {
      if (e.params.some((t) => withFunction(t)) || withFunction(e.ret)) {
        diagnostics.push({ ...e.loc, code: 'TSN116', message: `the member "${e.cls!.key}" of the exported class "${e.cls!.name}" takes or returns a function: native code cannot call a JavaScript function without going back to the JavaScript thread for every call, and JavaScript cannot call a native closure; keep functions in #private fields, or pass data` });
      }
    }
    exports.push(...fromClasses.map(plainExport));
    // Exported stores: their native save and load (persist-emit.ts), three more registry functions each.
    for (const c of classes.values()) {
      if (!c.isStore || c.error || !isExportedClass(c)) continue;
      const p = emitPersist(c, CHECKER, locate(c.decl.name ?? c.decl));
      out.push(...p.lines);
      exports.push(...p.exports.map(plainExport));
    }
    for (const s of sf.statements) {
      // A stray `;` (`};` after a function or a type): in JavaScript it does nothing.
      // Enums do not exist inside: each member is its value (enums.ts; validateEnums already checked them).
      if (s.kind === K.EndOfFileToken || ts.isEmptyStatement(s) || ts.isTypeAliasDeclaration(s) || ts.isInterfaceDeclaration(s) || ts.isClassDeclaration(s) || ts.isEnumDeclaration(s)) continue;
      // Imports and re-exports were already checked by importModule() (modules.ts).
      if (ts.isImportDeclaration(s) || ts.isExportDeclaration(s) || ts.isImportEqualsDeclaration(s)) continue;
      if (ts.isVariableStatement(s) && !(s.declarationList.flags & ts.NodeFlags.Const)) {
        diagnostics.push({ ...locate(s), code: 'TSN064', message: 'a top-level `let` is module state: JavaScript keeps it in the module and native code would keep a second copy, in Rust, that the JavaScript side never sees (Debug and Release, or a module with a different hash, would run on different copies, and async calls run on other threads); keep the state in a local or an instance and pass it' });
        continue;
      }
      // `const d = new Date()`, `const xs = […]`: the object can be changed (d.setTime, xs.push): it is module state too.
      if (ts.isVariableStatement(s) && s.declarationList.declarations.some((d) => d.initializer && isNewObject(d.initializer))) {
        diagnostics.push({ ...locate(s), code: 'TSN064', message: 'a top-level `const` that holds an object (a Date, an array, a map, a set, a record or an instance) is module state, because the object can be changed: JavaScript keeps it in the module and native code would keep a second copy, in Rust, that the JavaScript side never sees (Debug and Release, or a module with a different hash, would run on different copies, and async calls run on other threads); create it in a local or an instance and pass it' });
        continue;
      }
      // Constants with primitive values: already emitted by constantsOf (with their diagnostics).
      if (ts.isVariableStatement(s)) continue;
      // A default export has no name, and the name is what the function is called in global.__xtr (classes.ts checks classes).
      if (ts.isExportAssignment(s) || (ts.isFunctionDeclaration(s) && s.modifiers?.some((m) => m.kind === K.DefaultKeyword))) {
        diagnostics.push({ ...locate(s), code: 'TSN044', message: '`export default` is not supported in a .xtr.ts file: use a named export (it is the name in global.__xtr)' });
        if (ts.isExportAssignment(s)) continue;
      }
      if (!ts.isFunctionDeclaration(s) || !s.name || !s.body) {
        diagnostics.push({ ...locate(s), code: 'TSN099', message: 'only function declarations are allowed at the top level' });
        continue;
      }
      const sig = sigs.get(s.name.text);
      if (!sig) continue;
      try {
        const fe = new FnEmitter(sigs, records, sig);
        fe.classes = all;
        fe.constants(s, sig.params);
        fe.parameters(sig);
        s.body.statements.forEach((st) => fe.stmt(st));
        fe.verifyMarks();
        // TypeScript already requires every exit path to return a value (TS2366), but rustc does not see that a `switch` with
        // `default` or a `while (true)` never finish: the end of the function is unreachable.
        const latest = s.body.statements[s.body.statements.length - 1];
        // A function that returns T | undefined can finish without a return (TypeScript allows it): undefined.
        const withResult = sig.throws && !sig.panic;
        if (isOpt(sig.ret) && sig.ret.u && !(latest && ts.isReturnStatement(latest))) fe.line(withResult ? `Ok(${optNone(sig.ret, 'u')})` : optNone(sig.ret, 'u'));
        else if (sig.ret !== 'void' && !(latest && ts.isReturnStatement(latest))) fe.line((endWithoutDefault(latest), 'unreachable!()'));
        else if (sig.ret === 'void' && withResult) fe.line('Ok(())');
        const exported = s.modifiers?.some((m) => m.kind === K.ExportKeyword) ?? false;
        if (exported && sig.async) {
          // JS keeps running while the function runs on another thread: it cannot write into the memory of a JS
          // array (that would be a data race), and a copy returned after being written would not be what JS sees.
          const k = sig.params.findIndex((p) => isArr(p.ty) && p.ty.mut);
          if (k >= 0) {
            fail(s.parameters[k], 'TSN010', `the async export "${s.name.text}" writes the array "${sig.params[k].name}" in place: an async function runs off the JavaScript thread while JavaScript keeps running, so it cannot write the caller's array; return a new array instead`);
          }
          // The same for an Array, Map, Set or record that changes: the bridge would have to write back into an object
          // that JS could have changed in the meantime, and JS would see the changes at a different moment than the JavaScript version.
          // A Date parameter: only read before the first await (dates-ffi.ts).
          const date = dateAsyncNoCross(s, sig.params, (n) => fe.datesReadByIntl.has(n));
          if (date) fail(date.at, 'TSN072', date.message);
          const j = sig.params.findIndex((p) => byRef(p.ty));
          if (j >= 0) {
            fail(s.parameters[j], 'TSN010', `the async export "${s.name.text}" changes its parameter "${sig.params[j].name}" (${tyName(sig.params[j].ty)}): an async function runs off the JavaScript thread while JavaScript keeps running, so the caller's object cannot be changed; return the new value instead`);
          }
        }
        // A typed array inside a parameter that the function changes: the bridge reads it as a copy and would write
        // back a new array (in JS, the same buffer, which other views may share). Not yet: TSN096.
        const w = sig.params.findIndex((p) => byRef(p.ty) && withTyped(p.ty));
        if (exported && w >= 0) {
          fail(s.parameters[w], 'TSN096', `the export "${s.name.text}" changes its parameter "${sig.params[w].name}" (${tyName(sig.params[w].ty)}), which holds a typed array: the bridge copies a typed array that is inside another object, so writing it back would give JavaScript a new array instead of changing the caller's buffer (which other views may share); pass the typed array as its own parameter (written in place, with no copy), or return the new values`);
        }
        // An instance crosses the boundary only if it is of an exported class, on its own and as a parameter (state.ts): the others
        // would reach JS without their class or their identity.
        // A function does not cross the JSI boundary nor go to another thread (TSN116).
        if (exported || sig.async) {
          const k = sig.params.findIndex((p) => withFunction(p.ty));
          const what = exported ? `the export "${s.name.text}"` : `the async function "${s.name.text}"`;
          const why = exported
            ? 'native code cannot call a JavaScript function without going back to the JavaScript thread for every call, and JavaScript cannot call a native closure; pass data, or keep the function inside the file'
            : 'an async function can run on a worker thread (Promise.all), and a function value is not shared between threads; take data instead';
          if (k >= 0) fail(s.parameters[k], 'TSN116', `${what} takes a function (${tyName(sig.params[k].ty)}): ${why}`);
          if (withFunction(sig.ret)) fail(s.type ?? s.name, 'TSN116', `${what} returns a function (${tyName(sig.ret)}): ${why}`);
        }
        if (exported) {
          for (const [k, p] of sig.params.entries()) {
            const reason = instanceNoCross(p.ty, all, 'param', sig.async === true);
            if (reason) fail(s.parameters[k], 'TSN063', `the export "${s.name.text}" ${reason}`);
          }
          const reason = instanceNoCross(sig.ret, all, 'ret', false);
          if (reason) fail(s.type ?? s.name, 'TSN063', `the export "${s.name.text}" ${reason}`);
        }
        const params = sig.params.map((p) => `mut ${ident(p.name)}: ${rustParamTy(p.ty)}`).join(', ');
        const ret = sig.throws ? ` -> Result<${rustTy(sig.ret)}, TsnErr>` : sig.ret === 'void' ? '' : ` -> ${rustTy(sig.ret)}`;
        if (exported) {
          noWriteBack(sig.params.map((p) => p.ty), s);
          exports.push(plainExport({
            name: s.name.text,
            // The parameter literals (`m: 'bus' | 'train'`): the bridge checks them on entry (unions.ts).
            params: sig.params.map((p, k) => withLiterals(p.ty, CHECKER?.getTypeAtLocation(s.parameters[k]))),
            ret: sig.ret,
            paramNames: sig.params.map((p) => p.name),
            loc: locate(s.name),
            throws: sig.throws === true,
            limit: sig.limit === true,
            async: sig.async === true,
          }));
        }
        const rsName = sig.rs ?? ident(s.name.text);
        const attributes = exported ? [] : inlined(sig, s.body.statements);
        const retInside = sig.panic ? (sig.ret === 'void' ? '' : ` -> ${rustTy(sig.ret)}`) : undefined;
        if (sig.stack) out.push(...partition(exported ? 'pub ' : '', rsName, sig.params.map((p) => `mut ${ident(p.name)}: ${rustParamTy(p.ty)}`), sig.params.map((p) => ident(p.name)), ret, attributes, fe.lines, retInside));
        else out.push(...attributes, `${exported ? 'pub ' : ''}fn ${rsName}(${params})${ret} {`, ...fe.lines, '}', '');
        consoleLog ||= fe.consoleUsed || fe.hostUsed;
      } catch (e) {
        if (e instanceof CompileError) diagnostics.push(e.diag);
        else throw e;
      }
    }
    out.push(...lifted);
  }
  const emitted = diagnostics.length;
  validateStores(every, program, diagnostics);
  const before = diagnostics.length;
  validateTables(program, diagnostics);
  const aliasUses = validateTransient(program, diagnostics);
  // One mistake, one error: on a line where a rule of tables is broken (TSN152, TSN154), that rule's message is the
  // clear one; what the emitter reported there follows from it (a Row field it cannot type, a table used as a value).
  // The same for the TSN011 of a type alias that holds a `Transient<…>` (TSN155), where the alias is used.
  if (diagnostics.length > before) {
    const lines = new Set(diagnostics.slice(before).map((d) => `${d.file}:${d.line}`));
    const kept = diagnostics.filter((d, k) => k >= emitted || (!lines.has(`${d.file}:${d.line}`) && !(d.code === 'TSN011' && aliasUses.has(`${d.file}:${d.line}`))));
    diagnostics.length = 0;
    diagnostics.push(...kept);
  }
  // The registry (ffi.rs) publishes set_host only if something uses the host (console, or a string operation done by the
  // runtime: non-ASCII case mapping, normalize, e.message of what the console threw): otherwise, the bridge does not touch the thread.
  out.push(...dispatchers());
  out.push(...pendingEnums());
  out.push(...pendingJson());
  out.push(...pendingTable());
  out.push(...pendingPersist());
  out.push('#[allow(non_upper_case_globals)]', `pub const tsn_console_used: bool = ${consoleLog};`, '');
  return { code: out.join('\n'), diagnostics, exports, sites: SITES, json: jsonJs(), classes: every };
}

/**
 * What `sf` imports from other *.xtr.ts (already compiled: see `sortItems`), with its local name: records, unions and
 * literal aliases, signatures of exported functions, constants and classes. A re-exported name (`export { f } from`,
 * `export *`, also renamed) is followed to the file that declares it: it is the same object. Generic functions and
 * records cannot be imported yet (TSN101).
 */
type Exports = { records: Map<string, RecTy>; sigs: Map<string, Sig>; constants: Map<string, Constant>; alias: Map<string, Ty>; classes: Classes };

function importModule(program: ts.Program, sf: ts.SourceFile, exportsByFile: Map<ts.SourceFile, Exports>, diags: Diagnostic[]): Exports {
  const records = new Map<string, RecTy>();
  const sigs = new Map<string, Sig>();
  const constants = new Map<string, Constant>();
  const alias = new Map<string, Ty>();
  const classes: Classes = new Map();
  const checker = program.getTypeChecker();
  for (const imp of importsOf(program, sf, diags)) {
    for (const n of imp.names) {
      const o = origin(checker, n.node.name);
      const p = o && exportsByFile.get(o.sf);
      // No declaration: TypeScript already reports the error (TS2305). No `p`: the file is in a cycle (already TSN100).
      if (!o || !p) continue;
      const decl = o.decl;
      if ((ts.isFunctionDeclaration(decl) || ts.isTypeAliasDeclaration(decl) || ts.isInterfaceDeclaration(decl) || ts.isClassDeclaration(decl)) && decl.typeParameters) {
        diags.push({ ...locate(n.node), code: 'TSN101', message: `"${n.imported}" is generic: importing generic functions or records from another *.xtr.ts file is not supported yet (each file makes its own copies); declare it in the file that uses it` });
      } else if (ts.isClassDeclaration(decl)) {
        const c = p.classes.get(o.name);
        if (c) classes.set(n.local, c);
      } else if (ts.isFunctionDeclaration(decl)) {
        const sig = p.sigs.get(o.name);
        if (sig) sigs.set(n.local, sig);
      } else if (ts.isTypeAliasDeclaration(decl) || ts.isInterfaceDeclaration(decl)) {
        const r = p.records.get(o.name);
        if (r) records.set(n.local, r);
        const a = p.alias.get(o.name);
        if (a) alias.set(n.local, a);
      } else if (ts.isVariableStatement(decl)) {
        const k = p.constants.get(o.name);
        if (k) constants.set(n.local, k);
      }
    }
  }
  return { records, sigs, constants, alias, classes };
}

/**
 * The top-level constants of `sf` with a primitive value: `const R = 6371000;`, `const N: i32 = 64;`,
 * `const NAME = 'x';`, `const ON = true;`, `const D = 2 * R;`. A number is a Rust `const` (without annotation, an
 * f64, like a literal without context); a string, its literal at each use (strings are values). The value is computed
 * the same in JS and in Rust: literals, other constants already declared, Math and Number constants, `-x` and `+ - * /` on f64
 * (IEEE 754, exact; Rust computes them at compile time and JS when loading the module, with the same result). Nothing that depends
 * on the platform (`**`, `Math.sin`…: hermesc could compute it on the Mac when compiling the bundle), nor calls (TSN102).
 * An object is module state (TSN064, in the emitProgram loop).
 */
function constantsOf(sf: ts.SourceFile, diags: Diagnostic[], out: string[], importedConsts: Map<string, Constant>, rsOf: (n: string) => string | undefined): Map<string, Constant> {
  const consts = new Map(importedConsts);
  for (const s of sf.statements) {
    if (!ts.isVariableStatement(s) || !(s.declarationList.flags & ts.NodeFlags.Const)) continue;
    if (s.declarationList.declarations.some((d) => d.initializer && isNewObject(d.initializer))) continue; // TSN064
    for (const d of s.declarationList.declarations) {
      try {
        if (!ts.isIdentifier(d.name)) fail(d.name, 'TSN099', 'destructuring is not supported in a top-level constant: declare one constant per name');
        if (!d.initializer) fail(d, 'TSN012', `the constant "${d.name.text}" needs a value`);
        const name = d.name.text;
        let ty: Ty | undefined = d.type ? tyOfAnnotation(d.type) : undefined;
        const ini = stripParens(d.initializer);
        if (ty === undefined) {
          ty = ts.isStringLiteral(ini) || ts.isNoSubstitutionTemplateLiteral(ini) ? 'str' : ini.kind === K.TrueKeyword || ini.kind === K.FalseKeyword ? 'bool' : 'f64';
          if (ts.isIdentifier(ini) && consts.has(ini.text)) ty = consts.get(ini.text)!.ty;
        }
        if (ty !== 'f64' && ty !== 'i32' && ty !== 'bool' && ty !== 'str') {
          fail(d.type ?? d, 'TSN064', `a top-level constant holds a number, a boolean or a string (not ${tyName(ty)}): an object would be module state`);
        }
        const code = constantValue(d.initializer, ty, consts);
        if (ty === 'str') {
          consts.set(name, { code, ty });
        } else {
          // With a prefix: a Rust `const` with the name of a local variable would turn it into a pattern (`let R = …`).
          const rs = `tsn_c_${rsOf(name) ?? name}`;
          out.push('#[allow(non_upper_case_globals)]', `${hasExport(s) ? 'pub ' : ''}const ${rs}: ${rustTy(ty)} = ${code};`, '');
          consts.set(name, { code: rs, ty });
        }
      } catch (e) {
        if (e instanceof CompileError) diags.push(e.diag);
        else throw e;
      }
    }
  }
  return consts;
}

/** `n` names a top-level (or imported) constant, not a local variable with the same name. */
function isGlobalConstant(n: ts.Identifier): boolean {
  const c = CHECKER;
  if (!c) return false;
  const sym = n.parent && ts.isShorthandPropertyAssignment(n.parent) && n.parent.name === n ? c.getShorthandAssignmentValueSymbol(n.parent) : c.getSymbolAtLocation(n);
  const d = sym?.declarations?.[0];
  if (!d) return false;
  if (ts.isImportSpecifier(d)) return true;
  return ts.isVariableDeclaration(d) && ts.isVariableDeclarationList(d.parent) && ts.isVariableStatement(d.parent.parent) && ts.isSourceFile(d.parent.parent.parent);
}

const hasExport = (s: ts.Statement) => (ts.canHaveModifiers(s) && ts.getModifiers(s)?.some((m) => m.kind === K.ExportKeyword)) ?? false;

/** The Rust code (evaluable at compile time) of the value of a top-level constant; see `constantsOf`. */
function constantValue(e: ts.Expression, ty: Ty, consts: Map<string, Constant>): string {
  const x = stripParens(e);
  const no = (): never =>
    fail(x, 'TSN102', `a top-level constant is a literal, another constant, a Math or Number constant, or + - * / of them (f64): "${x.getText()}" is not supported yet; compute it inside the function that uses it`);
  if (ts.isIdentifier(x)) {
    const k = consts.get(x.text);
    if (k) {
      if (!tyEq(k.ty, ty)) fail(x, 'TSN013', `"${x.text}" is ${tyName(k.ty)}, not ${tyName(ty)}`);
      return k.code;
    }
    if (ty === 'f64' && x.text === 'NaN') return 'f64::from_bits(0xfff8_0000_0000_0000)';
    if (ty === 'f64' && x.text === 'Infinity') return 'f64::INFINITY';
    return no();
  }
  if (ty === 'str') {
    if (ts.isStringLiteral(x) || ts.isNoSubstitutionTemplateLiteral(x)) return rsStrLit(x.text);
    return no();
  }
  if (ty === 'bool') {
    if (x.kind === K.TrueKeyword) return 'true';
    if (x.kind === K.FalseKeyword) return 'false';
    return no();
  }
  if (ts.isNumericLiteral(x)) return numLiteral(x.text, false, ty, x);
  if (ts.isPrefixUnaryExpression(x) && x.operator === K.MinusToken && ts.isNumericLiteral(stripParens(x.operand))) return numLiteral((stripParens(x.operand) as ts.NumericLiteral).text, true, ty, x);
  if (ty !== 'f64') return no();
  if (ts.isPrefixUnaryExpression(x) && x.operator === K.MinusToken) return `(-${constantValue(x.operand, ty, consts)})`;
  if (ts.isPropertyAccessExpression(x) && ts.isIdentifier(x.expression)) {
    if (x.expression.text === 'Math' && MATH_CONST[x.name.text]) return `std::f64::consts::${MATH_CONST[x.name.text]}`;
    if (x.expression.text === 'Number' && NUMBER_CONST[x.name.text]) return x.name.text === 'NaN' ? 'f64::from_bits(0xfff8_0000_0000_0000)' : NUMBER_CONST[x.name.text];
  }
  if (ts.isBinaryExpression(x)) {
    const op = { [K.PlusToken]: '+', [K.MinusToken]: '-', [K.AsteriskToken]: '*', [K.SlashToken]: '/' }[x.operatorToken.kind as number];
    if (op) return `(${constantValue(x.left, ty, consts)} ${op} ${constantValue(x.right, ty, consts)})`;
  }
  return no();
}

function locate(n: ts.Node) {
  const sf = n.getSourceFile();
  const { line, character } = sf.getLineAndCharacterOfPosition(n.getStart(sf));
  return { file: sf.fileName, line: line + 1, col: character + 1 };
}

/** An expression that creates an object that can be changed (`new …`, `[…]`, `{…}`), stripping parentheses and `as`/`satisfies`. */
function isNewObject(e: ts.Expression): boolean {
  while (ts.isParenthesizedExpression(e) || ts.isAsExpression(e) || ts.isSatisfiesExpression(e) || ts.isTypeAssertionExpression(e)) e = e.expression;
  return ts.isNewExpression(e) || ts.isArrayLiteralExpression(e) || ts.isObjectLiteralExpression(e);
}

/** `n` has a `try` (also in a callback or a nested function). */
function withTry(n: ts.Node): boolean {
  return ts.isTryStatement(n) || (ts.forEachChild(n, withTry) ?? false);
}

/** `n` is used as an object (`n.x`, `n[i]`, `n.m()`): if it is missing, JavaScript throws a TypeError, like the native code. */
function usageAsObject(n: ts.Expression): boolean {
  let x: ts.Node = n;
  while (ts.isParenthesizedExpression(x.parent) || ts.isNonNullExpression(x.parent)) x = x.parent;
  const p = x.parent;
  return (ts.isPropertyAccessExpression(p) || ts.isElementAccessExpression(p)) && p.expression === x;
}

/**
 * Between the narrowing of `n` and its read, code of the file can run (a call to a function, a method or a
 * function value; not an accessor): a call before the read and after the check, or in a loop that contains
 * the read and is inside the narrowed region. The check is searched for by the text of `n` in the conditions of the
 * `if`, `?:`, `&&`/`||`, `switch` and `while` that enclose it, and in the earlier `if`s of the enclosing blocks (an
 * early `return`); if it does not appear, from the start of the function.
 */
function undoneByCall(n: ts.Expression): boolean {
  let x: ts.Expression = n;
  while (ts.isParenthesizedExpression(x) || ts.isNonNullExpression(x)) x = x.expression;
  const text = x.getText().replace(/\s+/g, '');
  const f = ts.findAncestor(n.parent, (a) => ts.isFunctionLike(a) && 'body' in a) as ts.FunctionLikeDeclaration | undefined;
  if (!f?.body) return false;
  const mentions = (c: ts.Node | undefined) => !!c && c.getText().replace(/\s+/g, '').includes(text);
  let from = f.body.getStart();
  for (let child: ts.Node = n, a = n.parent; a && a !== f; child = a, a = a.parent) {
    let cond: ts.Node | undefined;
    if (ts.isIfStatement(a) && child !== a.expression) cond = a.expression;
    else if (ts.isConditionalExpression(a) && child !== a.condition) cond = a.condition;
    else if (ts.isBinaryExpression(a) && child === a.right && (a.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken || a.operatorToken.kind === ts.SyntaxKind.BarBarToken)) cond = a.left;
    else if (ts.isWhileStatement(a) && child !== a.expression) cond = a.expression;
    else if (ts.isCaseClause(a) && ts.isSwitchStatement(a.parent.parent)) cond = a.parent.parent.expression;
    if (cond && mentions(cond)) {
      from = Math.max(from, cond.getEnd());
      break;
    }
    if (ts.isBlock(a) || ts.isSourceFile(a)) {
      // An earlier `if (…) return`, in the same block, or an assignment (`this.left = new Branch()` narrows to Branch).
      const assigns = (st: ts.Statement) => ts.isExpressionStatement(st) && ts.isBinaryExpression(st.expression) && st.expression.operatorToken.kind >= ts.SyntaxKind.FirstAssignment && st.expression.operatorToken.kind <= ts.SyntaxKind.LastAssignment && st.expression.left.getText().replace(/\s+/g, '') === text;
      const before = a.statements.filter((st) => st.getEnd() <= child.getStart() && ((ts.isIfStatement(st) && mentions(st.expression)) || assigns(st)));
      if (before.length) {
        const last = before[before.length - 1];
        from = Math.max(from, ts.isIfStatement(last) ? last.expression.getEnd() : last.getEnd());
        break;
      }
    }
  }
  const ch = CHECKER;
  const executes = (c: ts.CallExpression | ts.NewExpression) => {
    const d = ch?.getResolvedSignature(c)?.declaration;
    return !d || !d.getSourceFile().isDeclarationFile;
  };
  const loops: ts.Node[] = [];
  for (let a: ts.Node | undefined = n.parent; a && a !== f; a = a.parent) {
    if (ts.isIterationStatement(a, false) && a.getStart() >= from) loops.push(a);
  }
  let si = false;
  const visit = (c: ts.Node) => {
    if (si) return;
    if ((ts.isCallExpression(c) || ts.isNewExpression(c)) && executes(c)) {
      if ((c.getStart() >= from && c.getEnd() <= n.getStart()) || loops.some((b) => c.getStart() >= b.getStart() && c.getEnd() <= b.getEnd())) {
        si = true;
        return;
      }
    }
    ts.forEachChild(c, visit);
  };
  visit(f.body);
  return si;
}

/** The Rust code `code` can exit the function that contains it (`?`, `return`, `break`, `continue`): it cannot go in a closure. */
export function escapesClosure(code: string): boolean {
  return /\?|\breturn\b|\bbreak\b|\bcontinue\b/.test(code.replace(/"(?:[^"\\]|\\.)*"/g, '""'));
}

/**
 * The source of a spread is a new object, owned by nobody else: a literal or the call to a function of the file (which
 * returns a record of its own; returning a part of a parameter is TSN017). Its object fields are moved into the new record.
 */
function newSource(e: ts.Expression): boolean {
  while (ts.isParenthesizedExpression(e) || ts.isAsExpression(e) || ts.isSatisfiesExpression(e)) e = e.expression;
  return ts.isObjectLiteralExpression(e) || (ts.isCallExpression(e) && ts.isIdentifier(e.expression));
}

/** The literal of a numeric enum member: i32 where an i32 is expected (if it is one), otherwise f64 with its exact bits. */
function enumNumber(v: number, expected: Ty | undefined, n: ts.Node): Ex {
  if (expected === 'i32') {
    if (!Number.isInteger(v) || v < -2147483648 || v > 2147483647) fail(n, 'TSN014', `the enum member ${n.getText()} is ${v}, which does not fit in i32 (it must be a 32-bit integer)`);
    return { code: `${v === 0 ? 0 : v}_i32`, ty: 'i32' };
  }
  return { code: rsF64Bits(v), ty: 'f64' };
}

/** A Rust f64 with exactly the bits of `v` (short integer: `5_f64`). */
function rsF64Bits(v: number): string {
  if (Number.isSafeInteger(v) && !Object.is(v, -0)) return v < 0 ? `(${v}_f64)` : `${v}_f64`;
  if (Number.isNaN(v)) return 'tsn_nan()';
  const h = new DataView(new Float64Array([v]).buffer).getBigUint64(0, true).toString(16).padStart(16, '0');
  return `f64::from_bits(0x${h})`;
}

/**
 * `sig` can throw an error that is not the stack one (recursion.ts). For a function emitted in the fixed point it is known
 * (`real`); for any other signature (a dispatcher, a runtime one), it is assumed to, just in case.
 */
export function reallyThrows(sig: Sig): boolean {
  return EMITTED.has(sig) ? sig.real === true : true;
}

/**
 * Why a value of type \`t\` is not passed to the console (an array, a Map, a Set, a tuple, Rows, or a record, row or union
 * with a field that is not a number, boolean or string) and what to write instead; undefined if it can be passed. \`v\`:
 * the argument's name, for the examples.
 */
function consoleWhyNot(t: Ty, v: string | undefined, flat: (r: RecTy) => boolean, plain: (f: Field) => boolean): string | undefined {
  if (isRows(t) || (isList(t) && isRow(t.list))) return `a Rows is a list of rows; log each row: \`for (const r of ${v ?? 'rows'}) console.log(r)\``;
  if (isList(t)) {
    const typed = typeof t.list === 'string' && t.list in ARRAY_NAME ? ARRAY_NAME[t.list as Elem] : undefined;
    return `arrays are not converted for the console; log its elements (\`console.log(${v ?? 'xs'}.join(', '))\`)${typed ? `, or use a typed array (${typed}), which is passed as a copy` : ''}`;
  }
  if (isMap(t)) return `a Map is not converted for the console; log its entries: \`for (const [k, v] of ${v ?? 'm'}) console.log(k, v)\``;
  if (isSet(t)) return `a Set is not converted for the console; log its values: \`for (const v of ${v ?? 's'}) console.log(v)\``;
  if (isTup(t)) return `a tuple is not converted for the console; log its elements: \`console.log(${t.tup.map((_, i) => `${v ?? 't'}[${i}]`).join(', ')})\``;
  const only = ', and only records whose fields are numbers, booleans or strings are passed whole';
  const what = (ft: Ty): string => {
    const n = tyName(ft);
    if (isOpt(ft)) return `can be ${ft.n && ft.u ? 'undefined or null' : ft.n ? 'null' : 'undefined'} (${n})`;
    const kind = isRows(ft) || (isList(ft) && isRow(ft.list)) ? 'a Rows' : isList(ft) ? 'an array' : isRec(ft) ? 'a nested record' : isRow(ft) ? 'a row'
      : isMap(ft) ? 'a Map' : isSet(ft) ? 'a Set' : isTup(ft) ? 'a tuple' : isArr(ft) ? 'a typed array' : isUni(ft) ? 'a union of records'
      : ft === 'date' ? 'a Date' : isCls(ft) ? 'an instance of a class' : undefined;
    return kind ? `is ${kind} (${n})` : `is ${n}`;
  };
  if (isUni(t)) {
    const r = t.vars.find((x) => !flat(x));
    const f = r?.fields.find((x) => !plain(x));
    if (!r || !f) return undefined;
    return `its variant ${r.rec} has the field "${f.name}", which ${what(f.ty)}${only}; log its fields instead`;
  }
  const r = isRec(t) ? t : isRow(t) ? t.row : undefined;
  const f = r?.fields.find((x) => !plain(x));
  if (!r || !f) return undefined;
  const o = v ?? 'r';
  const shown = r.fields.filter((x) => x !== f && plain(x) && x.constVal === undefined).slice(0, 1).map((x) => `${o}.${x.name}`);
  if (isOpt(f.ty)) {
    const dflt = f.ty.opt === 'str' ? "''" : isScalar(f.ty.opt) ? (f.ty.opt === 'bool' ? 'false' : '0') : undefined;
    const ex = dflt ? `: \`console.log(${[...shown, `${o}.${f.name} ?? ${dflt}`].join(', ')})\`` : '';
    return `its field "${f.name}" ${what(f.ty)}${only}; log its fields instead, that one checked first${ex}`;
  }
  return `its field "${f.name}" ${what(f.ty)}${only}; log its fields instead${shown.length ? `: \`console.log(${shown.join(', ')})\`` : ''}`;
}
