// Dates: each case is a line of text, the same in Hermes and in the generated Rust (tests/dates.test.ts
// compares them in several time zones). Those marked with "H:" are the ones where Hermes differs from V8 (Node).

function timings(): f64[] {
  return [
  0, -1, 1, 86399999, -86400000, 951782400000, 1583020800000, 1489302000000, 1489305600000, 1509858000000, 1509861600000,
  1509865200000, 1711846800000, 1711850400000, 1729990800000, 1729994400000, 1700000000000.5, -1e12, -2208988800000,
  -62198755200000, -62135596800000, 253402300799999, 253402300800000, 4102444800000, 32503680000000, 8.64e15, -8.64e15,
  8.64e15 - 1, -8.64e15 + 1, 2147483647000, 2147483648000, -2147483648000, 1e15, -1e15, 1234567890123,
  ];
}

function fields(d: Date): string {
  return `${d.getFullYear()} ${d.getMonth()} ${d.getDate()} ${d.getDay()} ${d.getHours()} ${d.getMinutes()} ${d.getSeconds()} ${d.getMilliseconds()} tz=${d.getTimezoneOffset()} | ${d.getUTCFullYear()} ${d.getUTCMonth()} ${d.getUTCDate()} ${d.getUTCDay()} ${d.getUTCHours()} ${d.getUTCMinutes()} ${d.getUTCSeconds()} ${d.getUTCMilliseconds()}`;
}

function texts(d: Date): string {
  let iso = '';
  try {
    iso = d.toISOString();
  } catch (e) {
    if (e instanceof RangeError) iso = `RangeError: ${e.message}`;
  }
  return `${d.toString()} | ${d.toDateString()} | ${d.toTimeString()} | ${d.toUTCString()} | ${iso} | ${d}`;
}

export function getters(): string[] {
  const r: string[] = [];
  const ts: f64[] = timings();
  for (const t of ts) {
    const d = new Date(t);
    r.push(`${t}: ${d.getTime()} ${fields(d)}`);
  }
  r.push(fields(new Date(NaN)));
  return r;
}

export function formats(): string[] {
  const r: string[] = [];
  const ts: f64[] = timings();
  for (const t of ts) r.push(texts(new Date(t)));
  r.push(texts(new Date(NaN)));
  r.push(texts(new Date(Date.UTC(-1, 0))));
  r.push(texts(new Date(Date.UTC(10000, 0))));
  r.push(texts(new Date(Date.UTC(0, 0))));
  return r;
}

export function locales(): string[] {
  const r: string[] = [];
  r.push(String(new Date(2017, 2, 12, 2, 30).getTime()));
  r.push(String(new Date(2017, 10, 5, 1, 30).getTime()));
  r.push(String(new Date(2024, 2, 31, 1, 30).getTime()));
  r.push(String(new Date(2024, 9, 27, 1, 30).getTime()));
  r.push(String(new Date(2024, 9, 6, 2, 30).getTime()));
  r.push(String(new Date(2024, 3, 7, 2, 30).getTime()));
  r.push(String(new Date(2020, 0).getTime()));
  r.push(String(new Date(99, 11, 31).getTime()));
  r.push(String(new Date(0, 0).getTime()));
  r.push(String(new Date(-1, 0).getTime()));
  r.push(String(new Date(100, 0).getTime()));
  r.push(String(new Date(2020, 13, 35, 25, 61, 61, 1001).getTime()));
  r.push(String(new Date(2020, -1, 0, -1).getTime()));
  r.push(String(new Date(2020, NaN).getTime()));
  r.push(String(new Date(2020, 0, 1, 0, 0, 0, 0.9).getTime()));
  r.push(String(new Date(1.9, 0.5).getTime()));
  r.push(String(new Date(275760, 8, 13).getTime()));
  r.push(String(new Date(1900, 5, 1).getTime()));
  r.push(String(new Date(1850, 5, 1).getTime()));
  r.push(String(new Date(2100, 6, 1).getTime()));
  r.push(String(new Date(-5000, 6, 1).getTime()));
  r.push(String(new Date(Infinity, 0).getTime()));
  const n: i32 = 7;
  r.push(String(new Date(2021, n, n).getTime()));
  return r;
}

export function utc(): string[] {
  const r: string[] = [];
  r.push(`H: ${Date.UTC(50)} ${Date.UTC(99)} ${Date.UTC(100)} ${Date.UTC(2020)}`);
  r.push(`${Date.UTC(50, 0)} ${Date.UTC(99, 11, 31, 23, 59, 59, 999)} ${Date.UTC(2020, 1, 29)}`);
  r.push(`${Date.UTC(2020, 12)} ${Date.UTC(2020, -13)} ${Date.UTC(NaN, 0)} ${Date.UTC(275760, 8, 13, 0, 0, 0, 1)} ${Date.UTC(-271821, 3, 20)}`);
  r.push(`${Date.UTC(1e20, 0)} ${Date.UTC(2020, 0, 1, 0, 0, 0, -0.5)} ${Date.UTC(-0.5, 0)}`);
  return r;
}

