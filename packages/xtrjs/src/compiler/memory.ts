// Native memory that JavaScript's garbage collector should know about (docs/language.md, *Exported classes: state across calls*, Lifetime).
//
// An instance of an exported class lives in JavaScript as a small object whose native state holds the Rust instance. The
// collector sees only the small object, so the bridge tells it how much native memory each one keeps alive
// (`jsi::Object::setExternalMemoryPressure`), with the size this file estimates: `TsnTam`, implemented for every type a
// field can have. The estimate is cheap and bounded: a collection counts its capacity times the size of its element, and
// when its elements own memory of their own (strings, inner arrays, records with arrays…) it visits at most 8 of them,
// evenly spaced, and extrapolates; instances reached through fields are followed until a budget of 64 visits per
// estimate is spent (shared or cyclic instances may be counted more than once, which only makes collection earlier).
//
// Also here: the `TsnChildren` and `TsnTam` implementations of records and unions (the cycle collector's traversal is in
// classes.ts, CLASSES_RUNTIME).
import { ident } from './emit.ts';
import { withFn } from './classes.ts';
import { type RecTy, type Ty, rustTy } from './types.ts';

export const MEMORY_RUNTIME = `
// ---- estimated size for JavaScript's GC (memory.ts) ----
/// The visits left for an estimate: each element looked at inside a collection, and each instance.
pub struct TsnBudget(pub u32);
pub trait TsnTam {
    /// Owns no heap memory of its own: a collection of them costs its capacity, without looking at the elements.
    const FLAT: bool = false;
    /// The heap bytes it keeps alive, not counting its own size (\`size_of\`).
    fn tsn_tam(&self, p: &mut TsnBudget) -> usize;
}
macro_rules! tsn_size_leaf { ($($t:ty),*) => { $(impl TsnTam for $t { const FLAT: bool = true; #[inline] fn tsn_tam(&self, _: &mut TsnBudget) -> usize { 0 } })* } }
tsn_size_leaf!(f64, f32, i32, i16, i8, u32, u16, u8, bool, ());
impl TsnTam for TsnStr { #[inline] fn tsn_tam(&self, _: &mut TsnBudget) -> usize { 40 + 2 * self.capacity() } }
impl TsnTam for TsnDate { #[inline] fn tsn_tam(&self, _: &mut TsnBudget) -> usize { 24 } }
impl TsnTam for TsnIntl { #[inline] fn tsn_tam(&self, _: &mut TsnBudget) -> usize { 64 } }
impl<F: ?Sized> TsnTam for TsnFn<F> { #[inline] fn tsn_tam(&self, _: &mut TsnBudget) -> usize { 32 } }
impl<T: TsnTam> TsnTam for Option<T> {
    const FLAT: bool = T::FLAT;
    #[inline] fn tsn_tam(&self, p: &mut TsnBudget) -> usize { match self { Some(x) => x.tsn_tam(p), None => 0 } }
}
impl<T: TsnTam> TsnTam for TsnNu<T> {
    const FLAT: bool = T::FLAT;
    #[inline] fn tsn_tam(&self, p: &mut TsnBudget) -> usize { match self { TsnNu::Val(x) => x.tsn_tam(p), _ => 0 } }
}
/// The bytes of \`n\` elements, looking at no more than 8 of them (evenly spaced) and extrapolating; \`see(i)\` gives the i-th.
#[inline]
fn tsn_sample(n: usize, p: &mut TsnBudget, mut see: impl FnMut(usize, &mut TsnBudget) -> usize) -> usize {
    let k = n.min(8).min(p.0 as usize);
    if k == 0 { return 0; }
    let mut s = 0usize;
    for j in 0..k { p.0 = p.0.saturating_sub(1); s = s.saturating_add(see(j * n / k, p)); }
    s.saturating_mul(n) / k
}
impl<T: TsnTam> TsnTam for Vec<T> {
    fn tsn_tam(&self, p: &mut TsnBudget) -> usize {
        let ownField = self.capacity() * ::std::mem::size_of::<T>();
        if T::FLAT { return ownField; }
        ownField.saturating_add(tsn_sample(self.len(), p, |i, p| self[i].tsn_tam(p)))
    }
}
impl<K: TsnKey + TsnTam, V: TsnTam> TsnTam for TsnMap<K, V> {
    fn tsn_tam(&self, p: &mut TsnBudget) -> usize {
        let ownField = self.slots.capacity() * ::std::mem::size_of::<Option<(K, V)>>()
            + self.index.capacity() * (::std::mem::size_of::<K::Idx>() + ::std::mem::size_of::<usize>() + 1);
        if K::FLAT && V::FLAT { return ownField; }
        let n = self.slots.len();
        ownField.saturating_add(tsn_sample(n, p, |i, p| match &self.slots[i] { Some((k, v)) => k.tsn_tam(p) + v.tsn_tam(p), None => 0 }))
    }
}
impl<K: TsnKey + TsnTam> TsnTam for TsnSet<K> { fn tsn_tam(&self, p: &mut TsnBudget) -> usize { self.0.tsn_tam(p) } }
macro_rules! tsn_size_tuple {
    ($($n:tt $t:ident),*) => {
        impl<$($t: TsnTam),*> TsnTam for ($($t,)*) {
            const FLAT: bool = true $(&& $t::FLAT)*;
            fn tsn_tam(&self, p: &mut TsnBudget) -> usize { 0 $(+ self.$n.tsn_tam(p))* }
        }
    };
}
tsn_size_tuple!(0 A);
tsn_size_tuple!(0 A, 1 B);
tsn_size_tuple!(0 A, 1 B, 2 C);
tsn_size_tuple!(0 A, 1 B, 2 C, 3 D);
tsn_size_tuple!(0 A, 1 B, 2 C, 3 D, 4 E);
tsn_size_tuple!(0 A, 1 B, 2 C, 3 D, 4 E, 5 G);
tsn_size_tuple!(0 A, 1 B, 2 C, 3 D, 4 E, 5 G, 6 H);
tsn_size_tuple!(0 A, 1 B, 2 C, 3 D, 4 E, 5 G, 6 H, 7 I);
/// An instance of \`T\` reached from another instance: its struct and, if visits remain, its fields.
#[inline]
pub fn tsn_tam_rc<T>(x: &::std::rc::Rc<T>, p: &mut TsnBudget, fields: impl FnOnce(&T, &mut TsnBudget) -> usize) -> usize {
    let ownField = ::std::mem::size_of::<T>() + 16;
    if p.0 == 0 { return ownField; }
    p.0 -= 1;
    ownField.saturating_add(fields(x, p))
}
/// The estimate for an exported instance (docs/language.md#exported-classes-state-across-calls): a budget of 64 visits.
pub fn tsn_size_root<T>(x: &::std::rc::Rc<T>, fields: impl FnOnce(&T, &mut TsnBudget) -> usize) -> usize {
    let mut p = TsnBudget(64);
    tsn_tam_rc(x, &mut p, fields)
}
`;

