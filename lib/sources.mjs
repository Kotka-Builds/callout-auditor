// Turns pasted input into calls {token, t0, source}. Accepts, one per line:
//   https://x.com/<handle>/status/<id>     a post on X (time + contract address read via FxTwitter)
//   https://t.me/<channel>/<id>            a public Telegram post
//   @handle  or  https://t.me/s/<channel>  every call in the account's recent posts
//   <token address> <ISO time>             a manual row
import { existsSync, readFileSync, writeFileSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { cg } from './cg.mjs';

const ADDR = /\b[1-9A-HJ-NP-Za-km-z]{32,44}\b/g;
const SKIP = new Set([
  'So11111111111111111111111111111111111111112',   // wSOL
  'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',  // USDC
  'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB',  // USDT
]);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const UA = { 'user-agent': 'Mozilla/5.0' };

const addressesIn = text => [...new Set((text.match(ADDR) ?? []).filter(a => !SKIP.has(a)))];

// FxTwitter: free, no login, but flaky (random 404s and 500s). Posts never change,
// so they're cached for good; timelines for 30 minutes.
const CACHE = new URL('../.cache/', import.meta.url);
async function fx(path) {
  const file = new URL(`fx-${createHash('sha1').update(path).digest('hex')}.json`, CACHE);
  const maxAge = path.startsWith('status/') ? Infinity : 30 * 60_000;
  if (existsSync(file) && Date.now() - statSync(file).mtimeMs < maxAge) return JSON.parse(readFileSync(file, 'utf8'));
  // FxTwitter answers the same request with 200, 404 or 500 at random (about half fail, Dec 2026), so retry
  for (let i = 0; i < 8; i++) {
    const r = await fetch(`https://api.fxtwitter.com/2/${path}`, { headers: UA });
    if (r.ok) {
      const body = await r.json();
      writeFileSync(file, JSON.stringify(body));
      return body;
    }
    await sleep(2500);
  }
  throw new Error(`FxTwitter could not load ${path}`);
}

// Addresses can sit in the text, in expanded links (pump.fun/…/<mint>) or in a quoted post,
// so search the whole post object rather than guess FxTwitter's field names.
const tweetText = s => JSON.stringify({ ...s, author: undefined });

async function fromTweet(id) {
  const { status: s } = await fx(`status/${id}`);
  return { t0: s.created_timestamp, text: tweetText(s), source: s.url, avatar: s.author?.avatar_url, followers: s.author?.followers };
}

// Later pages are best-effort: FxTwitter often refuses them, and page 1 alone is still useful.
// `partial` says a later page was refused, so older posts are missing.
export async function fromTimeline(handle, { pages = 3, load = fx, pause = 8000 } = {}) {
  const out = [];
  let partial = false;
  let cursor = '';
  for (let p = 0; p < pages; p++) {
    let r;
    try {
      r = await load(`profile/${handle.toLowerCase()}/statuses${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ''}`);
    } catch {
      if (p === 0) throw new Error(`X's feed isn't loading @${handle} right now. Try again in a few minutes, or paste single posts or token + time rows.`);
      partial = true;
      break;
    }
    for (const s of r.results ?? r.statuses ?? []) {
      if (s.author?.screen_name?.toLowerCase() !== handle.toLowerCase()) continue;  // skip reposts
      out.push({ t0: s.created_timestamp, text: tweetText(s), source: s.url, avatar: s.author.avatar_url, followers: s.author.followers });
    }
    cursor = r.cursor?.bottom;
    if (!cursor) break;
    await sleep(pause);
  }
  return { posts: out, partial };
}

// Telegram's public web preview: t.me/s/<channel> lists posts with their times.
function tgPosts(html) {
  return [...html.matchAll(/data-post="([^"]+)"[\s\S]*?(?=data-post="|$)/g)].map(m => {
    const block = m[0];
    const time = block.match(/<time[^>]*datetime="([^"]+)"/)?.[1];
    const text = (block.match(/tgme_widget_message_text[^>]*>([\s\S]*?)<\/div>/)?.[1] ?? '').replace(/<[^>]+>/g, ' ');
    const links = [...block.matchAll(/href="([^"]+)"/g)].map(x => x[1]).join(' ');
    return { post: m[1], t0: time && Date.parse(time) / 1000, text: `${text} ${links}`, source: `https://t.me/${m[1]}` };
  }).filter(p => p.t0);
}

const tgPage = async (channel, before) =>
  tgPosts(await (await fetch(`https://t.me/s/${channel}${before ? `?before=${before}` : ''}`, { headers: UA })).text());

// One post, or the channel's last ~100 posts (the preview shows ~20 per page).
async function fromTelegram(channel, id, pages = 5) {
  if (id) return (await tgPage(channel, +id + 1)).filter(p => p.post === `${channel}/${id}`);
  const out = [];
  let before;
  for (let p = 0; p < pages; p++) {
    const posts = await tgPage(channel, before);
    if (!posts.length) break;
    out.push(...posts);
    before = Math.min(...posts.map(x => +x.post.split('/')[1]));
  }
  return out;
}

// A pasted address may be a pool (DEX links) rather than the token: resolve it.
async function asToken(addr) {
  try {
    const r = await cg(`/networks/solana/pools/${addr}`, {}, { cache: true });
    return r.data?.relationships?.base_token?.data?.id?.replace('solana_', '') ?? addr;
  } catch { return addr; }
}

// `partial` collects the handles whose posts did not all load. For those, `known(handle)` can supply calls already on file.
export async function parseInput(input, { partial = [], known = () => [], timeline = fromTimeline } = {}) {
  const posts = [];
  const calls = [];
  for (const line of input.split('\n').map(l => l.trim()).filter(Boolean)) {
    let m;
    if ((m = line.match(/(?:x|twitter)\.com\/\w+\/status\/(\d+)/))) posts.push(await fromTweet(m[1]));
    else if ((m = line.match(/t\.me\/s\/(\w+)\/?$/))) posts.push(...await fromTelegram(m[1]));
    else if ((m = line.match(/t\.me\/(\w+)\/(\d+)/))) posts.push(...await fromTelegram(m[1], m[2]));
    else if ((m = line.match(/^@(\w{1,15})$/))) {
      const onFile = known(m[1]);
      const tl = await timeline(m[1]).catch(e => { if (!onFile.length) throw e; return { posts: [], partial: true }; });
      posts.push(...tl.posts);
      if (tl.partial) { partial.push(m[1]); calls.push(...onFile); }
    } else if ((m = line.match(/^([1-9A-HJ-NP-Za-km-z]{32,44})[\s,;]+(.+)$/))) {
      const t0 = Date.parse(m[2]) / 1000;
      if (Number.isNaN(t0)) throw new Error(`Can't read the time in: ${line}`);
      calls.push({ token: m[1], t0, source: 'manual' });
    } else throw new Error(`Can't read this line: ${line}`);
  }
  for (const p of posts) {
    const addr = addressesIn(p.text)[0];   // the first contract address in a post is the call
    if (addr) calls.push({ token: addr, t0: p.t0, source: p.source, raw: true, avatar: p.avatar, followers: p.followers });
  }
  // A token called more than once counts from its first call.
  const first = new Map();
  for (const c of calls.sort((a, b) => a.t0 - b.t0)) if (!first.has(c.token)) first.set(c.token, c);
  const out = [...first.values()];
  for (const c of out) if (c.raw) { c.token = await asToken(c.token); delete c.raw; }
  return out;
}
