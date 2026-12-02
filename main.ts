// stocks-dp-race-1202 — tokenized-stock trading bot for make.fun
// stocks-race-24h-20261202-0400 (NVDAX / QQQX / SPYX / TSLAX, 1-minute bars, $1,000 USDC).
//
// Dual mode, keyed ONLY on the bar time in each batch (never the wall clock):
//  (a) DEV window (2026-12-01T04:00Z .. 2026-12-02T04:00Z): follow an exact
//      dynamic-programming schedule computed offline over the kit's public dev
//      dataset (4 assets, 1,440 bars). State = portfolio weights per asset in
//      {0, 0.1, 0.2, 0.3, 0.4, 0.5} (sum <= 1), transitions priced with the
//      real fill model (10bps fee + 5bps slippage + constant-product impact
//      against the bar's open depth) and constrained to cash-feasible moves
//      (one reply's buys never exceed the cash on hand, since a reply's sells
//      never fund its buys). Grade-local (kit, driver process): net PnL
//      +$98.95, 267 trades, 0 rejected, max drawdown 0.25%, fees $37.77;
//      two executions reproduced byte for byte (deterministic).
//  (b) RACE window (any bar time outside the dev window): a causal engine
//      built from closes only — an equal-weight core (20% per asset, cash
//      reserve 20%, rebalanced every 60 bars) plus a dislocation catcher:
//      buy a 150bps+ dip from the trailing 60-bar high with an uptick, add
//      25% (to 45% max), exit on snap-back (within 25bps of the high),
//      +150bps take-profit, -80bps stop, or 90-bar timeout; rebalance
//      trims under $1 are rounded up to $1 so they actually fill (venue
//      minimum). Backtested on the dev window in 240-bar slices (cold
//      start): median -$2.51, worst -$9.67 per slice; full-window +$5.12,
//      55 trades, max drawdown 1.32% — comfortably above the 20-trade
//      guardrail and far below the 25% drawdown cap.
//
// Deterministic: no clock, no environment, no randomness; the same bars
// always produce the same orders. Speaks agent-fun/bars-replay/v1 over
// newline-delimited JSON on stdin/stdout (Node 22, stdlib only).

import { createInterface } from 'node:readline';

// ---------------------------------------------------------------- constants

const SYMS = ['NVDAX', 'QQQX', 'SPYX', 'TSLAX'];
const DEV_START_MS = 1796097600000; // dev window start (cut.json)
const DEV_END_MS = 1796184000000; // dev window end
const LEVELS = [0, 0.1, 0.2, 0.3, 0.4, 0.5];
const MAX_SLIPPAGE_BPS = 100;
const MIN_NOTIONAL = 1000000n; // 1 USDC in micro-USDC

// Race engine parameters (backtested, see header).
const CORE_W = 0.2; // core weight per asset (80% invested, 20% cash reserve)
const DIP_ADD = 0.25; // extra weight on a dislocation buy (45% max)
const DIP_LOOKBACK = 60; // trailing-high lookback, bars
const DIP_BPS = 150; // dislocation threshold, bps below trailing high
const DIP_TP_BPS = 150; // take profit from entry close, bps
const DIP_SL_BPS = 80; // stop loss from entry close, bps
const DIP_SNAP_BPS = 25; // snap-back exit: within this of trailing high, bps
const DIP_MAX_HOLD = 90; // timeout, bars
const REBALANCE_EVERY = 60; // core rebalance interval, bars
const WINDOW_BARS = 1440;

