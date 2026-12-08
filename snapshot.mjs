// node snapshot.mjs [site-url] — saves the live board's state to seed.json. Run it before every push:
// a push redeploys, the free host's disk is wiped, and the new server starts from seed.json.
import { writeFileSync } from 'node:fs';

const site = process.argv[2] ?? 'https://callout-auditor.onrender.com';
const res = await fetch(`${site}/api/export`);
const store = res.ok ? await res.json() : null;
if (!store?.callouts || !Object.keys(store.callouts).length) throw new Error(`No board data from ${site} (HTTP ${res.status}); seed.json left as it was`);
writeFileSync(new URL('./seed.json', import.meta.url), JSON.stringify(store));
console.log(`seed.json: ${Object.keys(store.callouts).length} calls from ${site}`);
