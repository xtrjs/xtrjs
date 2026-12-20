// A store with a field for each rule the compiler follows to give a store its shape (docs/store-format.md, "How the
// compiler builds a shape"). tests/store-shape.test.ts pins its shape, with that of store-shape.xtr.ts, to SHAPE_RULES.
import { Store } from 'xtrjs/store';

enum D { A = 3, B = 7 }
enum E { X = 1, Y = 2 }
enum Dup { Down = 5, Back = 5, Up = 0 }
enum Odd { Nan = 0 / 0, Inf = 1 / 0, Neg = -1 / 0 }
type Pt = { x: f64; y: f64 };
// Variants by the value of their tag, not as declared.
type Sorted = { k: 'z'; a: i32 } | { k: 'b' } | { k: 'm'; p: Pt };
type BoolTag = { ok: true; v: i32 } | { ok: false; why: string };
// Two fields tell the variants apart: the first by name.
type Two = { n: 2; k: 'y' } | { k: 'x'; n: 1 };
// Two fields tell them apart, but one mixes two enums: the other.
type OneKind = { e: D.A; s: 'b' } | { e: E.X; s: 'a' };
// Tags that mix enum members and a number, and nothing else tells them apart.
type Mixed = { k: 1 } | { k: D.A; v: i32 } | { k: D.B; v: i32 };
// A tag written with an alias: the first member with its value.
type Alias = { d: Dup.Back } | { d: Dup.Up; n: i32 };

export class Rules extends Store {
  #sorted: Sorted = { k: 'b' };
  #bool: BoolTag = { ok: true, v: 0 };
  #two: Two = { k: 'x', n: 1 };
  #oneKind: OneKind = { e: D.A, s: 'b' };
  #mixed: Mixed = { k: 1 };
  #alias: Alias = { d: Dup.Back };
  #lits: 'b' | 'a' | 'c' = 'a';
  #nums: 3 | -1 | 1e999 = 3;
  #odd: Odd = Odd.Nan;
  #dup: Dup = Dup.Up;
  #mixedField: 1 | D.A = 1;
  #twoEnums: D.A | E.Y = D.A;
  #count = 0;
  readonly #name = 'x';
  readonly #on = true;
  #lit: 2 = 2;
  #shared: Map<string, Pt> = new Map();
  #more: Pt[] = [];
  get n(): i32 { return 0; }
}
