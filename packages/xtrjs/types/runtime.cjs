// CommonJS copy of runtime.ts, for tools that `require()` (for example Jest's `setupFiles`).
// Same semantics as the generated Rust: i32() truncates, saturates and turns NaN into 0.
// Requiring it defines them as globals; `const { i32, f64 } = require('xtrjs/runtime')` also gives them as exports.
'use strict';
globalThis.f64 = (x) => x;
globalThis.i32 = (x) => (Number.isNaN(x) ? 0 : Math.max(-2147483648, Math.min(2147483647, Math.trunc(x))) + 0); // + 0 turns -0 into 0
if (typeof exports === 'object' && exports !== null) {
  exports.f64 = globalThis.f64;
  exports.i32 = globalThis.i32;
}
