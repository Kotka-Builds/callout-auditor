// The live board. Every few minutes: read pump.fun's public home feed (each callout there is tied
// to the caller's wallet) and, hourly, an X watchlist; audit each call 65 min after it was posted,
// then again at 24 h and 7 d as the follower horizons pass. Results live in data/callouts.json.
import { readFileSync, writeFileSync, renameSync, existsSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { auditCall, callerTrades, summarize } from './audit.mjs';
import { parseInput } from './sources.mjs';
import { stats, PRO } from './cg.mjs';

const DIR = fileURLToPath(new URL('../data/', import.meta.url));
const FILE = `${DIR}callouts.json`;
export const CHECKS = [65 * 60, 86400 + 300, 7 * 86400 + 300];   // seconds after the post
const KEEP = 14 * 86400;
const MIN_FOLLOWERS = +(process.env.MIN_FOLLOWERS ?? 20000);     // pump.fun callers to track, by follower count
const BUDGET = +(process.env.REQUESTS_PER_HOUR ?? 600);          // Coingecko requests per hour, shared with pasted audits
const FEED = 'https://frontend-api-v3.pump.fun/home-feed?pageSize=150&chain=all&platform=WEB';
// X callers from Kolscan's 30-day top 20 (Dec 2026) who post contract addresses, with their Kolscan wallets.
const WATCH = [
  { input: '@ratwizardx', name: 'West', x: 'ratwizardx', wallet: 'JDd3hy3gQn2V982mi1zqhNqUw1GfV2UL6g76STojCJPN' },
  { input: '@xWugi_wara', name: 'Wugi', x: 'xWugi_wara', wallet: '862TYSvRYoiHAK3F3WwTRYAfuGiQaGdxedN9AGvRGWo2' },
];

mkdirSync(DIR, { recursive: true });
const SEED = fileURLToPath(new URL('../seed.json', import.meta.url));   // a snapshot shipped with the code, so a fresh host starts full
const start = [FILE, SEED].find(f => existsSync(f));
const store = start ? JSON.parse(readFileSync(start, 'utf8')) : { callouts: {} };
const save = () => { writeFileSync(`${FILE}.tmp`, JSON.stringify(store)); renameSync(`${FILE}.tmp`, FILE); };

// How many checkpoints a call has passed by `now`.
export const checksPassed = (t0, now) => CHECKS.filter(s => now >= t0 + s).length;

async function pollPump() {
  const r = await fetch(FEED, { headers: { accept: 'application/json' } });
  if (!r.ok) throw new Error(`pump.fun feed ${r.status}`);
  for (const c of (await r.json()).coins ?? []) {
    const p = c.position, co = p?.callout;
    if (c.chain !== 'solana' || co?.assetClass !== 'ASSET_CLASS_TOKEN' || !(p.followerCount >= MIN_FOLLOWERS)) continue;
    const id = `pump:${co.calloutId}`, prev = store.callouts[id];
    store.callouts[id] = {
      checks: 0, ...prev, id, kind: 'pump', token: c.coinMint, t0: Date.parse(co.calloutTimestamp) / 1000,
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
        store.callouts[id] ??= { ...c, id, kind: 'x', wallet: w.wallet, checks: 0, who: { name: w.name, x: w.x } };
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

async function auditDue() {
  const now = Date.now() / 1000;
  // re-checks first (their 24 h / 7 d numbers are the headline), then the biggest accounts
  const due = Object.values(store.callouts).filter(c => c.checks < checksPassed(c.t0, now))
    .sort((a, b) => b.checks - a.checks || (b.who.followers ?? 1e9) - (a.who.followers ?? 1e9));
  const wallets = new Map();   // an X caller's wallet history, fetched once for all their due calls
  const history = async w => wallets.get(w) ?? wallets.set(w, await callerTrades(w, due.filter(d => d.wallet === w))).get(w);
  for (const c of due) {
    if (spent() >= BUDGET) break;
    const r = await auditCall(c, c.kind === 'x' ? await history(c.wallet) : null);
    if (r.skip) { delete store.callouts[c.id]; continue; }   // a wallet address, not a token
    const { token, t0, source, ...audit } = r;
    Object.assign(c, { audit, symbol: c.symbol ?? audit.symbol, checks: checksPassed(c.t0, Date.now() / 1000), auditedAt: Date.now() / 1000 });
    save();
  }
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
const sold = list => list.reduce((s, c) => s + (c.audit.flows?.soldIntoFollowersUsd ?? 0), 0);

export function board() {
  const all = audited();
  const by = new Map();
  for (const c of all) by.set(c.wallet, [...(by.get(c.wallet) ?? []), c]);
  const callers = [...by].map(([wallet, list]) => ({
    wallet, kind: list[0].kind, who: list[0].who, lastT0: list[0].t0, soldIntoFollowersUsd: sold(list),
    ...summarize(list.map(c => c.audit)),
  }));
  return {
    updatedAt, pending: Object.values(store.callouts).filter(c => !c.audit).length, requestsThisHour: spent(),
    totals: { ...summarize(all.map(c => c.audit)), callers: callers.length, soldIntoFollowersUsd: sold(all) },
    callers, recent: all.slice(0, 48).map(row),
  };
}

// The raw state, for `node snapshot.mjs`: a host with no lasting disk restarts from it.
export const exportStore = () => store;

export function caller(wallet) {
  const list = audited().filter(c => c.wallet === wallet);
  if (!list.length) return null;
  return { wallet, kind: list[0].kind, who: list[0].who, soldIntoFollowersUsd: sold(list), ...summarize(list.map(c => c.audit)), rows: list.map(row) };
}
