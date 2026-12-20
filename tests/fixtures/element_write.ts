// Writing inside an element of a collection field (`this.#rows[i].b = v`, `this.#ll[i][j] += v`): the field's borrow
// is taken right at the write, after the index and the value (fields.ts, deferred borrows). Without a proven index,
// out of range is the Hermes TypeError, thrown where JavaScript throws it: after the value for `=`, before it for a
// compound assignment, `++` and `??=` (which read first). It was Rust that did not compile: the index check read
// the borrow before the line that takes it (tests/element-write.test.ts).

type Row = { a: f64; b: f64; n: i32; s: string; o?: f64; f: boolean };
type Holder = { rows: Row[] };

class Inner {
  rows: Row[] = [];
}

function mk(a: f64): Row {
  return { a, b: 0, n: 0, s: 's', o: undefined, f: false };
}

function rowText(r: Row): string {
  const o: string = r.o === undefined ? 'u' : `${r.o}`;
  return `${r.a}/${r.b}/${r.n}/${r.s}/${o}/${r.f}`;
}

export class Rows {
  #rows: Row[] = [];
  #ll: f64[][] = [];
  #il: i32[][] = [];
  #grid: Row[][] = [];
  #cube: f64[][][] = [];
  #h: Holder = { rows: [] };
  #in: Inner = new Inner();
  #k: i32 = 0;
  #idx: i32[] = [0, 1, 5, -1];
  #log: string[] = [];
  constructor(n: i32) {
    for (let i: i32 = 0; i < n; i++) {
      this.#rows.push(mk(i + 1));
      this.#ll.push([i + 0.5]);
      this.#il.push([i]);
      this.#grid.push([mk(i + 30)]);
      this.#cube.push([[i + 40]]);
      this.#h.rows.push(mk(i + 10));
      this.#in.rows.push(mk(i + 20));
    }
  }
  // A value and an index with side effects on another field, and a value that reads the field.
  note(v: f64): f64 {
    this.#log.push(`v${v}`);
    return v;
  }
  at(i: i32): i32 {
    this.#log.push(`i${i}`);
    return i;
  }
  size(): f64 {
    return this.#rows.length;
  }

