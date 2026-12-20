// Types of `xtrjs/react` (react/index.cjs).
// A .d.cts: TypeScript reads it as the CommonJS file it describes (the package is "type": "module"), so a CommonJS
// consumer under node16 or nodenext can import it, and an ES module too.
import type { Store } from 'xtrjs/store';

/**
 * The result of `selector` over `store`; the component renders again when it changes by value (arrays, plain objects,
 * maps, sets, dates and typed arrays compared at any depth; Object.is for anything else). An inline selector is fine: an equal result is the same object as in the last render. A selector
 * defined outside the component (or kept with useCallback) also avoids subscribing again on every render.
 */
export declare function useStore<S extends Store, T>(store: S, selector: (store: S) => T): T;
