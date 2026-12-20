// The store of the "store" mode (StoreCheck.tsx): one counter that useStore shows and a button changes.
import { Store } from 'xtrjs/store';

export class TapCounter extends Store {
  #taps: i32 = 0;
  tap(): void { this.#taps++; }
  get taps(): i32 { return this.#taps; }
}
