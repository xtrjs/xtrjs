// Chains that follow a borrowed element of a collection field: `this.m.get(k)?.length`, `this.m.get(k)!.length`,
// `this.m.get(k)?.forEach(…)`, `?.push`/`!.push`, `this.xs.at(i)?.length`… The element is a reference into the
// field: the field's borrow must live while it is used (before, it did not compile: E0597). tests/fields-chain.test.ts.
type R = { m: Map<string, f64[]>; n: f64 };

class Groups {
  m: Map<string, f64[]> = new Map<string, f64[]>();
  xs: f64[][] = [];
  r: R = { m: new Map<string, f64[]>(), n: 0 };
  rs: R[] = [];

  add(k: string, v: f64): void {
    if (!this.m.has(k)) this.m.set(k, []);
    this.m.get(k)!.push(v);
  }
  lenOpt(k: string): i32 {
    return this.m.get(k)?.length ?? -1;
  }
  lenNonNull(k: string): i32 {
    return this.m.get(k)!.length;
  }
  sum(k: string): f64 {
    let s = 0;
    this.m.get(k)?.forEach((v) => {
      s += v;
    });
    return s;
  }
  putOpt(k: string, v: f64): void {
    this.m.get(k)?.push(v);
  }
  putNonNull(k: string, v: f64): void {
    this.m.get(k)!.push(v);
  }
  first(k: string): f64 {
    return this.m.get(k)?.[0] ?? -1;
  }
  inCondition(k: string): i32 {
    let n: i32 = 0;
    if ((this.m.get(k)?.length ?? 0) > 1) n = 10;
    if (this.m.get(k)!.length > 0) this.m.delete(k);
    return (n + (this.m.has(k) ? 1 : 0)) | 0;
  }
  // An Array field of arrays: at() gives the inner array (borrowed).
  lenAt(i: i32): i32 {
    return this.xs.at(i)?.length ?? -1;
  }
  lenFind(): i32 {
    return this.xs.find((x) => x.length > 1)?.length ?? -1;
  }
  // A Map inside a record field and inside the records of an Array field.
  lenRecord(k: string): i32 {
    this.r.m.set(k, [1, 2, 3]);
    this.r.m.get(k)!.push(4);
    this.r.m.get(k)?.push(5);
    return ((this.r.m.get(k)?.length ?? -1) + this.r.m.get(k)!.length) | 0;
  }
  lenRecords(k: string): i32 {
    this.rs.push({ m: new Map<string, f64[]>(), n: 1 });
    if (this.rs.length === 0) return -1;
    this.rs[0].m.set(k, [1]);
    this.rs[0].m.get(k)?.push(2);
    return this.rs[0].m.get(k)?.length ?? -1;
  }
}

// The whole element: argument, spread, iterable of a for … of.
function sumAll(xs: f64[]): f64 {
  let s = 0;
  for (const x of xs) s += x;
  return s;
}

function integer(g: Groups, k: string): f64 {
  let s = sumAll(g.m.get(k)!) + sumAll([0.5, ...g.m.get(k)!]) + f64([...g.m.get(k)!].length);
  for (const v of g.m.get(k)!) s += v * 1000;
  for (const [i, v] of g.m.get(k)!.entries()) s += v * f64(i);
  return s;
}

function fromOutside(g: Groups, k: string): i32 {
  g.m.get(k)?.push(7);
  g.m.get(k)!.push(8);
  let s = 0;
  g.m.get(k)?.forEach((v) => {
    s += v;
  });
  return ((g.m.get(k)?.length ?? -1) + g.m.get(k)!.length + i32(s)) | 0;
}

export function strings(ks: string[]): string {
  const g = new Groups();
  ks.forEach((k, i) => g.add(k, f64(i)));
  let out = '';
  for (const k of ['a', 'b', 'zz']) {
    out += `${k}:${g.lenOpt(k)} ${g.sum(k)} ${g.first(k)};`;
    g.putOpt(k, 100);
  }
  if (g.m.has('a')) {
    g.putNonNull('a', 5);
    out += ` ${g.lenNonNull('a')}`;
    out += ` d${fromOutside(g, 'a')}`;
    out += ` e${integer(g, 'a')}`;
    out += ` c${g.inCondition('a')}`;
  }
  g.xs.push([1], [2, 3]);
  out += ` ${g.lenAt(0)} ${g.lenAt(-1)} ${g.lenAt(5)} ${g.lenFind()}`;
  out += ` ${g.lenRecord('q')} ${g.lenRecords('w')}`;
  const other = g;
  out += ` ${other.m.get('b')?.length ?? -1}`;
  return out;
}
