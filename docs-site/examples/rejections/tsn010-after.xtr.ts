export async function sorted(xs: number[]): Promise<number[]> {
  const out = xs.slice();
  out.sort((a, b) => a - b);
  return out;
}
