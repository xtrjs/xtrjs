// Sixth batch of on-device checks (checks/run.ts, MODE=sixth): a copy of tests/fixtures/json_closures.ts with exports prefixed jc6.
// JSON inside closures and function values (tests/json.test.ts): a local function that converts, a function value
// that reads into a typed record, functions that return functions, and callbacks.
type Point = { x: number; y: number };
type Reading = { id: string; vals: number[]; ok: boolean };
type Output = { id: string; total: number; n: i32 };
type Step = { f: (s: string) => string };

function apply(f: (s: string) => string, s: string): string {
  return f(s);
}

function reader(prefix: string): (s: string) => string {
  return (s: string): string => {
    try {
      const l = JSON.parse(s) as Reading;
      const out: Output = { id: prefix + l.id, total: l.vals.reduce((a, b) => a + b, 0), n: l.vals.length };
      return JSON.stringify(out);
    } catch (e) {
      if (e instanceof Error) return e.name + ': ' + e.message;
      return '?';
    }
  };
}

export function jc6Closures(text: string, k: number, other: string): string {
  let writtenCount: i32 = 0;
  const pts: Point[] = [];
  function keep(x: number): string {
    pts.push({ x, y: x * k });
    writtenCount++;
    return JSON.stringify(pts);
  }
  const parse = (s: string): number => {
    const xs: number[] = JSON.parse(s);
    return xs.length + writtenCount;
  };
  const withSpaces = (n: number): string => {
    const p: Point = { x: n, y: -0 };
    return JSON.stringify(p, null, k);
  };
  let out = keep(1) + keep(0.1) + '|' + parse('[1,2,3]') + '|' + withSpaces(k);
  out += '|' + apply(reader('a-'), text);
  const readB = reader('b-');
  out += '|' + readB('{"vals":[1,2.5],"ok":true,"id":"z","extra":[{}]}');
  out += '|' + readB(other);
  const fs: Step[] = [{ f: reader('c-') }, { f: (s: string): string => JSON.stringify(s) }];
  for (const p of fs) out += '|' + p.f(text);
  out += '|' + [3, 1.5, -0].map((x) => JSON.stringify([x, x * 2])).join(';');
  return out;
}
