# 3-minute demo script

The video must be **3:00 or shorter**. Record https://callout-auditor.onrender.com in a normal browser window
(not incognito: Chrome blocks notifications there), 1920×1080, page zoom 100%, with Loom or OBS.

The numbers change every hour. **Read them off the screen**; the values in [brackets] are from 10 Dec 2026, so you
know roughly what to expect. Say what the chain shows ("the wallet bought 53 seconds before the post"), never what
anyone intended.

## Before you hit record

1. Open the site 5 minutes early and wait until the header says "Live · … calls audited".
2. Allow notifications for the site (padlock icon › Notifications › Allow), so the alert in step 3 pops up as a
   browser notification as well as on the page.
3. Clear the watch list if you've used it: DevTools › Application › Local Storage › delete `ca.watch` and `ca.alerted`.
4. In "Just called", pick the token to watch at 0:45: one posted in the last ~30 minutes, ideally with a
   "N callers on this token" badge. Copy its pump.fun link (click the "… min ago" time on its card).
5. On the Callers table, note the caller at the top of "Most calls" to open at 1:10.
6. Run the "Wugi on X" example on the Audit tab once and let it finish. Reading X takes about a minute the first
   time, and FxTwitter refuses about half its requests, so the app retries. After that the posts are cached on the
   server and the run while recording is quick. If it shows an error, click Audit calls again.

## Script

**0:00–0:15 · The gap** (top of the board)
> "Crypto callers post a token and screenshot the peak. Followers buy after reading the post. This board measures
> the difference on every Solana callout it sees. Posts showed a median of [+76%]. Someone who bought one minute
> after the post and sold a day later got [−68%]."

Point at the two big numbers, then the follower win rate tile [12% of calls were up after 24 h].

**0:15–0:45 · Just called** (scroll to "Just called")
> "These calls went up in the last two hours, from pump.fun callers with 20,000+ followers and X callers who post
> contract addresses. Nothing about these new calls is measured yet, but every caller has a record. This one: followers of
> their past calls are down [62%] at the median, [0 of 25] up. This token has [6] callers on it today."

Point at one card's record, then a "callers on this token" badge, then "audit in 23 h".

**0:45–1:10 · Watch my tokens** (the panel on the right)
> "Say I hold this token. I paste it here. When a tracked caller posts it, I get an alert, so I can see the call
> coming. Here's why it matters. After a call the price peaked a median of [7 minutes] in, [+60%] above the price one
> minute after the post. A day later it was [−68%]. The list never leaves my browser."

Paste the link from "Before you hit record", step 4, and press Watch. The alert pops up. Point at the three numbers
under the panel.

**1:10–1:45 · Callers** (scroll to "Callers")
> "Callers are ranked only once they have five calls old enough to judge. Orange is what their posts showed, blue
> is what followers got."

Click "Worst for followers", then "Most calls". Open the top caller [banval: 83 calls].
> "[83] calls. The posts showed [+72%], followers got [−83%] after a day, and [4 of 46] were up. Their wallet bought
> before posting on [every] call, and wallets that bought before the posts sold [$1.4 million] into the buyers in
> the 30 minutes after."

Hover a sparkline in their call table: "post", "1 h", "24 h".

**1:45–2:05 · Pile-ons** (back to the board, scroll to "Pile-ons")
> "When three or more callers post the same token, followers did a bit better in the first hour [−38% vs −44%]
> and much worse after a day [−76% vs −56%]."

**2:05–2:30 · Audit anyone** ("Audit a caller" tab)
> "Any caller can be checked: paste X posts, Telegram posts, a handle or a channel, plus their wallet."

Click the "Wugi on X" example, then "Audit calls". Let the rows stream in for a few seconds and point at "Caller's
wallet: bought … before".

**2:30–2:50 · How it's built** ("How it works" tab, scroll to "The data")
> "Everything comes from Solana onchain trades via Coingecko's onchain API: every trade of the token across its pools
> around the post, the caller's wallet trades, and minute and hourly candles that follow a pump.fun token from its
> bonding curve to its AMM pool. Calls come from pump.fun's public feed every three minutes and are audited a day
> later."

**2:50–3:00 · Close**
> "Before you buy a call, check the caller. Callout Auditor: open source, and every number links back to the post
> and the chart."

## After recording

- Check the length (3:00 or less) and that no key, wallet seed or `.env` is on screen.
- Screenshots for the submission (2–4): the top of the board with "Just called", the Callers table, a caller page,
  and "Pile-ons".