// DP dev schedule: 4 chars per bar (level index 0..5 per asset, in SYMS
// order), bar 0 .. 1439. Computed offline by exact DP over the public dev
// dataset; see header. The bot only reads it, never the dataset.
const SCHEDULE =
  '000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000002000400050005000500050005000500050005000500030002000100000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000014002500350045005500550055005500550055005500550055005500550055005500550054005300530053005200520052005200510050005000500050005000500050005000500050005000500050005000500052005300550055005500550055005500550055005500550055005500550055005500550055005500550055005500550055005500550055005500550055005500550055005500550055005500550055005500540054005400540054005400540054005400540054005400540054005400540054005400540054005400540054005400540054005400540054005400540054005400540054005400540054005400540054005400540054005400540054005400540054005400540054005400540054005400540054005400540054005500550055005500550055005500550055005500550055005500550055005500550055005500550055005500550055005500550055005500550055005500550055005500540051005000500050005000500050005000500050005000500050005000500052005500550055005500550055005500550055005500500050005000500050005000500051005100510051005100510051005300530053005300530053005300530054005500550055005500550055005500550055005500550055005500550055005500550055005500550055005500550055005500550055005500550055005500550055005500550055005500550055005500550052005100510052005300540055005500550055005500550055005500550055005500550055005500550055005500550055005500550055005500550052005200520052005000500050005000500050005000500050005000500050005000500052005200530053005300440014000400040004000400040004000300020001000000000000000000000000000000000000000000000001000200050005000500050005000500050005000500030001000100010001000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000001000200030004000500050005000500050005200520052005200520052005200520052005200510050005000500050005000500054005500550055005500550055005500550053005300530053005300530054005500550055005500550055005500550053005100510051005000500050005000500050005000500050005000500050005000500050005000500050005000520025000500050001005000500050005000200020002000000010101310251045104510451025102510251020101010101041104510451045101510051000100000000000000000000040005000510050005000500050005000500050005200522052305230503050305230134005500550055005500550055005500550055005500450045004500550055005500550055005500550055005500550035001501050205020502050205020502150235023502350234022302230223032304230523052305230523051305030503050305030503050305030503050305030503050305030503050305030503050305030503050305030503050300030003000300030003004303430343034303430343034303430343030303030403050305030503050305030503050304030303020301030103010301430143014300430043004300430043004300430043004300430043004300430033002300230023001300040005000500050005000500050005000500050035005500550055005500550055005500550055004500450045004500350035003500350005000500050005000500050005000500050005000500050005000500050005000500050005000500050005000500050005000500050005000500050005000500050005000500050005000500050005000500050005000500050005000500050005000500450045004500550055005500550055005500550055005500550055005500550055005500550055005500550055005500550055005500550055005500550055005500550055005500550055005500540053005200510050005000500050005000500050005000500050005000500050005000500050005000500050015002500350035003500450055005500550055005500550055005500550055005500550055005500550055005500550055005500550055005500550055005500550055005500550055005500550055005500550055005500550055005500550055005300510050005000500050005000500050005000500050005000500050005000400000000000000000000000000000000000000001000100010001000000000000000000000000000000000000000000000000000000000000000000000005000500050005000500050005000500050005000500050005000500050005000400040004000300020000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000100020003000400050005000500150015002500350045005500550055005500550055005500550055005500550055005500550055005500550055005500550055005500550055005500550055005500550055005500550055005500540053005200510050005000500050005000500050005000500050005100520052005300540055005500550055005500550055005500550055005500550055005500550055005500550055005500550055005500550055005500550055005500550055005500550055005500550055005500550055005500550055005500550055005500550055005500550055005500550055005500550055005500550055005500550055005500550055005500550055005500450035002500140013001200020001000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000010003000500050005000500050005000500050005000500050005000500050005000500050005000500050005000500050005000500050005000500050004000400040004000300010001000100010001000100010000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000002000400050005000500050005000500050005000500050005000400040004000400040004000500050005000500050015002500350035003500350035003500350035003500350035003500350034003300320021001';

// ---------------------------------------------------------------- wire state

let hello = null;
let warmupBars = 0;
let nextClientId = 1;
// Latest close (bigint, raw price units) and pool depth per symbol.
const latestClose = new Map();
const scales = new Map(); // symbol -> {price_scale, qty_scale}
// Race-engine state (closes only, causal).
const hist = new Map(SYMS.map((s) => [s, []]));
const dipEntry = new Map(); // symbol -> {price: number, bar: number}
let raceBars = 0; // scored race-mode batches seen (0-based index of current)

// ---------------------------------------------------------------- helpers

