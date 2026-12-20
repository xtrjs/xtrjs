// JSON.parse into a declared type: read straight into native records, with Hermes's errors.
// Tested in tests/docs-examples.test.ts.

// #region types
enum Priority {
  Low,
  Normal,
  High,
}
type Leg = { kind: 'walk'; meters: number } | { kind: 'bus'; line: string; stops: i32 };
type Trip = { id: string; departure: number; legs: Leg[]; note?: string; priority?: Priority };

export type TripSummary = { id: string; walkMeters: number; busStops: number; lines: string };
// #endregion types

// #region exports
export function summarizeTrips(json: string): TripSummary[] {
  const trips = JSON.parse(json) as Trip[];
  const out: TripSummary[] = [];
  for (const t of trips) {
    let walk = 0;
    let stops = 0;
    const lines: string[] = [];
    for (const leg of t.legs) {
      if (leg.kind === 'walk') {
        walk += leg.meters;
      } else {
        stops += leg.stops;
        lines.push(leg.line);
      }
    }
    out.push({ id: t.id, walkMeters: walk, busStops: stops, lines: lines.join(' > ') });
  }
  return out;
}

/** The number of trips, or the reason the text was rejected. */
export function checkTrips(json: string): string {
  try {
    const trips: Trip[] = JSON.parse(json);
    return `${trips.length} trips`;
  } catch (e) {
    if (e instanceof SyntaxError) return 'not JSON: ' + e.message;
    if (e instanceof TypeError) return 'wrong shape: ' + e.message;
    throw e;
  }
}

/** The same trips, each `minutes` later, written back as JSON. */
export function delayTrips(json: string, minutes: number): string {
  const trips = JSON.parse(json) as Trip[];
  for (let i = 0; i < trips.length; i++) trips[i].departure += minutes;
  return JSON.stringify(trips);
}
// #endregion exports
