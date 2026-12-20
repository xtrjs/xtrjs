// MODE=persist-<phase> of the app (README.md, "Saving and loading"): the phases of store/persist.ts, one per launch.
//   persist-save                every save, flush and action case of both stores (4 and 6 fields), the reference's
//                               save, then the files the next launches load
//   persist-xtr4, persist-xtr6  a fresh process that persists one store first thing: persist loads its file cold
//   persist-zustand4, -zustand6 MMKV + JSON.parse into a Zustand store, first thing (the reference of section 9)
// Each prints one `PERSIST {json}` line and the same line in `PERSIST-PART i/n` pieces (logcat cuts long lines), then END
// (scripts/run-persist.sh runs every launch and joins them).
import React, { useEffect, useState } from 'react';
import { NativeModules, Platform, StyleSheet, Text } from 'react-native';
import { create } from 'zustand';
import { createMMKV } from 'react-native-mmkv';
import * as store from 'xtrjs/store';
import * as persist from 'xtrjs/store/persist';
import * as items from './items.xtr';
import * as items4 from './items4.xtr';
import { persistParts, runLoad, runSave, type PersistDeps } from './persist';

// As early as the bundle allows: the time from here to the load is printed too.
const T0 = performance.now();
type Any = any;
const g = globalThis as Any;

/** The files object of the native module Xtr (what persist uses), for the checks that read a store file back. */
function xtrFiles(): Any {
  const m = typeof g.__turboModuleProxy === 'function' ? g.__turboModuleProxy('Xtr') : g.nativeModuleProxy?.Xtr;
  const f = m?.files?.();
  if (f == null) throw new Error('[persistbench] the native module Xtr has no files: rebuild the app');
  return f;
}

function deps(log: (s: string) => void): PersistDeps {
  let files: Any = null;
  const start = performance.now();
  return {
    // `STEP` lines, printed at once (log: os_log and stdout): where a launch that stops was, and when. Outside every
    // timed region.
    step: (what) => log(`STEP ${(performance.now() - start).toFixed(0)} ms ${what}`),
    T: items,
    T4: items4,
    store,
    persist,
    now: () => performance.now(),
    log,
    memory: () => (Platform.OS === 'ios' ? (g.__benchMemory?.() ?? NaN) : (NativeModules.BenchMemory?.rss?.() ?? NaN)),
    heap: () => g.HermesInternal?.getInstrumentedStats?.()?.js_allocatedBytes ?? NaN,
    peak: () => (Platform.OS === 'ios' ? (g.__benchMemoryPeak?.() ?? NaN) : (NativeModules.BenchMemory?.rssPeak?.() ?? NaN)),
    readFile: (name) => (files ??= xtrFiles()).read(name),
    ref: {
      label: 'MMKV',
      open: () => {
        const mmkv = createMMKV({ id: 'persistbench' });
        return { put: (k, v) => mmkv.set(k, v), get: (k) => mmkv.getString(k) };
      },
      zustand: (rows) => create(() => ({ items: rows })),
    },
  };
}

export function PersistScreen(p: { phase: string; log: (s: string) => void; onDone: (msg: string) => void }) {
  const [text, setText] = useState(`persist ${p.phase}…`);
  useEffect(() => {
    const d = deps(p.log);
    const finish = (r: { rows: unknown[]; info: string[] }) => {
      for (const s of r.info) p.log(`INFO ${s}`);
      const line = JSON.stringify({ platform: Platform.OS, phase: p.phase, rows: r.rows });
      p.log(`PERSIST ${line}`);
      persistParts(line).forEach((x) => p.log(x));
      setText(`persist ${p.phase} done: ${r.rows.length} rows`);
      p.onDone('persist done');
    };
    const fail = (e: unknown) => {
      p.log(`ERROR ${String((e as Error)?.stack ?? e)}`);
      setText(`ERROR ${String(e)}`);
      p.onDone(`ERROR ${String(e)}`);
    };
    try {
      if (p.phase === 'save') {
        // Let the first screen paint before the JS thread is busy for a while.
        setTimeout(() => {
          try {
            finish(runSave(d));
          } catch (e) {
            fail(e);
          }
        }, 500);
      } else if (/^(xtr|zustand)[46]$/.test(p.phase)) {
        const r = runLoad(d, p.phase.startsWith('xtr') ? 'xtr' : 'zustand', p.phase.endsWith('4') ? '4' : '6', T0);
        setTimeout(() => {
          try {
            r.later();
            finish(r);
          } catch (e) {
            fail(e);
          }
        }, 3000);
      } else {
        throw new Error(`unknown phase ${p.phase}: save, xtr4, xtr6, zustand4 or zustand6`);
      }
    } catch (e) {
      fail(e);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return <Text style={styles.msg}>{text}</Text>;
}

const styles = StyleSheet.create({ msg: { padding: 24, paddingTop: 72, fontSize: 13 } });
