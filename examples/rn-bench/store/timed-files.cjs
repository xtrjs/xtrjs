// The bench app's stand-in for `xtrjs/store/files.cjs` (metro.config.js and benchmarks/store/persist.ts route it): the
// same exports, but when a cold phase of the persistence benchmark sets `globalThis.__persistbenchReads` before its
// first `persist`, the files object that `files()` gives times its `read` there (store/persist.ts, the cold load split
// into reading the file and the rest). Without that global, it gives the native object as it is. xtrjs is not changed.
'use strict';

const real = require('./files.real.cjs');
let timed;

function files() {
  const f = real.files();
  const acc = globalThis.__persistbenchReads;
  if (f == null || acc == null) return f;
  if (timed === undefined) {
    const now = acc.now;
    timed = new Proxy(f, {
      get(t, k) {
        const x = t[k];
        if (k === 'read') {
          return function (name) {
            const t0 = now();
            const r = x.call(t, name);
            acc.ms += now() - t0;
            acc.calls++;
            if (r != null) acc.bytes += r.byteLength;
            return r;
          };
        }
        return typeof x === 'function' ? x.bind(t) : x;
      },
    });
  }
  return timed;
}

module.exports = Object.assign({}, real, { files: files });
