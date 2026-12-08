// Coingecko onchain API client. With COINGECKO_API_KEY it uses the Pro API (Analyst plan:
// trades by time range, wallet trades, second candles). Without a key it falls back to the
// keyless GeckoTerminal API (same JSON shapes, candles only, ~10 calls/min).
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

try { process.loadEnvFile(fileURLToPath(new URL('../.env', import.meta.url))); } catch { /* no .env: keyless mode */ }
const KEY = process.env.COINGECKO_API_KEY?.trim();
export const PRO = Boolean(KEY);
const BASE = PRO ? 'https://pro-api.coingecko.com/api/v3/onchain' : 'https://api.geckoterminal.com/api/v2';
const GAP = PRO ? 150 : 6500; // ms between requests
const CACHE = new URL('../.cache/', import.meta.url);
mkdirSync(CACHE, { recursive: true });

const sleep = ms => new Promise(r => setTimeout(r, ms));
let queue = Promise.resolve();
export const stats = { requests: 0 };   // network requests made, for the watcher's hourly budget
const throttle = () => (queue = queue.then(() => sleep(GAP)));

// Past windows never change, so callers pass cache:true for them and we keep them on disk.
export async function cg(path, params = {}, { cache = false } = {}) {
  const qs = new URLSearchParams(Object.entries(params).filter(([, v]) => v != null)).toString();
  const url = `${BASE}${path}${qs ? `?${qs}` : ''}`;
  const file = new URL(`${createHash('sha1').update(url).digest('hex')}.json`, CACHE);
  if (cache && existsSync(file)) return JSON.parse(readFileSync(file, 'utf8'));
  for (let attempt = 0; ; attempt++) {
    await throttle();
    stats.requests++;
    const res = await fetch(url, { headers: { accept: 'application/json', ...(KEY && { 'x-cg-pro-api-key': KEY }) } });
    if (res.status === 429 && attempt < 5) { await sleep(GAP * 2 ** attempt + 5000); continue; }
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = new Error(`Coingecko ${res.status} on ${path}: ${JSON.stringify(body.errors ?? body.status ?? body).slice(0, 200)}`);
      err.status = res.status;
      throw err;
    }
    if (cache) writeFileSync(file, JSON.stringify(body));
    return body;
  }
}

const STEP = { second: 1, minute: 60, hour: 3600, day: 86400 };
const settled = to => to < Date.now() / 1000 - 600;

// The token's pools, plus its logo (from the included token record).
export async function tokenPools(token) {
  const r = await cg(`/networks/solana/tokens/${token}/pools`, { page: 1, include: 'base_token' });
  const image = r.included?.find(i => i.id === `solana_${token}`)?.attributes?.image_url;
  const pools = (r.data ?? []).map(p => ({
    address: p.attributes.address,
    name: p.attributes.name,
    dex: p.relationships?.dex?.data?.id,
    createdAt: Date.parse(p.attributes.pool_created_at) / 1000,
    reserveUsd: +p.attributes.reserve_in_usd || 0,
  }));
  return { pools, image: image && !image.includes('missing') ? image : null };
}

export async function poolInfo(pool) {
  const r = await cg(`/networks/solana/pools/${pool}`);
  const a = r.data?.attributes;
  return a && { base: r.data.relationships?.base_token?.data?.id?.replace('solana_', ''), name: a.name };
}

// Candles in [from, to], oldest first. Each request returns up to 1000, newest first.
export async function candles(pool, token, tf, agg, from, to) {
  const step = STEP[tf] * agg;
  const out = [];
  for (let before = Math.floor(to); before > from;) {
    const limit = Math.min(1000, Math.ceil((before - from) / step) + 1);
    const r = await cg(`/networks/solana/pools/${pool}/ohlcv/${tf}`,
      { aggregate: agg, before_timestamp: before, limit, currency: 'usd', token }, { cache: settled(to) });
    const list = r.data?.attributes?.ohlcv_list ?? [];
    out.push(...list);
    if (list.length < limit) break;
    before = Math.min(...list.map(c => c[0])) - 1;
  }
  return out.filter(c => c[0] >= from - step && c[0] <= to).sort((a, b) => a[0] - b[0]);
}

const iso = s => Math.floor(s);   // the API takes UNIX seconds (or YYYY-MM-DDTHH:MM, minute precision)

async function paged(path, params, max, cache) {
  const out = [];
  let cursor;
  do {
    const r = await cg(path, { ...params, cursor, per_page: 300 }, { cache });
    out.push(...(r.data ?? []).map(t => t.attributes));
    cursor = r.meta?.next_cursor;
  } while (cursor && out.length < max);
  return out;
}

// Analyst plan only: every trade of the token across all its pools.
export const tokenTrades = (token, from, to) => PRO
  ? paged(`/networks/solana/tokens/${token}/trades/range`, { from: iso(from), to: iso(to) }, 30000, settled(to))
  : null;

// Analyst plan only: a wallet's trades, fetched in windows of up to 30 days (the API's limit).
export async function walletTrades(wallet, from, to) {
  if (!PRO) return null;
  const out = [];
  for (let a = from; a < to; a += 30 * 86400) {
    const b = Math.min(a + 30 * 86400 - 1, to);
    out.push(...await paged(`/networks/solana/wallets/${wallet}/trades`, { from: iso(a), to: iso(b) }, 50000, settled(b)));
  }
  return out;
}

// A raw trade as seen from `token`: did the trader buy or sell it, and at what USD price.
export function normTrade(t, token) {
  const buy = t.to_token_address === token;
  if (!buy && t.from_token_address !== token) return null;
  return {
    ts: Date.parse(t.block_timestamp) / 1000,
    side: buy ? 'buy' : 'sell',
    price: +(buy ? t.price_to_in_usd : t.price_from_in_usd),
    usd: +t.volume_in_usd,
    wallet: t.tx_from_address,
    anomalous: Boolean(t.is_anomalous),
  };
}
