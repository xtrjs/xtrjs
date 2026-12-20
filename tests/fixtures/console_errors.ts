// console and errors together (tests/console-errors.test.ts): a console that throws inside an XTR try, console in
// catch and finally, and errors thrown after calling console. Same result in JS and natively.

export function inTry(x: f64): f64 {
  let r: f64 = 0;
  try {
    console.log('try', x);
    r = 1;
    console.log('try2', r);
  } catch (e) {
    console.log('catch', e instanceof RangeError, e instanceof TypeError, e instanceof Error);
    r = 2;
  } finally {
    console.log('finally', r);
  }
  return r;
}

export function rethrows(x: f64): f64 {
  try {
    console.warn('w', x);
    return x;
  } catch (e) {
    if (e instanceof TypeError) return -1;
    throw e;
  } finally {
    console.info('end');
  }
}

export function afterConsole(x: f64): f64 {
  console.log('before', x);
  if (x > 1) throw new RangeError('big');
  return x;
}

export function catchAfterConsole(x: f64): f64 {
  try {
    console.log('a', x);
    if (x > 1) throw new TypeError('t');
    return 0;
  } catch (e) {
    console.error('caught', e instanceof TypeError);
    return 1;
  } finally {
    console.info('f');
  }
}

function annotate(v: f64): f64 {
  console.log('annotate', v);
  return v;
}

export function inCallback(x: f64): f64 {
  const a = new Float64Array([x, x + 1, x + 2]);
  let s: f64 = 0;
  try {
    a.forEach((v) => {
      s += annotate(v);
    });
  } catch (e) {
    console.log('cb', e instanceof Error, s);
    s = -s;
  }
  return s;
}

export function noCatch(x: f64): f64 {
  try {
    console.log('s', x);
  } finally {
    console.log('sf');
  }
  return x;
}

export function sorts(x: f64): f64 {
  const a = new Float64Array([3, 1, x]);
  try {
    a.sort((p, q) => {
      if (p === x || q === x) throw new RangeError('cmp');
      return p - q;
    });
  } catch (e) {
    console.log('sorts', e instanceof RangeError, a);
  }
  return a[0] + a[1] * 10 + a[2] * 100;
}
