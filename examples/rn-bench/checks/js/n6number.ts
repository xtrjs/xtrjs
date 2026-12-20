// Sixth batch of on-device checks (checks/run.ts, MODE=sixth): a copy of tests/fixtures/number.ts with exports prefixed n6.
// `number` without choosing i32 or f64: f64 semantics (JavaScript's result); internally, integers only where the
// compiler proves they give the same bits (loop counters bounded by `.length`). See tests/number.test.ts.
type Point = { x: number; y: number };

const RADIO: number = 6371000;
const HALF = 0.5;

class Accumulator {
  total: number = 0;
  n: number = 0;
  sum(x: number): void {
    this.total += x;
    this.n++;
  }
  get mean(): number {
    return this.total / this.n;
  }
}

function first<T>(xs: T[], d: T): T {
  return xs.length > 0 ? xs[0] : d;
}
function greater<T>(a: T, b: T, isGreater: boolean): T {
  return isGreater ? a : b;
}

export function n6Sum(a: Float64Array): number {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i];
  return s;
}

export function n6SumList(a: number[]): number {
  let s: number = 0;
  for (let i: number = 0; i < a.length; i++) s += a[i];
  return s;
}

export function n6Mean(a: number[]): number {
  return n6SumList(a) / a.length;
}

export function n6Last(a: number[]): number {
  return a[a.length - 1] ?? NaN;
}

export function n6Invert(a: Float64Array): Float64Array {
  const out = new Float64Array(a.length);
  for (let i = a.length - 1; i >= 0; i--) out[a.length - 1 - i] = a[i];
  return out;
}

export function n6Steps(a: Float64Array): number {
  let s = 0;
  for (let i = 1, n = a.length; i < n; i += 2) s += a[i] - a[i - 1];
  return s;
}

export function n6Nested(a: number[]): number {
  let c = 0;
  for (let i = 0; i < a.length; i++) {
    for (let j = i + 1; j < a.length; j++) {
      if (a[i] > a[j]) c++;
    }
  }
  return c;
}

export function n6Counter(n: number): number {
  let c = 0;
  for (let i = 0; i < n; i += 2) c++;
  return c;
}

export function n6Arithmetic(a: number, b: number): number {
  return a % b + a / b - -a * 2 + (a - b) ** 2;
}

export function n6Remainder(a: number, b: number): number {
  return a % b;
}

export function n6Divide(a: number, b: number): number {
  return a / b;
}

export function n6Negative(a: number): number {
  return -a;
}

export function n6Integers(a: Int32Array): number {
  return a[0] / 2 + a[0] * a[1] + (a[1] - a[0]) + -a[0] + a.length % 3;
}

export function n6Hash(s: string): number {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
  return h;
}

export function n6LastLetter(s: string): string {
  return s.length > 0 ? s.charAt(s.length - 1) : '';
}

export function n6Bits(x: number): number {
  return (x | 0) + (x >>> 0) + (x & 0xff) + ~x + (x << 3) + (x >> 1) + (x ^ 1.5);
}

// Compound forms on elements of Float64Array and number[]: ToInt32 of the element, the result as a number.
export function n6CompoundArr(x: number): number {
  const a = new Float64Array(3);
  a[0] = x;
  a[1] = x;
  a[2] = x;
  a[0] |= 3;
  a[1] >>>= 1;
  a[2] <<= 2;
  const b: number[] = [x, x];
  b[0] ^= 5;
  b[1] &= -2;
  return a[0] + a[1] * 3 + a[2] * 7 + b[0] * 11 + b[1] * 13;
}

export function n6Compound(x: number): number {
  let h = x;
  h ^= 12345;
  h |= 0;
  h >>>= 1;
  h <<= 2;
  return h;
}

export function n6Distance(ps: Point[]): number {
  let d = 0;
  for (let i = 1; i < ps.length; i++) {
    const { x, y } = ps[i];
    const dx = x - ps[i - 1].x;
    const dy = y - ps[i - 1].y;
    d += Math.sqrt(dx * dx + dy * dy);
  }
  return d * RADIO * HALF;
}

export function n6Count(xs: number[]): number {
  const m = new Map<number, number>();
  for (const x of xs) m.set(x, (m.get(x) ?? 0) + 1);
  return m.size * 1000 + (m.get(0) ?? 0) * 10 + (m.has(NaN) ? 1 : 0);
}

export function n6Read(a: number[], i: number): number {
  return a[i] ?? -1;
}

export function n6Accumulate(xs: number[]): number {
  const acc = new Accumulator();
  for (const x of xs) acc.sum(x);
  return acc.mean;
}

export function n6Generics(xs: number[], k: Int32Array): number {
  const k0: number = k.length > 0 ? f64(k[0]) : NaN;
  return first(xs, NaN) + greater(k0, 0.5, k0 > 0) + greater(k.length, k0, true);
}

export function n6TwoValues(p: Point): number {
  const { x: a, y: b } = p;
  const q: Point = { x: b, y: a };
  return q.x * 10 + q.y;
}

export function n6Zero(x: number): number {
  const z = x * 0;
  return 1 / z;
}

// Counters (`c++`): integers saturated at ±2^53, like f64 (2^53 + 1 stays at 2^53).
export function n6Near2to53(a: Float64Array): number {
  let c = 9007199254740990;
  for (const x of a) c++;
  let k = 0;
  while (k < a.length) {
    c += 1;
    k++;
  }
  return c;
}

export function n6NearMinus2to53(a: Float64Array): number {
  let c = -9007199254740990;
  for (let i = 0; i < a.length; i++) {
    c--;
    c -= 1;
  }
  const before = c--;
  return before * 10 + (c === -9007199254740992 ? 1 : 0);
}

// `++` and `--` on the same counter: each step saturates at ±2^53, like f64 (clamping on read is not enough).
export function n6Mixed(a: Float64Array): number {
  let c = 9007199254740990;
  for (const x of a) c++;
  c--;
  return c;
}

export function n6Turns(a: Float64Array): number {
  let n = 0;
  let s = 0;
  for (let i = 0; i < a.length; i++) {
    if (a[i] > 2) n = 0;
    else s += a[n++];
  }
  return s * 100 + n;
}
import { f64 } from '../../../../packages/xtrjs/types/runtime.ts';
