function rsiValue(gain: f64, loss: f64): f64 {
  if (loss === 0) return 100;
  return 100 - 100 / (1 + gain / loss);
}

export function rsi(values: Float64Array, period: i32): Float64Array {
  const out: Float64Array = new Float64Array(values.length);
  for (let i: i32 = 0; i < values.length; i++) out[i] = NaN;
  if (period <= 0 || values.length <= period) return out;

  let gain: f64 = 0;
  let loss: f64 = 0;

  for (let i: i32 = 1; i <= period; i++) {
    const d: f64 = values[i] - values[(i - 1) | 0];
    if (d > 0) gain += d;
    else loss -= d;
  }
  gain = gain / f64(period);
  loss = loss / f64(period);
  out[period] = rsiValue(gain, loss);

  for (let i: i32 = (period + 1) | 0; i < values.length; i++) {
    const d: f64 = values[i] - values[(i - 1) | 0];
    let g: f64 = 0;
    let l: f64 = 0;
    if (d > 0) g = d;
    else l = -d;
    gain = (gain * f64((period - 1) | 0) + g) / f64(period);
    loss = (loss * f64((period - 1) | 0) + l) / f64(period);
    out[i] = rsiValue(gain, loss);
  }
  return out;
}
import { f64 } from '../../../../packages/xtrjs/types/runtime.ts';
