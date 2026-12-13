<img src="docs/logo.svg" width="72" alt="Callout Auditor logo">

# Callout Auditor

**Callers post the peak. Followers buy it.**
A live board of Solana callouts, audited onchain with Coingecko API: what each post showed, what the caller's own
wallet did around it, and what a follower who bought 60 seconds later actually got.

- **Live board**: pump.fun callouts (each one tied to the caller's wallet) from accounts with 20k+ followers, plus X
  callers who post contract addresses, collected automatically, audited 24 h after the post and checked again at 7 d.
  Callers with 5+ calls are ranked by what their calls were worth to followers; every caller has a shareable page.
- **Just called**: calls from the last 2 hours, each next to what followers of that caller got on earlier calls.
- **Watch my tokens**: a browser alert when a tracked caller posts a token you hold, so you can see the call coming
  instead of being its exit liquidity. The list stays in your browser.
- **Pile-ons**: how followers did when several callers posted the same token within 24 h, vs a lone caller.
- **Audit any caller**: paste X posts, Telegram posts, an @handle, a channel, or token + time rows.

Built for **Long Tail: a Coingecko API Hackathon on Solana** (Analytics, Data & Media track).

**Live: https://callout-auditor.onrender.com**

![The live board: posts showed a median peak of +76%, followers got -71% after 24 h](docs/board.png)

**Just called and Watch my tokens**: new calls next to each caller's record, with an alert for a watched token.

![Just called cards, the Watch my tokens panel and an alert](docs/just-called.png)

**Callers**: what each caller showed, next to what their followers got (sorted here by most calls).

![Callers table with peak shown, followers got, win rate and bought first](docs/callers.png)

**Pile-ons**: several callers on one token vs a lone caller.

![Followers' median result with 1, 2 and 3+ callers on the same token](docs/pile-ons.png)

*Screenshots from 13 Dec 2026. The live numbers change every hour.*

## What it shows

For every call, and as medians across a caller:

| Column | Meaning |
|---|---|
| **Up before post** | How far the token had already moved in the 30 minutes before the post |
| **Peak (24 h)** | Best high within 24 h of the post, from the posted price. The number callers screenshot |
| **Follower 1 h / 24 h / 7 d** | Bought at the first trade 60 s after the post, sold at the horizon, minus 3% fees and slippage |
| **Worst** | Deepest drawdown within 24 h for that follower |
| **Sold into followers** | USD sold in the 30 min after the post by wallets that bought before it. The board total counts each sale once, so it is a minimum |
| **Caller** | With the caller's wallet: did it buy before posting, the follower's entry vs the caller's average entry, and what it sold after |

The headline compares **what the posts showed** (median peak) with **what followers got** (median 24 h return).

Example (WUDOLPH, 4 Dec 2026, post at 01:47 UTC): the token was already up 75% in the 30 minutes before the post,
the caller's wallet bought 9 seconds before posting, and peaked at +92% 19 h later. A follower who bought a minute
after the post paid 86% more than the caller, was down 18% after an hour and 33% after a day, and saw −67% at worst.
24 wallets that bought before the post sold $2.9k into the 184 new buyers in the next 30 minutes.

## Run it

Needs Node.js 20.12 or newer. No dependencies, nothing to install.

```bash
cp .env.example .env        # then put your Coingecko API key in .env
node server.mjs             # http://localhost:3010, starts the live board's watcher too
node test.mjs               # checks the scoring math
```

Optional settings in `.env`: `MIN_FOLLOWERS` (pump.fun callers to track, default 20000) and `REQUESTS_PER_HOUR`
(the watcher's Coingecko budget, default 900, shared with pasted audits).

Deploying: `render.yaml` sets it up on Render's free plan (New > Blueprint, paste the key). A free host's disk is
wiped on every deploy, and the server then starts from `seed.json.gz`, so refresh it from the live site before each
push: `node snapshot.mjs` (it reads `/api/export`).

The live board needs a key. Without one the Audit tab falls back to the keyless GeckoTerminal API: candles only (no
trade-level entries, order flow or caller wallet), and about a minute per call because of rate limits.

## How Coingecko API is used

Coingecko onchain data is the whole product. Endpoints, all on network `solana`:

| Endpoint | Used for |
|---|---|
| `/onchain/networks/solana/tokens/{token}/trades/range` | Every trade across all the token's pools from 31 min before to 35 min after the post: exact posted price, follower fills at +30 s/+60 s/+5 min, buy pressure, and who sold into the post. Calls on the same token posted close together share one download |
| `/onchain/networks/solana/wallets/{wallet}/trades` | The caller's own trades in the token: bought before posting? sold after? |
| `/onchain/networks/solana/pools/{pool}/ohlcv/minute` and `/hour` | Price path: 1-minute candles to 2 h after the post, hourly to 24 h and 7 d. From the token's most liquid pool, plus the runner-up when that pool opened near the post (follows a pump.fun token across its migration) |
| `/onchain/networks/solana/tokens/{token}/pools?include=base_token` | Find the token's pools, name and logo |
| `/onchain/networks/solana/pools/{pool}` | Turn a pasted pool/pair address (DEX links) into its token |

Trades Coingecko flags as `is_anomalous` are ignored. Finished time windows are cached on disk (`.cache/`), so a
re-run costs no credits.

## How Solana is used

Everything is measured from Solana onchain activity: the token's swaps on Solana DEXes and launchpads (pump.fun,
PumpSwap, Raydium, Meteora…), and the caller's Solana wallet trades. Calls are matched to Solana token mints found
in the posts, including pump.fun and DEX links.

## Method and assumptions

- **Posted price**: the last trade before the post.
- **Follower entry**: the first trade at least 60 s after the post.
- **Exit**: the first price after the horizon (trades and 1-minute candles for 1 h, the first hourly close for 24 h
  and 7 d); if the token stopped trading, its last price.
- **Costs**: 3% round trip for fees and slippage, subtracted from every follower return (`ASSUMED_COST` in `lib/audit.mjs`).
- **Repeat calls**: a token called more than once counts from its first call.
- Returns for horizons that haven't passed yet are left blank, not estimated.

## Where calls come from

- **pump.fun callouts**: pump.fun's public home feed (`frontend-api-v3.pump.fun/home-feed`), read every 3 minutes.
  Each callout carries the caller's wallet, X handle, follower count, thesis and timestamp. The feed shows the callouts
  pump.fun promotes, so the board is a sample, not every callout. Each call is audited once, 24 h after it was posted
  (that covers its 1 h result too), and its 7 d price is checked a week after the post. For these the caller's wallet
  is checked in the token's own trades, from 31 min before to 35 min after the post. The watcher keeps to a Coingecko
  request budget per hour; when more calls arrive than it can audit, the newest go first.
- **X watchlist**: West (@ratwizardx) and Wugi (@xWugi_wara), the two accounts in Kolscan's 30-day top 20 Solana
  traders that post contract addresses, with their Kolscan wallets. Read hourly.
- X posts are read through FxTwitter (no login). It is rate-limited and sometimes refuses requests, so an `@handle`
  reads up to the last ~60 posts.
- Telegram posts are read from the public web preview (`t.me/s/<channel>`).
- The first Solana address in a post is taken as the call.

## Project layout

```
server.mjs          HTTP server: page, /api/board, /api/caller, /api/export, /api/audit (NDJSON stream)
snapshot.mjs        Saves the live board's state to seed.json.gz before a deploy
seed.json.gz        The state a fresh server starts from
lib/cg.mjs          Coingecko client (Pro API with key, GeckoTerminal without), throttle, disk cache
lib/audit.mjs       Scoring: posted price, follower returns, order flow, caller position, summary
lib/sources.mjs     Reads calls from X, Telegram and manual rows
lib/watch.mjs       The live board: polls pump.fun and the X watchlist, audits at 24 h, checks the 7 d price
data/callouts.json  The board's state (created at runtime)
public/index.html   The page: live board, caller pages, audit tab, method
test.mjs            Checks the scoring math on a hand-made pump and dump
```

## Built during the hackathon

Everything in this repository was written from 7 December 2026 onward.

Data provided by [Coingecko](https://www.coingecko.com/en/api). Not financial advice.
