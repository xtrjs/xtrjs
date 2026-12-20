// Types of `xtrjs/store/persist` (store/persist.cjs): saving stores to files of the app.
// A .d.cts: TypeScript reads it as the CommonJS file it describes (the package is "type": "module"), so a CommonJS
// consumer under node16 or nodenext can import it, and an ES module too.
import type { Store } from 'xtrjs/store';

/**
 * Why `persist` could not load a store's file. The file is already kept aside as `keptAs` (`market.old`, `market.old-2`
 * or `market.old-3`, the three most recent) in the app's folder when `onMismatch` runs: nothing it does, or throws, can
 * lose it.
 * - `damaged`: the bytes are not a whole store file (cut short, changed on disk).
 * - `incompatible`: the types of the store changed in a way the file cannot be read as (docs/store.md).
 * - `newer`: a later version of the app wrote it. Going back to that version does not read it by itself: its data is in
 *   `keptAs`.
 */
export type PersistProblem = { kind: 'damaged' | 'incompatible' | 'newer'; detail: string; keptAs: string };

/**
 * Loads `store` from its file now, synchronously, so the first render already has the data, and saves it from then on:
 * 1 s after the last change, at most 5 s after the first unsaved one, and at once when the app goes to the background or
 * becomes inactive. A change is an action that writes a field that is saved: every field except those declared
 * `Transient<T>`, which keep the value the constructor gives them. If the system kills the app, it loses at most the
 * changes of the last 5 s, while writes succeed; during a streak of failed writes (a full disk), everything since the last
 * write that succeeded. `flush` writes at once.
 *
 * Create each persisted store once, at the top level of a module, and persist it right there:
 * ```ts
 * export const market = new Market();
 * persist(market, { name: 'market' });
 * ```
 * Not inside a component: in development React's StrictMode runs a component's code twice (a `useState` initializer
 * too) and keeps the first store, which the second `persist` replaced, so it would not be saved.
 * - `name`: the file, 1 to 64 characters of `A-Z a-z 0-9 _ . -`, not starting with `.` and not ending in `.tmp`, `.old`
 *   or `.old-<n>`. Two stores cannot share a name, also with another case (`Market`). In Release that is an error. With
 *   `__DEV__` the new store replaces the old one with a warning, because Fast Refresh evaluates the module again: the old
 *   store's state is written first, so the new one loads it, and the old one is not saved any more.
 * - `onMismatch`: called when the file cannot be read, after it was kept aside, with the old data when the types changed
 *   (plain values: a table is an array of its rows) so you can convert it with the store's own methods; what it does is
 *   written to the file before `persist` returns (inside an action, when the action ends), so a kill right after
 *   cannot lose it; a failure of that write goes to `console.error`, and it is tried again 1 s later, then like any
 *   other write. If it throws, the error comes out of `persist`, the kept file stays, and what the store holds then
 *   (anything `onMismatch` changed before throwing) is written 1 s later: the next launch loads that, and does not call
 *   `onMismatch` again. Without
 *   `onMismatch` the store starts with its constructor's values, `persist` warns once on the console, and that state
 *   is written 1 s later.
 *
 * Loading counts as one action: subscribers are notified once (inside an action, with that action's notice), and only if
 * the file existed; what they change during that notice is saved. A write that fails is reported once with
 * `console.error` per streak of failures, and the store is written again with its next change, when the app leaves the
 * foreground, or with `flush`. If the file exists but cannot be read (an I/O error, no permission, iOS before the
 * first unlock when the app starts in the background), or native code fails while loading it, or the file can be read
 * but not kept aside, `persist` does not throw: the file is left as it is, the store keeps its constructor's values and
 * is not saved until the app starts again, one `console.error` says why, and `flush` throws it. In a build without file storage (an app binary built with
 * an older xtrjs), the store works without saving and one warning says why.
 *
 * A persisted store stays in memory until the JavaScript runtime ends (a reload), or until another store takes its name
 * with `__DEV__`. Throws for something that is not a store, a store persisted already, an invalid or taken name, a call
 * inside a selector, or a field that cannot be saved (a function, a class instance: mark it `Transient<T>`).
 *
 * Outside an app the files are in memory. In Node, Jest and Vitest they are silent and belong to the module: each test
 * file, `jest.resetModules()` and `jest.isolateModules()` get new, empty files and no names taken (with Jest's React
 * Native preset `__DEV__` is true, so a name taken twice in one module registry warns instead of throwing). In a web page
 * `persist` warns once that nothing survives a reload.
 */
export declare function persist<S extends Store>(
  store: S,
  options: { name: string; onMismatch?: (problem: PersistProblem, old: Record<string, unknown> | undefined) => void },
): void;

/**
 * Returns once the store's file holds its saved fields as they are now, writing them if it must, or throws the reason (a
 * full disk…). It returns at once when they are already there. It waits for the write on the JavaScript thread: use it
 * for the moments that matter (before a sign-out, after an import), not after every action. Throws for a store that is
 * not persisted, or not saved (see `persist`).
 */
export declare function flush(store: Store): void;

/**
 * Deletes what is saved of the store, for a sign-out: its file, the `.tmp` of a write a killed process left, and every
 * file `persist` kept aside (`<name>.old`, `.old-2`, `.old-3`). It returns once they are gone and the folder is synced, or
 * throws the reason, as `flush` does; no save that was queued or running before it brings them back.
 *
 * It does not touch the store in memory and notifies nobody: reset the store yourself. It cancels the pending save, so
 * `session.reset(); erase(session);` leaves nothing on disk. The store stays persisted, and counts as saved: `flush`,
 * the app leaving the foreground and a Fast Refresh replacement write nothing until it changes; its next change is
 * saved 1 s later, as usual. Called inside an action, everything the action changes, before or after the call, is saved 1 s after
 * the action ends: call it after the action that resets the store to leave nothing. Called from `onMismatch`, it removes
 * the file kept aside too, and nothing is rescued. When the removal fails, what was not saved yet is saved as before,
 * and `flush` writes the store again.
 *
 * Throws for a store that is not persisted, or not saved (see `persist`), with one exception: when its file could not be
 * read or kept aside this run, `erase` removes it, and the store is saved from then on. In an app binary built with an
 * older xtrjs, without a native `remove`, it throws: rebuild the app.
 *
 * The file goes first and the kept files after it, from the oldest: a process killed halfway leaves no file `persist`
 * would load, only the newest kept files, which the next `erase` removes. It does not erase copies outside the app:
 * iCloud or Android backups already made, or a device backup. See "Signing out" in docs/store.md.
 */
export declare function erase(store: Store): void;
