export function ema(values: Float64Array, period: i32): Float64Array {
  if (values.length === 0) return new Float64Array(0);
  const k: f64 = 2 / (f64(period) + 1);
  const out: Float64Array = new Float64Array(values.length);
  out[0] = values[0];
  for (let i: i32 = 1; i < values.length; i++) {
    out[i] = values[i] * k + out[(i - 1) | 0] * (1 - k);
  }
  return out;
}
import { f64 } from '../../../../packages/xtrjs/types/runtime.ts';
