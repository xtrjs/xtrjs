// Six versions of one store, saved to the same file by tests/store-persist-diff.test.ts, which alternates them in both
// builds. Every version has the same method, act(k, a, s), so one random sequence drives any of them: k picks the field
// (the same field in every version that has it), a and s give the values. Between versions fields are added, removed,
// widened (i32 to f64, T to an optional form), narrowed (the reverse), reordered; enums renumbered or given members
// more or less; union variants added, removed or reordered; the rows of the table changed. One crate holds them all.
import { Store, Table, type Transient } from 'xtrjs/store';

// ---- V0: the first version ----

enum L0 { Low = 0, Mid = 1, High = 2 }
type S0 = { kind: 'dot' } | { kind: 'line'; len: i32 };
type R0 = { id: i32; name: string; qty: i32 };

export class V0 extends Store {
  #n: i32 = 0;
  #title: string = '';
  #lvl: L0 = L0.Low;
  #mode: 'a' | 'b' = 'a';
  #tags: string[] = [];
  #shapes: S0[] = [];
  #rows = new Table<R0>('id');
  #scores: Map<string, i32> = new Map();
  #maybe: i32 | undefined = undefined;
  #pt: [i32, string] = [0, ''];
  #when: Date = new Date(0);
  #hover: Transient<i32> = 0;

  act(k: i32, a: i32, s: string): void {
    switch (k) {
      case 0: this.#n = (this.#n + a) | 0; break;
      case 1: this.#title = this.#title.length > 1500 ? s : this.#title + s + s; break;
      case 2: this.#lvl = a % 3 === 0 ? L0.Low : a % 3 === 1 ? L0.Mid : L0.High; break;
      case 3: this.#mode = a % 2 === 0 ? 'a' : 'b'; break;
      case 4: this.#tags.push(s); if (this.#tags.length > 5) this.#tags.shift(); break;
      case 5: this.#shapes.push(a % 2 === 0 ? { kind: 'dot' } : { kind: 'line', len: a }); if (this.#shapes.length > 4) this.#shapes.shift(); break;
      case 6: this.#rows.set({ id: (a % 8) | 0, name: s, qty: a }); break;
      case 7: this.#rows.remove((a % 8) | 0); break;
      case 8: if (a % 4 === 0) this.#scores.delete(s); else this.#scores.set(s, a); break;
      case 9: this.#maybe = a % 3 === 0 ? undefined : a; break;
      case 10: this.#pt = [a, s]; break;
      case 11: this.#hover = a; break;
      case 12: this.#when = new Date(a * 1000); break;
      default: break;
    }
  }
}

// ---- V1: wider: f64 for i32, an enum renumbered, one more literal, one more variant first, rows with a new optional field ----

enum L1 { High = 0, Low = 5, Mid = 7 }
type S1 = { kind: 'line'; len: f64 } | { kind: 'circle'; r: f64 } | { kind: 'dot' };
type R1 = { id: i32; qty: f64; name: string; note?: string };

export class V1 extends Store {
  #n: f64 = 0;
  #title: string = '';
  #lvl: L1 = L1.Low;
  #mode: 'a' | 'b' | 'c' = 'a';
  #tags: string[] = [];
  #shapes: S1[] = [];
  #rows = new Table<R1>('id');
  #scores: Map<string, f64> = new Map();
  #maybe: f64 | undefined = undefined;
  #pt: [f64, string] = [0, ''];
  #when: Date = new Date(0);
  #extra: boolean = false;
  #hover: Transient<i32> = 0;

  act(k: i32, a: i32, s: string): void {
    switch (k) {
      case 0: this.#n = this.#n + a / 4; break;
      case 1: this.#title = this.#title.length > 1500 ? s : this.#title + s + s; break;
      case 2: this.#lvl = a % 3 === 0 ? L1.Low : a % 3 === 1 ? L1.Mid : L1.High; break;
      case 3: this.#mode = a % 3 === 0 ? 'a' : a % 3 === 1 ? 'b' : 'c'; break;
      case 4: this.#tags.push(s); if (this.#tags.length > 5) this.#tags.shift(); break;
      case 5: this.#shapes.push(a % 3 === 0 ? { kind: 'dot' } : a % 3 === 1 ? { kind: 'line', len: a / 2 } : { kind: 'circle', r: a }); if (this.#shapes.length > 4) this.#shapes.shift(); break;
      case 6: this.#rows.set({ id: (a % 8) | 0, qty: a / 2, name: s, note: a % 2 === 0 ? undefined : s }); break;
      case 7: this.#rows.remove((a % 8) | 0); break;
      case 8: if (a % 4 === 0) this.#scores.delete(s); else this.#scores.set(s, a / 2); break;
      case 9: this.#maybe = a % 3 === 0 ? undefined : a; break;
      case 10: this.#pt = [a / 2, s]; break;
      case 11: this.#hover = a; break;
      case 12: this.#when = new Date(a * 1000); break;
      case 13: this.#extra = !this.#extra; break;
      default: break;
    }
  }
}

