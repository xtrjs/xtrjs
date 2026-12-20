// Ninth batch: the enums of q9enums.xtr.ts from another file (by name and renamed, `import * as`, and re-exported
// by q9barrel.xtr.ts). checks/js/q9enumsuses.ts has the same text (imports from ./q9enums and ./q9barrel).
import { Q9Dir as D, Q9Color, enStep } from './q9enums.xtr';
import * as E from './q9enums.xtr';
import { Q9Direction, Q9Tone } from './q9barrel.xtr';

export function euSum(): f64 {
  return enStep(D.Left) + D.Right * 100 + E.Q9Dir.Down * 1000 + Q9Direction.Right * 10000 + E.Q9Bits.D;
}

export function euColor(c: Q9Color): string {
  return c === Q9Tone.Green ? 'green' : c === E.Q9Color.Red ? 'red' : `other:${c}`;
}

export function euName(d: E.Q9Dir): string {
  return (D[d] ?? '?') + '/' + (Q9Direction[d] ?? '?') + '/' + E.enName(d);
}

export function euCell(d: Q9Direction): E.Q9Cell {
  return E.inCell(d, Q9Tone.Green);
}
