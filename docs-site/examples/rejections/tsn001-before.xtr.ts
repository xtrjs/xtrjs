export function total(items: any): number {
  let s = 0;
  for (const it of items) s += it.price;
  return s;
}
