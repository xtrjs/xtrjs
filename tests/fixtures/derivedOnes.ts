// Records derived with Pick, Omit, Partial and Readonly (tests/derivedOnes.test.ts).
export type Stop = { id: i32; name: string; lat: f64; lon: f64; active?: boolean };
type Pos = Pick<Stop, 'lon' | 'lat'>;
type Unnamed = Omit<Stop, 'name' | 'active'>;
export type Change = Partial<Pick<Stop, 'name' | 'lat'>>;
type Fixed = Readonly<Pos>;
type All = Partial<Stop>;

export function position(p: Stop): Pos {
  return { lat: p.lat, lon: p.lon };
}

export function apply(p: Stop, c: Change): Stop {
  return { id: p.id, name: c.name ?? p.name, lat: c.lat ?? p.lat, lon: p.lon, active: p.active };
}

export function mix(s: Unnamed, x: Fixed): f64 {
  return f64(s.id) + x.lat * 2 + s.lon;
}

export function count(t: All): i32 {
  let n: i32 = 0;
  if (t.id !== undefined) n++;
  if (t.name !== undefined) n++;
  if (t.lat !== undefined) n++;
  if (t.lon !== undefined) n++;
  if (t.active !== undefined) n++;
  return n;
}
