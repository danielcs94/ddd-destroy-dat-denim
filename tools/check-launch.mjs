#!/usr/bin/env node
/* =========================================================
   Pre-launch check: node tools/check-launch.mjs
   ✓ ready   ⚠ worth fixing before selling   ✗ blocks selling
   Reads the local files and, if the shop API is set, asks it /api/health.
   ========================================================= */
import { readFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = p => (existsSync(join(root, p)) ? readFileSync(join(root, p), "utf8") : "");
let bad = 0, warn = 0;
const ok = m => console.log(`  ✓ ${m}`);
const w = m => { warn++; console.log(`  ⚠ ${m}`); };
const x = m => { bad++; console.log(`  ✗ ${m}`); };

console.log("\nDDD — launch check\n");

/* site + domain */
console.log("Web");
const cname = read("CNAME").trim();
const canonical = (read("index.html").match(/<link rel="canonical" href="([^"]+)"/) || [])[1] || "";
cname ? ok(`custom domain: ${cname}`) : w("no domain yet (CNAME) — site stays on github.io. Run tools/set-domain.mjs when you buy it");
if (cname && !canonical.includes(cname)) x(`canonical URL (${canonical}) doesn't match ${cname} — re-run tools/set-domain.mjs ${cname}`);
const data = read("js/data.js");
/email:\s*""/.test(data) ? w("CONFIG.email empty in js/data.js (footer + 'ask about this piece')") : ok("contact email set");
/instagramHandle:\s*""/.test(data) ? w("CONFIG.instagramHandle empty in js/data.js") : ok("Instagram set");
const guides = data.match(/rows:\s*\{([^}]*)\}/g) || [];
guides.every(g => !/^\s*[\w"']+\s*:\s*\[/m.test(g.replace(/\/\/.*$/gm, "").replace(/^rows:\s*\{/, "")))
  ? w("size guides have no measurements (SIZE_GUIDES in js/data.js) — buyers will see 'on request'")
  : ok("size guide measurements filled");
const legalHoles = (read("legal.html").match(/<mark>\[/g) || []).length;
legalHoles ? x(`legal.html still has ${legalHoles} [placeholders] to fill (owner, NIF, address, email, delays…)`) : ok("legal.html filled");

/* shop backend config */
console.log("\nShop");
const wr = read("api/wrangler.jsonc");
/"database_id":\s*"0{8}-/.test(wr) ? x("api/wrangler.jsonc database_id is still the placeholder (npx wrangler d1 create ddd-shop)") : ok("D1 database id set");
/PLACEHOLDERS/.test(read("api/seed.sql")) ? w("api/seed.sql is marked as placeholder prices/stock — set real ones in the admin panel or the seed") : ok("seed marked as real");
const siteUrl = (wr.match(/"SITE_URL":\s*"([^"]*)"/) || [])[1] || "";
if (cname && !siteUrl.includes(cname)) x(`SITE_URL in api/wrangler.jsonc (${siteUrl}) doesn't match ${cname}`);
else ok(`Stripe returns buyers to ${siteUrl}`);

const api = ((read("js/shop-config.js").match(/api:\s*"([^"]*)"/) || [])[1] || "").replace(/\/+$/, "");
if (!api) {
  x("js/shop-config.js api is empty → the shop is OFF on the live site");
} else {
  try {
    const h = await (await fetch(`${api}/api/health`, { signal: AbortSignal.timeout(8000) })).json();
    ok(`API reachable: ${api}`);
    h.stripe === "live" ? ok("Stripe LIVE key") : h.stripe === "test" ? w("Stripe is in TEST mode (sk_test_) — switch to sk_live_ to take real money") : x("STRIPE_SECRET_KEY not set (npx wrangler secret put STRIPE_SECRET_KEY)");
    h.webhook ? ok("webhook secret set") : x("STRIPE_WEBHOOK_SECRET not set — paid orders and stock won't update");
    h.admin ? ok("admin token set") : x("ADMIN_TOKEN missing or shorter than 16 characters");
    h.email ? ok("order emails on (Resend)") : w("order emails off — Stripe's own receipts only (optional: Resend)");
    if (cname && h.site && !h.site.includes(cname)) x(`deployed Worker still has SITE_URL ${h.site} — run: cd api && npm run deploy`);
    const cat = await (await fetch(`${api}/api/products`)).json();
    cat.products.length ? ok(`${cat.products.length} products on sale: ${cat.products.map(p => p.name).join(", ")}`) : x("no active products");
  } catch (e) {
    x(`API not reachable at ${api} (${e.message})`);
  }
}

if (cname) {
  console.log("\nDomain");
  for (const url of [`https://${cname}/`, `https://api.${cname}/api/health`]) {
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(8000) });
      r.ok ? ok(`${url} → ${r.status}`) : x(`${url} → ${r.status}`);
    } catch (e) { x(`${url} → ${e.cause?.code || e.message} (DNS not ready yet?)`); }
  }
}

console.log(`\n${bad ? `✗ ${bad} blocking` : "✓ nothing blocking"}${warn ? ` · ⚠ ${warn} to review` : ""}\n`);
console.log("Manual checks: Stripe → Payment methods (Cards, Apple Pay, Google Pay ON), Stripe → Emails (successful payments ON),");
console.log("one real order with a card and a refund from the Stripe dashboard.\n");
process.exitCode = bad ? 1 : 0;
