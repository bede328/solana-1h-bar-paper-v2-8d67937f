// Two-sleeve bot for solana-bars-1h (bars-forward-72h, ranked by net_pnl).
//
// Sleeve A (core): cash by default; deploy hard only into deep, vol-scaled
// washouts (close far below the trailing-24h high / 24h return), with a
// smaller grind tier for fast 6h legs down and a strict unanimous-breadth
// momentum sleeve for confirmed broad uptrends. Exits on take-profit,
// trailing stop, fade, stop-loss or time.
//
// Sleeve B (fast rotation, new in v2): while the core waits in cash, rent
// short EMA-dislocation dips with idle cash only. A rotation trade needs
// broad capitulation breadth (>=71% of assets down over 6h), price at
// least max(2.5 x hourly vol, 0.6%) below its EMA12, and a falling 6h
// tape; it banks half at +1%, exits when the dislocation closes, and is
// force-closed after 8 bars. It may only spend cash above a 45%-of-equity
// reserve and never opens on a bar where a core washout candidate exists,
// so the core always keeps first claim on capital.
//
// Measured locally (dev window + nine 72h sub-windows + synthetic regimes):
// a pure fast-rotation bot capped out far below the core, but the sleeve
// on idle cash lifted dev net_pnl and every sub-window summary statistic.
//
// Deterministic: no clock, no environment, no randomness, no network.

import { runBars, type OrderInput } from './vendor/makefun-bars.ts';

const CORE = {
  size: 0.245, maxPos: 5, deployCap: 0.99,
  deepDd: 0.065, deepR12: -0.027,       // deep washout tier
  grindDd: 0.026, grindR6: -0.027,      // grind tier
  volScale: 0.5, knifeR1: -0.027,
  takeProfit: 0.031,
  trailArm: 0.02, trailGive: 0.015,
  stopLoss: -0.07, maxHold: 32,
  fadeR: 0.01, stretchR6: 0.03,
  cooldown: 1, maxNewPerBar: 3,
  trendSize: 0.20, trendR12: 0.04,      // breadth must be unanimous
  brakeDd: 0.10, brakeScale: 0.5,
  paceStart: 60,                        // >=8-trade guardrail in 72 bars
};

const ROT = {
  emaSpan: 12,
  zEntry: 2.5, minDislocation: 0.006,  // close <= EMA - max(z*vol, min)
  maxR6: -0.005, breadthDown6: 0.71,    // capitulation breadth gate
  size: 0.15, maxOpen: 3, cashReserve: 0.45,
  takeProfit: 0.03, bankAt: 0.01, bankFrac: 0.5,
  stopLoss: -0.06, maxHold: 8,          // dip rental: out within 8 bars
  recoveredDislocation: 0.0, recoveredMinR: 0.005,
};

type Sleeve = 'core' | 'trend' | 'rot';

interface Held {
  entry: number;   // weighted avg fill price (raw units)
  since: number;   // elapsed bar of first fill
  peak: number;    // highest close since entry (raw units)
  banked: boolean;
  sleeve: Sleeve;
}

const history = new Map<string, number[]>();
const ema = new Map<string, number>();
const held = new Map<string, Held>();
const cooldownUntil = new Map<string, number>();
const intent = new Map<string, Sleeve>();
let fillCount = 0;
let peakEquity = 0;

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

