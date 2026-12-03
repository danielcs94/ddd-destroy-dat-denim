#!/usr/bin/env node
/* =========================================================
   Point the whole site + shop at a domain in one go.

   node tools/set-domain.mjs destroydatdenim.com
     → CNAME (GitHub Pages)
     → js/shop-config.js     api = https://api.<domain>
     → api/wrangler.jsonc    SITE_URL, ALLOWED_ORIGINS, custom domain route api.<domain>,
                             MAIL_FROM = "DDD <orders@<domain>>" (if empty)
     → canonical / og / JSON-LD URLs in index.html + legal.html, sitemap.xml, robots.txt
     → 404.html base href "/"

   node tools/set-domain.mjs --api https://ddd-shop-api.<account>.workers.dev
     → only turns the shop on with that API (site stays on github.io)

   Re-running is safe (also to change domain later).
   Then: node tools/check-launch.mjs · cd api && npm run deploy · commit + push.
   ========================================================= */
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const f = p => join(root, p);
const read = p => readFileSync(f(p), "utf8");
const write = (p, s) => writeFileSync(f(p), s);
const args = process.argv.slice(2);
const done = (file, what) => console.log(`✓ ${file.padEnd(22)} ${what}`);

function setApi(api) {
  write("js/shop-config.js", read("js/shop-config.js").replace(/api:\s*"[^"]*"/, `api: "${api}"`));
  done("js/shop-config.js", `api = ${api}`);
}

if (args[0] === "--api") {
  const api = (args[1] || "").replace(/\/+$/, "");
  if (!/^https:\/\/[^/]+$/.test(api)) { console.error("Usage: node tools/set-domain.mjs --api https://ddd-shop-api.<account>.workers.dev"); process.exit(1); }
  setApi(api);
  console.log("\nNext: commit + push. The shop appears on the live site once GitHub Pages rebuilds.");
  process.exit(0);
}

const domain = (args[0] || "").toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/\/.*$/, "");
if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(domain)) {
  console.error("Usage: node tools/set-domain.mjs <domain>   e.g. destroydatdenim.com");
  process.exit(1);
}
const site = `https://${domain}`, api = `https://api.${domain}`;

// 1. GitHub Pages custom domain
write("CNAME", `${domain}\n`);
done("CNAME", domain);

// 2. shop API URL
setApi(api);

// 3. Worker config
let w = read("api/wrangler.jsonc");
w = w.replace(/"SITE_URL":\s*"[^"]*"/, `"SITE_URL": "${site}"`);
w = w.replace(/"ALLOWED_ORIGINS":\s*"[^"]*"/, `"ALLOWED_ORIGINS": "${site},https://www.${domain},https://danielcs94.github.io,http://localhost:5196"`);
w = w.replace(/"MAIL_FROM":\s*""/, `"MAIL_FROM": "DDD <orders@${domain}>"`);
const route = `"routes": [{ "pattern": "api.${domain}", "custom_domain": true }],`;
w = /"routes":\s*\[[^\]]*\],/.test(w) ? w.replace(/"routes":\s*\[[^\]]*\],/, route) : w.replace(/(\n\s*)\/\/ Every 15 min/, `$1${route}$1// Every 15 min`);
write("api/wrangler.jsonc", w);
done("api/wrangler.jsonc", `SITE_URL, ALLOWED_ORIGINS, MAIL_FROM, route api.${domain}`);

// 4. public URLs (canonical, og, JSON-LD, sitemap, robots): replace whatever base is there now
const current = (read("index.html").match(/<link rel="canonical" href="([^"]+?)\/?">/) || [])[1];
if (current && current !== site) {
  for (const p of ["index.html", "legal.html", "sitemap.xml", "robots.txt"]) {
    if (!existsSync(f(p))) continue;
    write(p, read(p).split(current).join(site));
  }
  done("index/legal/sitemap/robots", `${current} → ${site}`);
}

// 5. 404 page lives at the domain root now
write("404.html", read("404.html").replace(/<base href="[^"]*">/, '<base href="/">'));
done("404.html", 'base href="/"');

console.log(`
Next steps (details in TIENDA.md → "Cuando compréis el dominio")
──────────
1. Cloudflare → Add a domain → ${domain} (Free). Namecheap → Domain List → Manage → Nameservers →
   "Custom DNS" → the two Cloudflare nameservers. Wait for "Active" (minutes to a few hours).
2. Cloudflare → DNS → Records (Proxy status: DNS only, grey cloud):
     A      @     185.199.108.153
     A      @     185.199.109.153
     A      @     185.199.110.153
     A      @     185.199.111.153
     CNAME  www   danielcs94.github.io
3. cd api && npm run deploy          → creates api.${domain} for the Worker automatically
4. git commit + push. GitHub → repo Settings → Pages → Custom domain = ${domain} → Save,
   wait for the certificate, tick "Enforce HTTPS".
5. Stripe → Developers → Webhooks → endpoint URL → ${api}/api/webhook
6. Email (optional): Cloudflare → Email → Email Routing → hello@${domain} → Miya's inbox.
   Order emails: resend.com → add ${domain} (it gives DNS records, add them in Cloudflare) →
   npx wrangler secret put RESEND_API_KEY, and set SHOP_EMAIL in api/wrangler.jsonc.
7. node tools/check-launch.mjs
`);
