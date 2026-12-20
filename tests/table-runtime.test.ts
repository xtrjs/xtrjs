// The Rust runtime of Table<T> (table-runtime.ts): a keyed collection of shared, versioned rows for stores. The cases
// run in one Rust binary (the prelude of a program without tables, plus TABLE_RUNTIME); each prints its name and `ok`
// or what failed.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { emit, runRust } from './support.ts';
import { TABLE_RUNTIME } from '../packages/xtrjs/src/compiler/table-runtime.ts';

const PLAIN = 'export function f(x: i32): i32 { return (x + 1) | 0; }\n';

const CASES = String.raw`
#[derive(Clone, Debug, PartialEq)]
struct Coin { id: i32, name: TsnStr, price: f64 }
fn coin(id: i32, price: f64) -> Coin { Coin { id, name: TsnStr::from_str("c"), price } }
fn ids(t: &TsnTable<i32, Coin>) -> Vec<i32> { t.iter().map(|r| r.id).collect() }
fn s(x: &str) -> TsnStr { TsnStr::from_str(x) }

/// xorshift64*: the same numbers on every run.
struct Rng(u64);
impl Rng { fn next(&mut self) -> u64 { self.0 ^= self.0 >> 12; self.0 ^= self.0 << 25; self.0 ^= self.0 >> 27; self.0.wrapping_mul(0x2545_F491_4F6C_DD1D) } }

fn order_after_remove_and_readd() {
    let mut t: TsnTable<i32, Coin> = TsnTable::new();
    for id in [1, 2, 3] { t.set(id, coin(id, id as f64)); }
    assert_eq!(ids(&t), vec![1, 2, 3]);
    assert!(t.remove(&2));
    assert!(!t.remove(&2));
    assert_eq!(ids(&t), vec![1, 3]);
    t.set(2, coin(2, 20.0));
    assert_eq!(ids(&t), vec![1, 3, 2]);
    // Replacing keeps the place.
    t.set(1, coin(1, 10.0));
    assert_eq!(ids(&t), vec![1, 3, 2]);
    assert_eq!(t.get(&1).unwrap().price, 10.0);
    assert!(t.patch_with(&3, |c| c.price = 30.0));
    assert_eq!(ids(&t), vec![1, 3, 2]);
    assert_eq!(t.size(), 3);
    assert!(t.has(&3) && !t.has(&4));
    assert!(t.get(&4).is_none());
    assert!(!t.patch_with(&4, |c| c.price = 1.0));
    assert_eq!(t.rows().iter().map(|r| r.price).collect::<Vec<_>>(), vec![10.0, 30.0, 20.0]);
}

fn patch_keeps_live_copy() {
    let mut t: TsnTable<i32, Coin> = TsnTable::new();
    t.set(1, coin(1, 1.0));
    let old = t.get(&1).unwrap();
    let v0 = old.ver();
    assert!(t.patch_with(&1, |c| c.price = 5.0));
    assert_eq!(old.price, 1.0);
    assert_eq!(old.ver(), v0);
    let new = t.get(&1).unwrap();
    assert_eq!(new.price, 5.0);
    assert!(new.ver() > v0);
    // set does not change a live copy either.
    t.set(1, coin(1, 7.0));
    assert_eq!(new.price, 5.0);
    assert_eq!(t.get(&1).unwrap().price, 7.0);
    // Nobody else holds the row: the write is in place.
    drop(old); drop(new);
    let at = { let r = t.get(&1).unwrap(); &*r as *const Coin };
    assert!(t.patch_with(&1, |c| c.price = 8.0));
    assert_eq!({ let r = t.get(&1).unwrap(); &*r as *const Coin }, at);
    // A copy taken by rows() and pick() is a snapshot too.
    let all = t.rows();
    let picked = t.pick([1, 1, 9].into_iter());
    assert_eq!(picked.len(), 2);
    t.patch_with(&1, |c| c.price = 9.0);
    t.remove(&1);
    t.clear();
    assert_eq!(all[0].price, 8.0);
    assert_eq!(picked[1].price, 8.0);
    assert_eq!(t.size(), 0);
}

fn versions() {
    let mut a: TsnTable<i32, Coin> = TsnTable::new();
    let mut b: TsnTable<i32, Coin> = TsnTable::new();
    a.set(1, coin(1, 1.0));
    let v1 = a.get(&1).unwrap().ver();
    b.set(1, coin(1, 1.0));
    let v2 = b.get(&1).unwrap().ver();
    assert!(v2 > v1, "one clock for every table of the thread");
    // The same value again, or a patch that changes nothing: a new version.
    a.set(1, coin(1, 1.0));
    let v3 = a.get(&1).unwrap().ver();
    assert!(v3 > v2);
    a.patch_with(&1, |_| {});
    let v4 = a.get(&1).unwrap().ver();
    assert!(v4 > v3);
    let r = a.get(&1).unwrap();
    assert_eq!(r.ver(), r.clone().ver());
}

fn holes_stay_bounded() {
    let mut t: TsnTable<i32, Coin> = TsnTable::new();
    for id in 0..1000 { t.set(id, coin(id, 0.0)); }
    let mut rng = Rng(0x9E37_79B9_7F4A_7C15);
    let mut next = 1000;
    let mut live: Vec<i32> = (0..1000).collect();
    let mut most = 0;
    for _ in 0..1_000_000 {
        let i = (rng.next() % live.len() as u64) as usize;
        assert!(t.remove(&live[i]));
        most = most.max(t.holes());
        live[i] = next;
        t.set(next, coin(next, 0.0));
        next += 1;
        most = most.max(t.holes());
    }
    assert_eq!(t.size(), 1000);
    assert!(most <= 4000, "{} holes", most);
    let mut a = ids(&t); a.sort();
    let mut b = live.clone(); b.sort();
    assert_eq!(a, b);
    for id in &live { assert_eq!(t.get(id).unwrap().id, *id); }
}

fn remove_never_compacts() {
    let mut t: TsnTable<i32, Coin> = TsnTable::new();
    for id in 0..100 { t.set(id, coin(id, 0.0)); }
    for id in 0..99 { t.remove(&id); }
    assert_eq!(t.holes(), 99);
    assert_eq!(ids(&t), vec![99]);
    // replace_all and clear compact.
    t.replace_all(vec![coin(5, 1.0)], |c| c.id);
    assert_eq!(t.holes(), 0);
    t.remove(&5);
    assert_eq!(t.holes(), 1);
    t.clear();
    assert_eq!(t.holes(), 0);
    assert_eq!(t.size(), 0);
    t.set(1, coin(1, 1.0));
    assert_eq!(ids(&t), vec![1]);
}

fn replace_all_and_pick() {
    let mut t: TsnTable<i32, Coin> = TsnTable::new();
    t.set(7, coin(7, 7.0));
    t.replace_all(vec![coin(2, 1.0), coin(1, 1.0), coin(2, 2.0), coin(3, 3.0), coin(1, 4.0)], |c| c.id);
    // Repeated keys: the first place, the last value.
    assert_eq!(ids(&t), vec![2, 1, 3]);
    assert_eq!(t.rows().iter().map(|r| r.price).collect::<Vec<_>>(), vec![2.0, 4.0, 3.0]);
    assert!(!t.has(&7));
    // pick: missing keys are skipped, a repeated key gives its row twice.
    let p = t.pick([3, 9, 2, 3].into_iter());
    assert_eq!(p.iter().map(|r| r.id).collect::<Vec<_>>(), vec![3, 2, 3]);
    assert_eq!(p[0].ver(), p[2].ver());
}

fn replace_with_is_replace_all() {
    // The same rows from an iterator (a store file's load): the same order, values, lookups and fresh versions.
    let rows = || vec![coin(2, 1.0), coin(1, 1.0), coin(2, 2.0), coin(3, 3.0), coin(1, 4.0)];
    let mut a: TsnTable<i32, Coin> = TsnTable::new();
    a.replace_all(rows(), |c| c.id);
    let mut t: TsnTable<i32, Coin> = TsnTable::new();
    for id in 0..10 { t.set(id, coin(id, 0.0)); }
    t.remove(&4);
    let before = t.get(&9).unwrap().ver();
    t.replace_with(rows().into_iter(), |c| c.id);
    assert_eq!(ids(&t), ids(&a));
    assert_eq!(t.rows().iter().map(|r| r.price).collect::<Vec<_>>(), vec![2.0, 4.0, 3.0]);
    assert_eq!(t.size(), 3);
    assert_eq!(t.holes(), 0);
    assert!(!t.has(&9) && !t.has(&4));
    for (id, price) in [(2, 2.0), (1, 4.0), (3, 3.0)] { assert_eq!(t.get(&id).unwrap().price, price); }
    let v = t.rows().iter().map(|r| r.ver()).collect::<Vec<_>>();
    assert!(v.iter().all(|&x| x > before));
    // A repeated key's row takes the version of when it came: 1 came last, after 3.
    assert!(t.get(&1).unwrap().ver() > t.get(&3).unwrap().ver());
    t.replace_with(::std::iter::empty(), |c| c.id);
    assert_eq!(t.size(), 0);
    t.set(5, coin(5, 1.0));
    assert_eq!(ids(&t), vec![5]);
}

fn odd_keys() {
    let mut t: TsnTable<TsnStr, i32> = TsnTable::new();
    let keys = ["", "__proto__", "constructor", "\u{1F600}", "a\u{1F600}b", "\u{1F600}\u{1F600}", "e\u{301}", "\u{e9}"];
    for (i, k) in keys.iter().enumerate() { t.set(s(k), i as i32); }
    assert_eq!(t.size(), keys.len() as i32);
    for (i, k) in keys.iter().enumerate() { assert_eq!(*t.get(&s(k)).unwrap(), i as i32, "{:?}", k); }
    // A lone surrogate is its own key.
    let lone = TsnStr::from_vec(vec![0xD83D]);
    assert!(!t.has(&lone));
    t.set(lone.clone(), 99);
    assert_eq!(*t.get(&lone).unwrap(), 99);
    assert!(t.remove(&s("")));
    assert!(!t.has(&s("")));
    assert!(t.has(&s("__proto__")));
    t.set(s(""), 100);
    assert_eq!(t.iter().map(|r| **r).collect::<Vec<_>>(), vec![1, 2, 3, 4, 5, 6, 7, 99, 100]);

    let mut n: TsnTable<i32, i32> = TsnTable::new();
    for k in [-1, i32::MIN, 0, i32::MAX, -2] { n.set(k, k); }
    for k in [-1, i32::MIN, 0, i32::MAX, -2] { assert_eq!(*n.get(&k).unwrap(), k); }
    assert!(!n.has(&1));
    assert!(n.remove(&i32::MIN));
    assert_eq!(n.iter().map(|r| **r).collect::<Vec<_>>(), vec![-1, 0, i32::MAX, -2]);

    // Number keys compare with SameValueZero: -0 is 0 and NaN is NaN.
    let mut f: TsnTable<f64, i32> = TsnTable::new();
    f.set(-0.0, 1);
    assert_eq!(*f.get(&0.0).unwrap(), 1);
    f.set(0.0, 2);
    assert_eq!(f.size(), 1);
    f.set(f64::NAN, 3);
    assert_eq!(*f.get(&f64::NAN).unwrap(), 3);
    assert!(f.remove(&-0.0));
    assert_eq!(f.size(), 1);
}

/// The comparator of the emitted code for (a, b) => b.price - a.price || a.id - b.id (JavaScript's ||: a NaN or 0
/// goes on to the next term) and its keys; and for (a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0) ||
/// a.price - b.price || b.id - a.id.
fn js_or(c: f64, next: impl FnOnce() -> f64) -> f64 { if c != 0.0 && !c.is_nan() { c } else { next() } }
fn by_price_id(a: &Coin, b: &Coin) -> f64 { js_or(b.price - a.price, || a.id as f64 - b.id as f64) }
fn by_name_price_id(a: &Coin, b: &Coin) -> f64 {
    let n = if &a.name[..] < &b.name[..] { -1.0 } else if &a.name[..] > &b.name[..] { 1.0 } else { 0.0 };
    js_or(n, || js_or(a.price - b.price, || b.id as f64 - a.id as f64))
}
fn key_price_id(x: &Coin) -> Option<(f64, i32)> { if !x.price.is_finite() { return None; } Some((x.price, x.id)) }
fn cmp_price_id(x: &(f64, i32), y: &(f64, i32)) -> ::std::cmp::Ordering { y.0.partial_cmp(&x.0).unwrap_or(::std::cmp::Ordering::Equal).then_with(|| x.1.cmp(&y.1)) }
fn key_name_price_id(x: &Coin) -> Option<(&[u16], f64, i32)> { if !x.price.is_finite() { return None; } Some((&x.name[..], x.price, x.id)) }
fn cmp_name_price_id(x: &(&[u16], f64, i32), y: &(&[u16], f64, i32)) -> ::std::cmp::Ordering {
    x.0.cmp(y.0).then_with(|| x.1.partial_cmp(&y.1).unwrap_or(::std::cmp::Ordering::Equal)).then_with(|| y.2.cmp(&x.2))
}
/// Without the unique id at the end, ties are common (few prices, few names): only the position orders them, as the
/// stable merge sort keeps them. (a, b) => b.price - a.price and (a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0).
fn by_price(a: &Coin, b: &Coin) -> f64 { b.price - a.price }
fn by_name(a: &Coin, b: &Coin) -> f64 { if &a.name[..] < &b.name[..] { -1.0 } else if &a.name[..] > &b.name[..] { 1.0 } else { 0.0 } }
fn key_price(x: &Coin) -> Option<(f64,)> { if !x.price.is_finite() { return None; } Some((x.price,)) }
fn cmp_price(x: &(f64,), y: &(f64,)) -> ::std::cmp::Ordering { y.0.partial_cmp(&x.0).unwrap_or(::std::cmp::Ordering::Equal) }
fn key_name(x: &Coin) -> Option<(&[u16],)> { Some((&x.name[..],)) }
fn cmp_name(x: &(&[u16],), y: &(&[u16],)) -> ::std::cmp::Ordering { x.0.cmp(y.0) }
fn merge_ids(rows: &[TsnRow<Coin>], cmp: fn(&Coin, &Coin) -> f64) -> Vec<i32> {
    let mut v = rows.to_vec();
    tsn_sort_try(&mut v, |a, b| -> Result<f64, ()> { Ok(cmp(&**a, &**b)) }).unwrap();
    v.iter().map(|r| r.id).collect()
}
fn random_coins(rng: &mut Rng, n: usize, finite: bool) -> Vec<TsnRow<Coin>> {
    const IDS: [i32; 6] = [i32::MIN, i32::MIN + 1, -1, 0, i32::MAX - 1, i32::MAX];
    const PRICES: [f64; 9] = [0.0, -0.0, 1.0, 1.5, -3.0, 1e300, -1e300, 5e-324, 2.0];
    const NAMES: [&str; 6] = ["a", "b", "", "\u{e9}", "\u{1F600}", "\u{FFFF}"];
    let mut t: TsnTable<i32, Coin> = TsnTable::new();
    let mut k = 0;
    while (t.size() as usize) < n {
        k += 1;
        let id = if rng.next() % 3 == 0 { IDS[(rng.next() % 6) as usize] } else { (rng.next() % 2_000_000) as i32 - 1_000_000 };
        let r = rng.next() % 40;
        let price = if !finite && r == 0 { f64::NAN } else if !finite && r == 1 { f64::INFINITY } else if !finite && r == 2 { f64::NEG_INFINITY } else { PRICES[(rng.next() % 9) as usize] };
        t.set(id, Coin { id, name: s(NAMES[(rng.next() % 6) as usize]), price });
        if k > 100 * n + 100 { break; }
    }
    t.rows()
}

fn key_sort_is_the_merge_sort() {
    let mut rng = Rng(777);
    for round in 0..40 {
        let len = [0usize, 1, 2, 5, 63, 64, 65, 200][round % 8];
        let rows = random_coins(&mut rng, len, true);
        // The whole sort: keys once per row, then (keys, position).
        let ks: Option<Vec<_>> = rows.iter().enumerate().map(|(i, r)| key_price_id(&**r).map(|k| (k, i as u32))).collect();
        let mut got = rows.clone();
        tsn_permute(&mut got, &tsn_key_order(ks.unwrap(), cmp_price_id));
        assert_eq!(got.iter().map(|r| r.id).collect::<Vec<_>>(), merge_ids(&rows, by_price_id), "price, id; {} rows", len);
        let ks: Option<Vec<_>> = rows.iter().enumerate().map(|(i, r)| key_name_price_id(&**r).map(|k| (k, i as u32))).collect();
        let mut got = rows.clone();
        tsn_permute(&mut got, &tsn_key_order(ks.unwrap(), cmp_name_price_id));
        let want = merge_ids(&rows, by_name_price_id);
        assert_eq!(got.iter().map(|r| r.id).collect::<Vec<_>>(), want, "name, price, id; {} rows", len);
        // Keys without the id, with ties: the position decides, as in the merge sort.
        let ks: Option<Vec<_>> = rows.iter().enumerate().map(|(i, r)| key_price(&**r).map(|k| (k, i as u32))).collect();
        let mut got = rows.clone();
        tsn_permute(&mut got, &tsn_key_order(ks.unwrap(), cmp_price));
        assert_eq!(got.iter().map(|r| r.id).collect::<Vec<_>>(), merge_ids(&rows, by_price), "price; {} rows", len);
        let ks: Option<Vec<_>> = rows.iter().enumerate().map(|(i, r)| key_name(&**r).map(|k| (k, i as u32))).collect();
        let mut got = rows.clone();
        tsn_permute(&mut got, &tsn_key_order(ks.unwrap(), cmp_name));
        assert_eq!(got.iter().map(|r| r.id).collect::<Vec<_>>(), merge_ids(&rows, by_name), "name; {} rows", len);
        // Top-n: the prefix of the same sort, for n of 0, within, at and beyond the buffer, beyond the length.
        for n in [0usize, 1, 2, 20, 64, 65, 100, 199, 200, 201, 1000] {
            for (key, cmp, by) in [(key_price as fn(&Coin) -> Option<(f64,)>, cmp_price as fn(&(f64,), &(f64,)) -> ::std::cmp::Ordering, by_price as fn(&Coin, &Coin) -> f64)] {
                let top = tsn_top_keys(rows.iter().map(|r| key(&**r).map(|k| (k, r))), n, cmp).unwrap();
                let want: Vec<i32> = merge_ids(&rows, by).into_iter().take(n).collect();
                assert_eq!(top.iter().map(|r| r.id).collect::<Vec<_>>(), want, "top {} of {} rows by price, ties", n, len);
            }
            let top = tsn_top_keys(rows.iter().map(|r| key_name(&**r).map(|k| (k, r))), n, cmp_name).unwrap();
            let want: Vec<i32> = merge_ids(&rows, by_name).into_iter().take(n).collect();
            assert_eq!(top.iter().map(|r| r.id).collect::<Vec<_>>(), want, "top {} of {} rows by name, ties", n, len);
            let top = tsn_top_keys(rows.iter().map(|r| key_price_id(&**r).map(|k| (k, r))), n, cmp_price_id).unwrap();
            let want: Vec<i32> = merge_ids(&rows, by_price_id).into_iter().take(n).collect();
            assert_eq!(top.iter().map(|r| r.id).collect::<Vec<_>>(), want, "top {} of {} rows", n, len);
            let top = tsn_top_keys(rows.iter().map(|r| key_name_price_id(&**r).map(|k| (k, r))), n, cmp_name_price_id).unwrap();
            let want: Vec<i32> = merge_ids(&rows, by_name_price_id).into_iter().take(n).collect();
            assert_eq!(top.iter().map(|r| r.id).collect::<Vec<_>>(), want, "top {} of {} rows, by name", n, len);
        }
    }
    // A key that is not finite: no result (the caller sorts with the real comparator), for any n but 0.
    let rows = random_coins(&mut Rng(5), 300, false);
    assert!(rows.iter().any(|r| !r.price.is_finite()));
    for n in [1usize, 20, 65, 1000] {
        assert!(tsn_top_keys(rows.iter().map(|r| key_price_id(&**r).map(|k| (k, r))), n, cmp_price_id).is_none(), "n = {}", n);
    }
    assert!(tsn_top_keys(rows.iter().map(|r| key_price_id(&**r).map(|k| (k, r))), 0, cmp_price_id).unwrap().is_empty());
}

fn memory_and_children() {
    let mut t: TsnTable<i32, Coin> = TsnTable::new();
    let empty = t.tsn_tam(&mut TsnBudget(64));
    for id in 0..1000 { t.set(id, coin(id, 0.0)); }
    let full = t.tsn_tam(&mut TsnBudget(64));
    assert!(full >= empty + 1000 * ::std::mem::size_of::<Coin>(), "{} {}", empty, full);
    let mut n = 0;
    t.tsn_children(&mut |_| n += 1);
    assert_eq!(n, 0);
    let r = t.get(&1).unwrap();
    assert!(r.tsn_tam(&mut TsnBudget(64)) >= ::std::mem::size_of::<Coin>());
}

impl TsnChildren for Coin { fn tsn_children(&self, _: &mut dyn FnMut(usize)) {} }
impl TsnTam for Coin { fn tsn_tam(&self, p: &mut TsnBudget) -> usize { self.name.tsn_tam(p) } }

fn run_cases() {
    let cases: Vec<(&str, fn())> = vec![
        ("order_after_remove_and_readd", order_after_remove_and_readd),
        ("patch_keeps_live_copy", patch_keeps_live_copy),
        ("versions", versions),
        ("holes_stay_bounded", holes_stay_bounded),
        ("remove_never_compacts", remove_never_compacts),
        ("replace_all_and_pick", replace_all_and_pick),
        ("replace_with_is_replace_all", replace_with_is_replace_all),
        ("odd_keys", odd_keys),
        ("key_sort_is_the_merge_sort", key_sort_is_the_merge_sort),
        ("memory_and_children", memory_and_children),
    ];
    ::std::panic::set_hook(Box::new(|_| {}));
    for (name, f) in cases {
        match ::std::panic::catch_unwind(f) {
            Ok(()) => println!("{} ok", name),
            Err(e) => {
                let m = e.downcast_ref::<String>().cloned().or_else(|| e.downcast_ref::<&str>().map(|s| s.to_string())).unwrap_or_default();
                println!("{} FAIL {}", name, m.replace('\n', " "));
            }
        }
    }
}
`;

const NAMES = [
  'order_after_remove_and_readd',
  'patch_keeps_live_copy',
  'versions',
  'holes_stay_bounded',
  'remove_never_compacts',
  'replace_all_and_pick',
  'replace_with_is_replace_all',
  'odd_keys',
  'key_sort_is_the_merge_sort',
  'memory_and_children',
];

let results = new Map<string, string>();

before(() => {
  const { code, diagnostics } = emit(PLAIN);
  assert.deepEqual(diagnostics, []);
  const out = runRust(`${code}\n${TABLE_RUNTIME}\n${CASES}`, 'run_cases();');
  results = new Map(out.trim().split('\n').map((l) => {
    const [name, ...rest] = l.split(' ');
    return [name, rest.join(' ')];
  }));
});

for (const name of NAMES) {
  test(`table runtime: ${name.replaceAll('_', ' ')}`, () => {
    assert.equal(results.get(name), 'ok');
  });
}

test('a program without tables emits no table runtime', () => {
  const { code } = emit(PLAIN);
  assert.ok(!code.includes('TsnTable'));
  assert.ok(!code.includes('TsnRow'));
});