await runBars({
  onBatch(state, batch) {
    const elapsed = state.seq - state.warmupBars;
    const symbols = state.hello.symbols.map((s) => s.symbol);
    const emaAlpha = 2 / (ROT.emaSpan + 1);

    for (const bar of batch.bars) {
      const close = Number(BigInt(bar.c));
      const series = history.get(bar.symbol) ?? [];
      series.push(close);
      history.set(bar.symbol, series);
      const prev = ema.get(bar.symbol);
      ema.set(bar.symbol, prev === undefined ? close : prev + emaAlpha * (close - prev));
    }

    for (const fill of batch.fills) {
      if (fill.status !== 'filled') continue;
      fillCount++;
      if (fill.side === 'buy') {
        const price = Number(BigInt(fill.price));
        const qty = Number(BigInt(fill.qty));
        const existing = held.get(fill.symbol);
        if (existing && state.positions.has(fill.symbol)) {
          const totalQty = Number(state.positions.get(fill.symbol)!.qty);
          const prevQty = Math.max(0, totalQty - qty);
          existing.entry = (existing.entry * prevQty + price * qty) / Math.max(1, totalQty);
        } else {
          held.set(fill.symbol, {
            entry: price, since: elapsed, peak: price,
            banked: false, sleeve: intent.get(fill.symbol) ?? 'core',
          });
        }
      } else if (!state.positions.has(fill.symbol)) {
        const gone = held.get(fill.symbol);
        held.delete(fill.symbol);
        cooldownUntil.set(fill.symbol, elapsed + (gone?.sleeve === 'rot' ? 0 : CORE.cooldown));
      } else {
        const h = held.get(fill.symbol);
        if (h) h.banked = true;
      }
    }
    intent.clear();
    for (const s of [...held.keys()]) if (!state.positions.has(s)) held.delete(s);

    if (state.warmingUp) return [];

    const equity = Number(state.equity) / 1e6;
    const cash = Number(state.cash) / 1e6;
    if (peakEquity === 0) peakEquity = equity;
    peakEquity = Math.max(peakEquity, equity);
    const brake = 1 - equity / peakEquity > CORE.brakeDd ? CORE.brakeScale : 1;

    const barsSeen = Math.max(...symbols.map((s) => history.get(s)?.length ?? 0));
    const last = barsSeen - 1;
    const ret = (s: string, h: number): number | null => {
      const a = history.get(s);
      if (!a || last - h < 0 || a[last - h] === undefined) return null;
      return a[last] / a[last - h] - 1;
    };
    const drawdown24 = (s: string): number => {
      const a = history.get(s)!;
      let high = 0;
      for (let k = Math.max(0, last - 23); k <= last; k++) high = Math.max(high, a[k]);
      let dd = a[last] / high - 1;
      const r24 = ret(s, 24);
      if (r24 !== null) dd = Math.min(dd, r24);
      return dd;
    };
    const hourlyVol = (s: string): number => {
      const a = history.get(s)!;
      const rets: number[] = [];
      for (let k = Math.max(1, last - 23); k <= last; k++) rets.push(Math.log(a[k] / a[k - 1]));
      if (rets.length < 6) return 0.008;
      const mean = rets.reduce((x, y) => x + y, 0) / rets.length;
      const sd = Math.sqrt(rets.reduce((x, y) => x + (y - mean) ** 2, 0) / rets.length);
      return Math.max(0.003, sd);
    };

    const vols = new Map(symbols.map((s) => [s, hourlyVol(s)]));
    const medVol = median([...vols.values()]);
    const volK = new Map(symbols.map((s) => [
      s, Math.min(1.7, Math.max(0.55, (vols.get(s)! / medVol) ** CORE.volScale)),
    ]));
    const r12 = new Map(symbols.map((s) => [s, ret(s, 12)]));
    const r6 = new Map(symbols.map((s) => [s, ret(s, 6)]));
    const r3 = new Map(symbols.map((s) => [s, ret(s, 3)]));
    const r1 = new Map(symbols.map((s) => [s, ret(s, 1)]));
    const dd24 = new Map(symbols.map((s) => [s, drawdown24(s)]));
    const dislocation = new Map(symbols.map((s) => [
      s, history.get(s)![last] / ema.get(s)! - 1,
    ]));
    const r12Known = symbols.map((s) => r12.get(s)).filter((v): v is number => v !== null);
    const breadthUp = r12Known.length ? r12Known.filter((v) => v > 0).length / r12Known.length : 0.5;
    const r6Known = symbols.map((s) => r6.get(s)).filter((v): v is number => v !== null);
    const breadthDown6 = r6Known.length ? r6Known.filter((v) => v < 0).length / r6Known.length : 0.5;

    let deployed = 0;
    for (const [s, pos] of state.positions) deployed += Number(state.value(s, pos.qty)) / 1e6;

    const orders: OrderInput[] = [];
    let pendingBuyCash = 0;
    const buy = (s: string, amount: number, sleeve: Sleeve): boolean => {
      const notional = BigInt(Math.floor(amount * 1e6));
      if (notional < 1_000_000n) return false;
      orders.push({ side: 'buy', symbol: s, notional_quote_units: notional, max_slippage_bps: 2500 });
      intent.set(s, sleeve);
      deployed += amount;
      pendingBuyCash += amount;
      return true;
    };
    const sell = (s: string, frac: number) => {
      const pos = state.positions.get(s);
      if (!pos) return;
      const qty = frac >= 0.999 ? pos.qty : (pos.qty * BigInt(Math.round(frac * 1000))) / 1000n;
      if (qty <= 0n) return;
      orders.push({ side: 'sell', symbol: s, qty, max_slippage_bps: 10000 });
      intent.set(s, held.get(s)?.sleeve ?? 'core');
    };

    const endGuard = elapsed >= 69 && elapsed < 72;

    // ---- exits, per sleeve ----
    const closing = new Set<string>();
    for (const s of [...state.positions.keys()]) {
      const h = held.get(s);
      if (!h) continue;
      const px = history.get(s)![last];
      h.peak = Math.max(h.peak, px);
      const r = px / h.entry - 1;
      const age = elapsed - h.since;
      let exit = false;
      if (h.sleeve === 'rot') {
        exit = (endGuard && r > 0)
          || r >= ROT.takeProfit
          || r <= ROT.stopLoss
          || age >= ROT.maxHold
          || (r > ROT.recoveredMinR && dislocation.get(s)! >= ROT.recoveredDislocation);
        if (exit) { sell(s, 1); closing.add(s); continue; }
        if (!h.banked && r >= ROT.bankAt) sell(s, ROT.bankFrac);
        continue;
      }
      const peakR = h.peak / h.entry - 1;
      exit = (endGuard && r > 0)
        || r >= CORE.takeProfit
        || (peakR >= CORE.trailArm && px / h.peak - 1 <= -CORE.trailGive)
        || r <= CORE.stopLoss
        || age >= CORE.maxHold
        || (h.sleeve === 'trend' && r6.get(s) !== null && r6.get(s)! <= -0.012)
        || (r >= CORE.fadeR && r3.get(s) !== null && r3.get(s)! < 0)
        || (r > 0.004 && r6.get(s) !== null && r6.get(s)! >= CORE.stretchR6);
      if (exit) { sell(s, 1); closing.add(s); }
    }

    // ---- core entries: deep washout, then grind ----
    const coreCands: { score: number; s: string; tier: number }[] = [];
    if (elapsed >= 2) {
      for (const s of symbols) {
        if (state.positions.has(s) || elapsed < (cooldownUntil.get(s) ?? -1)) continue;
        const k = volK.get(s)!;
        const d = dd24.get(s)!;
        const deep = d <= -CORE.deepDd * k
          && (r12.get(s) === null || r12.get(s)! <= CORE.deepR12 * k || d <= -CORE.deepDd * 1.35 * k);
        const grind = d <= -CORE.grindDd * k && r6.get(s) !== null && r6.get(s)! <= CORE.grindR6 * k;
        let tier = 0;
        let score = 0;
        if (deep) { tier = 1; score = -d / k + 0.05; }
        else if (grind) { tier = 2; score = -d / k; }
        if (!tier) continue;
        if (tier > 1 && r1.get(s) !== null && r1.get(s)! <= CORE.knifeR1 * k) continue;
        coreCands.push({ score, s, tier });
      }
    }
    coreCands.sort((a, b) => b.score - a.score);
    let room = CORE.maxPos - state.positions.size + closing.size;
    let opened = 0;
    for (const c of coreCands) {
      if (room <= 0 || opened >= CORE.maxNewPerBar) break;
      const base = c.tier === 1 ? CORE.size : CORE.size * 0.85;
      const amount = Math.min(
        equity * base * brake, cash * 0.99, equity * 0.245,
        Math.max(0, equity * CORE.deployCap - deployed),
      );
      if (amount >= 50 && buy(c.s, amount, 'core')) { room--; opened++; }
    }

    // ---- trend sleeve: unanimous breadth only ----
    if (breadthUp >= 1.0 && elapsed >= 12 && elapsed < 66) {
      const leaders = symbols
        .filter((s) => !state.positions.has(s) && !intent.has(s)
          && elapsed >= (cooldownUntil.get(s) ?? -1)
          && r12.get(s) !== null && r12.get(s)! >= CORE.trendR12 * volK.get(s)!
          && dd24.get(s)! >= -0.012)
        .sort((a, b) => r12.get(b)! / volK.get(b)! - r12.get(a)! / volK.get(a)!);
      let trendRoom = CORE.maxPos - state.positions.size
        - orders.filter((o) => o.side === 'buy').length;
      for (const s of leaders.slice(0, Math.max(0, Math.min(2, trendRoom)))) {
        const amount = Math.min(
          equity * CORE.trendSize * brake, cash * 0.99, equity * 0.245,
          Math.max(0, equity * CORE.deployCap - deployed),
        );
        if (amount >= 50) buy(s, amount, 'trend');
      }
    }

    // ---- rotation sleeve: idle cash above reserve, no core candidate ----
    let rotOpen = [...held.values()].filter((h) => h.sleeve === 'rot').length;
    if (elapsed >= 3 && breadthDown6 >= ROT.breadthDown6 && coreCands.length === 0) {
      const rotCands = symbols
        .filter((s) => !state.positions.has(s) && !intent.has(s)
          && elapsed >= (cooldownUntil.get(s) ?? -1)
          && dislocation.get(s)! <= -Math.max(ROT.zEntry * vols.get(s)!, ROT.minDislocation)
          && (r6.get(s) === null || r6.get(s)! <= ROT.maxR6))
        .sort((a, b) => -dislocation.get(b)! / vols.get(b)! + dislocation.get(a)! / vols.get(a)!);
      for (const s of rotCands) {
        if (rotOpen >= ROT.maxOpen) break;
        const spendable = cash - pendingBuyCash - equity * ROT.cashReserve;
        const amount = Math.min(
          equity * ROT.size * brake, spendable, equity * 0.245,
          Math.max(0, equity * CORE.deployCap - deployed),
        );
        if (amount >= 50 && buy(s, amount, 'rot')) rotOpen++;
      }
    }

    // ---- pace guard: >=8 trades inside a 72-bar final window ----
    const pendingBuys = orders.filter((o) => o.side === 'buy').length;
    if (elapsed >= CORE.paceStart && elapsed < 68
        && fillCount + orders.length < (8 * (elapsed + 1)) / 72 && pendingBuys === 0) {
      const free = symbols.filter((s) => !state.positions.has(s));
      if (free.length) {
        const s = free.reduce((a, b) => (dd24.get(a)! <= dd24.get(b)! ? a : b));
        const amount = Math.min(equity * 0.12, cash * 0.99, equity * 0.245);
        if (amount >= 50) buy(s, amount, 'core');
      }
    }
    if (endGuard && fillCount < 8 && orders.filter((o) => o.side === 'buy').length === 0) {
      const free = symbols.filter((s) => !state.positions.has(s));
      if (free.length && cash > 100) buy(free[0], Math.min(equity * 0.08, cash * 0.5), 'core');
    }

    return orders;
  },
});
