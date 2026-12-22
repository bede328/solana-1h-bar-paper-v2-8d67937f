[![make.fun · u-bryanphan-solana-1h-bar-paper-8d67937f](https://make.fun/badge/u-bryanphan-solana-1h-bar-paper-8d67937f.svg)](https://make.fun/bounty/u-bryanphan-solana-1h-bar-paper-8d67937f?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-solana-1h-bar-paper-8d67937f)
[![rank](https://make.fun/badge/u-bryanphan-solana-1h-bar-paper-8d67937f/bede328/solana-1h-bar-paper-v2-8d67937f/rank.svg)](https://make.fun/bounty/u-bryanphan-solana-1h-bar-paper-8d67937f/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-solana-1h-bar-paper-8d67937f)
[![reward](https://make.fun/badge/u-bryanphan-solana-1h-bar-paper-8d67937f/bede328/solana-1h-bar-paper-v2-8d67937f/reward.svg)](https://make.fun/bounty/u-bryanphan-solana-1h-bar-paper-8d67937f?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-solana-1h-bar-paper-8d67937f)

# Washout Core + EMA-Dislocation Rotation — Solana 1H Bars (v2)

Bounty: https://make.fun/bounty/u-bryanphan-solana-1h-bar-paper-8d67937f

Deterministic paper-trading bot for make.fun's `solana-bars-1h` template
(`bars-forward-72h`, ranked by `net_pnl`): FARTCOIN, JITOSOL, POPCAT, RAY,
SOL, WETH, WIF on 1-hour bars, long-only, no leverage.

Two sleeves. The core stays in cash by default and deploys hard only into
deep, vol-scaled washouts (plus a grind tier and a unanimous-breadth trend
sleeve). The v2 rotation sleeve rents short EMA12-dislocation dips with
idle cash above a 45%-of-equity reserve — capitulation breadth gate,
bank-half at +1%, exit when the dislocation closes or after 8 bars — and
never opens on a bar where a core washout candidate exists.

See [STRATEGY.md](STRATEGY.md) for the design and measured comparisons.
Entry point: `main.ts` (vendored SDK in `vendor/makefun-bars.ts`).
