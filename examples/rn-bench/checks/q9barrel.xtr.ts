// Ninth batch: a file that re-exports (under another name, types only, a whole file, an imported name and enums) and
// exports something of its own. checks/js/q9barrel.ts: same text (imports from ./q9shapes, ./q9extra, ./q9enums).
export { imArea, imMeasurement as imMeasure, type Q9Shape, type Q9Mode } from './q9shapes.xtr';
export * from './q9extra.xtr';
export { Q9Dir as Q9Direction, Q9Color as Q9Tone } from './q9enums.xtr';
import { Q9_SCALE } from './q9shapes.xtr';
export { Q9_SCALE };

export function imLocal(x: f64): f64 {
  return x * Q9_SCALE;
}
