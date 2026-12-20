// Table<T> (docs/store.md, "Tables: keyed rows"): the Rust runtime of a keyed collection of
// rows, emitted only by programs that use a table (a program without tables emits the same Rust as before).
//
// A row is an immutable shared value with a version: `TsnRow<T>` is an Rc of { version, value }. Reading a row (get,
// pick, rows) clones the Rc, so what was read survives any later change to the table, as the frozen object does in the
// JS twin. `patch_with` writes in place when nobody else holds the row and copies it otherwise (copy-on-write); `set`
// and `patch_with` always give the row a new version from one clock per thread, so a version alone identifies a row state
// across every table of the thread (the bridge caches JS objects by it).
//
// The layout is TsnMap's (emit.ts): slots in insertion order, a hole (None) where a row was removed, an index from the
// key (SameValueZero, through TsnKey and its seeded hasher) to its slot. Replacing a row keeps its slot; a key put back after a
// removal goes at the end. `remove` is O(1) and never compacts: compaction happens in `set` when the slots are full
// (the Vec would reallocate) and at least half of them are holes, so it is paid by the pushes (amortized O(1)) and the
// Vec only grows while more than half of its slots hold rows; `replace_all` and `clear` start over without holes.
export const TABLE_RUNTIME = `
// ---- Table<T>: shared versioned rows by key (table-runtime.ts) ----

thread_local! {
    /// The version clock of the thread's tables: every set and patch takes the next value.
    static TSN_TABLE_CLOCK: ::std::cell::Cell<u64> = const { ::std::cell::Cell::new(0) };
}
#[inline]
fn tsn_table_tick() -> u64 { TSN_TABLE_CLOCK.with(|c| { let v = c.get() + 1; c.set(v); v }) }

pub struct TsnRowBox<T> { ver: u64, val: T }
/// A row read from a table: cloning it shares it; it derefs to the record.
pub struct TsnRow<T>(::std::rc::Rc<TsnRowBox<T>>);
impl<T> TsnRow<T> {
    #[inline] fn fresh(val: T) -> TsnRow<T> { TsnRow(::std::rc::Rc::new(TsnRowBox { ver: tsn_table_tick(), val })) }
    /// The version of this state of the row (unique among the thread's tables).
    #[inline] pub fn ver(&self) -> u64 { self.0.ver }
}
impl<T> Clone for TsnRow<T> { #[inline] fn clone(&self) -> Self { TsnRow(self.0.clone()) } }
impl<T> ::std::ops::Deref for TsnRow<T> { type Target = T; #[inline] fn deref(&self) -> &T { &self.0.val } }
impl<T: ::std::fmt::Debug> ::std::fmt::Debug for TsnRow<T> {
    fn fmt(&self, f: &mut ::std::fmt::Formatter<'_>) -> ::std::fmt::Result { self.0.val.fmt(f) }
}

pub struct TsnTable<K: TsnKey, T> {
    slots: Vec<Option<(K, TsnRow<T>)>>,
    index: TsnIndex<K>,
    /// The None slots.
    holes: usize,
}
impl<K: TsnKey, T> TsnTable<K, T> {
    pub fn new() -> Self { TsnTable { slots: Vec::new(), index: TsnIndex::<K>::default(), holes: 0 } }
    pub fn size(&self) -> i32 { self.index.len() as i32 }
    pub fn has(&self, k: &K) -> bool { self.index.contains_key(&k.clone().tsn_idx()) }
    pub fn get(&self, k: &K) -> Option<TsnRow<T>> {
        match self.index.get(&k.clone().tsn_idx()) {
            Some(&i) => self.slots[i].as_ref().map(|e| e.1.clone()),
            None => None,
        }
    }
    /// A key that is already present keeps its slot (the row is replaced: a copy someone holds keeps the old one);
    /// a new key goes at the end.
    pub fn set(&mut self, k: K, v: T) {
        let b = k.clone().tsn_idx();
        if let Some(&i) = self.index.get(&b) {
            if let Some(e) = self.slots[i].as_mut() {
                match ::std::rc::Rc::get_mut(&mut e.1 .0) {
                    Some(r) => { r.val = v; r.ver = tsn_table_tick(); }
                    None => e.1 = TsnRow::fresh(v),
                }
            }
            return;
        }
        if self.slots.len() == self.slots.capacity() && self.holes > 0 && self.holes * 2 >= self.slots.len() { self.compact(); }
        self.index.insert(b, self.slots.len());
        self.slots.push(Some((k.tsn_norm(), TsnRow::fresh(v))));
    }
    pub fn remove(&mut self, k: &K) -> bool {
        match self.index.remove(&k.clone().tsn_idx()) {
            Some(i) => { self.slots[i] = None; self.holes += 1; true }
            None => false,
        }
    }
    pub fn clear(&mut self) {
        self.index.clear();
        self.slots.clear();
        self.holes = 0;
    }
    /// The rows of \`rows\` in their order; a repeated key keeps its first place and its last value.
    pub fn replace_all(&mut self, rows: Vec<T>, key: impl Fn(&T) -> K) { self.replace_with(rows.into_iter(), key) }
    /// replace_all from an iterator of the rows (a store file's, built as they are placed, without a Vec of them first).
    /// After clear() there are no holes, so each row takes one lookup in the index (set's would be two).
    pub fn replace_with(&mut self, rows: impl Iterator<Item = T>, key: impl Fn(&T) -> K) {
        self.clear();
        let n = rows.size_hint().0;
        self.slots.reserve(n);
        self.index.reserve(n);
        for v in rows {
            let k = key(&v);
            match self.index.entry(k.clone().tsn_idx()) {
                ::std::collections::hash_map::Entry::Occupied(e) => {
                    // A repeated key: its first place, this row (as set gives it: a fresh version).
                    if let Some(s) = self.slots[*e.get()].as_mut() { s.1 = TsnRow::fresh(v); }
                }
                ::std::collections::hash_map::Entry::Vacant(e) => {
                    e.insert(self.slots.len());
                    self.slots.push(Some((k.tsn_norm(), TsnRow::fresh(v))));
                }
            }
        }
    }
    /// The rows of the keys that are present, in the order of the keys (a repeated key gives its row again).
    pub fn pick(&self, ks: impl Iterator<Item = K>) -> Vec<TsnRow<T>> { ks.filter_map(|k| self.get(&k)).collect() }
    pub fn rows(&self) -> Vec<TsnRow<T>> {
        let mut r = Vec::with_capacity(self.index.len());
        r.extend(self.iter().cloned());
        r
    }
    /// rows()[r] without the other rows (r: positions among the rows, as \`tsn_range\` of size() gives them).
    pub fn rows_in(&self, r: ::std::ops::Range<usize>) -> Vec<TsnRow<T>> {
        if self.holes == 0 { return self.slots[r].iter().flatten().map(|e| e.1.clone()).collect(); }
        self.iter().skip(r.start).take(r.len()).cloned().collect()
    }
    pub fn iter(&self) -> impl Iterator<Item = &TsnRow<T>> { self.slots.iter().flatten().map(|e| &e.1) }
    /// Removed slots not yet compacted.
    pub fn holes(&self) -> usize { self.holes }
    /// Drops the holes and moves each position in the index to its new slot, without hashing a key again.
    fn compact(&mut self) {
        let mut to: Vec<u32> = Vec::with_capacity(self.slots.len());
        let mut n = 0u32;
        for s in &self.slots { to.push(n); if s.is_some() { n += 1; } }
        for i in self.index.values_mut() { *i = to[*i] as usize; }
        self.slots.retain(|s| s.is_some());
        self.holes = 0;
    }
}
impl<K: TsnKey, T: Clone> TsnTable<K, T> {
    /// Changes a row: in place if nobody else holds it, on a copy otherwise. False if the key is not present.
    /// The closure only assigns values already computed (the compiler evaluates them first, in source order, also
    /// when the key is not present, as JavaScript evaluates the literal before patch runs): it cannot fail.
    pub fn patch_with(&mut self, k: &K, f: impl FnOnce(&mut T)) -> bool {
        let i = match self.index.get(&k.clone().tsn_idx()) { Some(&i) => i, None => return false };
        let e = match self.slots[i].as_mut() { Some(e) => e, None => return false };
        match ::std::rc::Rc::get_mut(&mut e.1 .0) {
            Some(r) => { f(&mut r.val); r.ver = tsn_table_tick(); }
            None => { let mut v = e.1 .0.val.clone(); f(&mut v); e.1 = TsnRow::fresh(v); }
        }
        true
    }
}
impl<K: TsnKey + ::std::fmt::Debug, T: ::std::fmt::Debug> ::std::fmt::Debug for TsnTable<K, T> {
    fn fmt(&self, f: &mut ::std::fmt::Formatter<'_>) -> ::std::fmt::Result { f.debug_map().entries(self.slots.iter().flatten().map(|e| (&e.0, &e.1))).finish() }
}

/// Stable merge sort of any Vec with a comparator that can throw: tsn_sort_list_try (emit.ts) for any error type. On an
/// error it returns at once and \`v\` is unchanged. The reference of the sorts over keys in tests/table-runtime.test.ts.
fn tsn_sort_try<X, E>(v: &mut Vec<X>, mut cmp: impl FnMut(&X, &X) -> Result<f64, E>) -> Result<(), E> {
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
    let mut old: Vec<Option<X>> = ::std::mem::take(v).into_iter().map(Some).collect();
    v.extend(p.into_iter().map(|i| old[i].take().unwrap()));
    Ok(())
}

/// A sort over keys (table-emit.ts, \`keyOrder\`): \`ks\` holds the keys of each element, read once, and its position. The
/// order of the positions, by \`cmp\` and then by position: what the stable merge sort gives with the comparator the
/// keys come from, without dereferencing an element per comparison.
pub fn tsn_key_order<K>(mut ks: Vec<(K, u32)>, cmp: impl Fn(&K, &K) -> ::std::cmp::Ordering) -> Vec<u32> {
    ks.sort_unstable_by(|x, y| cmp(&x.0, &y.0).then(x.1.cmp(&y.1)));
    ks.into_iter().map(|x| x.1).collect()
}

/// Puts the elements of \`v\` in the order of the positions \`p\` (a permutation of 0..v.len()), moving them.
pub fn tsn_permute<X>(v: &mut Vec<X>, p: &[u32]) {
    let mut old: Vec<Option<X>> = ::std::mem::take(v).into_iter().map(Some).collect();
    v.extend(p.iter().map(|&i| old[i as usize].take().unwrap()));
}

/// The first \`n\` rows of a sort over keys (sort(cmp).slice(0, n) with a key order): each item is the keys of a row
/// and the row, in the table's order, or None for a key the keys cannot order (then None: the caller sorts with the
/// comparator). Ties keep the input order: keys are ordered with their positions, a total order. The rows that may
/// still be in the result wait unsorted in a buffer of up to 2n; when it is full, the n first are selected
/// (select_nth_unstable) and the n-th is the bar a later row must go before. One comparison per rejected row, and O(1)
/// amortised per row that enters, also when every row does (rows inserted in the order of the key). Only the rows
/// kept are cloned.
pub fn tsn_top_keys<'a, T: 'a, K>(it: impl Iterator<Item = Option<(K, &'a TsnRow<T>)>>, n: usize, cmp: impl Fn(&K, &K) -> ::std::cmp::Ordering) -> Option<Vec<TsnRow<T>>> {
    if n == 0 { return Some(Vec::new()); }
    let total = |x: &((K, u32), &TsnRow<T>), y: &((K, u32), &TsnRow<T>)| cmp(&x.0 .0, &y.0 .0).then(x.0 .1.cmp(&y.0 .1));
    let cap = n.saturating_mul(2);
    let mut buf: Vec<((K, u32), &TsnRow<T>)> = Vec::new();
    let mut bar = false;
    for (i, x) in it.enumerate() {
        let (k, r) = x?;
        // A row ties with the bar or goes after it: it comes later than the bar, so it is out.
        if bar && cmp(&k, &buf[n - 1].0 .0) != ::std::cmp::Ordering::Less { continue; }
        buf.push(((k, i as u32), r));
        if buf.len() == cap {
            buf.select_nth_unstable_by(n - 1, total);
            buf.truncate(n);
            bar = true;
        }
    }
    buf.sort_unstable_by(total);
    buf.truncate(n);
    Some(buf.into_iter().map(|x| x.1.clone()).collect())
}

// Estimated size (memory.ts) and cycle traversal (classes.ts). A row counts whole wherever it is seen: shared rows
// may be counted twice, which only makes collection earlier.
impl<T: TsnTam> TsnTam for TsnRow<T> {
    fn tsn_tam(&self, p: &mut TsnBudget) -> usize { 2 * ::std::mem::size_of::<usize>() + ::std::mem::size_of::<TsnRowBox<T>>() + self.0.val.tsn_tam(p) }
}
impl<K: TsnKey + TsnTam, T: TsnTam> TsnTam for TsnTable<K, T> {
    fn tsn_tam(&self, p: &mut TsnBudget) -> usize {
        let own = self.slots.capacity() * ::std::mem::size_of::<Option<(K, TsnRow<T>)>>()
            + self.index.capacity() * (::std::mem::size_of::<K::Idx>() + ::std::mem::size_of::<usize>() + 1)
            + self.index.len() * (2 * ::std::mem::size_of::<usize>() + ::std::mem::size_of::<TsnRowBox<T>>());
        if K::FLAT && T::FLAT { return own; }
        own.saturating_add(tsn_sample(self.slots.len(), p, |i, p| match &self.slots[i] { Some((k, r)) => k.tsn_tam(p) + r.0.val.tsn_tam(p), None => 0 }))
    }
}
impl<T: TsnChildren> TsnChildren for TsnRow<T> { fn tsn_children(&self, v: &mut dyn FnMut(usize)) { self.0.val.tsn_children(v); } }
impl<K: TsnKey, T: TsnChildren> TsnChildren for TsnTable<K, T> {
    fn tsn_children(&self, v: &mut dyn FnMut(usize)) { for e in self.slots.iter().flatten() { e.1.tsn_children(v); } }
}
`;

let USED = false;

/** A table is used: the program gets TABLE_RUNTIME. */
export function useTable() {
  USED = true;
}

export function resetTable() {
  USED = false;
}

/** The table runtime, if the program uses a table (otherwise its Rust is the same as without this file). */
export function pendingTable(): string[] {
  return USED ? [TABLE_RUNTIME] : [];
}
