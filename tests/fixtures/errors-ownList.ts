// Custom error classes: tests/errors-ownList.test.ts runs them in Node and in Rust, and recreates in JS (with the
// wrapper's factory) those that escape native code.

export class AppError extends Error {
  code: i32;
  constructor(message: string, code: i32) {
    super(message);
    this.name = 'AppError';
    this.code = code;
  }
}

export class NotFound extends AppError {
  path: string;
  constructor(path: string) {
    super(`not found: ${path}`, 404);
    this.name = 'NotFound';
    this.path = path;
  }
}

export class Plain extends RangeError {}

export class Measurement extends Error {
  value: f64;
  extra?: string;
  name = 'Measurement';
  twice: f64 = 0;
  constructor(value: f64, extra?: string) {
    super();
    this.value = value;
    this.twice = this.value * 2;
    if (extra !== undefined) this.extra = extra + '!';
  }
}

function search(path: string): i32 {
  if (path === '') throw new AppError('empty path', 400);
  if (path.startsWith('x')) throw new NotFound(path);
  if (path === 'r') throw new Plain('range');
  if (path === 'p') throw new Plain();
  return path.length;
}

export function test(path: string): string {
  try {
    return `ok ${search(path)}`;
  } catch (e) {
    let s = '';
    if (e instanceof NotFound) s += `NF ${e.path} ${e.code};`;
    if (e instanceof AppError) s += `AE ${e.code};`;
    if (e instanceof RangeError) s += 'RE;';
    if (e instanceof Plain) s += 'PL;';
    if (e instanceof Error) s += `${e.name}|${e.message}`;
    return s;
  }
}

export function throws(path: string): i32 {
  return search(path);
}

export function measures(v: f64, extra: string): f64 {
  if (extra === '') throw new Measurement(v);
  throw new Measurement(v, extra);
}

export function rethrows(path: string): i32 {
  try {
    return search(path);
  } catch (e) {
    if (e instanceof AppError && e.code === 400) return -1;
    throw e;
  }
}

export function fields(v: f64): string {
  try {
    return measures(v, v > 0 ? 'pos' : '').toString();
  } catch (e) {
    if (e instanceof Measurement) return `${e.name} ${e.value} ${e.twice} ${e.extra ?? 'none'} ${e.message.length}`;
    return 'other';
  }
}
