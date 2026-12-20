// `x!` on undefined or null used right away as an object: Hermes's TypeError, which can be caught
// (tests/no-maybeNull.test.ts). Each function returns what it saw: the error message or the result.

type P = { x: f64; tags: string[] };

class Boxed {
  n: f64 = 1;
  raise(): f64 {
    this.n += 1;
    return this.n;
  }
}

export function mapPush(k: i32): string {
  const m = new Map<i32, f64[]>();
  m.set(1, [1]);
  try {
    m.get(k)!.push(2);
    return `ok ${m.get(1)!.length}`;
  } catch (e) {
    if (e instanceof TypeError) return `TypeError: ${e.message}`;
    return 'other';
  }
}

export function fieldMap(k: i32): string {
  const m = new Map<string, P>();
  m.set('a', { x: 2, tags: [] });
  try {
    const v: f64 = m.get(k === 1 ? 'a' : 'b')!.x;
    m.get(k === 1 ? 'a' : 'b')!.x = 5;
    m.get(k === 1 ? 'a' : 'b')!.x += 1;
    return `ok ${v} ${m.get('a')!.x}`;
  } catch (e) {
    if (e instanceof TypeError) return `TypeError: ${e.message}`;
    return 'other';
  }
}

export function optionals(n: i32): string {
  const s: string | undefined = n > 0 ? 'hola' : undefined;
  const q: P | null = n > 1 ? { x: 1, tags: ['t'] } : null;
  const xs: f64[] | null | undefined = n > 2 ? [7] : n === 2 ? null : undefined;
  let r = '';
  try {
    r += `${s!.length} `;
  } catch (e) {
    if (e instanceof TypeError) r += `TypeError: ${e.message} | `;
  }
  try {
    r += `${q!.tags.length} `;
  } catch (e) {
    if (e instanceof TypeError) r += `TypeError: ${e.message} | `;
  }
  try {
    r += `${xs![0]} `;
  } catch (e) {
    if (e instanceof TypeError) r += `TypeError: ${e.message} | `;
  }
  try {
    r += `${xs!.length} `;
  } catch (e) {
    if (e instanceof TypeError) r += `TypeError: ${e.message} | `;
  }
  return r;
}

export function lookup(xs: f64[], i: i32): string {
  const ps: P[] = xs.map((x) => ({ x: x, tags: [] }));
  try {
    const a: f64 = ps.find((p) => p.x > 10)!.x;
    return `ok ${a}`;
  } catch (e) {
    let r = e instanceof TypeError ? `TypeError: ${e.message}` : 'other';
    try {
      r += ` / ${ps.at(i)!.x}`;
    } catch (e2) {
      if (e2 instanceof TypeError) r += ` / TypeError: ${e2.message}`;
    }
    return r;
  }
}

export function instances(n: i32): string {
  const m = new Map<i32, Boxed>();
  m.set(0, new Boxed());
  try {
    return `ok ${m.get(n)!.raise()} ${m.get(n)!.n}`;
  } catch (e) {
    if (e instanceof TypeError) return `TypeError: ${e.message}`;
    return 'other';
  }
}

// Uncaught: it leaves the export as a TypeError (without `!` used as an object it would still be a panic).
export function uncaught(k: i32): f64 {
  const m = new Map<i32, f64[]>();
  m.set(1, [3]);
  return f64(m.get(k)!.length);
}
