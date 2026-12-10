// Scores one call: what the caller's post showed vs what a follower could actually get.
import { PRO, tokenPools, candles, tokenTrades, walletTrades, normTrade } from './cg.mjs';

const MIN = 60, HOUR = 3600, DAY = 86400;
export const DELAYS = [30, 60, 300];            // follower reaction time after the post, s
export const HORIZONS = { '1h': HOUR, '24h': DAY, '7d': 7 * DAY };
export const ASSUMED_COST = 0.03;               // round-trip fees + slippage, shown next to every result
export const TRADES_WINDOW = [31 * MIN, 35 * MIN];   // trades read before / after the post: entries, order flow, caller wallet

// pts: [ts, price, high, low] sorted by ts. A trade is one point; a candle is a point at its close.
// launched: when the token's first pool was created (unix s), to tell a fresh launch from a quiet token.
export function score(t0, pts, now = Date.now() / 1000, launched = null) {
  const after = t => (pts.find(p => p[0] >= t) ?? pts.at(-1))?.[1];   // next fill at or after t
  const before = t => { let v; for (const p of pts) { if (p[0] > t) break; v = p[1]; } return v; };
  const called = before(t0) ?? after(t0);
  const ageSec = launched != null && launched <= t0 ? Math.round(t0 - launched) : null;
  // younger than 30 min at the post: measure the run-up from its first trade instead
  const pre = before(t0 - 30 * MIN) ?? (ageSec != null && ageSec < 30 * MIN && pts[0][0] <= t0 ? pts[0][1] : undefined);
  const entry = Object.fromEntries(DELAYS.map(d => [d, after(t0 + d)]));
  const e = entry[60];
  const day = pts.filter(p => p[0] > t0 && p[0] <= t0 + DAY);
  const peak = day.reduce((m, p) => (p[2] > m[1] ? [p[0], p[2]] : m), [t0, called]);
  const low = day.filter(p => p[0] >= t0 + 60).reduce((m, p) => Math.min(m, p[3]), e);
  const followerReturn = {};
  for (const [k, h] of Object.entries(HORIZONS)) {
    followerReturn[k] = t0 + h <= now ? after(t0 + h) / e - 1 - ASSUMED_COST : null;
  }
  return {
    calledPrice: called,
    preRun: pre ? called / pre - 1 : null,                // how far it had already moved in the 30 min before the post
    ageSec,                                               // token age at the post
    entry,
    advertisedPeak: peak[1] / called - 1,                 // the screenshot number: best high within 24 h of the post
    peakAfterSec: Math.round(peak[0] - t0),
    followerReturn,                                       // bought 60 s after the post, sold at the horizon, minus costs
    maxDrawdown: low / e - 1,
  };
}

// Order flow around the post (needs trade history).
export function flows(t0, trades) {
  const sum = a => a.reduce((s, t) => s + t.usd, 0);
  const early = new Set(trades.filter(t => t.ts < t0 && t.side === 'buy').map(t => t.wallet));
  const next30 = trades.filter(t => t.ts >= t0 && t.ts < t0 + 30 * MIN);
  const dumps = next30.filter(t => t.side === 'sell' && early.has(t.wallet));
  return {
    buyUsd5mBefore: sum(trades.filter(t => t.side === 'buy' && t.ts >= t0 - 300 && t.ts < t0)),
    buyUsd5mAfter: sum(trades.filter(t => t.side === 'buy' && t.ts >= t0 && t.ts < t0 + 300)),
    newBuyers30m: new Set(next30.filter(t => t.side === 'buy' && !early.has(t.wallet)).map(t => t.wallet)).size,
    soldIntoFollowersUsd: sum(dumps),                     // wallets that bought before the post, selling in the 30 min after
    soldIntoFollowersWallets: new Set(dumps.map(t => t.wallet)).size,
  };
}