/** `TsnChildren` and `TsnTam` for a record (`fields`: the stored fields, without the literal constants). */
export function implsRecord(rs: string, r: RecTy): string[] {
  const fields = r.fields.filter((f) => f.constVal === undefined);
  return implsOf(
    rs,
    fields.map((f) => ({ ty: f.ty, acc: `self.${ident(f.name)}` })),
  );
}

/** The same for a union of records (an enum with one variant per record). */
export function implsUnion(rs: string, vars: RecTy[]): string[] {
  const arms = (body: string, empty: string) => `match self { ${vars.map((_, k) => `${rs}::V${k}(x) => ${body},`).join(' ')} #[allow(unreachable_patterns)] _ => ${empty} }`;
  return [
    `impl TsnChildren for ${rs} { fn tsn_children(&self, v: &mut dyn FnMut(usize)) { ${arms('x.tsn_children(v)', '()')} } }`,
    `impl TsnTam for ${rs} { const FLAT: bool = true ${vars.map((r) => `&& <${rustTy(r)} as TsnTam>::FLAT`).join(' ')}; fn tsn_tam(&self, p: &mut TsnBudget) -> usize { ${arms('x.tsn_tam(p)', '0')} } }`,
  ];
}

function implsOf(rs: string, fields: { ty: Ty; acc: string }[]): string[] {
  // A record only points to cycle-collector nodes through its functions (it does not hold instances: TSN045).
  const nodes = fields.filter((c) => withFn(c.ty));
  return [
    `impl TsnChildren for ${rs} { fn tsn_children(&self, ${nodes.length ? 'v' : '_'}: &mut dyn FnMut(usize)) { ${nodes.map((c) => `${c.acc}.tsn_children(v);`).join(' ')} } }`,
    `impl TsnTam for ${rs} { const FLAT: bool = true ${fields.map((c) => `&& <${rustTy(c.ty)} as TsnTam>::FLAT`).join(' ')}; fn tsn_tam(&self, ${fields.length ? 'p' : '_'}: &mut TsnBudget) -> usize { 0 ${fields.map((c) => `+ ${c.acc}.tsn_tam(p)`).join(' ')} } }`,
  ];
}
