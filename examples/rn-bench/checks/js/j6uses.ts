// Sixth batch of on-device checks (checks/run.ts, MODE=sixth): a copy of tests/fixtures/json_uses.ts with exports prefixed ju6.
// JSON in different places of the language (tests/json.test.ts): parameters (also writable ones and typed arrays),
// collection fields of an instance, `this`, borrows, optionals, `return`, arguments, assignments and async functions.
type P = { x: number; y: number };
type Q = { a: number; b: string };
type Boxed = { name: string; ps: P[] };

function total(ps: P[]): number {
  let s = 0;
  for (const p of ps) s += p.x + p.y;
  return s;
}

function reads(s: string): P[] {
  return JSON.parse(s);
}

function push(qs: Q[]): string {
  qs.push({ a: 9, b: 'z' });
  return JSON.stringify(qs);
}

class List {
  name: string;
  items: number[];
  constructor(name: string) {
    this.name = name;
    this.items = [];
  }
  add(x: number): string {
    this.items.push(x);
    return JSON.stringify(this.items) + JSON.stringify(this);
  }
}

export function ju6Uses(a: Float64Array, xs: number[], s: string): string {
  let out = JSON.stringify(a) + JSON.stringify(xs);
  const ps = reads(s);
  const qs: Q[] = [];
  for (const p of ps) qs.push({ a: p.x + p.y, b: 'q' + p.x });
  out += JSON.stringify(qs);
  if (qs.length > 0) {
    const r = qs[0];
    out += JSON.stringify(r);
  }
  out += total(JSON.parse(s));
  let q: P[] = [];
  q = JSON.parse(s);
  out += q.length;
  const c: Boxed = { name: 'c', ps: JSON.parse(s) };
  out += c.ps.length;
  out += push(qs);
  const l = new List('l');
  out += l.add(1) + l.add(2.5);
  const o: number[] | null = xs.length > 1 ? xs.slice() : null;
  out += JSON.stringify(o);
  const n: P | null = JSON.parse('null');
  out += n === null ? 'null' : 'p';
  return out;
}

export function ju6Write(a: Float64Array): string {
  a[0] = 7;
  return JSON.stringify(a);
}

export function ju6Returns(s: string): Boxed {
  return JSON.parse(s) as Boxed;
}

export async function ju6OnThread(s: string): Promise<string> {
  const c = JSON.parse(s) as Boxed;
  return JSON.stringify(c.ps.map((p) => p.x + p.y), null, 2);
}
