export async function sortInPlace(xs: number[]): Promise<void> {
  xs.sort((a, b) => a - b);
}
