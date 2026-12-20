export class Accumulator {
  #total = 0;
  add(x: number): number {
    this.#total += x;
    return this.#total;
  }
}
