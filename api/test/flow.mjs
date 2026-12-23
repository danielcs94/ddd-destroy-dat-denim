/* End-to-end test against the LOCAL Worker with a fake Stripe.
   1) .dev.vars must contain:  STRIPE_SECRET_KEY=sk_test_mock
                               STRIPE_WEBHOOK_SECRET=whsec_localtest123
                               ADMIN_TOKEN=local-admin-token-1234567890
                               STRIPE_API_BASE=http://127.0.0.1:8799
   2) npm run db:local && npx wrangler dev --port 8787 --test-scheduled
   3) npm test        (resets the local DB stock with seed.sql first) */
import crypto from "node:crypto";
import http from "node:http";
import { execSync } from "node:child_process";

const A = "http://localhost:8787";
const SECRET = "whsec_localtest123", TOKEN = "local-admin-token-1234567890";
const sh = sql => execSync(`npx wrangler d1 execute ddd-shop --local --command "${sql}"`, { stdio: "pipe" });
sh("DELETE FROM orders"); execSync("npx wrangler d1 execute ddd-shop --local --file seed.sql", { stdio: "pipe" });
sh("UPDATE variants SET stock = 1 WHERE sku = 'P01-S'"); // the seed is pre-order (999): the hold tests need a last unit

// ---- fake Stripe ----
const sessions = new Map(); let n = 0;
const mock = http.createServer((req, res) => {
  let b = ""; req.on("data", c => (b += c)); req.on("end", () => {
    const send = o => { res.writeHead(200, { "Content-Type": "application/json" }); res.end(JSON.stringify(o)); };
    const m = req.url.match(/^\/v1\/checkout\/sessions(?:\/([^/]+))?(\/expire)?$/);
    if (req.method === "POST" && m && !m[1]) {
      const id = `cs_test_mock${++n}`, p = new URLSearchParams(b);
      const s = { id, url: `http://localhost:5196/gracias.html?session_id=${id}`, status: "open", payment_status: "unpaid", client_reference_id: p.get("client_reference_id"), params: Object.fromEntries(p) };
      sessions.set(id, s); return send(s);
    }
    if (req.method === "GET" && m && m[1]) return send(sessions.get(m[1]));
    if (req.method === "POST" && m && m[2]) { const s = sessions.get(m[1]); s.status = "expired"; return send(s); }
    res.writeHead(404); res.end("{}");
  });
}).listen(8799);

const j = async (p, o = {}) => { const r = await fetch(A + p, { ...o, headers: { "Content-Type": "application/json", ...(o.headers || {}) } }); return [r.status, await r.json().catch(() => null)]; };
const adm = (p, o = {}) => j(p, { ...o, headers: { Authorization: `Bearer ${TOKEN}` } });
const post = (p, b, admin) => (admin ? adm : j)(p, { method: "POST", body: JSON.stringify(b) });
const avail = async () => Object.fromEntries((await j("/api/products"))[1].products.flatMap(p => p.variants.map(v => [v.sku, v.available])));
const sid = url => new URL(url).searchParams.get("session_id");
const hook = async (type, s, extra = {}) => {
  const body = JSON.stringify({ type, data: { object: { id: s.id, client_reference_id: s.client_reference_id, payment_status: "paid", amount_total: 23500,
    customer_details: { email: "buyer@example.com", phone: "+34600000000" }, collected_information: { shipping_details: { name: "Test Buyer", address: { line1: "Calle Falsa 1", city: "Madrid", postal_code: "28001", country: "ES" } } }, ...extra } } });
  const t = Math.floor(Date.now() / 1000), v1 = crypto.createHmac("sha256", SECRET).update(`${t}.${body}`).digest("hex");
  return (await fetch(A + "/api/webhook", { method: "POST", headers: { "Stripe-Signature": `t=${t},v1=${v1}` }, body })).status;
};

let pass = 0, failN = 0;
const ok = (name, cond, info = "") => { cond ? pass++ : failN++; console.log(`${cond ? "✓" : "✗"} ${name}${!cond && info ? `  → ${JSON.stringify(info)}` : ""}`); };