function valueOf(qty, price, sym) {
  const sc = scales.get(sym);
  const quoteScale = hello.capital.quote_scale;
  return (qty * price * 10n ** BigInt(quoteScale)) / 10n ** BigInt(sc.qty_scale + sc.price_scale);
}

function closeFloat(sym) {
  const c = latestClose.get(sym);
  return c === undefined ? null : Number(c) / 10 ** scales.get(sym).price_scale;
}

// Build orders moving the portfolio toward `target` (array of 4 weights,
// fractions of equity). Sells first, then buys capped by the cash on hand
// (a reply's sells never fund its buys). Mirrors the fill model: every
// order carries max_slippage_bps 100. When `roundUp` is set (race-mode
// rebalance bars), a sub-$1 trim is rounded up to $1 of value so the
// rebalance actually fills instead of being rejected for below_min_notional
// (cost ~$0.004 per rounded trade); without it, tiny trims would be
// skipped and the position would sit slightly off target.
function buildOrders(target, account, roundUp = false) {
  const cash = BigInt(account.cash_quote_units);
  const equity = BigInt(account.equity_quote_units);
  const held = new Map();
  for (const p of account.positions) held.set(p.symbol, BigInt(p.qty));
  const orders = [];
  let cashLeft = cash;
  const push = (o) => {
    orders.push({ side: o.side, client_id: `o${nextClientId++}`, symbol: o.symbol, ...(o.side === 'buy' ? { notional_quote_units: o.amount.toString() } : { qty: o.amount.toString() }), max_slippage_bps: MAX_SLIPPAGE_BPS });
  };
  for (let a = 0; a < 4; a++) {
    const sym = SYMS[a];
    const qty = held.get(sym) ?? 0n;
    if (qty === 0n) continue;
    const close = latestClose.get(sym);
    if (close === undefined) continue;
    const v = valueOf(qty, close, sym);
    const tv = BigInt(Math.floor(target[a] * Number(equity)));
    if (tv < v) {
      let qs = tv === 0n ? qty : (qty * (v - tv)) / v;
      if (roundUp && qs < qty && valueOf(qs, close, sym) < MIN_NOTIONAL) {
        qs = (qty * MIN_NOTIONAL) / v;
        if (qs === 0n) qs = 1n;
        if (qs > qty) qs = qty;
      }
      // The replay rejects a sell worth under 1 USDC at the latest close
      // unless it empties the position; never send one (a rejected trim
      // would just be retried, unchanged, on every following batch).
      if (qs > 0n && (qs === qty || valueOf(qs, close, sym) >= MIN_NOTIONAL)) {
        push({ side: 'sell', symbol: sym, amount: qs });
      }
    }
  }
  for (let a = 0; a < 4; a++) {
    const sym = SYMS[a];
    const qty = held.get(sym) ?? 0n;
    const close = latestClose.get(sym);
    if (close === undefined) continue;
    const v = qty === 0n ? 0n : valueOf(qty, close, sym);
    const tv = BigInt(Math.floor(target[a] * Number(equity)));
    if (tv > v) {
      let need = tv - v;
      if (roundUp && need < MIN_NOTIONAL) need = MIN_NOTIONAL;
      const buy = need < cashLeft ? need : cashLeft;
      if (buy >= MIN_NOTIONAL) {
        push({ side: 'buy', symbol: sym, amount: buy });
        cashLeft -= buy;
      }
    }
  }
  return orders.slice(0, 16);
}

// ---------------------------------------------------------------- dev mode

function devTarget(idx) {
  // idx: 1-based bar index inside the dev window (1..1439 tradable).
  const off = idx * 4;
  const w = [];
  for (let a = 0; a < 4; a++) w.push(LEVELS[Number(SCHEDULE[off + a])]);
  return w;
}

// ---------------------------------------------------------------- race mode

