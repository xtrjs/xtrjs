type Item = { price: number };

export function total(items: Item[]): number {
  let s = 0;
  for (const it of items) s += it.price;
  return s;
}
