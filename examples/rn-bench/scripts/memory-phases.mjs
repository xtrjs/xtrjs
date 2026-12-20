// Resident memory of the app per phase (MODE=boundary8): samples the process RSS from outside and matches it with the
// 'PHASE … start <ms>' / 'PHASE … end <ms> <µs>' lines (phase start / end) of the app log.
//
//   node scripts/memory-phases.mjs sample ios <udid> <output>       # sample until Ctrl-C (or kill); RSS with ps every 50 ms
//   node scripts/memory-phases.mjs sample android <package> <output> # /proc/<pid>/status of the emulator (adb)
//   node scripts/memory-phases.mjs phases <app log> <samples> [--md]
//
// In `phases` (phases): for each phase, the time per call (from the log), the RSS right before it starts (the last sample
// before 'start') and the peak during the phase (the largest sample between 'start' and 'end'), in MB.
import { spawn, execFileSync } from 'node:child_process';
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';

const [mode, ...args] = process.argv.slice(2);

function pidIos(udid) {
  // Simulator processes are Mac processes: the app binary inside the device udid.
  const ps = execFileSync('ps', ['-axo', 'pid=,command='], { encoding: 'utf8' });
  const l = ps.split('\n').find((x) => x.includes(`/Devices/${udid}/`) && /RnBench\.app\/RnBench(\s|$)/.test(x));
  return l ? Number(l.trim().split(/\s+/)[0]) : undefined;
}

if (mode === 'sample') {
  const [platform, id, output] = args;
  writeFileSync(output, '');
  if (platform === 'ios') {
    let pid;
    const tick = () => {
      pid ??= pidIos(id);
      if (pid) {
        try {
          const kb = Number(execFileSync('ps', ['-o', 'rss=', '-p', String(pid)], { encoding: 'utf8' }).trim());
          if (kb) appendFileSync(output, `${Date.now()} ${kb}\n`);
        } catch {
          pid = undefined;
        }
      }
      setTimeout(tick, 50);
    };
    tick();
  } else {
    // A loop on the emulator: the device time (that of Date.now() in the app) and VmRSS in kB.
    const sh = `while true; do p=$(pidof ${id}); if [ -n "$p" ]; then echo $(date +%s%N) $(grep VmRSS /proc/$p/status); fi; sleep 0.05; done`;
    const adb = spawn('adb', ['shell', sh], { stdio: ['ignore', 'pipe', 'inherit'] });
    let rest = '';
    adb.stdout.on('data', (d) => {
      const ls = (rest + d.toString()).split('\n');
      rest = ls.pop();
      for (const l of ls) {
        const m = /^(\d+) VmRSS:\s+(\d+) kB/.exec(l.trim());
        if (m) appendFileSync(output, `${Math.round(Number(m[1]) / 1e6)} ${m[2]}\n`);
      }
    });
    process.on('SIGTERM', () => { adb.kill(); process.exit(0); });
    process.on('SIGINT', () => { adb.kill(); process.exit(0); });
  }
} else if (mode === 'phases') {
  const [log, samples] = args;
  const md = args.includes('--md');
  const ms = readFileSync(samples, 'utf8').trim().split('\n').map((l) => l.split(' ').map(Number));
  const phases = new Map();
  for (const l of readFileSync(log, 'utf8').split('\n')) {
    const m = /'PHASE', '([^']+)', (\d+), '([NJ])', '(start|end)', (\d+)(?:, '([\d.]+)')?/.exec(l);
    if (!m) continue;
    const k = `${m[1]} ${m[2]} ${m[3]}`;
    const f = phases.get(k) ?? { testCase: m[1], n: Number(m[2]), impl: m[3] };
    f[m[4]] = Number(m[5]);
    if (m[6]) f.us = Number(m[6]);
    phases.set(k, f);
  }
  const rows = [];
  for (const f of phases.values()) {
    const before = ms.filter(([t]) => t <= f.start).at(-1);
    const inside = ms.filter(([t]) => t >= f.start && t <= f.end).map(([, kb]) => kb);
    if (!before || !inside.length) continue;
    const peak = Math.max(...inside);
    rows.push([f.testCase, f.n, f.impl, f.us, (before[1] / 1024).toFixed(0), ((peak - before[1]) / 1024).toFixed(1)]);
  }
  if (md) {
    console.log('| case | size | impl | µs/call | RSS before (MB) | peak growth (MB) |\n|---|---|---|---|---|---|');
    for (const r of rows) console.log(`| ${r.join(' | ')} |`);
  } else {
    for (const r of rows) console.log(r.join('\t'));
  }
} else {
  console.error('usage: memory-phases.mjs sample ios|android <udid|package> <output> | phases <log> <samples> [--md]');
  process.exit(2);
}
