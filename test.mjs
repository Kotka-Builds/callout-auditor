// node test.mjs — checks the scoring math on a hand-made pump-and-dump.
import assert from 'node:assert/strict';
import { score, flows, callerPosition, summarize, ASSUMED_COST } from './lib/audit.mjs';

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

// The live board re-audits a call as each checkpoint passes: 65 min, 24 h, 7 d.
{
  const { checksPassed } = await import('./lib/watch.mjs');
  assert.equal(checksPassed(0, 60 * 60), 0);
  assert.equal(checksPassed(0, 66 * 60), 1);
  assert.equal(checksPassed(0, 2 * 86400), 2);
  assert.equal(checksPassed(0, 8 * 86400), 3);
}
console.log('ok watch');
