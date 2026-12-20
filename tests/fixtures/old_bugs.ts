// Three compiler bugs that predated the stores (tests/old-bugs.test.ts).
type R = { a: f64; b: f64 };
type Row = { a: f64; n: i32 };

// An element of an array that is inside a Map (`m.get(k)!`, which can throw): it did not compile (E0308).
export function inMap(op: i32, k: i32, i: i32): string {
  try {
    const m = new Map<i32, f64[]>();
    m.set(1, [1, 2, 3]);
    if (op === 0) m.get(k)![i] += 10;
    if (op === 1) m.get(k)![i] = 10;
    if (op === 2) m.get(k)![i]++;
    if (op === 3) --m.get(k)![i];
    let out = '';
    for (const x of m.get(1)!) out += `${x},`;
    return out;
  } catch (e) {
    return e instanceof Error ? `${e.name}: ${e.message}` : '?';
  }
}

// The same without a try: the throw is a `return`.
export function inMapNoTry(i: i32, v: f64): f64 {
  const m = new Map<i32, f64[]>();
  m.set(1, [1, 2, 3]);
  m.get(1)![i] += v;
  return (m.get(1)![i] ?? -1) + m.get(1)!.length * 100;
}

// Both indices out of range: JavaScript fails reading `rs[j].a`, before writing `rs[i].b`.
export function bothOut(i: i32, j: i32): string {
  try {
    const rs: R[] = [{ a: 1, b: 2 }];
    rs[i].b = rs[j].a;
    return `ok ${rs[0].b}`;
  } catch (e) {
    return e instanceof Error ? `${e.name}: ${e.message}` : '?';
  }
}

// `++` and `--` on a field of a row found with an index that reads the same collection field (`+=` was accepted).
class Rows {
  #rows: Row[] = [{ a: 1, n: 5 }, { a: 2, n: 7 }];
  step(what: i32, back: i32): string {
    if (what === 0) this.#rows[this.#rows.length - back].a++;
    if (what === 1) --this.#rows[this.#rows.length - back].a;
    if (what === 2) this.#rows[this.#rows.length - back].n++;
    let value: f64 = -100;
    if (what === 3) value = this.#rows[this.#rows.length - back].a++;
    if (what === 4) value = ++this.#rows[this.#rows.length - back].a;
    if (what === 5) value = this.#rows[this.#rows.length - back].n--;
    let out = `${value}`;
    for (const r of this.#rows) out += `;${r.a},${r.n}`;
    return out;
  }
}
export function increment(what: i32, back: i32): string {
  try {
    return new Rows().step(what, back);
  } catch (e) {
    return e instanceof Error ? `${e.name}: ${e.message}` : '?';
  }
}
