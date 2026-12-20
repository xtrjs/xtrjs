// A file that re-exports (under another name, types only, a whole file and an imported name) and exports its own.
export { area, measurement as measure, type Shape, type Mode } from './shapes.xtr.ts';
export * from './extra.xtr.ts';
import { SCALE } from './shapes.xtr.ts';
export { SCALE };

export function local(x: f64): f64 {
  return x * SCALE;
}