// ---- V2: V0's types in another order, an enum member and the scores gone, a new field ----

enum L2 { Low = 0, High = 2 }
type S2 = { kind: 'dot' } | { kind: 'line'; len: i32 };
type R2 = { qty: i32; name: string; id: i32 };

export class V2 extends Store {
  #rows = new Table<R2>('id');
  #pt: [i32, string] = [0, ''];
  #maybe: i32 | undefined = undefined;
  #shapes: S2[] = [];
  #tags: string[] = [];
  #mode: 'b' | 'a' = 'a';
  #lvl: L2 = L2.Low;
  #title: string = '';
  #extra: boolean = false;
  #when: Date = new Date(0);
  #n: i32 = 0;

  act(k: i32, a: i32, s: string): void {
    switch (k) {
      case 0: this.#n = (this.#n + a) | 0; break;
      case 1: this.#title = this.#title.length > 1500 ? s : this.#title + s + s; break;
      case 2: this.#lvl = a % 2 === 0 ? L2.Low : L2.High; break;
      case 3: this.#mode = a % 2 === 0 ? 'a' : 'b'; break;
      case 4: this.#tags.push(s); if (this.#tags.length > 5) this.#tags.shift(); break;
      case 5: this.#shapes.push(a % 2 === 0 ? { kind: 'dot' } : { kind: 'line', len: a }); if (this.#shapes.length > 4) this.#shapes.shift(); break;
      case 6: this.#rows.set({ qty: a, name: s, id: (a % 8) | 0 }); break;
      case 7: this.#rows.remove((a % 8) | 0); break;
      case 9: this.#maybe = a % 3 === 0 ? undefined : a; break;
      case 10: this.#pt = [a, s]; break;
      case 12: this.#when = new Date(a * 1000); break;
      case 13: this.#extra = !this.#extra; break;
      default: break;
    }
  }
}

// ---- V3: optional forms, an enum member more, an optional field in a variant, a nullable column ----

enum L3 { Low = 0, Mid = 1, High = 2, Top = 3 }
type S3 = { kind: 'line'; len: i32; w?: f64 } | { kind: 'dot' };
type R3 = { id: i32; name: string; qty: i32 | null | undefined };

export class V3 extends Store {
  #n: i32 | undefined = 0;
  #title: string | null = '';
  #lvl: L3 = L3.Low;
  #mode: 'a' | 'b' | 'c' | 'd' = 'a';
  #tags: (string | undefined)[] = [];
  #shapes: S3[] = [];
  #rows = new Table<R3>('id');
  #scores: Map<string, i32 | null> = new Map();
  #maybe: i32 | null | undefined = undefined;
  #pt: [i32, string] = [0, ''];
  #hover: Transient<i32> = 0;

  act(k: i32, a: i32, s: string): void {
    switch (k) {
      case 0: this.#n = a % 5 === 0 ? undefined : a; break;
      case 1: this.#title = a % 7 === 0 ? null : s; break;
      case 2: this.#lvl = a % 4 === 0 ? L3.Low : a % 4 === 1 ? L3.Mid : a % 4 === 2 ? L3.High : L3.Top; break;
      case 3: this.#mode = a % 4 === 0 ? 'a' : a % 4 === 1 ? 'b' : a % 4 === 2 ? 'c' : 'd'; break;
      case 4: this.#tags.push(a % 3 === 0 ? undefined : s); if (this.#tags.length > 5) this.#tags.shift(); break;
      case 5: this.#shapes.push(a % 2 === 0 ? { kind: 'dot' } : { kind: 'line', len: a, w: a % 3 === 0 ? undefined : a / 8 }); if (this.#shapes.length > 4) this.#shapes.shift(); break;
      case 6: this.#rows.set({ id: (a % 8) | 0, name: s, qty: a % 3 === 0 ? null : a % 3 === 1 ? undefined : a }); break;
      case 7: this.#rows.remove((a % 8) | 0); break;
      case 8: if (a % 4 === 0) this.#scores.delete(s); else this.#scores.set(s, a % 4 === 1 ? null : a); break;
      case 9: this.#maybe = a % 3 === 0 ? undefined : a % 3 === 1 ? null : a; break;
      case 10: this.#pt = [a, s]; break;
      case 11: this.#hover = a; break;
      default: break;
    }
  }
}

