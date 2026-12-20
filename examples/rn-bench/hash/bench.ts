// Mode "hash" (App.tsx): Set of 100,000 keys through the bridge, with ordinary keys (median of 7) and with keys prepared
// against the unseeded hasher XTR had (one run: unfixed, it takes minutes). One `HASH <name> <ms>` line each.
import { hashF64, hashSmall, hashStr } from './keys.xtr';

const N = 100_000;
const big = (s: string) => BigInt(s);
const M = big('0xffffffffffffffff');
const K = big('0x517cc1b727220a95');
const M1 = big('0xbf58476d1ce4e5b9');
const M2 = big('0x94d049bb133111eb');
const C0 = big('0x9e3779b97f4a7c15');
const inverse = (a: bigint) => {
  let x = a;
  for (let i = 0; i < 6; i++) x = (x * (big('2') - a * x)) & M;
  return x;
};
const unshift = (h: bigint, s: bigint) => {
  let x = h;
  for (let i = 0; i < 4; i++) x = h ^ (x >> s);
  return x;
};
const [iM1, iM2, iK] = [inverse(M1), inverse(M2), inverse(K)];
const unfinish = (h: bigint) => {
  let z = (unshift(h, big('31')) * iM2) & M;
  z = (unshift(z, big('27')) * iM1) & M;
  return (unshift(z, big('30')) - C0) & M;
};
// Every hash i << 20: the same bucket and the same control byte in the unseeded table.
const hashOf = (i: number) => big(String(i)) << big('20');

function preparedNumbers(): number[] {
  const out: number[] = [];
  const dv = new DataView(new ArrayBuffer(8));
  for (let i = 1; out.length < N; i++) {
    const x = unfinish(hashOf(i));
    dv.setUint32(0, Number(x >> big('32')));
    dv.setUint32(4, Number(x & big('0xffffffff')));
    const v = dv.getFloat64(0);
    if (!Number.isNaN(v) && !Object.is(v, -0)) out.push(v);
  }
  return out;
}

function preparedStrings(): string[] {
  const s1 = (big('4') * K) & M;
  const rot = ((s1 << big('5')) | (s1 >> big('59'))) & M;
  return Array.from({ length: N }, (_, i) => {
    const w = rot ^ ((unfinish(hashOf(i + 1)) * iK) & M);
    const unit = (b: string) => Number((w >> big(b)) & big('0xffff'));
    return String.fromCharCode(unit('0'), unit('16'), unit('32'), unit('48'));
  });
}

export function hashBench(now: () => number, log: (x: string) => void) {
  const time = <T>(name: string, f: (xs: T[]) => number, xs: T[], runs: number, expected: number) => {
    const ms: number[] = [];
    for (let k = 0; k < runs; k++) {
      const t = now();
      const found = f(xs);
      ms.push(now() - t);
      if (found !== expected) throw new Error(`${name}: ${found}`);
    }
    ms.sort((a, b) => a - b);
    log(`HASH ${name} ${ms[runs >> 1].toFixed(2)}`);
  };
  const native = (globalThis as unknown as { __xtr?: Record<string, unknown> }).__xtr?.hashStr === hashStr;
  log(`HASH native ${native}`);
  const floats = Array.from({ length: N }, (_, i) => i * 0.5);
  const short = Array.from({ length: N }, (_, i) => `key${i}`);
  const long = Array.from({ length: N }, (_, i) => `https://example.com/items/category-alpha/${i}/detail`);
  time('f64', hashF64, floats, 7, N);
  time('str', hashStr, short, 7, N);
  time('str-long', hashStr, long, 7, N);
  time('small-str', hashSmall, short, 7, N / 8);
  time('prepared-f64', hashF64, preparedNumbers(), 1, N);
  time('prepared-str', hashStr, preparedStrings(), 1, N);
}
