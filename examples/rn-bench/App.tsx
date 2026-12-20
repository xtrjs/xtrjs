import React, { useEffect, useState } from 'react';
import { DevSettings, Platform, ScrollView, Settings, StyleSheet, Text } from 'react-native';
import { checkDev, execute, log, PREFIX } from './bench';
import { runChecks, log as logCheck, reloads } from './checks/run';
import * as frN from './checks/b8boundary.xtr';
import * as frJ from './checks/js/b8boundary';
import { frMatrix, frPatterns } from './boundary';
import { StoreCheck } from './StoreCheck';
import { StoreBench } from './store/screen';
import { PersistScreen } from './store/persist-screen';
import { filesCheck } from './FilesCheck';
import { hashBench } from './hash/bench';

// Mode "checks" (checks/run.ts: native against the JS of each function in checks/*.xtr.ts) instead of the
// benchmark: on iOS `xcrun simctl launch <udid> dev.xtrjs.bench -mode checks` (NSUserDefaults), on Android
// `adb shell am start -n dev.xtrjs.bench/.MainActivity -e mode checks` (the `mode` prop).
// Mode "dates": only the dates and the second batch of classes, to repeat them in other time zones (process TZ:
// `TZ_APP=<zone>` in scripts/run-sim.sh and scripts/run-emu.sh).
// Mode "updated": only Intl and leftovers4, to repeat them with another app locale (`LOCALE_APP=<tag>`).
// Mode "reload" (Debug with native, XTR_BUILD=always): reloads with async calls in flight until `upTo` (ms since
// 1970; `-upTo <ms>` or `-e upTo <ms>`), see reloads in checks/run.ts.
// Modes "state" (exported classes, imports, conveniences), "crash" (only the imports: after changing a .xtr.ts without
// rebuilding the native code) and "memory" (large native instances without references, to sample the process memory).
// Modes of the sixth batch: "sixth" (number and truthiness, unions and tuples, closures, platform, JSON), "hours6" (only the
// local time, for other zones), "memory6" (toUpperCase of 2.2 M units and 20,000 async calls, to sample the memory)
// and "memory7" (memory of native state: 2 MB blocks and cycles through functions). Eighth: "boundary8" (copies at the boundary:
// strings and typed arrays, with times per phase and the memory sampled outside).
// Ninth: "ninth" (imports, spread, rest, enums, spread limit, ES2024–2025, index guards, RefCell, inline).
// Mode "boundary": the boundary matrix and the patterns of docs/boundary.md (boundary.ts), `ROW {json}` lines.
// Mode "store": a store shown with useStore and a button (StoreCheck.tsx).
// Mode "hash": Map and Set hashing with ordinary and prepared keys (hash/bench.ts).
// Mode "files": the files of persisted stores (FilesCheck.ts); launch it twice to see the file survive a relaunch.
// Mode "storebench": the store benchmark (store/screen.tsx, store/README.md): section 9 of the store design, Table
// against the hand-written class and Zustand, 3 runs, one `STORE {json}` line with the medians.
// Modes "persist-save", "persist-xtr4", "persist-xtr6", "persist-zustand4" and "persist-zustand6": the persistence benchmark (store/persist-screen.tsx,
// store/README.md), one phase per launch; scripts/run-persist.sh runs them all.
const CHECKS = ['checks', 'dates', 'updated', 'state', 'crash', 'memory', 'sixth', 'hours6', 'memory6', 'memory7', 'boundary8', 'ninth'];
type Props = { mode?: string | null; upTo?: string | null };

function option(props: Props, k: 'mode' | 'upTo'): string | undefined {
  const v = props[k] ?? (Platform.OS === 'ios' ? Settings.get(k) : undefined);
  return v == null ? undefined : String(v);
}

// os_log truncates long messages: the JSON goes out in numbered chunks (join them in order).
function inChunks(l: (...xs: unknown[]) => void, json: string) {
  const chunks = json.match(/.{1,700}/g) ?? [];
  chunks.forEach((t, i) => l(`RESULT ${i + 1}/${chunks.length}`, t));
}

