/* =========================================================
   DDD — shop switch.
   api = URL of the shop Worker (no trailing slash).
     ""  → shop off: the site works as an archive, pieces say "on request".
     "https://ddd-shop-api.<account>.workers.dev" → shop on (before the domain)
     "https://api.<your-domain>"                   → shop on (tools/set-domain.mjs writes this)
   On localhost it uses the local Worker (npm run dev in /api) automatically.
   ========================================================= */
const SHOP = {
  api: "https://ddd-shop-api.ddd-shop-api.workers.dev",
  dispatch: "1–2 weeks (pre-order)",   // shown in each piece under Shipping & returns
  returnsDays: 14,
};
if (!SHOP.api && /^(localhost|127\.0\.0\.1)$/.test(location.hostname)) SHOP.api = "http://localhost:8787";
