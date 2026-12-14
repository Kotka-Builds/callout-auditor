// node test.mjs — checks the scoring math on a hand-made pump-and-dump.
import assert from 'node:assert/strict';
import { score, flows, callerPosition, summarize, ASSUMED_COST } from './lib/audit.mjs';
import { fromTimeline, parseInput } from './lib/sources.mjs';

const t0 = 1_000_000;
// price 1.0 before the post, run-up to 1.2 at the post, buyers pay 1.5 a minute later,
// spike to 3.0 (high 3.3) at +10 min, bleeds to 0.75 by +24 h and 0.6 by +7 d.
const pts = [
  [t0 - 1800, 1.0, 1.0, 1.0],
  [t0 - 60, 1.2, 1.2, 1.2],
  [t0 + 30, 1.4, 1.4, 1.4],
  [t0 + 60, 1.5, 1.5, 1.5],
  [t0 + 300, 2.0, 2.0, 1.3],
  [t0 + 600, 3.0, 3.3, 2.5],
  [t0 + 3600, 1.2, 1.4, 1.1],
  [t0 + 86400, 0.75, 0.8, 0.7],
  [t0 + 7 * 86400, 0.6, 0.6, 0.6],
];
const s = score(t0, pts, t0 + 30 * 86400);
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} != ${b}`);
near(s.calledPrice, 1.2);
near(s.preRun, 0.2);
assert.deepEqual(s.entry, { 30: 1.4, 60: 1.5, 300: 2.0 });
near(s.advertisedPeak, 3.3 / 1.2 - 1);
assert.equal(s.peakAfterSec, 600);
near(s.followerReturn['1h'], 1.2 / 1.5 - 1 - ASSUMED_COST);
near(s.followerReturn['24h'], 0.75 / 1.5 - 1 - ASSUMED_COST);
near(s.followerReturn['7d'], 0.6 / 1.5 - 1 - ASSUMED_COST);
near(s.maxDrawdown, 0.7 / 1.5 - 1);
assert.equal(score(t0, pts, t0 + 7200).followerReturn['24h'], null);   // horizon not reached yet
assert.equal(s.ageSec, null);

// a token launched 10 min before the post: run-up measured from its first trade
const young = score(t0, pts.slice(1), t0 + 30 * 86400, t0 - 600);
assert.equal(young.ageSec, 600);
near(young.preRun, 0);                     // first point is the 1.2 just before the post
const young2 = score(t0, [[t0 - 500, 0.6, 0.6, 0.6], ...pts.slice(1)], t0 + 30 * 86400, t0 - 600);
near(young2.preRun, 1.2 / 0.6 - 1);

const tr = (ts, side, usd, wallet, price = 1) => ({ ts, side, usd, wallet, price });
const trades = [
  tr(t0 - 600, 'buy', 500, 'insider'), tr(t0 - 120, 'buy', 100, 'early'),
  tr(t0 + 20, 'buy', 900, 'f1'), tr(t0 + 90, 'buy', 400, 'f2'),
  tr(t0 + 120, 'sell', 700, 'insider'), tr(t0 + 400, 'sell', 50, 'f1'),
];
const f = flows(t0, trades);
assert.equal(f.buyUsd5mBefore, 100);
assert.equal(f.buyUsd5mAfter, 1300);
assert.equal(f.newBuyers30m, 2);
assert.equal(f.soldIntoFollowersUsd, 700);
assert.equal(f.soldIntoFollowersWallets, 1);

const c = callerPosition(t0, [tr(t0 - 300, 'buy', 100, 'me', 0.5), tr(t0 - 290, 'sell', 30, 'me', 0.6), tr(t0 + 200, 'sell', 250, 'me', 2.5)], 1.5);
assert.equal(c.soldBeforePostUsd, 30);
assert.equal(c.boughtBeforePost, true);
assert.equal(c.firstBuySecBefore, 300);
near(c.headStart, 2);   // follower paid 1.5 vs the caller's 0.5
assert.equal(c.soldAfterPostUsd, 250);
assert.deepEqual(callerPosition(t0, [], 1.5), { traded: false });

const sum = summarize([{ score: s }, { skip: true }, { error: 'x' }]);
assert.equal(sum.calls, 2);
assert.equal(sum.scored, 1);
assert.equal(sum.skipped, 1);

console.log('ok');

// The live board audits a call once at 24 h (+15 min), then checks its price at 7 d.
{
  const { checksPassed, covered, clusters, piles, sold } = await import('./lib/watch.mjs');
  const { pickPools, thin } = await import('./lib/audit.mjs');
  const D = 86400;
  assert.equal(checksPassed(0, 2 * 3600), 0);
  assert.equal(checksPassed(0, D + 60), 0);          // 24 h, but not 15 min past it
  assert.equal(checksPassed(0, D + 1000), 1);
  assert.equal(checksPassed(0, 8 * D), 2);

  const audit = (r24, r7) => ({ score: { followerReturn: { '1h': -0.1, '24h': r24, '7d': r7 } } });
  assert.equal(covered({ t0: 0 }), 0);
  assert.equal(covered({ t0: 0, audit: audit(null, null) }), 0);      // a 1 h-only audit from the old scheme
  assert.equal(covered({ t0: 0, audit: audit(-0.5, null) }), 1);
  assert.equal(covered({ t0: 0, audit: audit(-0.5, -0.7) }), 2);
  assert.equal(covered({ t0: 0, auditedAt: D + 1000, audit: { error: 'x' } }), 1);   // failed: retry at the next checkpoint

  // same token within 66 min chains into one download; a different token or a gap starts a new one
  const call = (id, token, t0, wallet = id) => ({ id, token, t0, wallet });
  const cl = clusters([call('a', 'T', 0), call('b', 'T', 3000), call('c', 'T', 9000), call('d', 'U', 100), call('e', 'T', 6000)]);
  assert.deepEqual(cl.map(g => g.map(c => c.id)), [['a', 'b', 'e'], ['c'], ['d']]);
  // ...and never spans more than 2 h from its first call
  assert.deepEqual(clusters([0, 3900, 7800].map((t, i) => call(String(i), 'T', t))).map(g => g.length), [2, 1]);

  const p = piles([call('a', 'T', 0, 'w1'), call('b', 'T', 3600, 'w2'), call('c', 'T', 3700, 'w2'), call('d', 'T', 2 * D, 'w3'), call('e', 'U', 0, 'w1')]);
  assert.deepEqual(Object.fromEntries(p), { a: 2, b: 2, c: 2, d: 1, e: 1 });

  // overlapping 30-min windows on one token hold the same sales: count them once
  const s = (token, t0, usd) => ({ token, t0, audit: { flows: usd == null ? null : { soldIntoFollowersUsd: usd } } });
  assert.equal(sold([s('T', 0, 5), s('T', 600, 8), s('T', 1800, 4), s('U', 0, 1), s('U', 10, null)]), 10);   // T: 5 + 4 beats 8
  assert.equal(sold([s('T', 0, 5), s('T', 600, 20), s('T', 1800, 4)]), 20);

  const pool = (address, createdAt) => ({ address, createdAt });
  assert.deepEqual(pickPools([pool('amm', -10 * 3600), pool('curve', -20 * 3600)], 0).map(x => x.address), ['amm']);
  assert.deepEqual(pickPools([pool('amm', -600), pool('curve', -20 * 3600)], 0).map(x => x.address), ['amm', 'curve']);   // migrated near the post

  // sparkline: the dense first 2 h is thinned, hourly points after it are all kept
  const pts = [...Array(600).keys()].map(i => [i * 10, 1.23456789 + i]).concat([3, 4, 5].map(h => [h * 3600, 7]));
  const th = thin(pts, 0);
  assert.ok(th.length <= 75 && th.slice(-3).every(q => q[1] === 7), String(th.length));
  assert.equal(th[0][1], 1.235);
}
console.log('ok watch');

// an X timeline: pages are joined, reposts skipped, and a refused later page is reported, not hidden
const post = (id, who = 'Bob') => ({ created_timestamp: id, url: `https://x.com/${who}/status/${id}`, author: { screen_name: who } });
const feed = pages => { let p = 0; return async () => { const r = pages[p++]; if (!r) throw new Error('refused'); return r; }; };
const page1 = { results: [post(3), post(2, 'SomeoneElse')], cursor: { bottom: 'c1' } };
const read = async pages => { const t = await fromTimeline('bob', { load: feed(pages), pause: 0 }); return [t.posts.map(p => p.t0), t.partial]; };
assert.deepEqual(await read([page1, { results: [post(1)] }]), [[3, 1], false]);   // reached the end
assert.deepEqual(await read([page1]), [[3], true]);                               // page 2 refused
await assert.rejects(read([]), /isn't loading @bob/);                             // nothing loaded at all
// when X refuses, calls already on the board stand in; without any, the error is shown
const refuse = async () => { throw new Error('refused'); }, onFile = [{ token: 'T2', t0: 2 }, { token: 'T1', t0: 1 }];
const partial = [];
assert.deepEqual((await parseInput('@bob', { partial, known: () => onFile, timeline: refuse })).map(c => c.token), ['T1', 'T2']);
assert.deepEqual(partial, ['bob']);
await assert.rejects(parseInput('@bob', { timeline: refuse }), /refused/);
assert.deepEqual(await parseInput('@bob', { known: () => onFile, timeline: async () => ({ posts: [], partial: false }) }), []);   // all loaded: X's list is used as it is
console.log('ok timeline');
