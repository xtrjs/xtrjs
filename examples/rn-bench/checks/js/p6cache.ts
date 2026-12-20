// Sixth batch of on-device checks (checks/run.ts, MODE=sixth): a copy of tests/fixtures/dates-cache.ts with exports prefixed fc6.
// Local time with Hermes's offset cache (LocalTimeOffsetCache, lib/VM/JSLib/DateCache.cpp): a fixed
// sequence of local-time reads and writes (the same day over and over, hour by hour, jumps of years, around
// DST changes, from 1880 to 2100) run in Hermes and in native code (tests/dates-cache.test.ts). Besides the
// values, the test compares the instants each side asks localtime_r for, in order: with the same cache, the same ones.

/** mulberry32: the same sequence in JS and in Rust (Math.imul and >>> are exact). */
function next(state: Int32Array): f64 {
  state[0] = (state[0] + 0x6d2b79f5) | 0;
  let t = state[0] | 0;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

export function fc6Sequence(seed: i32, n: i32): string[] {
  const state = new Int32Array(1);
  state[0] = seed;
  const out: string[] = [];
  const d = new Date(0);
  let t = Date.UTC(2024, 0, 1);
  for (let i: i32 = 0; i < n; i++) {
    const r = next(state);
    const typ = Math.floor(next(state) * 8);
    if (typ === 0) t += 1000; // the same day
    else if (typ === 1) t += 3600000 * Math.floor(1 + r * 5); // a few hours
    else if (typ === 2) t += 86400000 * Math.floor(1 + r * 30); // days
    else if (typ === 3) t = Date.UTC(1880 + Math.floor(r * 220), Math.floor(next(state) * 12), 1 + Math.floor(next(state) * 28)) + Math.floor(next(state) * 86400) * 1000; // a jump
    else if (typ === 4) t -= 86400000 * Math.floor(1 + r * 10); // backwards
    else if (typ === 5) {
      // A local time: the constructor (local time → UTC, also in gaps and overlaps).
      const l = new Date(1880 + Math.floor(r * 220), Math.floor(next(state) * 12), 1 + Math.floor(next(state) * 28), Math.floor(next(state) * 24), 30);
      out.push(`c ${l.getTime()}`);
      continue;
    } else if (typ === 6) {
      // setHours: reads the local time and goes back to UTC.
      d.setTime(t);
      d.setHours(Math.floor(r * 24), 15);
      out.push(`s ${d.getTime()}`);
      continue;
    } else t += 60000 * Math.floor(r * 600); // minutes
    d.setTime(t);
    out.push(`g ${t} ${d.getHours()} ${d.getTimezoneOffset()} ${d.getDate()}`);
  }
  return out;
}
