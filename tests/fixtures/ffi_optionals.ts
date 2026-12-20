// undefined and null through the registry (tests/registry.test.ts): XTR_OPTIONAL, XTR_NULLABLE and XTR_NULLISH, each
// a [state, value] block (0 undefined, 1 null, 2 present), also inside records, Array<T> and Map.
type Pt = { x: f64; y: f64 };
type Note = { id: i32; value?: f64; loc: Pt | null; ps?: f64[] };

export function half(x?: f64, k: f64 = 2): f64 | undefined {
  return x === undefined ? undefined : x / k;
}

export function label(s: string | null | undefined): string {
  return s === undefined ? 'u' : s === null ? 'n' : s + '!';
}

export function note(n: Note): Note {
  return {
    id: (n.id + 1) | 0,
    value: n.value === undefined ? undefined : n.value * 2,
    loc: n.loc === null ? null : { x: n.loc.y, y: n.loc.x },
    ps: n.ps?.map((v) => v + 1),
  };
}

export function nulls(xs: (f64 | null)[]): Map<i32, f64 | undefined> {
  const m = new Map<i32, f64 | undefined>();
  for (let i: i32 = 0; i < xs.length; i++) {
    const v = xs[i];
    m.set(i, v === null ? undefined : v);
  }
  return m;
}

export async function halfAsync(x?: f64): Promise<f64 | null> {
  return x === undefined ? null : x / 2;
}
