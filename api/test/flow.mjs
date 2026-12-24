/* End-to-end test against the LOCAL Worker with a fake Stripe.
   1) .dev.vars must contain:  STRIPE_SECRET_KEY=sk_test_mock
                               STRIPE_WEBHOOK_SECRET=whsec_localtest123
                               ADMIN_TOKEN=local-admin-token-1234567890
                               STRIPE_API_BASE=http://127.0.0.1:8799
                               APPOINTMENT_ADDRESS=Calle de Prueba 1, 28000 Madrid
   2) npm run db:local && npx wrangler dev --port 8787 --test-scheduled --var RESEND_API_KEY:test --var RESEND_API_BASE:http://127.0.0.1:8799
   3) npm test        (resets the local DB stock with seed.sql first) */
import crypto from "node:crypto";
import http from "node:http";
import { execSync } from "node:child_process";

const A = "http://localhost:8787";
const SECRET = "whsec_localtest123", TOKEN = "local-admin-token-1234567890";
const sh = sql => execSync(`npx wrangler d1 execute ddd-shop --local --command "${sql}"`, { stdio: "pipe" });
sh("DELETE FROM orders; DELETE FROM emails; DELETE FROM appointments; DELETE FROM appointment_blocks; DELETE FROM discounts"); execSync("npx wrangler d1 execute ddd-shop --local --file seed.sql", { stdio: "pipe" });
sh("UPDATE variants SET stock = 1 WHERE sku = 'P01-S'"); // the seed is pre-order (999): the hold tests need a last unit

// ---- fake Stripe + fake Resend (run wrangler dev with --var RESEND_API_KEY:test --var RESEND_API_BASE:http://127.0.0.1:8799) ----
const refunds = [], mails = []; let mailDown = false, noRefunds = false;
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
    const err = (code, e) => { res.writeHead(code, { "Content-Type": "application/json" }); res.end(JSON.stringify({ error: e })); };
    if (req.method === "POST" && req.url === "/emails") { if (mailDown) return err(500, "down"); mails.push({ ...JSON.parse(b), key: req.headers["idempotency-key"] }); return send({ id: "m" }); }
    if (req.method === "POST" && req.url === "/v1/refunds") {
      if (noRefunds) return err(403, { message: "no permission" });
      const p = new URLSearchParams(b), x = { id: `re_${refunds.length}`, payment_intent: p.get("payment_intent"), amount: +p.get("amount"), status: "succeeded" };
      refunds.push(x); return send(x);
    }
    if (req.method === "GET" && req.url.startsWith("/v1/refunds")) { const pi = new URL(req.url, A).searchParams.get("payment_intent"); return send({ data: refunds.filter(x => !pi || x.payment_intent === pi) }); }
    res.writeHead(404); res.end("{}");
  });
}).listen(8799);

