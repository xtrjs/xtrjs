// Borrows: a local variable that names an element or a part of another object (`const r = rows[i]`), as in JS
// (the same object, not a copy). tests/borrows.test.ts compares each function with Node.
type P = { x: f64; y: f64 };
type Row = { id: i32; total: f64; pts: P[]; name: string };
type Boxed = { min: P; max: P; rows: Row[] };

function row(i: i32): Row {
  return { id: i, total: 0, pts: [{ x: f64(i), y: 1 }, { x: 2, y: f64(i) * 3 }], name: `f${i}` };
}

function sum(ps: P[]): f64 {
  let s: f64 = 0;
  for (const p of ps) s += p.x + p.y;
  return s;
}

function moves(p: P, d: f64): void {
  p.x += d;
}

// Reading through a borrowed element.
export function reads(n: i32): f64[] {
  const rows: Row[] = [];
  for (let i: i32 = 0; i < n; i++) rows.push(row(i));
  const out: f64[] = [];
  for (let i: i32 = 0; i < rows.length; i++) {
    const r = rows[i];
    if (r.pts.length === 0) continue;
    const p0 = r.pts[0];
    out.push(f64(r.id), f64(r.pts.length), p0.x + p0.y, sum(r.pts), f64(r.name.length));
  }
  // After the borrow, the array can be changed.
  rows.push(row(9));
  out.push(f64(rows.length));
  return out;
}

// Writing through the borrow: the change is seen in the array (the same object).
export function writes(n: i32): f64[] {
  const rows: Row[] = [];
  for (let i: i32 = 0; i < n; i++) rows.push(row(i));
  for (let i: i32 = 0; i < rows.length; i++) {
    const r = rows[i];
    r.total += 10;
    r.total *= 2;
    r.pts.push({ x: r.total, y: -1 });
    if (r.pts.length === 0) continue;
    const q = r.pts[0];
    q.y = 100;
    moves(q, 0.5);
    r.name += '!';
  }
  const out: f64[] = [];
  for (const r of rows) out.push(r.total, f64(r.pts.length), r.pts[0].x, r.pts[0].y, r.pts[(r.pts.length - 1) | 0].x, f64(r.name.length));
  return out;
}

// A borrow of a parameter: the function changes it (the caller sees the change).
function raise(c: Boxed, d: f64): void {
  const m = c.min;
  m.x += d;
  if (c.rows.length === 0) return;
  const f = c.rows[0];
  f.total = d;
}

export function parameter(d: f64): f64[] {
  const c: Boxed = { min: { x: 1, y: 2 }, max: { x: 3, y: 4 }, rows: [row(1), row(2)] };
  raise(c, d);
  raise(c, d);
  const mx = c.max;
  return [c.min.x, c.min.y, c.rows[0].total, c.rows[1].total, mx.x + mx.y];
}

// Borrows of Map.get(k)! and a.at(i)!, and a borrow of a borrow.
export function parts(n: i32): f64[] {
  const m = new Map<i32, Row>();
  for (let i: i32 = 0; i < n; i++) m.set(i, row(i));
  const out: f64[] = [];
  for (let i: i32 = 0; i < n; i++) {
    const f = m.get(i)!;
    f.total = f64(i) + 0.25;
    const pts = f.pts;
    const n = pts.length;
    const last = pts.at(-1)!;
    last.x = -last.x;
    out.push(f.total, f64(n), last.x);
  }
  for (const f of m.values()) out.push(f.total, f.pts[1].x);
  const list: Row[] = [row(5), row(6)];
  const g = list.find((x) => x.id === 6)!;
  out.push(g.pts[1].y, sum(g.pts));
  return out;
}

// A part of a local object can be returned (a copy: the local dies on return, nobody else sees it).
function pickBest(n: i32): Row {
  const rows: Row[] = [];
  for (let i: i32 = 0; i < n; i++) rows.push(row(i));
  let k: i32 = 0;
  for (let i: i32 = 0; i < rows.length; i++) if (rows[i].pts[1].y > rows[k].pts[1].y) k = i;
  if (k >= rows.length) return row(-1);
  const r = rows[k];
  r.total = 42;
  return r;
}

export function returns(n: i32): f64[] {
  const f = pickBest(n);
  return [f64(f.id), f.total, f64(f.pts.length)];
}

// Copy records (scalars only) are borrowed too.
export function copy(n: i32): f64[] {
  const ps: P[] = [];
  for (let i: i32 = 0; i < n; i++) ps.push({ x: f64(i), y: 0 });
  for (let i: i32 = 0; i < ps.length; i++) {
    const p = ps[i];
    p.y = p.x * 2;
  }
  const out: f64[] = [];
  for (const p of ps) out.push(p.x, p.y);
  if (ps.length > 0) {
    const a = ps[0];
    out.push(a.x + a.y);
  }
  return out;
}

// A row of a matrix.
export function matrix(n: i32): f64[] {
  const m: f64[][] = [];
  for (let i: i32 = 0; i < n; i++) m.push(new Array<f64>(n).fill(f64(i)));
  for (let i: i32 = 0; i < m.length; i++) {
    const row = m[i];
    for (let j: i32 = 0; j < row.length; j++) row[j] += f64(j);
    row.push(-1);
  }
  const out: f64[] = [];
  for (const f of m) out.push(...f);
  return out;
}

// In a class field (the borrow of the field lives while the variable is used).
class Table {
  rows: Row[] = [];
  extra: P = { x: 0, y: 0 };
  append(i: i32): void {
    this.rows.push(row(i));
  }
  total(): f64 {
    let s: f64 = 0;
    for (let i: i32 = 0; i < this.rows.length; i++) {
      const f = this.rows[i];
      s += f.total + f64(f.pts.length);
    }
    return s;
  }
  mark(): void {
    for (let i: i32 = 0; i < this.rows.length; i++) {
      const f = this.rows[i];
      f.total = f64(f.id) * 10;
      f.pts.push({ x: 0, y: 0 });
    }
    const e = this.extra;
    e.x = 5;
    this.append(99);
  }
}

export function cls(n: i32): f64[] {
  const t = new Table();
  for (let i: i32 = 0; i < n; i++) t.append(i);
  const a = t.total();
  t.mark();
  return [a, t.total(), t.extra.x, f64(t.rows.length)];
}

// Another field of the same record is another object: it is read and changed while the borrow lives.
export function disjoint(d: f64): f64[] {
  const c: Boxed = { min: { x: 1, y: 2 }, max: { x: 3, y: 4 }, rows: [row(1)] };
  const m = c.min;
  c.max.x = d;
  m.y += c.max.x;
  if (c.rows.length === 0) return [];
  const f = c.rows[0];
  f.total = c.max.x + c.max.y;
  return [m.x, m.y, c.max.x, c.rows[0].total];
}
