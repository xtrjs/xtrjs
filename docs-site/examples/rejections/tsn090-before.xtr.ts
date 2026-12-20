export class Counter {
  count = 0;
  bump(): number {
    return ++this.count;
  }
}