const j = async (p, o = {}) => { const r = await fetch(A + p, { ...o, headers: { "Content-Type": "application/json", ...(o.headers || {}) } }); return [r.status, await r.json().catch(() => null)]; };
const adm = (p, o = {}) => j(p, { ...o, headers: { Authorization: `Bearer ${TOKEN}` } });
const post = (p, b, admin) => (admin ? adm : j)(p, { method: "POST", body: JSON.stringify(b) });
const avail = async () => Object.fromEntries((await j("/api/products"))[1].products.flatMap(p => p.variants.map(v => [v.sku, v.available])));
const sid = url => new URL(url).searchParams.get("session_id");
const hook = async (type, s, extra = {}) => {
  const body = JSON.stringify({ type, data: { object: { id: s.id, client_reference_id: s.client_reference_id, payment_status: "paid", amount_total: 23500, payment_intent: `pi_${s.id}`,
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
  const p38 = (await adm("/api/admin/catalog"))[1].flatMap(p => p.variants).find(v => v.sku === "P02-38");
  ok("panel counts sold units", p38.sold === 2 && p38.to_ship === 0, p38);
  ok("stock edited over a sale → rejected, nothing lost", (await post("/api/admin/stock", { sku: "P01-S", stock: 9, was: 3 }, true))[0] === 409 && (await post("/api/admin/stock", { sku: "P01-S", stock: 5, was: 4 }, true))[0] === 200);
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

  // ---- emails, refunds, returns ----
  const cron = async () => { await fetch(A + "/__scheduled?cron=*/15+*+*+*+*"); await new Promise(r => setTimeout(r, 1500)); };
  const get = async id => (await adm("/api/admin/orders?status=paid"))[1].find(o => o.id === id);
  const sent = (n, kind) => mails.filter(m => m.key === `${n}:${kind}` || m.key.startsWith(`${n}:${kind}:`));
  const stockOf = async sku => (await adm("/api/admin/catalog"))[1].flatMap(p => p.variants).find(v => v.sku === sku).stock;
  const refund = (o, amount_cents, x = {}) => post("/api/admin/refund", { id: o.id, amount_cents, refunded_cents: o.refunded_cents, ...x }, true);
  const [, a] = await buy("ES", "28020");
  ok("order emails: shop + buyer, once", sent(a.id, "order_shop").length === 1 && sent(a.id, "order_buyer")[0]?.to[0] === "buyer@example.com");
  ok("duplicated webhook sends nothing twice", new Set(mails.map(m => m.key)).size === mails.length);
  ok("shipping email went out", sent(paid[0].id, "shipped").length === 1 && /PK123/.test(sent(paid[0].id, "shipped")[0].html));
  ok("return: wrong email → 404", (await post("/api/return", { number: a.number, email: "other@example.com" }))[0] === 404);
  const [rs, rb] = await post("/api/return", { number: `#${a.number}`, email: "BUYER@example.com", reason: "<b>Too big</b>" });
  ok("return: accepted, unshipped = cancellation", rs === 200 && rb.shipped === false, rb);
  ok("return: emails to both, text escaped", sent(a.id, "return_buyer").length === 1 && /&lt;b&gt;Too big/.test(sent(a.id, "return_shop")[0]?.html));
  await post("/api/return", { number: a.number, email: "buyer@example.com" });
  ok("return: asking twice emails once", sent(a.id, "return_shop").length === 1);
  ok("refund needs the admin token", (await post("/api/admin/refund", { id: a.id, amount_cents: 100, refunded_cents: 0 }))[0] === 401);
  ok("refund over the total rejected", (await refund(a, 23501))[0] === 400);
  ok("partial refund", (await refund(a, 3500))[0] === 200 && (await get(a.id)).refunded_cents === 3500 && (await get(a.id)).return_status === "closed");
  ok("old tab can't refund again", (await refund(a, 3500))[0] === 409 && refunds.length === 1);
  const st0 = await stockOf("P01-M");
  ok("rest refunded + restocked", (await refund(await get(a.id), 20000, { restock: true }))[0] === 200 && (await stockOf("P01-M")) === st0 + 1);
  ok("can't restock twice", (await post("/api/admin/restock", { id: a.id }, true))[0] === 409);
  ok("refund emails: one per refund, each side", sent(a.id, "refund_buyer").length === 2 && sent(a.id, "refund_shop").length === 2);
  ok("refunded order can't be shipped", (await post("/api/admin/ship", { id: a.id }, true))[0] === 409);
  const [, d] = await buy("ES", "28021");
  refunds.push({ id: "re_dash", payment_intent: d ? `pi_${[...sessions.keys()].at(-1)}` : "", amount: 23500, status: "succeeded" });
  await cron();
  ok("refund made in Stripe reaches the panel + emails", (await get(d.id)).refunded_cents === 23500 && sent(d.id, "refund_buyer").length === 1);
  await cron();
  ok("next cron doesn't repeat it", sent(d.id, "refund_buyer").length === 1);
  noRefunds = true; const [, e1] = await buy("ES", "28022"); const [ns, nb] = await refund(e1, 100);
  ok("key without refund permission → clear message, nothing written", ns === 409 && nb.error === "refund_not_allowed" && (await get(e1.id)).refunded_cents === 0, nb);
  noRefunds = false; mailDown = true;
  const [, f] = await buy("ES", "28023");
  ok("Resend down → order still paid, panel warns", f && f.emails_failing === 2 && !sent(f.id, "order_shop").length, f);
  mailDown = false; sh("UPDATE emails SET created_at = datetime('now','-5 minutes') WHERE status = 'pending'"); await cron();
  ok("cron sends the emails that failed", sent(f.id, "order_shop").length === 1 && sent(f.id, "order_buyer").length === 1 && (await get(f.id)).emails_failing === 0);

  // ---- discount codes ----
  sh("UPDATE orders SET status = 'expired' WHERE status = 'pending'"); // the per-visitor limit counts open checkouts
  const mk = (code, kind, value, scope, x = {}) => post("/api/admin/discount", { code, kind, value, scope, ...x }, true);
  const J = { sku: "P01-M", qty: 1 }, T = { sku: "P02-40", qty: 1 };
  const quote = (code, ...items) => post("/api/discount", { code, items });
  const pay = async (code, ...items) => {
    const [st, c] = await post("/api/checkout", { items, zone: "ES", code });
    if (st !== 200) return { st, c };
    const s = sessions.get(sid(c.url)), n = [0, 1, 2, 3, 4].filter(i => s.params[`line_items[${i}][quantity]`]);
    return { st, s, sum: n.reduce((t, i) => t + s.params[`line_items[${i}][quantity]`] * s.params[`line_items[${i}][price_data][unit_amount]`], 0) };
  };
  ok("codes: panel needs the token", (await post("/api/admin/discount", { code: "FREE", kind: "percent", value: 100, scope: "all" }))[0] === 401 && (await j("/api/admin/discounts"))[0] === 401);
  ok("codes: create, lower case → upper", (await mk("verano10", "percent", 10, "all"))[1].code === "VERANO10");
  ok("codes: same code twice rejected", (await mk("VERANO10", "percent", 20, "all"))[0] === 409);
  ok("codes: silly values rejected", (await Promise.all([mk("ABC1", "percent", 101, "all"), mk("ABC2", "percent", 0, "all"), mk("ABC3", "fixed", -5, "all"), mk("A B", "percent", 5, "all"), mk("ABC4", "percent", 5, "product", { product_code: "NOPE" }), mk("ABC5", "percent", 5, "min"), mk("ABC6", "percent", 5.5, "all")])).every(r => r[0] === 400));
  await mk("PANTS", "percent", 50, "product", { product_code: "P02" }); await mk("BIG", "fixed", 3000, "min", { min_cents: 38000 }); await mk("HUGE", "fixed", 90000, "product", { product_code: "P02" }); await mk("CENTS", "fixed", 1000, "all");
  ok("codes: whole bag, on top of the set price", (await quote(" verano10 ", J, T))[1].off === 3800);
  ok("codes: one product only", (await quote("PANTS", J, T))[1].off === 9000 && (await quote("PANTS", J))[0] === 409);
  ok("codes: from an amount (set price counts)", (await quote("BIG", J, T))[1].off === 3000 && (await quote("BIG", J))[0] === 409);
  ok("codes: never below zero", (await quote("HUGE", J, T))[1].off === 18000);
  ok("codes: unknown code, clear message", (await quote("NOPE", J))[1].error === "bad_code");
  const p10 = await pay("verano10", J, T);
  ok("Stripe charges the discounted sum, shipping untouched", p10.sum === 34200 && p10.s.params["shipping_options[0][shipping_rate_data][fixed_amount][amount]"] === "500", p10);
  await hook("checkout.session.completed", p10.s, { amount_total: 34700 });
  const o10 = await get(p10.s.client_reference_id);
  ok("order keeps the code", o10.discount_code === "VERANO10" && o10.discount_cents === 3800 && o10.subtotal_cents === 34200, o10);
  ok("order emails show the code and what it took off", ["order_buyer", "order_shop"].every(k => /VERANO10/.test(sent(o10.id, k)[0].html) && /−38,00/.test(sent(o10.id, k)[0].html)));
  const odd = await pay("CENTS", { sku: "P01-M", qty: 3 });
  ok("uneven split adds up to the cent", odd.sum === 59000 && odd.s.params["line_items[1][quantity]"] === "1", odd);
  await hook("checkout.session.expired", odd.s);
  const m0 = await stockOf("P01-M"); sh("UPDATE orders SET status = 'expired' WHERE status = 'pending'");
  ok("bad code at checkout: no payment, no stock held", (await pay("NOPE", J)).st === 409 && (await stockOf("P01-M")) === m0);
  await post("/api/admin/discount-active", { code: "VERANO10", active: false }, true);
  ok("switched off → stops working", (await quote("VERANO10", J))[0] === 409);
  const dl = (await adm("/api/admin/discounts"))[1].find(x => x.code === "VERANO10");
  ok("panel counts uses", dl.uses === 1 && dl.given_cents === 3800 && dl.active === 0, dl);
  ok("used code can't be deleted, unused can", (await post("/api/admin/discount-delete", { code: "VERANO10" }, true))[0] === 409 && (await post("/api/admin/discount-delete", { code: "HUGE" }, true))[0] === 200);
  ok("no code → normal price", (await pay(undefined, J, T)).sum === 38000);

  // ---- private appointments ----
  const free = async () => (await j("/api/slots"))[1].days.flatMap(x => x.times.map(t => `${x.date}T${t}`));
  const bookAt = (slot, name = "Ana <b>") => post("/api/appointment", { slot, name });
  const apptHook = (type, s) => hook(type, s, { metadata: { appointment_id: s.client_reference_id } });
  const [, cal] = await j("/api/slots"), f0 = await free(), [s0, s1b, s2b, s3b] = f0.slice(-4);
  ok("slots: 20 €, only 10–12 and 14–18, no Sundays", cal.open && cal.fee === 2000 && f0.every(x => ["10:00", "11:00", "14:00", "15:00", "16:00", "17:00"].includes(x.slice(11)) && new Date(x.slice(0, 10)).getUTCDay() !== 0), cal);
  ok("slots: 24 h notice", f0.every(x => x > new Date(Date.now() + 24 * 3600000).toLocaleString("sv-SE", { timeZone: "Europe/Madrid" }).slice(0, 16).replace(" ", "T")));
  ok("address never in the public calendar", !JSON.stringify(cal).includes("Prueba"));
  ok("made-up hour, Sunday-night hour or no name rejected", (await bookAt("2020-01-01T10:00"))[0] === 409 && (await bookAt(s0.slice(0, 11) + "22:00"))[0] === 409 && (await bookAt(s0, " "))[0] === 400);
  const race = await Promise.all([bookAt(s0), bookAt(s0)]);
  ok("two people at once: only one gets the hour", race.map(x => x[0]).sort().join() === "200,409", race);
  const b0 = race.find(x => x[0] === 200)[1], ses0 = sessions.get(sid(b0.url));
  ok("fee = 20 € and address not sent to Stripe", ses0.params["line_items[0][price_data][unit_amount]"] === "2000" && !JSON.stringify(ses0.params).includes("Prueba"));
  ok("hour disappears while paying", !(await free()).includes(s0));
  const [, unpaid] = await j(`/api/appointment?session_id=${ses0.id}`);
  ok("no address before paying", unpaid.status === "pending" && !unpaid.address, unpaid);
  await post("/api/appointment/release", { id: b0.id });
  ok("came back without paying → hour free again", ses0.status === "expired" && (await free()).includes(s0));
  const [, b1] = await bookAt(s0), ses1 = sessions.get(sid(b1.url));
  await apptHook("checkout.session.completed", ses1); await apptHook("checkout.session.completed", ses1);
  const [, done] = await j(`/api/appointment?session_id=${ses1.id}`);
  ok("paid → confirmed with the address", done.status === "paid" && done.address.includes("Prueba"), done);
  ok("emails once: buyer gets address, text escaped", sent(b1.id, "appt_buyer").length === 1 && /Prueba/.test(sent(b1.id, "appt_buyer")[0].html) && /Ana &lt;b&gt;/.test(sent(b1.id, "appt_buyer")[0].html) && sent(b1.id, "appt_shop").length === 1);
  await post("/api/appointment/release", { id: b1.id });
  ok("a paid appointment can't be released", !(await free()).includes(s0));
  ok("appointments don't show up as orders", !(await adm("/api/admin/orders?status=all"))[1].some(o => o.id === b1.id));
  ok("panel needs the token", (await j("/api/admin/appointments"))[0] === 401 && (await post("/api/admin/appointment-cancel", { id: b1.id }))[0] === 401);
  await post("/api/admin/appointment-block", { slot: s1b, closed: true }, true);
  ok("closed hour can't be booked", !(await free()).includes(s1b) && (await bookAt(s1b))[0] === 409);
  ok("can't move onto a closed hour", (await post("/api/admin/appointment-move", { id: b1.id, slot: s1b }, true))[0] === 409);
  await post("/api/admin/appointment-block", { slot: s1b.slice(0, 10), closed: true }, true);
  ok("closed day hides every hour", !(await free()).some(x => x.startsWith(s1b.slice(0, 10))));
  await post("/api/admin/appointment-block", { slot: s1b.slice(0, 10), closed: false }, true); await post("/api/admin/appointment-block", { slot: s1b, closed: false }, true);
  ok("move: new hour taken, old one free, buyer told", (await post("/api/admin/appointment-move", { id: b1.id, slot: s2b }, true))[0] === 200 && (await free()).includes(s0) && !(await free()).includes(s2b) && sent(b1.id, "appt_moved").length === 1);
  noRefunds = true;
  ok("refund refused → appointment stays", (await post("/api/admin/appointment-cancel", { id: b1.id, refund: true }, true))[0] === 409 && !(await free()).includes(s2b));
  noRefunds = false; const n0 = refunds.length;
  ok("cancel + refund 20 €, hour free, buyer told", (await post("/api/admin/appointment-cancel", { id: b1.id, refund: true }, true))[0] === 200 && refunds.length === n0 + 1 && refunds.at(-1).amount === 2000 && (await free()).includes(s2b) && /20,00/.test(sent(b1.id, "appt_cancelled")[0]?.html));
  ok("can't cancel twice", (await post("/api/admin/appointment-cancel", { id: b1.id, refund: true }, true))[0] === 404 && refunds.length === n0 + 1);
  const [, b2] = await bookAt(s3b), ses2 = sessions.get(sid(b2.url));
  sh("UPDATE appointments SET created_at = datetime('now','-2 hours') WHERE status = 'pending'"); await cron();
  ok("cron frees abandoned hours", ses2.status === "expired" && (await free()).includes(s3b));
  const [, b3] = await bookAt(s3b), ses3 = sessions.get(sid(b3.url));
  Object.assign(ses3, { status: "complete", payment_status: "paid", payment_intent: "pi_late", customer_details: { email: "late@example.com" } });
  sh("UPDATE appointments SET created_at = datetime('now','-2 hours') WHERE status = 'pending'"); await cron();
  ok("cron confirms a payment whose webhook got lost", sent(b3.id, "appt_buyer")[0]?.to[0] === "late@example.com");
} finally {
  mock.close();
  execSync("npx wrangler d1 execute ddd-shop --local --file seed.sql", { stdio: "pipe" });
  console.log(`\n${pass} passed, ${failN} failed`);
  process.exitCode = failN ? 1 : 0;
}