export function setters(): string[] {
  const r: string[] = [];
  const base: f64[] = [1583020800000, 1489302000000, 1509858000000, 1711846800000, -1e12, NaN];
  for (const t of base) {
    const d = new Date(t);
    const s: f64[] = [];
    s.push(d.setMilliseconds(999));
    s.push(d.setSeconds(70));
    s.push(d.setSeconds(5, 5));
    s.push(d.setMinutes(30));
    s.push(d.setMinutes(30, 1));
    s.push(d.setMinutes(30, 1, 2));
    s.push(d.setHours(2));
    s.push(d.setHours(2, 30));
    s.push(d.setHours(1, 30, 0, 0));
    s.push(d.setDate(31));
    s.push(d.setMonth(1));
    s.push(d.setMonth(2, 12));
    s.push(d.setFullYear(2017));
    s.push(d.setFullYear(2017, 10, 5));
    s.push(d.setFullYear(2017, 10));
    s.push(d.setHours(25));
    const u = new Date(t);
    s.push(u.setUTCMilliseconds(-1));
    s.push(u.setUTCSeconds(61, 1));
    s.push(u.setUTCMinutes(-1, 2, 3));
    s.push(u.setUTCHours(48, 1, 2, 3));
    s.push(u.setUTCDate(0));
    s.push(u.setUTCMonth(12, 31));
    s.push(u.setUTCFullYear(2000, 1, 29));
    s.push(u.setUTCFullYear(2001));
    s.push(u.setTime(1e15 + 0.7));
    s.push(u.setTime(9e15));
    s.push(u.setUTCFullYear(2001));
    s.push(u.setFullYear(1999));
    s.push(u.setMonth(NaN));
    s.push(u.setFullYear(2000, 0));
    r.push(s.join(' '));
  }
  return r;
}

export function text(): string[] {
  const r: string[] = [];
  const ss: string[] = [
    '2020-01-01', '2020-01-01T00:00', '2020-01-01T00:00Z', '2020-01-01T10:20:30.456Z', '2020-01-01T10:20:30.4567891Z',
    '2020-01-01T10:20:30.4+05:30', '2020-01-01T10:20:30-0800', '2020-01-01 10:20', '2020', '2020-06', '+002020-01-01',
    '-000001-01-01T00:00:00Z', 'H: -1-01-01', 'H: 2020-13-01', 'H: 2020-02-30', 'H: 2020-1-1', 'H: 2020-01-01T25:00Z', 'H: 2020-01-01T10:20:30.Z',
    '2020-01-01T10', '2020-01-01T10:20:30+05', 'H: 2020-01-01T10:20:30+5:30', 'H: 2020-01-01T10:20:30z', 'H: 2020/01/01', 'H: 01/02/2020',
    'Tue Mar 10 2020 10:00:00 GMT+0100 (CET)', 'Tue Mar 10 2020 10:00:00 GMT+0100', 'Tue Mar 10 2020 10:00:00 GMT', 'Tue Mar 10 2020 10:00:00',
    'Tue Mar 10 2020', 'Tue, 10 Mar 2020 10:00:00 GMT', 'Tue, 10 Mar 2020 10:00:00 PST', 'Tue, 10 Mar 2020 10:00:00 EDT', 'H: Tue, 10 Mar 2020 10:00:00 XYZ',
    'H: Tue, 10 Mar 2020 10:00:00 CDT+0700', 'H: Mon Mar 10 2020', 'H: Tue March 10 2020', 'Tue 10-Mar-2020', 'H: Tue garbage Mar 10 2020 10:00:00 GMT',
    'H: Tue Mar 10 2020 10:00:00 GMT-0700 (Pacific Daylight Time)', 'H: Tue Mar 10 2020 10:00:00 GMT-0700 (', 'H: Tue Mar 10 2020 10:00', 'H: Tue Mar 10 20 10:00:00',
    'H: Sat Jan 01 -100 00:00:00 GMT', '', ' ', 'garbage', 'Thu Jan 01 1970 00:00:00 GMT+0000', new Date(1234567890123).toString(), new Date(-1e14).toUTCString(),
    new Date(8.64e15).toISOString(), '2020-01-01T10:20:30.456+0000', 'H: 99999999999-01-01', 'H: 2020-01-01T00:00:00.000+24:00',
  ];
  for (const x of ss) {
    const s = x.startsWith('H: ') ? x.slice(3) : x;
    r.push(`${x} => ${Date.parse(s)} ${new Date(s).getTime()}`);
  }
  return r;
}

export function identity(): string[] {
  const a = new Date(1000);
  const b = a;
  const c = new Date(a);
  const d = new Date(1000);
  b.setTime(2000);
  const r: string[] = [];
  r.push(`${a.getTime()} ${c.getTime()} ${a === b} ${a === c} ${c === d} ${a !== c} ${c < a} ${c <= d} ${a > c} ${a >= c}`);
  const n = new Date(NaN);
  r.push(`${n < a} ${n > a} ${n <= n} ${n === n} ${Number(a)} ${a.valueOf()} ${a.getTime() - c.getTime()}`);
  const xs: Date[] = [a, c, a];
  xs[2].setTime(5);
  r.push(`${a.getTime()} ${xs[0].getTime()} ${xs[0] === xs[2]}`);
  return r;
}

export function now(): string[] {
  const t0 = Date.now();
  const d = new Date();
  const t1 = Date.now();
  const s = Date();
  return [`${t0 <= d.getTime() && d.getTime() <= t1} ${Number.isInteger(t0)} ${d.getTime() === Math.trunc(d.getTime())} ${s.length > 20} ${t0 > 1.7e12}`];
}