  setLit(v: f64): void {
    this.#rows[0].b = v;
  }
  setVar(i: i32, v: f64): void {
    this.#rows[i].b = v;
  }
  setF64(i: f64, v: f64): void {
    this.#rows[i].b = v;
  }
  addLit(v: f64): void {
    this.#rows[0].b -= v;
  }
  addVar(i: i32, v: f64): void {
    this.#rows[i].b += v;
  }
  mulVar(i: i32, v: f64): void {
    this.#rows[i].b *= v;
  }
  incVar(i: i32): void {
    this.#rows[i].b++;
  }
  decPre(i: i32): void {
    --this.#rows[i].b;
  }
  incValue(i: i32): f64 {
    return this.#rows[i].b++;
  }
  incN(i: i32): void {
    this.#rows[i].n++;
  }
  orN(i: i32, v: i32): void {
    this.#rows[i].n |= v;
  }
  optFill(i: i32, v: f64): void {
    this.#rows[i].o ??= v;
  }
  optSet(i: i32, v: f64): void {
    this.#rows[i].o = v;
  }
  flagOr(i: i32): void {
    this.#rows[i].f ||= true;
  }
  flagAnd(i: i32): void {
    this.#rows[i].f &&= false;
  }
  strSet(i: i32): void {
    this.#rows[i].s = 'z';
  }
  strAdd(i: i32): void {
    this.#rows[i].s += 'z';
  }
  holder(i: i32, v: f64): void {
    this.#h.rows[i].b = v;
  }
  holderAdd(i: i32, v: f64): void {
    this.#h.rows[i].b += v;
  }
  inner(i: i32, v: f64): void {
    this.#in.rows[i].b = v;
  }
  sameLit(): void {
    this.#rows[0].b = this.#rows[1].a;
  }
  sameVar(i: i32, j: i32): void {
    this.#rows[i].b = this.#rows[j].a;
  }
  sameAdd(i: i32): void {
    this.#rows[i].b += this.#rows[i].a;
  }
  valueCall(i: i32, v: f64): void {
    this.#rows[i].b = this.note(v);
  }
  valueCallAdd(i: i32, v: f64): void {
    this.#rows[i].b += this.note(v);
  }
  valueReads(i: i32): void {
    this.#rows[i].b = this.size();
  }
  indexCall(i: i32, v: f64): void {
    this.#rows[this.at(i)].b = this.note(v);
  }
  indexCallAdd(i: i32, v: f64): void {
    this.#rows[this.at(i)].b += this.note(v);
  }
  indexStep(v: f64): void {
    this.#rows[this.#k++].b = v;
  }
  checked(i: i32, v: f64): void {
    this.#rows[i]!.b = v;
  }
  checkedAdd(i: i32, v: f64): void {
    this.#rows[i]!.b += v;
  }
  proven(i: i32, v: f64): void {
    if (i >= 0 && i < this.#rows.length) this.#rows[i].b = v;
  }
  provenAdd(i: i32, v: f64): void {
    if (i >= 0 && i < this.#rows.length) this.#rows[i].b += v;
  }
  nested(i: i32, j: i32, v: f64): void {
    this.#ll[i][j] = v;
  }
  nestedAdd(i: i32, j: i32, v: f64): void {
    this.#ll[i][j] += v;
  }
  nestedInc(i: i32, j: i32): void {
    this.#ll[i][j]++;
  }
  nestedI32(i: i32, j: i32, v: i32): void {
    this.#il[i][j] = v;
  }
  // Two levels: out of range at the first one, JavaScript throws while evaluating the target, before the value;
  // at the second one, when writing, after it.
  gridSet(i: i32, j: i32, v: f64): void {
    this.#grid[i][j].b = this.note(v);
  }
  gridAdd(i: i32, j: i32, v: f64): void {
    this.#grid[i][j].b += this.note(v);
  }
  gridInc(i: i32, j: i32): void {
    this.#grid[i][j].b++;
  }
  cubeSet(i: i32, j: i32, v: f64): void {
    this.#cube[i][j][0] = v;
  }
  // Indices that read collection fields themselves (the same one or another).
  last(v: f64): void {
    this.#rows[this.#rows.length - 1].b = v;
  }
  fromEnd(i: i32): void {
    this.#rows[this.#rows.length - 1 - i].b = 5;
  }
  viaIdx(i: i32): void {
    this.#rows[this.#idx[i & 3]!].b += 1;
  }
  listViaIdx(i: i32): void {
    this.#ll[this.#idx[i & 3]!][0] = 5;
  }
  incViaIdx(i: i32): void {
    this.#rows[this.#idx[i & 3]!].b++;
  }
  fillViaIdx(i: i32): void {
    this.#rows[this.#idx[i & 3]!].o ??= 4;
  }
  // Two levels (an unproven outer index must be side-effect free: TSN135 otherwise; asserted here).
  bothLevels(i: i32, j: i32): void {
    this.#grid[i]![this.#rows.length - 1 - j].b = 5;
  }
  bothAdd(i: i32, j: i32): void {
    this.#grid[this.#idx[i & 3]!]![j].b += 1;
  }
  cubeAdd(i: i32, j: i32, v: f64): void {
    this.#cube[i][j][0] += v;
  }
  text(): string {
    const rs: string[] = this.#rows.map((r) => rowText(r));
    const hs: string[] = this.#h.rows.map((r) => rowText(r));
    const ins: string[] = this.#in.rows.map((r) => rowText(r));
    const ll: string[] = this.#ll.map((r) => r.join(','));
    const il: string[] = this.#il.map((r) => r.join(','));
    const grid: string[] = this.#grid.map((r) => r.map((x) => rowText(x)).join(','));
    const cube: string[] = this.#cube.map((r) => r.map((x) => x.join(',')).join('/'));
    return `${rs.join(';')} | ${hs.join(';')} | ${ins.join(';')} | ${ll.join(';')} | ${il.join(';')} | ${grid.join(';')} | ${cube.join(';')} | ${this.#k} | [${this.#log.join(',')}]`;
  }
}

// testCase(what, n, i, j): a Rows of n rows, the form `what` with indices i and j; its state afterwards, or the
// TypeError and the state (what ran before the error).
export function testCase(what: i32, n: i32, i: i32, j: i32): string {
  const b = new Rows(n);
  let r = '';
  try {
    if (what === 0) b.setLit(7);
    else if (what === 1) b.setVar(i, 7);
    else if (what === 2) b.setF64(i, 7);
    else if (what === 3) b.addLit(2);
    else if (what === 4) b.addVar(i, 2);
    else if (what === 5) b.mulVar(i, 3);
    else if (what === 6) b.incVar(i);
    else if (what === 7) b.decPre(i);
    else if (what === 8) r = `${b.incValue(i)}`;
    else if (what === 9) b.incN(i);
    else if (what === 10) b.orN(i, 6);
    else if (what === 11) b.optFill(i, 4);
    else if (what === 12) b.optSet(i, 4);
    else if (what === 13) b.flagOr(i);
    else if (what === 14) b.flagAnd(i);
    else if (what === 15) b.strSet(i);
    else if (what === 16) b.strAdd(i);
    else if (what === 17) b.holder(i, 7);
    else if (what === 18) b.holderAdd(i, 2);
    else if (what === 19) b.inner(i, 7);
    else if (what === 20) b.sameLit();
    else if (what === 21) b.sameVar(i, j);
    else if (what === 22) b.sameAdd(i);
    else if (what === 23) b.valueCall(i, 7);
    else if (what === 24) b.valueCallAdd(i, 2);
    else if (what === 25) b.valueReads(i);
    else if (what === 26) b.indexCall(i, 7);
    else if (what === 27) b.indexCallAdd(i, 2);
    else if (what === 28) {
      for (let k: i32 = 0; k < i; k++) b.indexStep(7);
    } else if (what === 29) b.checked(i, 7);
    else if (what === 30) b.checkedAdd(i, 2);
    else if (what === 31) b.proven(i, 7);
    else if (what === 32) b.provenAdd(i, 2);
    else if (what === 33) b.nested(i, j, 7);
    else if (what === 34) b.nestedAdd(i, j, 2);
    else if (what === 35) b.nestedInc(i, j);
    else if (what === 36) b.nestedI32(i, j, 7);
    else if (what === 37) b.gridSet(i, j, 7);
    else if (what === 38) b.gridAdd(i, j, 2);
    else if (what === 39) b.gridInc(i, j);
    else if (what === 40) b.cubeSet(i, j, 7);
    else if (what === 41) b.cubeAdd(i, j, 2);
    else if (what === 42) b.last(7);
    else if (what === 43) b.fromEnd(i);
    else if (what === 44) b.viaIdx(i);
    else if (what === 45) b.listViaIdx(i);
    else if (what === 46) b.incViaIdx(i);
    else if (what === 47) b.fillViaIdx(i);
    else if (what === 48) b.bothLevels(i, j);
    else if (what === 49) b.bothAdd(i, j);
    return `${r} | ${b.text()}`;
  } catch (e) {
    return e instanceof TypeError ? `TypeError: ${e.message} | ${b.text()}` : 'other';
  }
}
