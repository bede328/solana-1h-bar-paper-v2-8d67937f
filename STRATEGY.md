# Strategy v2 — washout core + EMA-dislocation rotation sleeve

## Why v2 exists

Iteration 1 (deep-washout rotation) plateaued in local sweeps. Iteration 2
tested a fundamentally different architecture first: pure fast rotation
(EMA-dislocation mean reversion, 8–16 bar dip rentals, probe/bank,
breadth gates; ~20k random configs across three sweeps). Measured verdict:
pure rotation cannot beat the washout core on this window — best robust
config dev +$243 (sub-window median +$66, min −$37, beat buy-and-hold
8/9), high-frequency variants capped at dev ~+$240–278, deep/long-hold
variants at ~+$478, versus core dev +$919. Rotation alone is too shallow:
it recycles small edges while the window pays for concentrated capitulation
entries.

What does work is running the rotation sleeve on the core's idle cash,
with a hard reserve and core-first priority. That is v2.

## Rules

Core (unchanged economics from v1): cash by default; deep tier at
close ≤ −6.5%·k vs trailing-24h high/24h return (k = vol-scaled),
grind tier at −2.6%·k with 6h return ≤ −2.7%·k, 24.5% tranches, max 5
positions; unanimous-breadth trend sleeve; exits TP +3.1%, trailing
(arm +2%, give 1.5%), fade, stretch, SL −7%, 32-bar time stop; pace guard
from bar 60 for the ≥8-trade guardrail.

Rotation sleeve: EMA12 dislocation ≤ −max(2.5 × hourly vol, 0.6%),
6h return ≤ −0.5%, ≥71% of assets down over 6h, no core candidate that
bar, spend only cash above 45% of equity, 15% tranches, max 3 open;
bank half at +1%, exit TP +3% / SL −6% / dislocation recovered / 8 bars.

## Measured comparison (local simulator, verified vs official grade)

| metric | v1 core | pure rotation (best) | v2 hybrid |
|---|---|---|---|
| dev 136 bars net PnL | +$918.78 | +$243.32 | **+$979.53** |
| dev max DD / trades | 3.35% / 42 | 0.99% / 34 | 3.35% / 52 |
| 72h sub-windows (9) median | +$125 | +$66 | **+$177** |
| sub-window min | −$169 | −$37 | **−$66** |
| sub-windows beat B&H | 6/9 | 8/9 | **8/9** |

Synthetic regimes (60 paths each, median PnL / beat-B&H): v2 ≈ v1
(up +$714/0%, down-grind −$1,327/88%, chop +$28/43%, crash-bounce
−$281/37%) — the sleeve rarely fires there and does not degrade the core.
Sensitivity: rotation size/reserve/TP/SL ±20% barely move results;
the dislocation z-threshold has a plateau at 2.4–2.8 and degrades if
loosened 20% (shallower dips keep falling).

Deterministic: no clock, environment, randomness or network.
