// The live board. Every few minutes: read pump.fun's public home feed (each callout there is tied
// to the caller's wallet) and, hourly, an X watchlist; audit each call once 24 h after it was posted
// (that covers the 1 h result too), then check its price at 7 d. Results live in data/callouts.json.
import { readFileSync, writeFileSync, renameSync, existsSync, mkdirSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { auditCall, callerTrades, recheck7d, summarize, TRADES_WINDOW } from './audit.mjs';
import { parseInput } from './sources.mjs';
import { stats, PRO, tokenPools, tokenTrades } from './cg.mjs';

const DIR = fileURLToPath(new URL('../data/', import.meta.url));
const FILE = `${DIR}callouts.json`;
const DAY = 86400;
export const CHECKS = [DAY + 900, 7 * DAY + 900];   // seconds after the post: the full audit, then the 7 d price
export const KEEP = 9 * DAY;
const JUST = 2 * 3600;                               // "Just called": calls posted in the last 2 h
const MIN_FOLLOWERS = +(process.env.MIN_FOLLOWERS ?? 20000);     // pump.fun callers to track, by follower count
// Coingecko requests per hour, shared with pasted audits. 900 spends an Analyst plan's 500k calls in ~23 days.
const BUDGET = +(process.env.REQUESTS_PER_HOUR ?? 900);
const FEED = 'https://frontend-api-v3.pump.fun/home-feed?pageSize=150&chain=all&platform=WEB';
// X callers from Kolscan's 30-day top 20 (Dec 2026) who post contract addresses, with their Kolscan wallets.
const WATCH = [
  { input: '@ratwizardx', name: 'West', x: 'ratwizardx', wallet: 'JDd3hy3gQn2V982mi1zqhNqUw1GfV2UL6g76STojCJPN' },
  { input: '@xWugi_wara', name: 'Wugi', x: 'xWugi_wara', wallet: '862TYSvRYoiHAK3F3WwTRYAfuGiQaGdxedN9AGvRGWo2' },
];

mkdirSync(DIR, { recursive: true });
const SEED = fileURLToPath(new URL('../seed.json.gz', import.meta.url));   // a snapshot shipped with the code, so a fresh host starts full
const store = existsSync(FILE) ? JSON.parse(readFileSync(FILE, 'utf8'))
  : existsSync(SEED) ? JSON.parse(gunzipSync(readFileSync(SEED))) : { callouts: {} };
const save = () => { writeFileSync(`${FILE}.tmp`, JSON.stringify(store)); renameSync(`${FILE}.tmp`, FILE); };

// How many checkpoints a call has passed by `now`.
export const checksPassed = (t0, now) => CHECKS.filter(s => now >= t0 + s).length;
// How many checkpoints a call's stored audit covers. A failed audit is tried again at the next checkpoint.
export const covered = c => !c.audit ? 0 : !c.audit.score ? checksPassed(c.t0, c.auditedAt)
  : c.audit.score.followerReturn['7d'] != null ? 2 : c.audit.score.followerReturn['24h'] != null ? 1 : 0;

// Unaudited calls on the same token whose trade windows overlap, posted within 2 h of the first:
// one trades download serves them all (pile-ons are common: ~2.5 calls per token).
export function clusters(calls) {
  const out = [];
  for (const c of [...calls].sort((a, b) => a.token.localeCompare(b.token) || a.t0 - b.t0)) {
    const cl = out.at(-1);
    if (cl?.[0].token === c.token && c.t0 - cl.at(-1).t0 < TRADES_WINDOW[0] + TRADES_WINDOW[1] && c.t0 - cl[0].t0 <= 7200) cl.push(c);
    else out.push([c]);
  }
  return out;
}

async function pollPump() {
  const r = await fetch(FEED, { headers: { accept: 'application/json' } });
  if (!r.ok) throw new Error(`pump.fun feed ${r.status}`);
  for (const c of (await r.json()).coins ?? []) {
    const p = c.position, co = p?.callout;
    if (c.chain !== 'solana' || co?.assetClass !== 'ASSET_CLASS_TOKEN' || !(p.followerCount >= MIN_FOLLOWERS)) continue;
    const id = `pump:${co.calloutId}`, prev = store.callouts[id];
    store.callouts[id] = {
      ...prev, id, kind: 'pump', token: c.coinMint, t0: Date.parse(co.calloutTimestamp) / 1000,
      source: `https://pump.fun/coin/${c.coinMint}`, wallet: p.walletAddress,
      who: { name: p.userName, x: p.xUsername || null, avatar: p.profileImage || p.xProfileImage || null, followers: p.followerCount },
      symbol: c.symbol, image: c.coinImage || null, thesis: co.thesis?.slice(0, 280) ?? null, pumpPeak: co.maxMultiplier ?? null,
    };
  }
}

async function pollX() {
  for (const w of WATCH) {
    try {
      const calls = await parseInput(w.input);
      for (const { avatar, followers, ...c } of calls) {
        const id = `x:${w.x}:${c.token}`;   // first call per token per caller
        store.callouts[id] ??= { ...c, id, kind: 'x', wallet: w.wallet, who: { name: w.name, x: w.x } };
      }
      const a = calls.find(c => c.avatar);
      if (a) for (const e of Object.values(store.callouts)) if (e.wallet === w.wallet) Object.assign(e.who, { avatar: a.avatar, followers: a.followers });
    } catch (e) { console.warn(`X ${w.input}: ${e.message}`); }
  }
}

let hour = -1, hourStart = 0;
const spent = () => {
  const h = Math.floor(Date.now() / 3600e3);
  if (h !== hour) { hour = h; hourStart = stats.requests; }
  return stats.requests - hourStart;
};

const followers = cl => Math.max(...cl.map(c => c.who.followers ?? 1e9));

async function auditDue() {
  const now = Date.now() / 1000, all = Object.values(store.callouts);
  const again = all.filter(c => c.audit && covered(c) < checksPassed(c.t0, now));
  const isWeekly = c => c.audit.score && covered(c) === 1;
  const weekly = again.filter(isWeekly);   // the 7 d price: a request or two each
  const due = clusters(all.filter(c => !c.audit)).filter(cl => checksPassed(cl.at(-1).t0, now) > 0);
  // Calls that just turned 24 h first, newest first, so the board runs a day behind the posts and no
  // more. Then the backlog (older calls, audits from before the 24 h scheme, failures) by follower count.
  const recent = cl => now - cl.at(-1).t0 < 2 * DAY;
  const queue = [...due.filter(recent).sort((a, b) => b.at(-1).t0 - a.at(-1).t0),
    ...[...due.filter(cl => !recent(cl)), ...again.filter(c => !isWeekly(c)).map(c => [c])].sort((a, b) => followers(b) - followers(a))];
  const wallets = new Map();   // an X caller's wallet history, fetched once for all their queued calls
  const history = async w => wallets.get(w) ?? wallets.set(w, await callerTrades(w, queue.flat().filter(d => d.wallet === w))).get(w);
  let n = 0;
  const done = (c, audit) => { Object.assign(c, { audit, symbol: c.symbol ?? audit.symbol, auditedAt: Date.now() / 1000 }); if (++n % 10 === 0) save(); };
  for (const c of weekly) {
    if (spent() >= BUDGET) break;
    try { done(c, await recheck7d(c)); } catch (e) { console.warn(`7 d ${c.id}: ${e.message}`); }
  }
  for (const cl of queue) {
    if (spent() >= BUDGET) break;
    let shared = {};
    if (cl.length > 1) try {
      const [first, last] = [cl[0], cl.at(-1)];
      shared = { pools: await tokenPools(first.token),
        raw: await tokenTrades(first.token, first.t0 - TRADES_WINDOW[0], Math.min(last.t0 + TRADES_WINDOW[1], now - 5)) };
    } catch { shared = {}; }   // each call fetches its own then
    for (const c of cl) {
      const r = await auditCall(c, c.kind === 'x' ? await history(c.wallet) : null, shared);
      if (r.skip) { delete store.callouts[c.id]; continue; }   // a wallet address, not a token
      const { token, t0, source, ...audit } = r;
      done(c, audit);
    }
  }
  save();
}

let lastX = 0, updatedAt = null;
export function startWatcher(every = 3 * 60e3) {
  if (!PRO) return console.log('Live board off: it needs COINGECKO_API_KEY');
  const tick = async () => {
    try { await pollPump(); } catch (e) { console.warn(e.message); }
    for (const [id, c] of Object.entries(store.callouts)) if (c.t0 < Date.now() / 1000 - KEEP) delete store.callouts[id];
    save();
    if (Date.now() - lastX > 3600e3) { lastX = Date.now(); await pollX(); save(); }
    try { await auditDue(); } catch (e) { console.warn(e.message); }
    updatedAt = Date.now() / 1000;
    setTimeout(tick, every);
  };
  tick();
}

// What the page shows: audited calls as rows, grouped by caller. Token logos: Coingecko's copy first,
// because pump.fun's image hosts often fail.
const row = c => ({ ...c.audit, id: c.id, kind: c.kind, token: c.token, t0: c.t0, source: c.source, wallet: c.wallet,
  who: c.who, symbol: c.symbol, image: c.audit.image ?? c.image ?? null, thesis: c.thesis ?? null, pumpPeak: c.pumpPeak ?? null });
const audited = () => Object.values(store.callouts).filter(c => c.audit?.score).sort((a, b) => b.t0 - a.t0);

// USD sold into followers over several calls. Each call counts sales in the 30 min after it, so two calls on one token
// less than 30 min apart both hold the same sales. Per token, add up only calls whose windows do not overlap, picking
// the set with the biggest total: no sale is counted twice, so the true total is at least this.
export function sold(list) {
  const by = new Map();
  for (const c of list) by.has(c.token) ? by.get(c.token).push(c) : by.set(c.token, [c]);
  let total = 0;
  for (const calls of by.values()) {
    calls.sort((a, b) => a.t0 - b.t0);
    const best = [0];                       // best[i]: the biggest total using the first i calls
    calls.forEach((c, i) => {
      let j = i;
      while (j > 0 && calls[j - 1].t0 + 1800 > c.t0) j--;
      best.push(Math.max(best[i], best[j] + (c.audit.flows?.soldIntoFollowersUsd ?? 0)));
    });
    total += best.at(-1);
  }
  return total;
}

// For each call: how many different callers posted the same token within 24 h of it, itself included.
export function piles(calls) {
  const by = new Map(), out = new Map();
  for (const c of calls) by.has(c.token) ? by.get(c.token).push(c) : by.set(c.token, [c]);
  for (const list of by.values()) for (const c of list)
    out.set(c.id, new Set(list.filter(d => Math.abs(d.t0 - c.t0) <= DAY).map(d => d.wallet)).size);
  return out;
}

export function board() {
  const now = Date.now() / 1000, everything = Object.values(store.callouts), all = audited();
  const by = new Map();
  for (const c of all) by.has(c.wallet) ? by.get(c.wallet).push(c) : by.set(c.wallet, [c]);
  const last = new Map();                    // newest call per caller, audited or not
  for (const c of everything) last.set(c.wallet, Math.max(last.get(c.wallet) ?? 0, c.t0));
  const callers = [...by].map(([wallet, list]) => ({
    wallet, kind: list[0].kind, who: list[0].who, lastT0: last.get(wallet), soldIntoFollowersUsd: sold(list),
    ...summarize(list.map(c => c.audit)),
  }));
  const record = new Map(callers.map(c => [c.wallet, c]));
  const pile = piles(everything);
  const group = k => summarize(all.filter(c => (pile.get(c.id) >= 3 ? '3+' : String(pile.get(c.id))) === k).map(c => c.audit));
  const justCalled = everything.filter(c => c.t0 > now - JUST).sort((a, b) => b.t0 - a.t0).slice(0, 40).map(c => {
    const r = record.get(c.wallet);
    return { id: c.id, kind: c.kind, token: c.token, t0: c.t0, source: c.source, wallet: c.wallet, who: c.who, symbol: c.symbol,
      image: c.image ?? null, thesis: c.thesis ?? null, pumpPeak: c.pumpPeak ?? null, pile: pile.get(c.id),
      record: r && { scored: r.scored, medianFollower1h: r.medianFollower1h, followerN1h: r.followerN1h,
        medianFollower24h: r.medianFollower24h, followerN24h: r.followerN24h, followerWinRate24h: r.followerWinRate24h } };
  });
  return {
    updatedAt, pending: everything.filter(c => !c.audit).length, requestsThisHour: spent(), checks: CHECKS, keepDays: KEEP / DAY,
    totals: { ...summarize(all.map(c => c.audit)), callers: callers.length, soldIntoFollowersUsd: sold(all) },
    pileOn: ['1', '2', '3+'].map(k => ({ callers: k, ...group(k) })),
    justCalled, callers, recent: all.slice(0, 48).map(row),
  };
}

// An X caller's calls already on the board, for when X's feed refuses to load their posts.
export const knownCalls = handle => Object.values(store.callouts)
  .filter(c => c.kind === 'x' && c.who.x.toLowerCase() === handle.toLowerCase())
  .map(c => ({ token: c.token, t0: c.t0, source: c.source, avatar: c.who.avatar, followers: c.who.followers }));

// The raw state, for `node snapshot.mjs`: a host with no lasting disk restarts from it.
export const exportStore = () => store;

export function caller(wallet) {
  const list = audited().filter(c => c.wallet === wallet);
  if (!list.length) return null;
  return { wallet, kind: list[0].kind, who: list[0].who, soldIntoFollowersUsd: sold(list), ...summarize(list.map(c => c.audit)), rows: list.map(row) };
}
