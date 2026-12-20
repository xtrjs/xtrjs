export function stopCount(json: string): number {
  const data = JSON.parse(json);
  return data.stops.length;
}
