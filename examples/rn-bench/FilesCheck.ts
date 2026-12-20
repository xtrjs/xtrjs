// Mode "files": the files of persisted stores (xtrjs/store files.cjs over the module Xtr, cpp/xtr_files.h) in the app, in
// Debug and in Release. Each launch reads the file "check" the previous one wrote, writes the next run number, waits
// until it is on disk and reads it back; launched twice, the second launch must log `previous run 1`. Also the CRC-32C
// vector, strings with a lone surrogate, and keep().
// @ts-ignore: plain CommonJS without types (internal to xtrjs/store)
import { files, unavailable } from '../../packages/xtrjs/store/files.cjs';

type Files = {
  kind: string;
  read(name: string): ArrayBuffer | null;
  write(name: string, body: ArrayBuffer): number;
  wait(ticket: number): void;
  failed(name: string): string | null;
  keep(name: string): string;
  crc32c(b: ArrayBuffer, from: number, to: number): number;
  units(s: string[]): { ends: Uint32Array; units: Uint16Array };
  strings(ends: Uint32Array, units: Uint16Array | Uint8Array): string[];
};

const text = (b: ArrayBuffer) => String.fromCharCode(...new Uint8Array(b));
const bytes = (s: string) => new Uint8Array(Array.from(s, (c) => c.charCodeAt(0))).buffer;

export function filesCheck(log: (...xs: unknown[]) => void): string {
  const f = files() as Files | null;
  if (f == null) throw new Error(`no files: ${unavailable()}`);
  log('files', f.kind, `__DEV__=${__DEV__}`);
  const before = f.read('check');
  const previous = before == null ? 0 : Number(/^run (\d+)/.exec(text(before))?.[1] ?? -1);
  log('files', `previous run ${previous}`);
  const body = `run ${previous + 1} ${new Date().toISOString()} ${'x'.repeat(100000)}`;
  const buffer = bytes(body);
  const t0 = performance.now();
  const ticket = f.write('check', buffer);
  const queued = performance.now() - t0;
  f.wait(ticket);
  const waited = performance.now() - t0;
  const back = f.read('check');
  if (back == null || text(back) !== body) throw new Error('the file read back is not the one written');
  log('files', `wrote run ${previous + 1}: ${body.length} bytes, write ${queued.toFixed(2)} ms, on disk after ${waited.toFixed(1)} ms`);
  if (f.failed('check') !== null) throw new Error('failed() after a good write');
  // Again, with the worker thread already running: the JS thread only copies the bytes and queues them.
  const t1 = performance.now();
  const second = f.write('check', buffer);
  const queued2 = performance.now() - t1;
  f.wait(second);
  log('files', `second write ${queued2.toFixed(2)} ms, on disk after ${(performance.now() - t1).toFixed(1)} ms`);
  const crc = f.crc32c(bytes('123456789'), 0, 9);
  if (crc !== 0xe3069283) throw new Error(`crc32c ${crc.toString(16)}`);
  const lone = ['a\ud800b', '😀', ''];
  const u = f.units(lone);
  const again = f.strings(u.ends, u.units);
  if (again.length !== 3 || again.some((s, i) => s !== lone[i])) throw new Error('units/strings lost a lone surrogate');
  f.wait(f.write('aside', bytes('old')));
  const kept = f.keep('aside');
  if (f.read('aside') !== null) throw new Error('keep() left the file');
  let invalid = '';
  try {
    f.write('x.tmp', bytes('no'));
  } catch (e) {
    invalid = String((e as Error).message);
  }
  log('files', `crc ok, strings ok, kept as ${kept}, invalid name: ${invalid.slice(0, 40)}…`);
  return `files ${f.kind}: previous run ${previous}, wrote run ${previous + 1}`;
}
