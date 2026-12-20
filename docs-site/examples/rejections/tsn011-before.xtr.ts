export function countByLine(lines: string[]): number {
  const counts: Record<string, number> = {};
  for (const l of lines) counts[l] = (counts[l] ?? 0) + 1;
  return Object.keys(counts).length;
}