export default function App(props: Props) {
  const mode = option(props, 'mode') ?? 'bench';
  const upTo = Number(option(props, 'upTo') ?? 0);
  const [text, setText] = useState(CHECKS.includes(mode) ? 'Checking (native against JS)…' : 'Measuring… (1 M candles, Hermes vs XTR over JSI)');

  useEffect(() => {
    if (mode === 'store' || mode === 'storebench' || mode.startsWith('persist-')) return;
    // A little margin so the first screen paints before the JS thread is blocked.
    const t = setTimeout(() => {
      if (mode === 'reload') {
        reloads(upTo, () => DevSettings.reload(), Platform.OS === 'android' ? 30_000 : 0);
        return;
      }
      if (mode === 'hash') {
        try {
          hashBench(() => performance.now(), (x) => log(x));
          log('END');
          setText('hash: see the log');
        } catch (e) {
          log('ERROR', String((e as Error)?.stack ?? e));
          setText(`ERROR: ${String(e)}`);
        }
        return;
      }
      if (mode === 'files') {
        try {
          setText(filesCheck(log));
          log('END');
        } catch (e) {
          log('ERROR', String((e as Error)?.stack ?? e));
          setText(`ERROR: ${String(e)}`);
        }
        return;
      }
      if (mode === 'boundary') {
        const now = () => performance.now();
        const l = (x: string) => log(x);
        log('boundary native', String((globalThis as unknown as { __xtr?: Record<string, unknown> }).__xtr?.frSumRec === frN.frSumRec));
        Promise.resolve()
          .then(() => frMatrix(frN, frJ, now, l))
          .then(() => frPatterns(frN, frJ, now, l))
          .then(
            (rs) => {
              log('END');
              setText(`boundary: ${rs.length} patterns, see the log`);
            },
            (e) => {
              log('ERROR', String((e as Error)?.stack ?? e));
              setText(`ERROR: ${String(e)}`);
            },
          );
        return;
      }
      if (CHECKS.includes(mode)) {
        runChecks(mode).then(
          (r) => {
            inChunks(logCheck, JSON.stringify(r));
            logCheck('END');
            const summary = Object.entries(r.areas as Record<string, { ok: number; diff: number; only: number }>)
              .map(([n, a]) => `area ${n}: ${a.ok} equal, ${a.diff} differences, ${a.only} documented`)
              .join('\n');
            setText(`${r.implementations.summary}\n${summary}`);
          },
          (e) => {
            logCheck('ERROR', String((e as Error)?.stack ?? e));
            setText(`ERROR: ${String(e)}`);
          },
        );
        return;
      }
      try {
        // In development (Metro, __DEV__) the .xtr.ts files run as JS: only a light check.
        const r = __DEV__ ? checkDev() : execute();
        const json = JSON.stringify(r);
        inChunks(log, json);
        // On stdout (real iPhone, devicectl --console) the whole JSON fits in one line.
        (globalThis as unknown as { __xtrOut?: (s: string) => void }).__xtrOut?.(`${PREFIX} JSON ${json}`);
        log('END');
        setText(JSON.stringify(r, null, 2));
      } catch (e) {
        const msg = String((e as Error)?.stack ?? e);
        log('ERROR', msg);
        setText(`ERROR: ${msg}`);
      }
    }, 500);
    return () => clearTimeout(t);
  }, [mode, upTo]);

  if (mode === 'store') return <StoreCheck />;
  if (mode.startsWith('persist-')) {
    return <PersistScreen phase={mode.slice('persist-'.length)} log={(x) => log(x)} onDone={(msg) => log(msg.startsWith('ERROR') ? 'ERROR' : 'END', msg)} />;
  }
  if (mode === 'storebench') {
    return <StoreBench now={() => performance.now()} log={(x) => log(x)} onDone={(msg) => log(msg.startsWith('ERROR') ? 'ERROR' : 'END', msg)} />;
  }
  return (
    <ScrollView contentContainerStyle={styles.c}>
      <Text style={styles.t}>{text}</Text>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  c: { padding: 24, paddingTop: 72 },
  t: { fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace', fontSize: 11 },
});
