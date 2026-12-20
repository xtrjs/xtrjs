// The store benchmark on the device (MODE=storebench, README.md): the rows of section 9 of the store design that are not
// about disk, three times, then one log line with the medians. Nothing to touch once launched.
//
// 1. Without React (store/model.ts, the same code as benchmarks/store/table.ts on the Mac): the store over Store and
//    Table (store/items.xtr.ts) against the hand-written class (store/hand.xtr.ts).
// 2. React at 60 ticks/s for 10 s, n = 100,000: a top 20 by change and a list of the rows (VirtualizedList, ~30 visible),
//    for the table store (useStore), the hand-written class (useSyncExternalStore over its version, rows packed and
//    reused when unchanged, as in the first benchmark) and Zustand (the same immutable store as the first benchmark).
//    Then the same ticks with the top 20 and 50 mounted components, each subscribed to its own row.
//    Measured: ticks applied per second; tick → React commit (useLayoutEffect of whatever rendered, from each tick's
//    own send time) over the ticks that change what the screen selects, worked out in plain JavaScript before the
//    ticks (screenChanges): the same ticks for every implementation, and a tick that changes nothing on the screen is
//    never lag; the share of those ticks with a commit of their own, and those no commit followed; JS time of the tick
//    itself (the action and the notices); renders per tick.
import React, { memo, useEffect, useLayoutEffect, useState, useSyncExternalStore } from 'react';
import { Platform, StyleSheet, Text, View, VirtualizedList } from 'react-native';
import { create } from 'zustand';
import * as store from 'xtrjs/store';
import { useStore } from 'xtrjs/react';
import * as hand from './hand.xtr';
import * as items from './items.xtr';
import { CommitProbe, HandStore, loadTable, makeItems, makeTicks, median, medians, pct, plain, runCore, same, screenChanges, storeParts, topChange, unpackRows } from './model';
import type { Item, Result, Tick } from './model';

type Any = any;
const N = 100000;
const RUNS = 3;
const RATE = 60;
const SECONDS = 10;
const ROW_H = 22;
const WIN = 100; // rows read around the visible ones
const CELLS = 50;

type Deps = { now: () => number; log: (s: string) => void; onDone: (msg: string) => void };

// ---------------------------------------------------------------------------------------------------------------
// What a commit after a tick is measured with

const probe = {
  ticks: new CommitProbe(() => 0),
  renders: { screen: 0, top: 0, row: 0, cell: 0 },
};
const useCommit = () => useLayoutEffect(() => probe.ticks.commit());

// ---------------------------------------------------------------------------------------------------------------
// Sources: the hand-written class and Zustand behind the screen of the first benchmark; the table store has its own

type Src = {
  name: string;
  subscribe: (cb: () => void) => () => void;
  version: () => number;
  top: () => Item[];
  row: (i: number) => Item | undefined;
  cell: (id: number) => Item | undefined;
  useCell: (id: number) => Item | undefined;
  tick: (t: Tick) => void;
};

/** Reuses the previous object of a row when nothing changed (so memo rows do not render again); keeps up to ~2,000 rows. */
function reuser() {
  let seen = new Map<number, Item>();
  return (r: Item): Item => {
    if (seen.size > 2000) seen = new Map();
    const p = seen.get(r.id);
    if (p !== undefined && p.price === r.price && p.name === r.name && p.category === r.category) return p;
    seen.set(r.id, r);
    return r;
  };
}

type ZState = { items: Item[]; open: Record<number, number>; applyPrices: (ids: Int32Array, prices: Float64Array) => void };

function zustandSrc(base: Item[]): Src {
  const open: Record<number, number> = {};
  for (const it of base) open[it.id] = it.price;
  const z = create<ZState>()((set) => ({
    items: base.map((it) => ({ ...it })),
    open,
    applyPrices: (ids, prices) =>
      set((s) => {
        const m = new Map<number, number>();
        for (let i = 0; i < ids.length; i++) m.set(ids[i], prices[i]);
        return { items: s.items.map((it) => (m.has(it.id) ? { ...it, price: m.get(it.id)! } : it)) };
      }),
  }));
  let version = 0;
  const ls = new Set<() => void>();
  z.subscribe(() => {
    version++;
    ls.forEach((l) => l());
  });
  let topCache: { items: Item[]; top: Item[] } | null = null;
  return {
    name: 'zustand',
    subscribe: (cb) => {
      ls.add(cb);
      return () => void ls.delete(cb);
    },
    version: () => version,
    top: () => {
      const s = z.getState();
      if (topCache?.items !== s.items) topCache = { items: s.items, top: topChange(s.items, s.open, 20) };
      return topCache.top;
    },
    row: (i) => z.getState().items[i],
    cell: (id) => z.getState().items[id],
    // Zustand's own hook with a selector of the row (items are in id order and never removed).
    useCell: (id) => z((s) => s.items[id]),
    tick: (t) => z.getState().applyPrices(t.ids, t.prices),
  };
}

