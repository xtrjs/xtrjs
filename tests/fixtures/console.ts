// console.* inside a .xtr.ts (tests/console.test.ts): the same argument list in JS and in native code, which
// calls back into the runtime's console through the ABI host (XtrHost).
export type Point = { x: f64; y: f64; n: i32; ok: boolean };
// A record with text fields: the console receives an object with its fields, also a lone surrogate.
export type Label = { name: string; v: f64; note: string };

function half(x: f64): f64 {
  console.log('half', x);
  return x / 2;
}

export function registers(x: f64, k: i32, a: Float64Array, b: Int32Array, u: Uint8ClampedArray, p: Point): f64 {
  console.log('x =', x, 'k =', k, x > 0);
  console.info(-0, NaN, Infinity, -Infinity, 0.1 + 0.2, 1e21, 5e-324, Math.imul(k, k));
  console.warn(a, b.subarray(1), u, new Float32Array([1.5, -0]), b.subarray(-1, 3));
  console.error(p, 'ñandú 🎉', '', "quotes \" and \\ and \n");
  console.debug();
  console.log('%d items, %s', k, x);
  // Strings: variables, templates and lone surrogates.
  const t: string = `x=${x} k=${k} ${x > 0}`;
  console.log(t, t + '\uD800', 'ñ' + k, '\uDC00');
  let s: f64 = 0;
  a.forEach((v) => {
    console.log('elem', v);
    s += v;
  });
  for (let i: i32 = 0; i < 2; i++) console.log(i);
  const q: Point = { x: 1, y: 2, n: 3, ok: false };
  // Arguments are evaluated in order: half() logs before this console.log.
  console.log(q, half(x), s);
  // The value of s is taken when the argument is evaluated; the array and the record, when console is called (as in JS).
  console.log(s, a.map((v) => { s += v; return v * 2; }), q);
  const e: Label = { name: 'ñ' + k, v: x, note: '\uD800' };
  console.info(e, q, e.name);
  return s;
}

export function fails(x: f64): f64 {
  console.log('before', x);
  console.error('fails');
  console.log('after');
  return x;
}
