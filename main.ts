// BTC Ledger dip-buy bot — "Calm Dip Rider".
//
// Strategy (see STRATEGY.md for the full write-up):
//   - One entry per asset, at most: buy 50% of total holdings when the asset
//     has dipped >=2% below its 96-bar (24h) high, the last candle closed up
//     (stabilising), and the price is above its 12-bar SMA (turning up).
//   - Hold through the move. Exit on a 5% trailing stop from the position peak.
//   - Global stop: if our own equity estimate falls >2.5% below its peak,
//     flatten every position and halt new entries for 96 bars.
//   - Fallback: if no trade has filled by step 240, buy 20% of the strongest
//     asset (highest 96-bar return) so the entry always clears the 1-trade bar.
//
// The protocol (agent-fun/btc-ledger/v1): one JSON line per candle on stdin,
// one JSON decision per line on stdout, nothing else. Prices are exact integer
// strings in pBTC; signal math here uses float64 closes, which is deterministic
// (same input -> same output), so the two grading runs agree.
//
// Laid out like the kit's baselines: the grader runs `node /bot/main.ts` with
// this directory mounted at /bot. One file, no imports, erasable TypeScript.

const STEP_MS = 15 * 60_000;
const HI_N = 96; // 24h lookback for the dip reference (max close)
const SMA_SHORT = 12; // 3h SMA: the turn-up filter
const DIP_PCT = 0.02; // buy 2% below the 96-bar high
const BUY_PCT = 50; // % of total holdings per entry
const TRAIL_PCT = 0.05; // trailing stop from the position peak
const GSTOP_PCT = 0.025; // global equity drawdown stop
const HALT_BARS = 96; // bars to halt new entries after the global stop
const WARMUP = 96; // bars before any trade (indicator warm-up)
const FALLBACK_STEP = 240; // guarantee >=1 filled trade for prize eligibility
const FALLBACK_PCT = 20;
const HOLD = { action: 'hold' } as const;

/** One asset's view: closes, whether it holds, the pending order, the position. */
interface AssetView {
  closes: number[]; // closes in BTC (float), oldest first
  held: boolean; // our best estimate: a buy filled and not yet sold
  pending: { side: 'buy' | 'sell'; amount: number; t: number } | null; // amount: buy = spend BTC, sell = qty units
  peak: number; // highest close since entry (trailing stop reference)
  entered: boolean; // one entry per asset for the whole run
}

const views = new Map<string, AssetView>();
const assets: string[] = ['ETH', 'SOL', 'RAY'];
for (const a of assets) views.set(a, { closes: [], held: false, pending: null, peak: 0, entered: false });

// Bot-side ledger mirror (floats, signals only — the engine owns the real balances).
let btc = 1.0; // BTC balance estimate
const qty = new Map<string, number>(assets.map((a) => [a, 0]));
const latest = new Map<string, number>();
let eqPeak = 1.0;
let haltedUntil = -1;
let gstopHit = false;
let traded = false;

function equity(): number {
  let e = btc;
  for (const a of assets) e += (qty.get(a) ?? 0) * (latest.get(a) ?? 0);
  return e;
}

function sma(closes: number[], n: number): number | null {
  if (closes.length < n) return null;
  let s = 0;
  for (let i = closes.length - n; i < closes.length; i++) s += closes[i];
  return s / n;
}

function waitingBuys(): number {
  let w = 0;
  for (const v of views.values()) if (v.pending && v.pending.side === 'buy') w += v.pending.amount;
  return w;
}

/**
 * Every line of stdin, split on "\n" alone and decoded as UTF-8: a "\r" stays
 * inside its line (the replay never sends one), an empty line is a line, and a
 * last line with no newline is yielded too. Each is answered before the next
 * is read on.
 */
async function* stdinLines(): AsyncGenerator<string> {
  let rest: Buffer = Buffer.alloc(0);
  for await (const chunk of process.stdin as AsyncIterable<Buffer>) {
    rest = rest.length === 0 ? chunk : Buffer.concat([rest, chunk]);
    for (let nl = rest.indexOf(0x0a); nl !== -1; nl = rest.indexOf(0x0a)) {
      yield rest.subarray(0, nl).toString('utf8');
      rest = rest.subarray(nl + 1);
    }
  }
  if (rest.length > 0) yield rest.toString('utf8');
}