function handSrc(base: Item[]): Src {
  const x = new HandStore(hand);
  x.load(base);
  x.viewAll();
  const reuseTop = reuser();
  const reuseWin = reuser();
  const reuseCell = reuser();
  let topV = -1;
  let topRows: Item[] = [];
  let win: { v: number; rows: Item[] } = { v: -1, rows: [] };
  const bi = new Int32Array(WIN + 64);
  const bp = new Float64Array(WIN + 64);
  const bc = new Int32Array(WIN + 64);
  const bl = new Int32Array(WIN + 64);
  let cellV = -1;
  let cells = new Map<number, Item>();
  const one = new Int32Array(1);
  const subscribe = (cb: () => void) => x.subscribe(cb);
  const cell = (id: number) => {
    if (cellV !== x.version) {
      cellV = x.version;
      cells = new Map();
    }
    let r = cells.get(id);
    if (r === undefined) {
      one[0] = id;
      r = reuseCell(x.native.rowsOf(one, 1)[0] as Item);
      cells.set(id, r);
    }
    return r;
  };
  return {
    name: 'hand',
    subscribe,
    version: () => x.version,
    top: () => {
      if (topV !== x.version) {
        topRows = x.topPacked(20).map(reuseTop);
        topV = x.version;
      }
      return topRows;
    },
    row: (i) => {
      if (win.v !== x.version || i >= win.rows.length) {
        const t = x.native.pagePacked(0, WIN + 60, bi, bp, bc, bl);
        win = { v: x.version, rows: unpackRows(t, WIN + 60, bi, bp, bc, bl).map(reuseWin) };
      }
      return win.rows[i];
    },
    cell,
    useCell: (id) => useSyncExternalStore(subscribe, () => cell(id)),
    tick: (t) => x.applyPrices(t.ids, t.prices),
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Components

const Row = memo(function Row({ item, index }: { item: Item | undefined; index: number }) {
  probe.renders.row++;
  useCommit();
  return (
    <Text style={styles.row} numberOfLines={1}>
      {item ? `${item.id}  ${item.name}  ${item.price.toFixed(2)}` : `${index} …`}
    </Text>
  );
});

const TopList = memo(function TopList({ top }: { top: Item[] }) {
  probe.renders.top++;
  useCommit();
  return (
    <View style={styles.top}>
      {top.map((it) => (
        <Text key={it.id} style={styles.topRow} numberOfLines={1}>
          {`${it.name} ${it.price.toFixed(2)}`}
        </Text>
      ))}
    </View>
  );
});

function List({ count, row }: { count: number; row: (i: number) => Item | undefined }) {
  return (
    <VirtualizedList
      data={row}
      getItemCount={() => count}
      getItem={(_: unknown, i: number) => i}
      keyExtractor={(i: number) => String(i)}
      renderItem={({ item: i }: { item: number }) => <Row item={row(i)} index={i} />}
      getItemLayout={(_: unknown, i: number) => ({ length: ROW_H, offset: ROW_H * i, index: i })}
      initialNumToRender={30}
      maxToRenderPerBatch={30}
      windowSize={3}
    />
  );
}

/** The hand-written class and Zustand: the screen subscribes to the version and renders again on every change. */
function SrcScreen({ src }: { src: Src }) {
  const version = useSyncExternalStore(src.subscribe, src.version);
  probe.renders.screen++;
  useCommit();
  const row = React.useMemo(() => (i: number) => src.row(i), [src, version]);
  return (
    <View style={styles.screen}>
      <TopList top={src.top()} />
      <List count={N} row={row} />
    </View>
  );
}

const topSel = (m: items.Items) => m.top(20);
const pageSel = (m: items.Items) => m.page(0, WIN + 60);

/** The table store: one useStore for the top 20, one for the rows of the list (only rows that changed render). */
function TableScreen({ s }: { s: items.Items }) {
  const top = useStore(s, topSel);
  const page = useStore(s, pageSel);
  probe.renders.screen++;
  useCommit();
  const row = React.useMemo(() => (i: number) => page[i] as Item | undefined, [page]);
  return (
    <View style={styles.screen}>
      <TopList top={top as unknown as Item[]} />
      <List count={N} row={row} />
    </View>
  );
}

const Cell = memo(function Cell({ item }: { item: Item | undefined }) {
  probe.renders.cell++;
  useCommit();
  return <Text style={styles.cell} numberOfLines={1}>{item ? `${item.id} ${item.price.toFixed(2)}` : '…'}</Text>;
});

function SrcCell({ src, id }: { src: Src; id: number }) {
  return <Cell item={src.useCell(id)} />;
}

function SrcTopOnly({ src }: { src: Src }) {
  useSyncExternalStore(src.subscribe, src.version);
  return <TopList top={src.top()} />;
}

const cellSels = new Map<number, (m: items.Items) => unknown>();
const cellSel = (id: number) => {
  let f = cellSels.get(id);
  if (!f) cellSels.set(id, (f = (m: items.Items) => m.item(id)));
  return f;
};

function TableCell({ s, id }: { s: items.Items; id: number }) {
  return <Cell item={useStore(s, cellSel(id)) as Item | undefined} />;
}

function TableTopOnly({ s }: { s: items.Items }) {
  return <TopList top={useStore(s, topSel) as unknown as Item[]} />;
}

/** The top 20 and 50 components subscribed each to its own row (ids spread over the table). */
function CellsScreen({ src, s, ids }: { src?: Src; s?: items.Items; ids: number[] }) {
  return (
    <View style={styles.screen}>
      {src ? <SrcTopOnly src={src} /> : <TableTopOnly s={s!} />}
      <View style={styles.cells}>{ids.map((id) => (src ? <SrcCell key={id} src={src} id={id} /> : <TableCell key={id} s={s!} id={id} />))}</View>
    </View>
  );
}

// ---------------------------------------------------------------------------------------------------------------

type Shown = { kind: 'list' | 'cells'; src?: Src; s?: items.Items; key: string } | null;

export function StoreBench(d: Deps) {
  const [shown, setShown] = useState<Shown>(null);
  const [text, setText] = useState('store benchmark: measuring without React…');
  const cellIds = React.useMemo(() => Array.from({ length: CELLS }, (_, i) => (i * 1999 + 17) % N), []);

  useEffect(() => {
    const { now, log } = d;
    probe.ticks.now = now;
    const sleep = (ms: number) => new Promise<void>((res) => setTimeout(res, Math.max(0, ms)));
    (async () => {
      await sleep(500);
      // ---- 1. Without React ----
      const core: Result[][] = [];
      for (let r = 0; r < RUNS; r++) {
        core.push(runCore({ H: hand, T: items, store, now, log }));
        log(`INFO core run ${r + 1} done`);
        await sleep(200);
      }
      // ---- 2. React at 60 ticks/s ----
      setText('store benchmark: React…');
      const base = makeItems(N, 0, 42);
      const open: Record<number, number> = {};
      for (const it of base) open[it.id] = it.price;
      const ticks = makeTicks(base, 60);
      // Which ticks change what each screen selects (the top 20, and the rows of the list's page or the 50 cells), in
      // plain JavaScript and before anything is timed. MAX_TICKS covers what 10 s at 60/s can send.
      const MAX_TICKS = RATE * SECONDS + RATE;
      const changes = screenChanges(base, ticks, MAX_TICKS, { list: Array.from({ length: WIN + 60 }, (_, i) => i), cells: cellIds });
      const react: Result[][] = [];
      for (let r = 0; r < RUNS; r++) {
        const out: Result[] = [];
        const emit = (op: string, impl: string, ms: number) => {
          out.push({ op, impl, ms });
          log(`ROW ${JSON.stringify({ op, impl, n: N, ms })}`);
        };
        const labelOf = (kind: 'list' | 'cells') => (kind === 'list' ? 'React 60 ticks/s' : `React 60 ticks/s, ${CELLS} row components`);
        // Once per screen: the share of the ticks of 10 s at 60/s that change it.
        for (const kind of ['list', 'cells'] as const) {
          const v = changes[kind].subarray(0, RATE * SECONDS);
          emit(`${labelOf(kind)}: ticks that change the screen (%)`, 'every implementation', (100 * v.reduce((a, b) => a + b, 0)) / v.length);
        }
        for (const name of ['zustand', 'hand', 'table']) {
          for (const kind of ['list', 'cells'] as const) {
            const shows = changes[kind];
            const src = name === 'zustand' ? zustandSrc(base) : name === 'hand' ? handSrc(base) : undefined;
            const s = name === 'table' ? (loadTable(items, base) as items.Items) : undefined;
            setShown({ kind, src, s, key: `${name} ${kind} ${r}` });
            await sleep(1500);
            probe.ticks.reset();
            const c0 = { ...probe.renders };
            const tickMs: number[] = [];
            const t0 = now();
            let sent = 0;
            while (now() - t0 < SECONDS * 1000) {
              await sleep(t0 + (sent * 1000) / RATE - now());
              if (sent >= MAX_TICKS) throw new Error(`${name} ${kind}: more than ${MAX_TICKS} ticks`);
              const tk = ticks[sent % ticks.length];
              const visible = shows[sent] === 1;
              const t = now();
              probe.ticks.sent(t, visible);
              if (s) s.applyTick(tk.ids, tk.prices);
              else src!.tick(tk);
              tickMs.push(now() - t);
              sent++;
            }
            const elapsed = now() - t0;
            await sleep(300);
            // The screen after the ticks against plain JavaScript with the same ticks.
            const ref = base.map((it) => ({ ...it }));
            for (let q = 0; q < sent; q++) {
              const tk = ticks[q % ticks.length];
              for (let i = 0; i < tk.ids.length; i++) ref[tk.ids[i]].price = tk.prices[i];
            }
            const want = topChange(ref, open, 20).map(plain);
            const got = s ? (s.top(20) as unknown as Item[]) : src!.top();
            same(`${name} ${kind} after ${sent} ticks: top 20`, want, got.map(plain));
            const cellWant = cellIds.map((id) => plain(ref[id]));
            const cellGot = cellIds.map((id) => plain((s ? s.item(id) : src!.cell(id)) as Item));
            same(`${name} ${kind} after ${sent} ticks: rows`, cellWant, cellGot);
            const label = labelOf(kind);
            const rr = probe.renders;
            const p = probe.ticks;
            log(`INFO ${name} ${kind}: sent ${sent}, change the screen ${p.visible}, commits ${p.commits} (${p.extra} with no tick that changes the screen), own ${p.own}, missing ${p.missing}`);
            emit(`${label}: ticks applied per second`, name, sent / (elapsed / 1000));
            // Only the ticks that change the screen: their latency, the share of them with a commit of their own, and
            // those no commit followed (300 ms after the last tick).
            emit(`${label}: tick → commit, ticks that change the screen (median)`, name, p.lat.length ? median(p.lat) : NaN);
            emit(`${label}: tick → commit, ticks that change the screen (p95)`, name, p.lat.length ? pct(p.lat, 0.95) : NaN);
            emit(`${label}: ticks that change the screen with their own commit (%)`, name, p.visible ? (100 * p.own) / p.visible : NaN);
            emit(`${label}: ticks that change the screen without a commit`, name, p.missing);
            emit(`${label}: JS time of the tick (median)`, name, median(tickMs));
            const renders = rr.screen - c0.screen + rr.top - c0.top + rr.row - c0.row + rr.cell - c0.cell;
            emit(`${label}: renders per tick`, name, renders / sent);
            setShown(null);
            await sleep(500);
          }
        }
        react.push(out);
        log(`INFO react run ${r + 1} done`);
      }
      const rows = [...medians(core), ...medians(react)].map((x) => [x.op, x.impl, Number(x.ms.toPrecision(4))]);
      // Each row's value in every run, in the order of `rows`: how many runs went over a budget (scripts/final-table.mjs).
      const each = [...medians(core).map((x) => [core, x] as const), ...medians(react).map((x) => [react, x] as const)].map(([runs, x]) =>
        runs.map((rs) => {
          const y = rs.find((z) => z.op === x.op && z.impl === x.impl);
          return y === undefined ? null : Number(y.ms.toPrecision(4));
        }),
      );
      const line = JSON.stringify({ platform: Platform.OS, n: N, runs: RUNS, rows, each });
      log(`STORE ${line}`);
      // os_log (iOS) and logcat (Android, at about 4,000 characters) cut long messages: the same line again in pieces,
      // to join in order.
      storeParts(line).forEach((t) => log(t));
      setText(`store benchmark done: ${rows.length} medians, see the log`);
      d.onDone('store benchmark done');
    })().catch((e) => {
      log(`ERROR ${String((e as Error)?.stack ?? e)}`);
      setText(`ERROR ${String(e)}`);
      d.onDone(`ERROR ${String(e)}`);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (shown === null) return <Text style={styles.msg}>{text}</Text>;
  if (shown.kind === 'cells') return <CellsScreen key={shown.key} src={shown.src} s={shown.s} ids={cellIds} />;
  return shown.src ? <SrcScreen key={shown.key} src={shown.src} /> : <TableScreen key={shown.key} s={shown.s!} />;
}

const styles = StyleSheet.create({
  screen: { flex: 1, paddingTop: 50 },
  top: { height: 20 * 12 + 8, padding: 4, backgroundColor: '#eef' },
  topRow: { fontSize: 9, height: 12 },
  row: { height: ROW_H, fontSize: 12, paddingHorizontal: 8 },
  cells: { flexDirection: 'row', flexWrap: 'wrap', padding: 4 },
  cell: { width: '20%', fontSize: 9, height: 14 },
  msg: { padding: 24, paddingTop: 72, fontSize: 12 },
});
