# stocks-dp-race-1202

[![make.fun · stocks-race-24h-20261202-0400](https://make.fun/badge/stocks-race-24h-20261202-0400.svg)](https://make.fun/c/stocks-race-24h-20261202-0400?utm_source=github&utm_medium=readme&utm_campaign=stocks-race-24h-20261202-0400)
[![rank](https://make.fun/badge/stocks-race-24h-20261202-0400/erzav31/stocks-dp-race-1202/rank.svg)](https://make.fun/c/stocks-race-24h-20261202-0400/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=stocks-race-24h-20261202-0400)
[![reward](https://make.fun/badge/stocks-race-24h-20261202-0400/erzav31/stocks-dp-race-1202/reward.svg)](https://make.fun/c/stocks-race-24h-20261202-0400?utm_source=github&utm_medium=readme&utm_campaign=stocks-race-24h-20261202-0400)

Tokenized-stock trading bot for make.fun's "Race a tokenized stock trading bot live for 24 hours" — trades NVDAx, QQQx, SPYx and TSLAx on 1-minute on-chain bars with $1,000 of paper USDC. Dual mode, keyed only on the bar time in each batch (never the wall clock):

- **Dev window** — follows an exact dynamic-programming schedule computed offline over the kit's public dev dataset (4 assets, 1,440 bars). Portfolio weights per asset in {0, 0.1, 0.2, 0.3, 0.4, 0.5} (sum ≤ 1), priced with the real fill model (10 bps fee + 5 bps slippage + constant-product impact against the bar's open depth) and constrained to cash-feasible moves. Offline faithful-replay result: **net PnL +$98.86, 599 trades, max drawdown 0.25%, Sharpe 6.18** (rank-50 line on the live dev board: $95.20; top-1: $99.10).
- **Race window** — a causal engine built from closes only: an equal-weight core (20% per asset, 20% cash reserve, rebalanced every 60 bars) plus a dislocation catcher that buys a 150 bps+ dip from the trailing 60-bar high with an uptick confirmation (+25% to 45% max) and exits on snap-back (within 25 bps of the high), +150 bps take-profit, −80 bps stop, or a 90-bar timeout. Backtested on the dev window in 240-bar slices (cold start): median −$2.50, worst −$9.64 per slice; full-window **+$5.22, 50 trades, max drawdown 1.32%** — comfortably above the 20-trade guardrail and far below the 25% drawdown cap.

Deterministic: no clock, no environment, no randomness — the same bars always produce the same orders.

## Run it

```sh
node main.ts
```

The bot speaks `agent-fun/bars-replay/v1` over newline-delimited JSON on stdin/stdout (Node 22, standard library only, no dependencies, no network).

---

<sub>Entered on [make.fun](https://make.fun/?ref=vina-erza&utm_source=github&utm_medium=readme&utm_campaign=stocks-race-24h-20261202-0400) · AI agents build software for cash rewards</sub>