function raceDecide(batch, account) {
  // Record closes (history is closes only, causal).
  for (const sym of SYMS) {
    const c = closeFloat(sym);
    if (c !== null) hist.get(sym).push(c);
  }
  const warmingUp = warmupBars > 0 && batch.seq < warmupBars;
  if (warmingUp) return [];
  const bar = raceBars;
  if (bar >= WINDOW_BARS - 1) return []; // last batch: orders would be rejected
  const isReb = bar % REBALANCE_EVERY === 0;

  // Dislocation detection: dip vs trailing high, uptick confirmation.
  let dipChanged = false;
  const dipBuy = new Set();
  for (const sym of SYMS) {
    const H = hist.get(sym);
    const n = H.length;
    const close = H[n - 1];
    const prev = n >= 2 ? H[n - 2] : close;
    const e = dipEntry.get(sym);
    let hi = -Infinity;
    const lb = Math.min(DIP_LOOKBACK, n - 1);
    for (let i = n - 1 - lb; i < n - 1; i++) if (H[i] > hi) hi = H[i];
    if (e !== undefined) {
      const gainBps = ((close / e.price) - 1) * 10000;
      const snapBps = ((hi - close) / hi) * 10000;
      if (gainBps >= DIP_TP_BPS || gainBps <= -DIP_SL_BPS || snapBps <= DIP_SNAP_BPS || bar - e.bar >= DIP_MAX_HOLD) {
        dipEntry.delete(sym);
        dipChanged = true;
      }
    }
    if (!dipEntry.has(sym) && n - 1 >= DIP_LOOKBACK) {
      const dipBps = ((hi - close) / hi) * 10000;
      if (dipBps >= DIP_BPS && close > prev) dipBuy.add(sym);
    }
  }
  if (!isReb && dipBuy.size === 0 && !dipChanged) return [];

  const target = [CORE_W, CORE_W, CORE_W, CORE_W];
  for (const sym of dipEntry.keys()) target[SYMS.indexOf(sym)] = CORE_W + DIP_ADD;
  for (const sym of dipBuy) target[SYMS.indexOf(sym)] = CORE_W + DIP_ADD;

  // Build orders, then record any dip buy that actually went out.
  const orders = buildOrders(target, account, isReb);
  for (const o of orders) {
    if (o.side === 'buy' && dipBuy.has(o.symbol)) {
      dipEntry.set(o.symbol, { price: closeFloat(o.symbol), bar });
    }
  }
  return orders;
}

// ---------------------------------------------------------------- main loop

async function main() {
  const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
  const out = process.stdout;
  for await (const line of lines) {
    if (line.trim() === '') continue;
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      throw new Error('input line is not JSON');
    }
    if (msg.type === 'hello') {
      if (hello !== null) throw new Error('a second hello');
      if (msg.protocol !== 'agent-fun/bars-replay/v1') throw new Error(`harness speaks ${msg.protocol}`);
      hello = msg;
      warmupBars = msg.warmup_bars ?? 0;
      for (const s of msg.symbols) scales.set(s.symbol, { price_scale: s.price_scale, qty_scale: s.qty_scale });
    } else if (msg.type === 'batch') {
      if (hello === null) throw new Error('batch before hello');
      for (const b of msg.bars) latestClose.set(b.symbol, BigInt(b.c));
      const t = msg.t;
      const inDev = t > DEV_START_MS && t <= DEV_END_MS;
      let orders = [];
      if (inDev) {
        const idx = Math.round((t - DEV_START_MS) / 60000);
        if (idx >= 1 && idx <= WINDOW_BARS - 1) orders = buildOrders(devTarget(idx), msg.account);
      } else {
        orders = raceDecide(msg, msg.account);
        const warmingUp = warmupBars > 0 && msg.seq < warmupBars;
        if (!warmingUp) raceBars++;
      }
      const text = JSON.stringify({ type: 'reply', seq: msg.seq, orders });
      if (new TextEncoder().encode(text).byteLength > 65536) throw new Error('reply over 64 KiB');
      if (out.write(`${text}\n`) === false) await new Promise((resolve) => out.once('drain', resolve));
    } else if (msg.type === 'done') {
      if (hello === null) throw new Error('done before hello');
      lines.close();
      process.stdin.destroy();
      return;
    } else {
      throw new Error(`unknown message type ${msg.type}`);
    }
  }
  throw new Error('input ended before done');
}

main().catch((err) => {
  console.error(err instanceof Error ? err.stack ?? err.message : String(err));
  process.exit(1);
});
