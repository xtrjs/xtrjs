// switch, do … while, for … of and labels: each function runs in Node and in Rust with the same inputs.

export function classify(x: i32): i32 {
  let r: i32 = 0;
  switch (x) {
    case 0:
      r = 100;
      break;
    case 1:
    case 2:
      r = 200;
    // continues into the next case (fall-through)
    case 3:
      r = (r + 3) | 0;
      break;
    default:
      r = -1;
    case 10:
      r = (r + 10) | 0;
  }
  return r;
}

// With `===`: -0 matches 0 and NaN matches nothing. A switch with a default that returns in every branch
// ends the function.
export function switchF64(x: f64): i32 {
  switch (x) {
    case 0:
      return 1;
    case 0.5:
      return 2;
    case Infinity:
      return 3;
    case NaN:
      return 4;
    default:
      return 5;
  }
}

export function switchBool(b: boolean, c: boolean): i32 {
  switch (b) {
    case c:
      return 1;
    default:
      return 0;
  }
}

export function switchNoDefault(x: i32): i32 {
  let r: i32 = 7;
  switch (x) {
    case 1:
      r = 1;
  }
  return r;
}

// `continue` inside a switch goes to the loop; `break`, to the switch. A clause with braces declares variables.
export function switchInLoop(n: i32): i32 {
  let s: i32 = 0;
  for (let i: i32 = 0; i < n; i++) {
    switch ((i % 4) | 0) {
      case 0:
        continue;
      case 1:
        s = (s + 1) | 0;
        break;
      case 2: {
        const t: i32 = i << 1;
        s = (s + t) | 0;
        break;
      }
      default:
        s = (s - 1) | 0;
    }
    s = (s + 100) | 0;
  }
  return s;
}

// The body runs at least once; `continue` jumps to the condition.
export function doWhile(n: i32): i32 {
  let i: i32 = 0;
  let s: i32 = 0;
  do {
    i++;
    if (((i % 3) | 0) === 0) continue;
    s = (s + i) | 0;
  } while (i < n);
  return s;
}

export function sumOf(a: Float64Array): f64 {
  let s: f64 = 0;
  for (const v of a) s += v;
  return s;
}

// The JS iterator reads each element when it reaches it: writes ahead of it are seen.
export function ofSeesWrites(a: Int32Array): i32 {
  let i: i32 = 0;
  let s: i32 = 0;
  for (let v of a) {
    const j: i32 = (i + 1) | 0;
    if (j < a.length) a[j] = (a[j] + v) | 0;
    v = v ^ s;
    s = (s + v) | 0;
    i = j;
  }
  return s;
}

function ramp(n: i32): Float64Array {
  const a: Float64Array = new Float64Array(n);
  for (let i: i32 = 0; i < n; i++) a[i] = f64(i) * 0.5;
  return a;
}

export function ofCall(n: i32): f64 {
  let s: f64 = 0;
  for (const v of ramp(n)) {
    if (v > 3) break;
    s = s * 2 + v;
  }
  return s;
}

export function findPair(a: Int32Array, target: i32): i32 {
  let found: i32 = -1;
  outer: for (let i: i32 = 0; i < a.length; i++) {
    for (let j: i32 = (i + 1) | 0; j < a.length; j++) {
      if (a[j] < 0) continue outer;
      if (((a[i] + a[j]) | 0) === target) {
        found = (Math.imul(i, 1000) + j) | 0;
        break outer;
      }
    }
  }
  return found;
}

export function labeledLoops(n: i32): i32 {
  let c: i32 = 0;
  let i: i32 = 0;
  loop1: while (i < n) {
    i++;
    let j: i32 = 0;
    do {
      j++;
      if (j === 3) continue loop1;
      if (Math.imul(i, j) > 20) break loop1;
      c = (c + j) | 0;
    } while (j < 5);
  }
  return (Math.imul(c, 100) + i) | 0;
}

export function labeledBlock(x: i32): i32 {
  let r: i32 = 0;
  blk: {
    if (x > 0) break blk;
    r = 1;
  }
  return r;
}

export function breakFromSwitch(n: i32): i32 {
  let c: i32 = 0;
  a: b: for (let i: i32 = 0; i < n; i++) {
    switch (i) {
      case 5:
        break a;
      case 2:
        continue b;
      default:
        c++;
    }
  }
  return c;
}

export function whileTrue(n: i32): i32 {
  let i: i32 = 0;
  while (true) {
    i++;
    if (i > n) return i;
  }
}
