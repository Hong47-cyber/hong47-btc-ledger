# STRATEGY.md — "Calm Dip Rider" (BTC Ledger)

## The idea in one line
Buy the dip — but only a real dip, only when it stops falling, only with half
the book — then sit still and let the move do the work.

## What the bot does, step by step
1. **Warm-up (96 bars = 24h).** No trades while the indicators form.
2. **Dip-buy (one entry per asset, max).** On an asset's line, buy 50% of total
   holdings when ALL of these hold:
   - the close is **>= 2% below the highest close of the last 96 bars** (a real
     dip, not noise — on flat days the assets barely move 1.5% in a day);
   - the last candle **closed up** (the dip is stabilising, not free-falling);
   - the close is **above the 12-bar SMA** (the short trend has turned up).
3. **Hold.** No scalping, no re-entry. The position rides the move.
4. **Exit: 5% trailing stop** from the highest close since entry. Wide on
   purpose — the assets' 15-minute noise is ~0.3-0.5% and daily ranges run
   2-4%, so a tight stop just whipsaws (tested: a 1.5-2.5% trail cuts the
   practice score from 1.0735 to ~1.01-1.03).
5. **Global stop: -2.5% equity drawdown.** If our own equity estimate falls
   more than 2.5% below its peak, flatten every position and halt new entries
   for 96 bars. This is the crash protection: score = final BTC x (1 - worst
   drawdown), so a deep drawdown costs twice.
6. **Fallback (prize eligibility).** An entry with no filled trade ranks below
   every traded entry and takes no prize, so if no dip has fired by step 240
   the bot buys 20% of the strongest asset (highest 96-bar return).

## Why this shape — what the winners taught us
- **Few trades win.** The live practice leaderboard's top 50 average 1-3
  trades; the #1 entry has 5. Every trade pays 0.3% each way, so trading often
  is just paying the house. Our bot makes 2 trades on the practice window.
- **The score is final BTC x (1 - drawdown).** A 5% drawdown costs exactly as
  much as 5% less final BTC. So the stop-loss is not optional — it is half
  the score.
- **Dip-buy beats momentum here.** A breakout-only version scores 1.0162 on
  practice (it enters after the move is half over); a dip-buy version scores
  1.0735. The Dec 1-4 practice window is flat for two days, then rallies
  +9-11% on day 3 — the money is made by being invested *before* the rally,
  not by chasing it.
- **Size matters more than timing precision.** 50% per asset (two assets =
  full book) beats 33% (1.0490) and beats concentrating 100% in one asset
  (0.9603 — one asset's idiosyncratic drawdown kills the score).

## What we deliberately do NOT do (lessons from our own losses)
- No DP/hindsight numbers: the bot only ever uses candles it has already seen.
- No averaging down, no pyramid adds: both were tested and lose (ladder
  1.0549, pyramid 0.9683 on practice).
- No tight stops, no 72-bar lookbacks, no trading the schedule: the stocks
  race post-mortem (26 trades from the timetable, -4.68%) is exactly what this
  bot avoids — every trade here needs a signal.
- No trades in the first 24h: the indicators need history, and day-1 noise is
  not a signal.

## Measured results (grade-local, practice window Dec 1-4)
- **Score 1,073,478,793,720 pBTC — final BTC 1.1000, worst drawdown 2.41%,
  2 trades.** That is above the live top-50 bar (1,067,790,098,948) and just
  below the live top-10 bar (1,077,566,058,810); the live #1 is 1,102,186,048,856.
- **Robustness (13 overlapping 3-day windows, OKX ETH/SOL/RAY vs BTC,
  Nov 19 - Dec 4): median score 0.9909, worst 0.9454** — the best median of
  every strategy we tested (buy-and-hold ETH: 0.9710). Most 3-day windows are
  flat or down, so a bot that protects the downside ranks well on a flat final
  window even when it cannot win a rally window outright.

## Honest limits
- This is NOT top-3 on the practice window (gap to #3: ~0.9pp of score).
  Top 3 needs either a better-timed entry or a second winning round-trip,
  which we could not find without overfitting to this one 3-day window.
- The final window (Dec 11-14) is a fresh regime. If it rallies like Dec 3,
  this bot should score ~1.05-1.07; if it is flat or down, ~0.99 — which is
  still competitive because the whole field scores low then.
