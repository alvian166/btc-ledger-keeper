// BTC Ledger bot — near-hold capital preservation with a single high-conviction trade.
//
// Protocol (agent-fun/btc-ledger/v1): one JSON candle per line in, one JSON decision per line out.
//   In : {"asset":"ETH","t":<close ms>,"open":"…","high":"…","low":"…","close":"…","volume":"0"}
//        Prices are decimal integer strings in pBTC (10^-12 BTC) per whole unit of the asset.
//   Out: {"action":"hold"} | {"action":"buy","pct":N} | {"action":"sell","pct":N}, N a whole number 20..100.
//
// Why near-hold: the score is final BTC x (1 - worst drawdown). Sitting in BTC scores exactly
// 1.0 but takes no prize (an entry needs at least one filled trade), and every trade pays a
// 0.3% fee each way, so churn is a guaranteed bleed. This bot therefore keeps almost everything
// in BTC and makes exactly one small round trip, sized at the 20% minimum, only when an asset
// shows an extreme, high-conviction breakout — or, if none appears, one late, short, mechanical
// round trip so the entry still counts as having traded. (Two trend-following variants of this
// bot were graded against it on the kit's practice window and scored lower: their extra trades
// paid more in fees and drawdown than the trends they caught returned.)
//
// The trade:
//   - Entry: an asset's 24-candle momentum exceeds +2.5% and its close is the highest close of
//     the last 24 candles. Buy 20% of total holdings in that asset (the first one to trigger).
//   - Exit: sell 100% when the close is +1.0% above the fill price, or 1.5% below it (stop), or
//     12 steps after the fill, whichever comes first. Then hold for the rest of the window.
//   - Fallback: if no breakout has triggered by step 240, buy 20% of whichever asset has the
//     best 24-candle momentum and sell it 4 steps later, so the entry has its filled trade with
//     the least possible exposure.
//
// An order decided on a line fills at the open of that asset's next candle (t + 15 min); if the
// asset has no candle at the next step the order is void, which the shadow state below mirrors.
// No randomness and no clock reads: the same candles always give the same answers.

const STEP_MS = 15 * 60_000;
const BUY_PCT = 20;
const SELL_PCT = 100;

const MOM_STEPS = 24;
const BREAKOUT_MOM = 0.025; // +2.5% over 24 candles
const TAKE_PCT = 0.01; // exit at +1.0% over the fill
const STOP_PCT = 0.015; // ...or -1.5% under it
const MAX_HOLD_STEPS = 12;
const FALLBACK_STEP = 240;
const FALLBACK_HOLD_STEPS = 4;

type Phase = "waiting" | "in" | "done";

interface AssetState {
  closes: number[];
  pending: { side: "buy" | "sell"; t: number } | null;
}

const states = new Map<string, AssetState>();
let stepIndex = -1;
let lastT = -1;
let phase: Phase = "waiting";
let positionAsset = "";
let entryPrice = 0;
let entryStep = -1;
let fallback = false;

function stateFor(asset: string): AssetState {
  let s = states.get(asset);
  if (!s) {
    s = { closes: [], pending: null };
    states.set(asset, s);
  }
  return s;
}

function momentumOf(s: AssetState): number {
  const n = s.closes.length;
  if (n < MOM_STEPS + 1) return 0;
  const base = s.closes[n - 1 - MOM_STEPS];
  return base > 0 ? s.closes[n - 1] / base - 1 : 0;
}

function answer(line: string): string {
  const hold = '{"action":"hold"}';
  let msg: any;
  try {
    msg = JSON.parse(line);
  } catch {
    return hold;
  }
  if (!msg || typeof msg.asset !== "string" || typeof msg.t !== "number") return hold;
  const open = Number(msg.open);
  const close = Number(msg.close);
  if (!Number.isFinite(open) || !Number.isFinite(close) || open <= 0 || close <= 0) return hold;

  if (msg.t !== lastT) {
    stepIndex += 1;
    lastT = msg.t;
  }
  const s = stateFor(msg.asset);

  // Resolve the order decided on this asset's previous line.
  if (s.pending) {
    if (msg.t === s.pending.t + STEP_MS) {
      if (s.pending.side === "buy") {
        phase = "in";
        positionAsset = msg.asset;
        entryPrice = open;
        entryStep = stepIndex;
      } else {
        phase = "done";
        positionAsset = "";
        entryPrice = 0;
      }
    } else if (s.pending.side === "buy") {
      // The buy was void (no candle at the next step): stay waiting, unless it was the
      // fallback buy, in which case retrying later is still allowed while steps remain.
      if (!fallback) phase = "waiting";
    }
    s.pending = null;
  }

  s.closes.push(close);
  if (s.closes.length > 64) s.closes.splice(0, s.closes.length - 64);

  if (phase === "done") return hold;

  if (phase === "in") {
    if (msg.asset !== positionAsset) return hold;
    const heldSteps = stepIndex - entryStep;
    const maxHold = fallback ? FALLBACK_HOLD_STEPS : MAX_HOLD_STEPS;
    if (
      close >= entryPrice * (1 + TAKE_PCT) ||
      close <= entryPrice * (1 - STOP_PCT) ||
      heldSteps >= maxHold
    ) {
      s.pending = { side: "sell", t: msg.t };
      return JSON.stringify({ action: "sell", pct: SELL_PCT });
    }
    return hold;
  }

  // phase === "waiting": only this asset's own breakout can trigger the trade.
  if (stepIndex >= FALLBACK_STEP) {
    // Fallback: pick the strongest asset so far, but decide on its own line.
    let bestAsset = "";
    let bestMom = -Infinity;
    for (const [a, st] of states) {
      const m = momentumOf(st);
      if (m > bestMom) {
        bestMom = m;
        bestAsset = a;
      }
    }
    if (msg.asset === bestAsset && s.closes.length >= MOM_STEPS + 1) {
      fallback = true;
      s.pending = { side: "buy", t: msg.t };
      return JSON.stringify({ action: "buy", pct: BUY_PCT });
    }
    return hold;
  }

  const n = s.closes.length;
  if (n >= MOM_STEPS + 1) {
    const mom = momentumOf(s);
    const window = s.closes.slice(n - 1 - MOM_STEPS);
    const isHigh = close >= Math.max(...window);
    if (mom > BREAKOUT_MOM && isHigh) {
      s.pending = { side: "buy", t: msg.t };
      return JSON.stringify({ action: "buy", pct: BUY_PCT });
    }
  }
  return hold;
}

// Read stdin line by line (split on "\n" alone), answer each line before reading on, exit at EOF.
const decoder = new TextDecoder();
let buffer = "";
process.stdin.on("data", (chunk: Buffer) => {
  buffer += decoder.decode(chunk, { stream: true });
  let idx = buffer.indexOf("\n");
  while (idx >= 0) {
    const line = buffer.slice(0, idx);
    buffer = buffer.slice(idx + 1);
    process.stdout.write(answer(line) + "\n");
    idx = buffer.indexOf("\n");
  }
});
process.stdin.on("end", () => {
  if (buffer.length > 0) {
    process.stdout.write(answer(buffer) + "\n");
    buffer = "";
  }
});