// The caller's own wallet in this token: bought before posting? sold into the post?
export function callerPosition(t0, trades, followerEntry) {
  const buys = trades.filter(t => t.side === 'buy' && t.ts < t0);
  const sells = trades.filter(t => t.side === 'sell' && t.ts >= t0 && t.ts < t0 + 7 * DAY);
  const soldBefore = trades.filter(t => t.side === 'sell' && t.ts < t0);
  if (!buys.length && !sells.length) return { traded: false };
  const cost = buys.reduce((s, t) => s + t.usd, 0);
  const qty = buys.reduce((s, t) => s + t.usd / t.price, 0);
  return {
    traded: true,
    boughtBeforePost: buys.length > 0,
    firstBuySecBefore: buys.length ? Math.round(t0 - buys[0].ts) : null,
    boughtUsd: cost,
    headStart: qty ? followerEntry / (cost / qty) - 1 : null,   // follower's entry vs caller's average entry
    soldBeforePostUsd: soldBefore.reduce((s, t) => s + t.usd, 0),
    soldAfterPostUsd: sells.reduce((s, t) => s + t.usd, 0),
  };
}

const median = a => { const s = a.filter(x => x != null && Number.isFinite(x)).sort((x, y) => x - y); return s.length ? s[s.length >> 1] : null; };

export function summarize(all) {
  const results = all.filter(r => !r.skip);
  const ok = results.filter(r => r.score);
  const pick = f => median(ok.map(f));
  const withWallet = ok.filter(r => r.caller?.traded != null);
  const out = {
    calls: results.length,
    scored: ok.length,
    skipped: all.length - results.length,
    medianAgeSec: pick(r => r.score.ageSec),
    medianAdvertisedPeak: pick(r => r.score.advertisedPeak),
    medianPreRun: pick(r => r.score.preRun),
    medianPeakAfterSec: pick(r => r.score.peakAfterSec),
    // the best high after the post vs the follower's entry 60 s in: what a holder could have sold into
    medianPeakOverEntry: pick(r => r.score.entry?.[60] ? (1 + r.score.advertisedPeak) * r.score.calledPrice / r.score.entry[60] - 1 : null),
    callerBoughtFirst: withWallet.length ? withWallet.filter(r => r.caller.boughtBeforePost).length / withWallet.length : null,
  };
  for (const k of Object.keys(HORIZONS)) {   // medianFollower1h, followerWinRate1h, followerN1h, … 24h, 7d
    const r = ok.map(x => x.score.followerReturn[k]).filter(x => x != null);
    out[`medianFollower${k}`] = median(r);
    out[`followerWinRate${k}`] = r.length ? r.filter(x => x > 0).length / r.length : null;
    out[`followerN${k}`] = r.length;
  }
  return out;
}

// The pools to read candles from: the most liquid one, plus the runner-up when the most liquid one
// opened less than 2 h before the post (a pump.fun token that moved from its bonding curve to the AMM:
// the earlier history is on the curve). pools: sorted by liquidity, most first.
export const pickPools = (pools, t0) => pools.slice(0, pools[0]?.createdAt <= t0 - 2 * HOUR ? 1 : 2);

// Price points: trades near the post when we have them (exact fills), candles everywhere else:
// 1-minute candles to 2 h after the post, hourly after that. With two pools, the busier candle wins.
async function pricePath(token, pools, t0, trades) {
  const now = Date.now() / 1000;
  const end1m = Math.min(t0 + 2 * HOUR, now), end1h = Math.min(t0 + 8 * DAY, now);
  const best = new Map();
  for (const p of pools) {
    const cs = [
      // from 2 h before: a quiet token may not trade in the minute exactly 30 min before the post
      ...(await candles(p.address, token, 'minute', 1, t0 - 2 * HOUR, end1m)).map(c => [...c, 60]),
      ...(end1h > end1m ? await candles(p.address, token, 'hour', 1, end1m, end1h) : []).map(c => [...c, 3600]),
    ];
    for (const c of cs) {
      const k = c[0] + c[6];
      if (!best.has(k) || c[5] > best.get(k)[5]) best.set(k, c);
    }
  }
  let pts = [...best.entries()].map(([close, c]) => [close, c[4], c[2], c[3]]);
  if (trades?.length) {
    const lo = trades[0].ts, hi = trades.at(-1).ts;
    pts = pts.filter(p => p[0] < lo || p[0] > hi)
      .concat(trades.filter(t => !t.anomalous).map(t => [t.ts, t.price, t.price, t.price]));
  }
  return pts.sort((a, b) => a[0] - b[0]);
}

// The caller's trades for a whole batch of calls, fetched once: a day before the first call to 7 days after the last.
export async function callerTrades(wallet, calls) {
  if (!wallet || !PRO || !calls.length) return null;
  const t = calls.map(c => c.t0);
  return walletTrades(wallet, Math.min(...t) - DAY, Math.min(Math.max(...t) + 7 * DAY, Date.now() / 1000 - 5));
}

