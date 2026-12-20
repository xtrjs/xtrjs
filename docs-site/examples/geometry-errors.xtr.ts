// Errors: try/catch/finally, built-in and custom error classes, and what reaches the app (and Sentry).
// Tested in tests/docs-examples.test.ts.

// #region custom
export class UnknownStopError extends Error {
  stopId: i32;
  constructor(stopId: i32) {
    super(`unknown stop ${stopId}`);
    this.name = 'UnknownStopError';
    this.stopId = stopId;
  }
}
// #endregion custom

// #region throwing
function checkRadius(r: number): void {
  if (!(r > 0)) throw new RangeError('radius must be positive');
}

export function circleArea(r: number): number {
  checkRadius(r);
  return Math.PI * r * r;
}
// #endregion throwing

// #region catching
/** Catches the RangeError natively and returns 0 instead; any other error goes on to the caller. */
export function areaOrZero(r: number): number {
  try {
    return circleArea(r);
  } catch (e) {
    if (e instanceof RangeError) return 0;
    throw e;
  }
}

export function stopName(names: string[], id: i32): string {
  if (id < 0 || id >= names.length) throw new UnknownStopError(id);
  return names[id];
}

/** finally runs on every way out, as in JavaScript. */
export function totalArea(radii: Float64Array): string {
  let done = 0;
  let total = 0;
  try {
    for (const r of radii) {
      total += circleArea(r);
      done++;
    }
    return `total ${total.toFixed(2)}`;
  } catch (e) {
    return `stopped: ${(e as Error).message}`;
  } finally {
    console.log(`totalArea: ${done} of ${radii.length} radii`);
  }
}
// #endregion catching
