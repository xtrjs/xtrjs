export class Counter {
  #count = 0;
  bump(): number {
    return ++this.#count;
  }
  get count(): number {
    return this.#count;
  }
}
