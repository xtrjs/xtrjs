// `undefined` and `null`: the optional types `T | undefined`, `T | null` and `T | null | undefined` (OptTy in types.ts).
//
// In Rust, `T | undefined` and `T | null` are `Option<T>` (None is JS's undefined or null) and `T | null | undefined`
// is `TsnNu<T>` (Undef, Null, Val): null !== undefined in JS, so the two states are kept apart. This file generates
// the code for each operation according to the representation, so that emit.ts does not need to know it.
import { assignable, shared, fail, isOpt, type OptTy, type Ty, tyName } from './types.ts';
import type ts from 'typescript';

export const OPT_RUNTIME = `
// ---- undefined and null (T | undefined, T | null: Option<T>; T | null | undefined: TsnNu<T>) ----
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum TsnNu<T> { Undef, Null, Val(T) }

impl<T> TsnNu<T> {
    pub fn as_ref(&self) -> TsnNu<&T> { match self { TsnNu::Undef => TsnNu::Undef, TsnNu::Null => TsnNu::Null, TsnNu::Val(v) => TsnNu::Val(v) } }
    pub fn is_undef(&self) -> bool { matches!(self, TsnNu::Undef) }
    pub fn is_null(&self) -> bool { matches!(self, TsnNu::Null) }
    pub fn is_val(&self) -> bool { matches!(self, TsnNu::Val(_)) }
    pub fn from_u(x: Option<T>) -> TsnNu<T> { match x { Some(v) => TsnNu::Val(v), None => TsnNu::Undef } }
    pub fn from_n(x: Option<T>) -> TsnNu<T> { match x { Some(v) => TsnNu::Val(v), None => TsnNu::Null } }
    /// TypeScript ruled out null (\`x !== null\`): what remains is T | undefined.
    pub fn no_null(self) -> Option<T> { match self { TsnNu::Val(v) => Some(v), TsnNu::Undef => None, TsnNu::Null => tsn_narrowed() } }
    /// TypeScript ruled out undefined: what remains is T | null.
    pub fn no_undef(self) -> Option<T> { match self { TsnNu::Val(v) => Some(v), TsnNu::Null => None, TsnNu::Undef => tsn_narrowed() } }
}

/// \`a[i]\` with i an f64 on the left of \`??\`: an index only if it is a non-negative integer (otherwise, in JS, another property).
fn tsn_fidx_opt(i: f64) -> Option<usize> {
    if i >= 0.0 && i.trunc() == i && i < 9007199254740992.0 { Some(i as usize) } else { None }
}

#[cold]
#[inline(never)]
fn tsn_narrowed() -> ! {
    panic!("a value that TypeScript narrowed is undefined or null here (it changed after the check)")
}

/// The value of an optional where TypeScript narrowed it (\`if (x !== undefined) …\`). (\`x!\` with no value throws a
/// TypeError: see \`assertion\` in emit.ts.)
/// \`tsn_vo\`: the value, if any (where the narrowing may not hold: the code throws a TypeError if it is missing).
pub trait TsnOptional<T> {
    fn tsn_v(self) -> T;
    fn tsn_vo(self) -> Option<T>;
}
impl<T> TsnOptional<T> for Option<T> {
    #[inline]
    fn tsn_v(self) -> T { match self { Some(v) => v, None => tsn_narrowed() } }
    #[inline]
    fn tsn_vo(self) -> Option<T> { self }
}
impl<T> TsnOptional<T> for TsnNu<T> {
    #[inline]
    fn tsn_v(self) -> T { match self { TsnNu::Val(v) => v, _ => tsn_narrowed() } }
    #[inline]
    fn tsn_vo(self) -> Option<T> { match self { TsnNu::Val(v) => Some(v), _ => None } }
}
`;

export const isNu = (t: OptTy) => t.u && t.n;

/** `undefined` (u) or `null` (n) of type t. */
export function optNone(t: OptTy, which: 'u' | 'n'): string {
  return isNu(t) ? (which === 'u' ? 'TsnNu::Undef' : 'TsnNu::Null') : 'None';
}

/** A present value. */
export function optSome(t: OptTy, code: string): string {
  return isNu(t) ? `TsnNu::Val(${code})` : `Some(${code})`;
}

/** Rust variant for the present value, for a `match`: `Some(x)` or `TsnNu::Val(x)`. */
export function optPattern(t: OptTy, x: string): string {
  return isNu(t) ? `TsnNu::Val(${x})` : `Some(${x})`;
}

/**
 * `code === undefined` (u), `=== null` (n) or `== null` (maybeNull: undefined or null). `code` is always evaluated (and not
 * moved: the methods of Option and TsnNu take &self). If the type cannot be what is asked about, it is false.
 */
export function optIs(t: OptTy, code: string, which: 'u' | 'n' | 'maybeNull'): string {
  if (isNu(t)) return which === 'u' ? `${code}.is_undef()` : which === 'n' ? `${code}.is_null()` : `!${code}.is_val()`;
  if (which === 'maybeNull' || (which === 'u' && t.u) || (which === 'n' && t.n)) return `${code}.is_none()`;
  return `{ let _ = &${code}; false }`;
}

/**
 * `code` (of type `src`) as a value of type `a`: a present value that becomes optional, or an optional that becomes
 * another with more states (`T | undefined` to `T | null | undefined`) or fewer because TypeScript narrowed it.
 */
export function optConv(code: string, src: Ty, a: OptTy, at: ts.Node): string {
  if (!isOpt(src)) return optSome(a, code);
  if (!assignable(src.opt, a.opt)) return fail(at, 'TSN013', `expected ${tyName(a)} but got ${tyName(src)}`);
  if (src.u === a.u && src.n === a.n) return code;
  if (isNu(a)) return `TsnNu::${src.u ? 'from_u' : 'from_n'}(${code})`;
  if (isNu(src)) return `(${code}).${a.u ? 'no_null' : 'no_undef'}()`;
  return fail(at, 'TSN013', `expected ${tyName(a)} but got ${tyName(src)}`);
}

/**
 * The present value of an optional where TypeScript narrowed it (or after `x!`, with `what` for the panic).
 * `toMove`: it is stored somewhere else (the optional is moved); otherwise, a read (a borrow if it is not Copy).
 */
export function optValue(t: OptTy, code: string, copy: boolean, toMove: boolean, si?: (v: string) => string): string {
  if (si) {
    // Checked: `si(optional)` gives the value or throws.
    if (shared(t.opt)) return si(`(${code}).clone()`);
    if (copy || toMove) return si(`(${code})`);
    return `(*${si(`(${code}).as_ref()`)})`;
  }
  const v = 'tsn_v()';
  if (shared(t.opt)) return `(${code}).clone().${v}`;
  if (copy || toMove) return `(${code}).${v}`;
  return `(*(${code}).as_ref().${v})`;
}
