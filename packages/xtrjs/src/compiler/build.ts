import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const CLI = fileURLToPath(new URL('../cli.ts', import.meta.url));

export function buildCrate(file: string, outDir: string): { bin: string; compileMs: number; buildMs: number } {
  let t = performance.now();
  const c = spawnSync('node', [CLI, 'compile', file, '--out', outDir], { encoding: 'utf8' });
  if (c.status !== 0) throw new Error(c.stderr);
  const compileMs = performance.now() - t;

  t = performance.now();
  const b = spawnSync('cargo', ['build', '--release', '--quiet'], { cwd: outDir, encoding: 'utf8' });
  if (b.status !== 0) throw new Error(b.stderr);
  return { bin: join(outDir, 'target/release/xtr_out'), compileMs, buildMs: performance.now() - t };
}

const toHex = (x: number) =>
  new DataView(new Float64Array([x]).buffer).getBigUint64(0, true).toString(16).padStart(16, '0');
const fromHex = (h: string) => {
  const dv = new DataView(new ArrayBuffer(8));
  dv.setBigUint64(0, BigInt('0x' + h), true);
  return dv.getFloat64(0, true);
};

export function runBin(bin: string, fn: string, period: number, values: ArrayLike<number>): { values: number[]; ns: number } {
  const input = `${fn} ${period}\n${Array.from(values, toHex).join(' ')}\n`;
  const r = spawnSync(bin, { input, encoding: 'utf8', maxBuffer: 1 << 30 });
  if (r.status !== 0) throw new Error(`${fn}(period=${period}, n=${values.length}) exited with ${r.status}: ${r.stderr}`);
  const ns = Number(/^ns (\d+)/m.exec(r.stderr)?.[1]);
  return { values: r.stdout.split('\n').filter(Boolean).map(fromHex), ns };
}
