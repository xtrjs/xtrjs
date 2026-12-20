enum Mode {
  Walk,
  Bus,
}

export function speed(m: Mode): number {
  switch (m) {
    case Mode.Walk:
      return 1.4;
    case Mode.Bus:
      return 8;
    default:
      throw new RangeError(`unknown mode ${m}`);
  }
}
