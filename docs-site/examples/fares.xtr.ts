// Enums, record spread and rest parameters. Tested in tests/docs-examples.test.ts.

// #region types
export enum Mode {
  Walk,
  Bus,
  Train,
}

export enum Zone {
  Centre = 'centre',
  Suburb = 'suburb',
}

type Fare = { mode: Mode; base: number; perKm: number; night: boolean };
// #endregion types

// #region exports
function baseFare(mode: Mode): Fare {
  switch (mode) {
    case Mode.Walk:
      return { mode, base: 0, perKm: 0, night: false };
    case Mode.Bus:
      return { mode, base: 1.2, perKm: 0.1, night: false };
    case Mode.Train:
      return { mode, base: 1.8, perKm: 0.15, night: false };
    default:
      throw new RangeError(`unknown mode ${mode}`);
  }
}

/** Price of one leg. The spread copies the base fare field by field, in JavaScript's order. */
export function legPrice(mode: Mode, km: number, zone: Zone, night: boolean): number {
  const fare: Fare = { ...baseFare(mode), night };
  const zoneExtra = zone === Zone.Suburb ? 0.5 : 0;
  const price = fare.base + fare.perKm * km + zoneExtra;
  return Math.round((fare.night ? price * 1.25 : price) * 100) / 100;
}

/** A rest parameter: called from JavaScript as tripPrice(1.2, 2.3, 0.8). */
export function tripPrice(...legs: number[]): number {
  let total = 0;
  for (const p of legs) total += p;
  return Math.round(total * 100) / 100;
}

/** Spread into Math.max: the most expensive leg. */
export function dearestLeg(...legs: number[]): number {
  return Math.max(...legs);
}

export function modeLabel(mode: Mode): string {
  switch (mode) {
    case Mode.Walk:
      return 'walk';
    case Mode.Bus:
      return 'bus';
    case Mode.Train:
      return 'train';
    default:
      throw new RangeError(`unknown mode ${mode}`);
  }
}
// #endregion exports
