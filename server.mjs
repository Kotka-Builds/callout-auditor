// node server.mjs — serves the page and streams audits as NDJSON, one line per call.
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { parseInput } from './lib/sources.mjs';
import { auditCall, callerTrades, summarize, PRO, ASSUMED_COST } from './lib/audit.mjs';
import { startWatcher, board, caller, exportStore, knownCalls } from './lib/watch.mjs';

const MAX_CALLS = 25;
const PORT = process.env.PORT || 3010;
const WALLET = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

createServer(async (req, res) => {
  if (req.method === 'GET' && (req.url === '/' || req.url.startsWith('/?'))) {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    return res.end(readFileSync(new URL('./public/index.html', import.meta.url)));
  }
  const url = new URL(req.url, 'http://x');
  const json = o => { res.writeHead(o ? 200 : 404, { 'content-type': 'application/json', 'cache-control': 'no-store' }); res.end(JSON.stringify(o)); };
  if (req.method === 'GET' && url.pathname === '/api/board') return json({ ...board(), pro: PRO, assumedCost: ASSUMED_COST });
  if (req.method === 'GET' && url.pathname === '/api/caller') return json(caller(url.searchParams.get('wallet')));
  if (req.method === 'GET' && url.pathname === '/api/export') return json(exportStore());
  if (req.method !== 'POST' || url.pathname !== '/api/audit') return res.writeHead(404).end();

  let body = '';
  for await (const chunk of req) {
    body += chunk;
    if (body.length > 20_000) return res.writeHead(413).end('Input too long');
  }
  let input, wallet;
  try { ({ input, wallet } = JSON.parse(body)); } catch { return res.writeHead(400).end('Bad JSON'); }
  const callerWallet = WALLET.test(wallet ?? '') ? wallet : undefined;

  res.writeHead(200, { 'content-type': 'application/x-ndjson', 'cache-control': 'no-store' });
  const send = o => res.write(`${JSON.stringify(o)}\n`);
  try {
    const partial = [];
    const calls = (await parseInput(String(input ?? ''), { partial, known: knownCalls })).slice(-MAX_CALLS);
    send({ type: 'start', calls: calls.length, pro: PRO, assumedCost: ASSUMED_COST, wallet: Boolean(callerWallet), partial });
    const walletRaw = await callerTrades(callerWallet, calls);
    const results = [];
    for (const c of calls) {
      const r = await auditCall(c, walletRaw);
      results.push(r);
      send({ type: 'call', ...r });
    }
    send({ type: 'summary', ...summarize(results) });
  } catch (e) {
    send({ type: 'error', error: e.message });
  }
  res.end();
}).listen(PORT, () => console.log(`Callout Auditor on http://localhost:${PORT} (${PRO ? 'Coingecko Pro API' : 'keyless GeckoTerminal API'})`));
startWatcher();
// Render's free plan sleeps after 15 min without traffic, which would stop the watcher: keep it awake.
if (process.env.RENDER_EXTERNAL_URL) setInterval(() => fetch(`${process.env.RENDER_EXTERNAL_URL}/api/board`).catch(() => {}), 10 * 60e3);
