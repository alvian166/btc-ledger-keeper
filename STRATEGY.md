# Strategy

## The game

The bot starts with 1.0 BTC of paper money and answers one 15-minute candle at a time for
ETH, SOL and RAY, each quoted in BTC. A decision is `hold`, or `buy` / `sell` with a size of
20–100% of total holdings. Orders fill at the open of the asset's next candle and pay a 0.3%
fee; anything still held at the end is sold at the last close with the same fee. The score is

    score = final BTC x (1 - worst drawdown of the equity curve)

so profit only counts after the deepest peak-to-trough fall has been taxed away.

## What the bot does

Capital preservation with exactly one trade:

1. **Wait in BTC.** Doing nothing scores exactly 1.0 but is not prize-eligible — an entry
   needs at least one filled trade of its own — and every round trip costs at least 0.6% of
   the amount traded in fees. The bot therefore trades as little as the rules allow: one
   position, at the minimum size of 20% of total holdings.
2. **Enter only on an extreme breakout.** An asset qualifies when its momentum over the last
   24 candles exceeds +2.5% *and* its close is the highest close of those 24 candles. The
   first asset to qualify is bought at 20%. This is a high-conviction filter: in a flat or
   falling window it simply never fires.
3. **Exit fast.** The position is sold in full when the close reaches +1.0% over the fill
   price (take the win), or −1.5% under it (hard stop), or 12 steps after the fill (time
   stop) — whichever comes first. After the exit the bot holds for the rest of the window.
4. **Fallback.** If no breakout has appeared by step 240, the bot buys 20% of whichever
   asset currently has the best 24-candle momentum and sells it 4 steps later, so the entry
   still records its filled trade with the smallest possible exposure.

## Why this shape

- **Fees punish activity.** A bot that trades every candle signal pays 0.3% per fill; the
  kit's own momentum baseline makes hundreds of trades and gives back a fifth of its capital
  to fees and drawdown. One round trip costs about 0.12% of total holdings in fees.
- **Drawdown is the tax on everything.** With at most 20% of holdings ever invested, and a
  −1.5% stop on that position, the equity curve's worst drawdown from the trade itself is
  bounded at roughly 0.3–0.4%; the rest of the time the curve is flat in BTC.
- **The breakout filter is the only prediction.** If a genuine trend runs during the final
  window, a +2.5%-over-24-candles breakout with a fresh high is likely to be part of it, and
  the +1% take / short leash converts a slice of it into kept BTC. If no trend runs, the bot
  has risked almost nothing.

## Local verification

Graded with the kit's `grade-local` (process driver) on the practice window
(2026-12-01 → 2026-12-04, 288 steps), against two trend-following variants built alongside
it (EMA/momentum entries at 20% size with trend-break, stop and trailing exits):

| bot | score (pBTC) | final BTC | worst drawdown | trades |
| --- | --- | --- | --- | --- |
| this bot (near-hold) | 1,000,893,163,467 | 1.00161 BTC | 0.071% | 2 |
| trend variant v1 | 973,796,752,314 | 1.00739 BTC | 3.335% | 37 |
| trend variant v2 | 966,897,813,511 | 0.99255 BTC | 2.584% | 41 |
| kit momentum baseline | 620,892,344,722 | 0.78797 BTC | 21.203% | 440 |
| kit hold baseline | 1,000,000,000,000 | 1.00000 BTC | 0% | 0 (bar not met) |

The trend variants finished with more BTC than this bot in v1's case, but their drawdowns
taxed the score below it — the exact trade-off the scoring formula creates.