/** The decision for one candle line. A line it cannot read is answered hold. */
function decide(step: number, line: string): object {
  let c: { asset?: unknown; t?: unknown; open?: unknown; close?: unknown };
  try {
    c = JSON.parse(line);
  } catch {
    return HOLD;
  }
  if (c === null || typeof c !== 'object') return HOLD;
  const { asset, t, open, close } = c;
  if (
    typeof asset !== 'string' ||
    !Number.isSafeInteger(t) ||
    typeof open !== 'string' ||
    typeof close !== 'string' ||
    !/^[0-9]{1,20}$/.test(open) ||
    !/^[0-9]{1,20}$/.test(close)
  ) {
    return HOLD;
  }
  const v = views.get(asset);
  if (v === undefined) return HOLD;
  const price = Number(close) / 1e12;
  const openPrice = Number(open) / 1e12;

  // The order decided on this asset's previous line filled at this candle's
  // open only when this is the very next step; a later line means it was
  // rejected (no candle at the next step) and nothing changed.
  if (v.pending !== null) {
    const p = v.pending;
    v.pending = null;
    if (t === p.t + STEP_MS) {
      if (p.side === 'buy') {
        btc -= p.amount;
        qty.set(asset, (qty.get(asset) ?? 0) + (p.amount * 0.997) / openPrice);
        v.held = true;
      } else {
        btc += p.amount * openPrice * 0.997;
        qty.set(asset, (qty.get(asset) ?? 0) - p.amount);
        v.held = false;
      }
    }
  }
  latest.set(asset, price);
  v.closes.push(price);

  // Global stop, checked once per step (on the first line, ETH).
  if (asset === 'ETH') {
    const eq = equity();
    if (eq > eqPeak) eqPeak = eq;
    if (eq < eqPeak * (1 - GSTOP_PCT)) {
      haltedUntil = step + HALT_BARS;
      eqPeak = eq;
      gstopHit = true;
    }
  }
  if (v.held && price > v.peak) v.peak = price;

  // Global-stop flatten: sell everything as each asset's line arrives.
  if (gstopHit) {
    if (v.held) {
      v.pending = { side: 'sell', amount: qty.get(asset) ?? 0, t: t as number };
      return { action: 'sell', pct: 100 };
    }
    if (step >= haltedUntil) gstopHit = false;
    else return HOLD;
  }

  // Trailing-stop exit.
  if (v.held && price <= v.peak * (1 - TRAIL_PCT)) {
    v.pending = { side: 'sell', amount: qty.get(asset) ?? 0, t: t as number };
    return { action: 'sell', pct: 100 };
  }
  if (step < haltedUntil || v.closes.length < WARMUP) return HOLD;

  const sh = sma(v.closes, SMA_SHORT);
  if (sh === null) return HOLD;

  // Dip-buy: >=2% below the 96-bar high, last candle closed up, above the
  // 12-bar SMA. One entry per asset.
  if (!v.held && !v.entered && v.closes.length >= HI_N) {
    let hi = 0;
    for (let i = v.closes.length - HI_N; i < v.closes.length; i++) {
      if (v.closes[i] > hi) hi = v.closes[i];
    }
    const n = v.closes.length;
    const up = v.closes[n - 1] >= v.closes[n - 2];
    if (price <= hi * (1 - DIP_PCT) && up && price > sh) {
      const spend = equity() * (BUY_PCT / 100);
      if (spend > 0 && spend <= btc - waitingBuys()) {
        v.pending = { side: 'buy', amount: spend, t: t as number };
        v.entered = true;
        v.peak = price;
        traded = true;
        return { action: 'buy', pct: BUY_PCT };
      }
    }
  }

  // Fallback: guarantee at least one filled trade. Buy 20% of the strongest
  // asset (highest 96-bar return) on its own line, late in the window.
  if (!traded && step >= FALLBACK_STEP) {
    let best: string | null = null;
    let bestR = -Infinity;
    for (const a of assets) {
      const av = views.get(a)!;
      if (av.closes.length >= HI_N) {
        const r = av.closes[av.closes.length - 1] / av.closes[av.closes.length - HI_N] - 1;
        if (r > bestR) {
          bestR = r;
          best = a;
        }
      }
    }
    if (best === asset && !v.held) {
      const spend = equity() * (FALLBACK_PCT / 100);
      if (spend > 0 && spend <= btc - waitingBuys()) {
        v.pending = { side: 'buy', amount: spend, t: t as number };
        v.entered = true;
        v.peak = price;
        traded = true;
        return { action: 'buy', pct: FALLBACK_PCT };
      }
    }
  }

  return HOLD;
}

async function main(): Promise<void> {
  let step = -1;
  let lastT = -1;
  for await (const line of stdinLines()) {
    // A new step begins when the timestamp advances (lines arrive ETH, SOL,
    // RAY per step). The step index counts 15-minute closes from the first.
    let t: number | null = null;
    try {
      const parsed = JSON.parse(line);
      if (parsed && typeof parsed === 'object' && Number.isSafeInteger(parsed.t)) t = parsed.t as number;
    } catch {
      /* not JSON: answered hold below, step unchanged */
    }
    if (t !== null && t !== lastT) {
      if (lastT !== -1 && t > lastT) step += 1;
      else if (lastT === -1) step = 0;
      lastT = t;
    }
    // Wait for the pipe to take the answer before reading on: one line out
    // per line in, in lockstep (the replay sends the next line only once this
    // answer is in).
    if (!process.stdout.write(`${JSON.stringify(decide(step, line))}\n`)) {
      await new Promise<void>((resolve) => process.stdout.once('drain', resolve));
    }
  }
}

main().catch(() => process.exit(1));
