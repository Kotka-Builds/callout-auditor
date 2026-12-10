// node snapshot.mjs [site-url] — saves the live board's state to seed.json.gz. Run it before every push:
// the free host's disk is wiped on each deploy, and the server starts from this file.
import { writeFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
const site = process.argv[2] ?? 'https://callout-auditor.onrender.com';
const res = await fetch(`${site}/api/export`);
const store = res.ok ? await res.json() : null;
if (!store?.callouts || !Object.keys(store.callouts).length) throw new Error(`No board data from ${site} (HTTP ${res.status}); seed.json.gz left as it was`);
writeFileSync(new URL('./seed.json.gz', import.meta.url), gzipSync(JSON.stringify(store)));
console.log(`seed.json.gz: ${Object.keys(store.callouts).length} calls from ${site}`);
