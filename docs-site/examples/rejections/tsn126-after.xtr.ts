type Line = { name: string; stops: number[] };

export function stopCount(json: string): number {
  const data = JSON.parse(json) as Line;
  return data.stops.length;
}