try {
  const [, cat] = await j("/api/products");
  ok("catalogue lists only active products", cat.products.map(p => p.code).join() === "P01,P02", cat.products.map(p => p.code));
  ok("catalogue hides stock numbers", !JSON.stringify(cat).includes("stock"));

  let [st, c1] = await post("/api/checkout", { items: [{ sku: "P01-S", qty: 1 }], zone: "ES" });
  ok("checkout returns Stripe url", st === 200 && c1.url, c1);
  const s1 = sessions.get(sid(c1.url));
  ok("price comes from DB", s1.params["line_items[0][price_data][unit_amount]"] === "20000");
  ok("Spain zone → ES only + 5€", s1.params["shipping_address_collection[allowed_countries][0]"] === "ES" && !s1.params["shipping_address_collection[allowed_countries][1]"] && s1.params["shipping_options[0][shipping_rate_data][fixed_amount][amount]"] === "500");
  ok("last unit is held", (await avail())["P01-S"] === false);
  [st] = await post("/api/checkout", { items: [{ sku: "P01-S", qty: 1 }] });
  ok("second buyer gets sold out", st === 409);
  ok("forged price/sku ignored", (await post("/api/checkout", { items: [{ sku: "P99-X", qty: 1, price: 1 }] }))[0] === 409);

  ok("bad webhook signature rejected", (await fetch(A + "/api/webhook", { method: "POST", headers: { "Stripe-Signature": "t=1,v1=00" }, body: "{}" })).status === 400);
  ok("expired webhook → 200", await hook("checkout.session.expired", s1) === 200);
  ok("expired → stock back", (await avail())["P01-S"] === true);

  let [, c2] = await post("/api/checkout", { items: [{ sku: "P01-S", qty: 1 }, { sku: "P02-38", qty: 2 }], zone: "EU" });
  const s2 = sessions.get(sid(c2.url));
  ok("EU zone excludes ES + 15€", s2.params["shipping_address_collection[allowed_countries][0]"] === "PT" && s2.params["shipping_options[0][shipping_rate_data][fixed_amount][amount]"] === "1500");
  ok("paid webhook → 200", await hook("checkout.session.completed", s2) === 200);
  const [, ord] = await j(`/api/order?session_id=${s2.id}`);
  ok("thank-you page sees paid order with number", ord.status === "paid" && /^#10\d\d$/.test(ord.ref), ord);
  ok("duplicate webhook is harmless", await hook("checkout.session.completed", s2) === 200 && (await avail())["P01-S"] === false);

  // anti-abuse: 3 open checkouts max per visitor
  sh("UPDATE variants SET stock = 20 WHERE sku = 'P02-36'");
  const codes = [];
  for (let i = 0; i < 4; i++) codes.push((await post("/api/checkout", { items: [{ sku: "P02-36", qty: 1 }] }))[0]);
  ok("4th open checkout from same visitor blocked (429)", codes.slice(0, 2).every(c => c === 200) && codes[3] === 429, codes);

  // cron: backdate pending orders → reconcile expires them at Stripe and frees stock
  sh("UPDATE orders SET created_at = datetime('now','-2 hours') WHERE status = 'pending'");
  const before = (await adm("/api/admin/catalog"))[1].find(p => p.code === "P02").variants.find(v => v.sku === "P02-36").stock;
  await fetch(A + "/__scheduled?cron=*/15+*+*+*+*");
  await new Promise(r => setTimeout(r, 1500));
  const after = (await adm("/api/admin/catalog"))[1].find(p => p.code === "P02").variants.find(v => v.sku === "P02-36").stock;
  ok("cron releases abandoned checkouts", after > before, { before, after });

  // admin
  ok("admin without token → 401", (await j("/api/admin/orders"))[0] === 401);
  const [, paid] = await adm("/api/admin/orders?status=paid");
  ok("admin lists paid order with address", paid.length === 1 && paid[0].shipping.address.city === "Madrid", paid);
  ok("ship order", (await post("/api/admin/ship", { id: paid[0].id, carrier: "Correos", tracking: "PK123" }, true))[0] === 200);
  ok("order shows shipped", (await adm("/api/admin/orders?status=paid"))[1][0].fulfillment === "shipped");
  ok("set stock", (await post("/api/admin/stock", { sku: "P01-S", stock: 4 }, true))[0] === 200 && (await avail())["P01-S"] === true);
  ok("change price", (await post("/api/admin/product", { code: "P02", price_cents: 19500 }, true))[0] === 200 && (await j("/api/products"))[1].products.find(p => p.code === "P02").price === 19500);
  ok("reject silly price", (await post("/api/admin/product", { code: "P02", price_cents: 0 }, true))[0] === 400);
  ok("add size", (await post("/api/admin/variant", { code: "P01", size: "XL", stock: 1 }, true))[0] === 200 && (await avail())["P01-XL"] === true);
  ok("activate product", (await post("/api/admin/product", { code: "P11", active: true }, true))[0] === 200 && (await j("/api/products"))[1].products.some(p => p.code === "P11"));

  // Muji Set price + Canarias / Ceuta / Melilla shipping
  sh("UPDATE products SET price_cents = 19000 WHERE code = 'P02'");
  const buy = async (zone, postal_code) => {
    const [, c] = await post("/api/checkout", { items: [{ sku: "P01-M", qty: 1 }, { sku: "P02-40", qty: 1 }], zone });
    const s = sessions.get(sid(c.url));
    await hook("checkout.session.completed", s, { collected_information: { shipping_details: { name: "Test", address: { line1: "Calle 1", city: "X", postal_code, country: "ES" } } } });
    return [s.params, (await adm("/api/admin/orders?status=paid"))[1].find(o => o.shipping.address.postal_code === postal_code)];
  };
  const [pIsl, oIsl] = await buy("ISL", "35001");
  ok("set = 380 €", [0, 1].reduce((t, i) => t + Number(pIsl[`line_items[${i}][price_data][unit_amount]`]), 0) === 38000, pIsl);
  ok("islands zone → ES only + 15€", pIsl["shipping_address_collection[allowed_countries][0]"] === "ES" && pIsl["shipping_options[0][shipping_rate_data][fixed_amount][amount]"] === "1500");
  ok("islands paid right → no warning", oIsl.shipping_short === false, oIsl);
  ok("Melilla address on 5€ rate → warning", (await buy("ES", "52001"))[1].shipping_short === true);
  ok("Madrid address on 5€ rate → no warning", (await buy("ES", "28013"))[1].shipping_short === false);
} finally {
  mock.close();
  execSync("npx wrangler d1 execute ddd-shop --local --file seed.sql", { stdio: "pipe" });
  console.log(`\n${pass} passed, ${failN} failed`);
  process.exitCode = failN ? 1 : 0;
}
