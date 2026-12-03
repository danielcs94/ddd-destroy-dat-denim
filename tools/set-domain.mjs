#!/usr/bin/env node
/* =========================================================
   Point the site + shop at a domain (or at the workers.dev URL before buying one).

   node tools/set-domain.mjs destroydatdenim.com
     → CNAME (GitHub Pages), js/shop-config.js api = https://api.<domain>,
       api/wrangler.jsonc SITE_URL / ALLOWED_ORIGINS / custom domain route

   node tools/set-domain.mjs --api https://ddd-shop-api.<account>.workers.dev
     → only turns the shop on with that API (site stays on github.io)

   Re-running is safe. Then: cd api && npm run deploy, commit + push the site.
   ========================================================= */
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const f = p => join(root, p);
const args = process.argv.slice(2);

function setApi(api) {
  const p = f("js/shop-config.js");
  const s = readFileSync(p, "utf8").replace(/api:\s*"[^"]*"/, `api: "${api}"`);
  writeFileSync(p, s);
  console.log(`✓ js/shop-config.js   api = ${api}`);
}

if (args[0] === "--api") {
  const api = (args[1] || "").replace(/\/+$/, "");
  if (!/^https:\/\/[^/]+$/.test(api)) { console.error("Usage: node tools/set-domain.mjs --api https://ddd-shop-api.<account>.workers.dev"); process.exit(1); }
  setApi(api);
  process.exit(0);
}

const domain = (args[0] || "").toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/\/.*$/, "");
if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(domain)) {
  console.error("Usage: node tools/set-domain.mjs <domain>   e.g. destroydatdenim.com");
  process.exit(1);
}
const site = `https://${domain}`, api = `https://api.${domain}`;

writeFileSync(f("CNAME"), `${domain}\n`);
console.log(`✓ CNAME                ${domain}`);
setApi(api);

const wp = f("api/wrangler.jsonc");
let w = readFileSync(wp, "utf8");
w = w.replace(/"SITE_URL":\s*"[^"]*"/, `"SITE_URL": "${site}"`);
w = w.replace(/"ALLOWED_ORIGINS":\s*"[^"]*"/, `"ALLOWED_ORIGINS": "${site},https://www.${domain},http://localhost:5196"`);
const route = `"routes": [{ "pattern": "api.${domain}", "custom_domain": true }],`;
w = /"routes":\s*\[[^\]]*\],/.test(w) ? w.replace(/"routes":\s*\[[^\]]*\],/, route) : w.replace(/(\n\s*)"vars":/, `$1${route}$1"vars":`);
writeFileSync(wp, w);
console.log(`✓ api/wrangler.jsonc   SITE_URL, ALLOWED_ORIGINS, route api.${domain}`);

console.log(`
Next steps
──────────
1. Cloudflare → Add a domain → ${domain} (free plan). In Namecheap → Domain → Nameservers →
   "Custom DNS" → paste the two Cloudflare nameservers. Wait until Cloudflare says "Active".
2. Cloudflare → DNS → add (Proxy status: DNS only / grey cloud):
     A      @     185.199.108.153
     A      @     185.199.109.153
     A      @     185.199.110.153
     A      @     185.199.111.153
     CNAME  www   danielcs94.github.io
3. cd api && npm run deploy          (creates api.${domain} → the Worker by itself)
4. Commit + push the site. GitHub → repo Settings → Pages → Custom domain = ${domain}
   → wait for the certificate → tick "Enforce HTTPS".
5. Stripe Dashboard → Developers → Webhooks → edit the endpoint URL to
   ${api}/api/webhook   (same signing secret, nothing else changes)
`);
