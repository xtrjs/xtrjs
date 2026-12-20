// Imports from another *.xtr.ts without the extension (as written in a React Native app).
import { doubleIt, type P } from './geo.xtr';

export function quadruple(p: P): f64 {
  return doubleIt(doubleIt(p.x));
}