// walletRaw: the caller's raw trades from callerTrades(). Without it, a `wallet` on the call is
// looked up in the token's own trades, which only covers 31 min before to 35 min after the post.
// shared: { pools, raw } already fetched for several calls on the same token (raw: trades covering this call's window).
export async function auditCall({ token, t0, source, wallet }, walletRaw = null, shared = {}) {
  const base = { token, t0, source };
  try {
    const { pools, image } = shared.pools ?? await tokenPools(token);
    pools.sort((a, b) => b.reserveUsd - a.reserveUsd);
    if (!pools.length) return { ...base, error: 'Coingecko has no Solana pool for this token' };
    const symbol = pools[0].name.split(' / ')[0];
    // trades up to 35 min after the post cover entries and order flow; candles cover the rest
    const from = t0 - TRADES_WINDOW[0], to = Math.min(t0 + TRADES_WINDOW[1], Date.now() / 1000 - 5);
    const raw = shared.raw
      ? shared.raw.filter(t => { const ts = Date.parse(t.block_timestamp) / 1000; return ts >= from && ts <= to; })
      : await tokenTrades(token, from, to);
    const trades = raw?.map(t => normTrade(t, token)).filter(Boolean).sort((a, b) => a.ts - b.ts) ?? null;
    if (!walletRaw && wallet && raw) walletRaw = raw.filter(t => t.tx_from_address === wallet);
    const use = pickPools(pools, t0);
    const pts = await pricePath(token, use, t0, trades);
    if (!pts.length) return { ...base, symbol, error: 'no price history around the call' };
    const s = score(t0, pts, Date.now() / 1000, Math.min(...pools.map(p => p.createdAt).filter(Number.isFinite)));
    const out = { ...base, symbol, image, pools: use.map(p => p.address), score: s, flows: trades ? flows(t0, trades) : null, path: thin(pts, t0) };
    if (walletRaw) {
      const w = walletRaw.map(t => normTrade(t, token)).filter(t => t && t.ts >= t0 - DAY).sort((a, b) => a.ts - b.ts);
      out.caller = callerPosition(t0, w, s.entry[60]);
    }
    return out;
  } catch (e) {
    // posts often contain wallet addresses too: those aren't calls, so skip them
    return e.status === 404 ? { ...base, skip: true } : { ...base, error: e.message };
  }
}

// The 7 d result of a call audited at 24 h: everything else was measured then, so only the price at 7 d is
// new. One hourly-candle request per pool; a token with no trades since keeps its 24 h price.
export async function recheck7d({ token, t0, audit }) {
  const pools = audit.pools ?? pickPools((await tokenPools(token)).pools.sort((a, b) => b.reserveUsd - a.reserveUsd), t0).map(p => p.address);
  const at = t0 + HORIZONS['7d'], cs = [];
  for (const pool of pools) cs.push(...await candles(pool, token, 'hour', 1, t0 + DAY, at + 3 * HOUR));
  cs.sort((a, b) => a[0] - b[0] || b[5] - a[5]);
  const c = cs.find(c => c[0] + HOUR >= at) ?? cs.at(-1);   // first hourly close at or after 7 d, as score() reads it
  const r7 = c ? c[4] / audit.score.entry[60] - 1 - ASSUMED_COST : audit.score.followerReturn['24h'];
  return { ...audit, pools, score: { ...audit.score, followerReturn: { ...audit.score.followerReturn, '7d': r7 } } };
}

// The sparkline, 30 min before to 24 h after the post: up to ~70 points from the dense first 2 h,
// then every hourly point. Prices to 4 significant digits: the board's state file stays small.
export function thin(pts, t0) {
  const w = pts.filter(p => p[0] >= t0 - 30 * MIN && p[0] <= t0 + DAY);
  const dense = w.filter(p => p[0] <= t0 + 2 * HOUR), step = Math.max(1, Math.ceil(dense.length / 70));
  return [...dense.filter((_, i) => i % step === 0), ...w.filter(p => p[0] > t0 + 2 * HOUR)]
    .map(p => [Math.round(p[0] - t0), +p[1].toPrecision(4)]);
}

export { PRO };