// ---- V4: fields gone, an array become a Set, a variant gone and one more, rows without a field, a new field ----

enum L4 { Low = 0, Mid = 1, High = 2 }
type S4 = { kind: 'circle'; r: f64 } | { kind: 'line'; len: f64 };
type R4 = { id: i32; name: string };

export class V4 extends Store {
  #title: string = '';
  #lvl: L4 = L4.Low;
  #mode: 'a' | 'b' = 'a';
  #tags: Set<string> = new Set();
  #shapes: S4[] = [];
  #rows = new Table<R4>('id');
  #scores: Map<string, i32> = new Map();
  #extra: boolean = false;
  #count: i32 = 0;

  act(k: i32, a: i32, s: string): void {
    switch (k) {
      case 0: this.#count++; break;
      case 1: this.#title = this.#title.length > 1500 ? s : this.#title + s + s; break;
      case 2: this.#lvl = a % 3 === 0 ? L4.Low : a % 3 === 1 ? L4.Mid : L4.High; break;
      case 3: this.#mode = a % 2 === 0 ? 'a' : 'b'; break;
      case 4: if (a % 3 === 0) this.#tags.delete(s); else this.#tags.add(s); break;
      case 5: this.#shapes.push(a % 2 === 0 ? { kind: 'circle', r: a } : { kind: 'line', len: a }); if (this.#shapes.length > 4) this.#shapes.shift(); break;
      case 6: this.#rows.set({ id: (a % 8) | 0, name: s }); break;
      case 7: this.#rows.remove((a % 8) | 0); break;
      case 8: if (a % 4 === 0) this.#scores.delete(s); else this.#scores.set(s, a); break;
      case 13: this.#extra = !this.#extra; break;
      default: break;
    }
  }
}

// ---- V5: V0 with the enum renumbered, the variants in the other order, and new fields of other kinds ----

enum L5 { Low = 10, Mid = 20, High = 30 }
type S5 = { kind: 'line'; len: i32 } | { kind: 'dot' };
type R5 = { id: i32; name: string; qty: i32 };

export class V5 extends Store {
  #n: i32 = 0;
  #title: string = '';
  #lvl: L5 = L5.Low;
  #mode: 'a' | 'b' = 'a';
  #tags: string[] = [];
  #shapes: S5[] = [];
  #rows = new Table<R5>('id');
  #scores: Map<string, i32> = new Map();
  #maybe: i32 | undefined = undefined;
  #pt: [i32, string] = [0, ''];
  #when: Date = new Date(0);
  #big: Float64Array = new Float64Array(0);
  #lists: Map<i32, string[]> = new Map();

  act(k: i32, a: i32, s: string): void {
    switch (k) {
      case 0: this.#n = (this.#n + a) | 0; break;
      case 1: this.#title = this.#title.length > 1500 ? s : this.#title + s + s; break;
      case 2: this.#lvl = a % 3 === 0 ? L5.Low : a % 3 === 1 ? L5.Mid : L5.High; break;
      case 3: this.#mode = a % 2 === 0 ? 'a' : 'b'; break;
      case 4: this.#tags.push(s); if (this.#tags.length > 5) this.#tags.shift(); break;
      case 5: this.#shapes.push(a % 2 === 0 ? { kind: 'dot' } : { kind: 'line', len: a }); if (this.#shapes.length > 4) this.#shapes.shift(); break;
      case 6: this.#rows.set({ id: (a % 8) | 0, name: s, qty: a }); break;
      case 7: this.#rows.remove((a % 8) | 0); break;
      case 8: if (a % 4 === 0) this.#scores.delete(s); else this.#scores.set(s, a); break;
      case 9: this.#maybe = a % 3 === 0 ? undefined : a; break;
      case 10: this.#pt = [a, s]; break;
      case 12: this.#when = new Date(a * 1000); break;
      case 13: { const b = new Float64Array(a & 31); b.fill(a / 3); this.#big = b; break; }
      case 14: { const key: i32 = (a % 4) | 0; if (this.#lists.has(key)) this.#lists.get(key)!.push(s); else this.#lists.set(key, [s]); break; }
      default: break;
    }
  }
}
