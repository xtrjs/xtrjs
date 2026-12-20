// Imports a function from a module with exported classes (not the class: TSN101) and another from base.xtr.ts; has a
// record and a helper with the same names as other files.
import { withRad } from './base.xtr.ts';
import { free } from './count.xtr.ts';

type Row = { v: f64; n: i32 };

function rad(x: f64): f64 {
  return x - 1;
}

export function uses(rows: Row[], i: i32): f64 {
  if (i < 0 || i >= rows.length) throw new RangeError(`no row ${i}`);
  const f = rows[i];
  const { v, n } = f;
  return free(v) + rad(v) + withRad(f64(n));
}
