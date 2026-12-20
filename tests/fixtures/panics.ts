// Shapes that used to panic natively (tests/panics.test.ts; inventory in docs/measurements/panics-2026-12-13.md). Each
// one now gives JavaScript's result, or an error a `catch` catches.

/** `a[i] = …` after a range check, with a right-hand side that shortens the array (JavaScript: holes). */
export function writeAfterPop(i: i32): f64 {
  const a: f64[] = [1, 2, 3];
  try {
    if (i >= 0 && i < a.length) {
      a[i] = a.pop()! + a.pop()!;
    }
  } catch (e) {
    return e instanceof RangeError ? -1 : -2;
  }
  return a.length;
}

export function sumAfterPop(i: i32): f64 {
  const a: f64[] = [1, 2, 3];
  try {
    if (i >= 0 && i < a.length) {
      a[i] += a.pop()!;
    }
  } catch (e) {
    return e instanceof RangeError ? -1 : -2;
  }
  return a.length;
}

function shrinks(a: f64[]): f64 {
  a.length = 0;
  return 7;
}

export function writeAfterShrink(i: i32): f64 {
  const a: f64[] = [1, 2, 3];
  try {
    if (i >= 0 && i < a.length) {
      a[i] = shrinks(a);
    }
  } catch (e) {
    return e instanceof RangeError ? -1 : -2;
  }
  return a.length;
}

class Bag {
  items: f64[] = [1];
  a: f64[] = [1, 2, 3];
  /** `++` on an element of an Array field, with an index that is not proven. */
  inc(i: i32): f64 {
    try {
      this.items[i]++;
    } catch (e) {
      return e instanceof RangeError ? -1 : -2;
    }
    return this.items.length;
  }
  dec(i: i32): f64 {
    try {
      --this.items[i];
    } catch (e) {
      return e instanceof RangeError ? -1 : -2;
    }
    return this.items.length;
  }
  empty(): f64 {
    this.a.length = 0;
    return 5;
  }
  /** A write into a field after a range check, whose right-hand side empties the field. */
  writes(i: i32): f64 {
    try {
      if (i >= 0 && i < this.a.length) this.a[i] = this.empty();
    } catch (e) {
      return e instanceof RangeError ? -1 : -2;
    }
    return this.a.length;
  }
}

export function incField(i: i32): f64 {
  return new Bag().inc(i);
}

export function fieldDecl(i: i32): f64 {
  return new Bag().dec(i);
}

export function writeField(i: i32): f64 {
  return new Bag().writes(i);
}

type Leg = { kind: 'walk'; meters: f64 } | { kind: 'bus'; line: f64 };

class Holder {
  leg: Leg = { kind: 'walk', meters: 5 };
  change(): void {
    this.leg = { kind: 'bus', line: 3 };
  }
  /** A call before the check, and an early return: nothing can undo the narrowing (accepted, exact). */
  reads(toChange: boolean): f64 {
    if (toChange) this.change();
    if (this.leg.kind !== 'walk') return -3;
    return this.leg.meters;
  }
}

export function checkedUnion(toChange: boolean): f64 {
  return new Holder().reads(toChange);
}

class Branch {
  left: Branch | undefined = undefined;
  v: f64 = 1;
  clears(): void {
    this.left = undefined;
  }
  /** An optional field narrowed by TypeScript, cleared by a call before the read (JavaScript: the same TypeError). */
  uses(cleanUp: boolean): f64 {
    this.left = new Branch();
    try {
      if (this.left !== undefined) {
        if (cleanUp) this.clears();
        return this.left.v;
      }
      return 0;
    } catch (e) {
      return e instanceof TypeError ? -1 : -2;
    }
  }
}

export function clearedField(cleanUp: boolean): f64 {
  return new Branch().uses(cleanUp);
}

/** A local narrowed by TypeScript, cleared by a local function (JavaScript: TypeError). */
export function nulledLocal(shouldNullify: boolean): f64 {
  let x: string | undefined = 'abc';
  function nullify(): void {
    x = undefined;
  }
  try {
    if (x !== undefined) {
      if (shouldNullify) nullify();
      return x.length;
    }
  } catch (e) {
    return e instanceof TypeError ? -1 : -2;
  }
  return 0;
}
