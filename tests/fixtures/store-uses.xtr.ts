// A store from another *.xtr.ts file (store.xtr.ts) taken by an exported function: one action on it (tests/store-bridge.test.ts).
import { Cart } from './store.xtr';

export function addAll(c: Cart, xs: Float64Array): void { for (const x of xs) c.add(x); }
