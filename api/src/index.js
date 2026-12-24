/* =========================================================
   DDD shop API — Cloudflare Worker + D1 + Stripe Checkout
   ---------------------------------------------------------
   Public
     GET  /api/products              catalogue + which sizes are available
     POST /api/checkout              { items:[{sku,qty}], zone:"ES"|"EU", code? } → { url }
     POST /api/discount              { code, items }            → { code, off } what the code takes off this bag
     POST /api/webhook               Stripe events (signature checked)
     GET  /api/order?session_id=     status for the thank-you page
     POST /api/return                { number, email, reason } → buyer asks to return / cancel (devolucion.html)
     GET  /api/slots                 free hours for private appointments (citas.html)
     POST /api/appointment           { slot, name } → { id, url } holds the hour while they pay the fee
     POST /api/appointment/release   { id }         → buyer came back without paying: frees the hour
     GET  /api/appointment?session_id=  status; the address is only here once it is paid
   Admin (Authorization: Bearer ADMIN_TOKEN) — used by admin.html
     GET  /api/admin/appointments    bookings + calendar
     POST /api/admin/appointment-cancel { id, refund } · appointment-move { id, slot } · appointment-block { slot, closed }
     GET  /api/admin/orders?status=paid|pending|all
     POST /api/admin/ship            { id, carrier, tracking }  → marks shipped, emails buyer
     GET  /api/admin/catalog         all products + sizes + real stock
     POST /api/admin/stock           { sku, stock, was? }       → was = the number on screen, so a sale in between is not lost
     POST /api/admin/product         { code, price_cents?, active?, name? }
     POST /api/admin/variant         { code, size, stock }      → adds a size
     POST /api/admin/refund          { id, amount_cents, refunded_cents, restock } → refunds through Stripe
     POST /api/admin/restock         { id }                     → items back to stock (once)
     POST /api/admin/return-close    { id }                     → closes a return without refunding
     POST /api/admin/test-email      {}                         → test email to SHOP_EMAIL
     GET  /api/admin/discounts       codes + how much they were used
     POST /api/admin/discount        { code, kind, value, scope, product_code?, min_cents? } → new code
     POST /api/admin/discount-active { code, active } · discount-delete { code } (only if never used)
   Cron (every 15 min): reconciles checkouts whose webhook never arrived,
   picks up refunds made in the Stripe dashboard, retries failed emails.
   Prices always come from D1, never from the browser.
   ========================================================= */

const MAX_QTY = 5;               // per line
const HOLD_MINUTES = 30;         // Stripe's minimum session lifetime; stock is held meanwhile
const MAX_OPEN_PER_IP = 3;       // open checkouts per visitor, so nobody can hold the whole drop

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    const cors = corsHeaders(req, env);
    if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });

    try {
      let res;
      const route = `${req.method} ${url.pathname.replace(/\/+$/, "")}`;
      switch (route) {
        case "GET /api/products":        res = await products(env); break;
        case "POST /api/checkout":       res = await checkout(req, env); break;
        case "POST /api/webhook":        return await webhook(req, env); // server to server, no CORS
        case "GET /api/order":           res = await order(url, env); break;
        case "POST /api/return":         res = await requestReturn(req, env); break;
        case "POST /api/discount":       res = await quoteDiscount(req, env); break;
        case "GET /api/admin/discounts": res = await admin(req, env, () => adminDiscounts(env)); break;
        case "POST /api/admin/discount": res = await admin(req, env, () => adminDiscountCreate(req, env)); break;
        case "POST /api/admin/discount-active": res = await admin(req, env, () => adminDiscountActive(req, env)); break;
        case "POST /api/admin/discount-delete": res = await admin(req, env, () => adminDiscountDelete(req, env)); break;
        case "GET /api/slots":           res = await slots(env); break;
        case "POST /api/appointment":    res = await book(req, env); break;
        case "POST /api/appointment/release": res = await releaseAppointment(req, env); break;
        case "GET /api/appointment":     res = await appointment(url, env); break;
        case "GET /api/admin/appointments": res = await admin(req, env, () => adminAppointments(env)); break;
        case "POST /api/admin/appointment-cancel": res = await admin(req, env, () => adminAppointmentCancel(req, env)); break;
        case "POST /api/admin/appointment-move": res = await admin(req, env, () => adminAppointmentMove(req, env)); break;
        case "POST /api/admin/appointment-block": res = await admin(req, env, () => adminAppointmentBlock(req, env)); break;
        case "POST /api/admin/refund":   res = await admin(req, env, () => adminRefund(req, env)); break;
        case "POST /api/admin/restock":  res = await admin(req, env, () => adminRestock(req, env)); break;
        case "POST /api/admin/return-close": res = await admin(req, env, () => adminReturnClose(req, env)); break;
        case "POST /api/admin/test-email": res = await admin(req, env, () => adminTestEmail(env)); break;
        case "GET /api/admin/orders":    res = await admin(req, env, () => adminOrders(url, env)); break;
        case "POST /api/admin/ship":     res = await admin(req, env, () => adminShip(req, env)); break;
        case "GET /api/admin/catalog":   res = await admin(req, env, () => adminCatalog(env)); break;
        case "POST /api/admin/stock":    res = await admin(req, env, () => adminStock(req, env)); break;
        case "POST /api/admin/product":  res = await admin(req, env, () => adminProduct(req, env)); break;
        case "POST /api/admin/variant":  res = await admin(req, env, () => adminVariant(req, env)); break;
        case "GET /api/health":          res = json({
          ok: true,
          stripe: env.STRIPE_SECRET_KEY ? (/^(sk|rk)_live_/.test(env.STRIPE_SECRET_KEY) ? "live" : "test") : false,
          webhook: !!env.STRIPE_WEBHOOK_SECRET,
          admin: !!env.ADMIN_TOKEN && env.ADMIN_TOKEN.length >= 16,
          email: emailOn(env),
          appointments: apptOn(env),
          site: env.SITE_URL,
        }); break;
        default:                         res = json({ error: "not_found" }, 404);
      }
      for (const [k, v] of Object.entries(cors)) res.headers.set(k, v);
      return res;
    } catch (err) {
      if (!err.status || err.status >= 500) console.error(err);
      const status = err.status || 500;
      return json({ error: err.code || "server_error", message: status < 500 ? err.message : undefined }, status, cors);
    }
  },

  async scheduled(_event, env, ctx) {
    ctx.waitUntil((async () => {
      for (const job of [reconcile, reconcileAppointments, syncRefunds, retryEmails]) {
        try { await job(env); } catch (err) { console.error(job.name, err.message); }
      }
    })());
  },
};

/* ---------- helpers ---------- */
function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...headers },
  });
}
function fail(status, code, message) {
  return Object.assign(new Error(message || code), { status, code });
}
function corsHeaders(req, env) {
  const origin = req.headers.get("Origin");
  const allowed = (env.ALLOWED_ORIGINS || "").split(",").map(s => s.trim()).filter(Boolean);
  const h = { Vary: "Origin" };
  if (origin && allowed.includes(origin)) {
    h["Access-Control-Allow-Origin"] = origin;
    h["Access-Control-Allow-Methods"] = "GET, POST, OPTIONS";
    h["Access-Control-Allow-Headers"] = "Content-Type, Authorization";
  }
  return h;
}
async function admin(req, env, fn) {
  const token = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
  if (!env.ADMIN_TOKEN || env.ADMIN_TOKEN.length < 16 || !timingSafeEqual(token, env.ADMIN_TOKEN)) throw fail(401, "unauthorized", "Wrong admin token");
  return fn();
}
function timingSafeEqual(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
const int = (v, d = 0) => (Number.isFinite(parseInt(v, 10)) ? parseInt(v, 10) : d);
const body = req => req.json().catch(() => ({}));
async function sha256(s) {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(d)].map(b => b.toString(16).padStart(2, "0")).join("");
}
const money = (cents, cur = "eur") => new Intl.NumberFormat("es-ES", { style: "currency", currency: cur.toUpperCase() }).format((cents || 0) / 100);
const escHtml = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

/* ---------- catalogue ---------- */
async function products(env) {
  const { results: prods } = await env.DB.prepare(
    "SELECT code, name, price_cents FROM products WHERE active = 1 ORDER BY sort"
  ).all();
  const { results: vars } = await env.DB.prepare(
    "SELECT v.sku, v.product_code, v.size, v.stock FROM variants v JOIN products p ON p.code = v.product_code WHERE p.active = 1 ORDER BY v.sort"
  ).all();
  // Only "available or not" goes out — no stock counts, no "last units" pressure.
  return json({
    currency: env.CURRENCY || "eur",
    shipping: shippingConfig(env),
    set: setConfig(env),
    products: prods.map(p => ({
      code: p.code,
      name: p.name,
      price: p.price_cents,
      variants: vars.filter(v => v.product_code === p.code).map(v => ({ sku: v.sku, size: v.size, available: v.stock > 0 })),
    })),
  });
}

// The Muji Set: every jacket + pants pair in one order costs SET_OFF_CENTS less (default €10: 200 + 190 → 380)
function setConfig(env) {
  return { codes: (env.SET_CODES || "P01,P02").split(",").map(s => s.trim()).filter(Boolean), off: int(env.SET_OFF_CENTS, 1000) };
}
// splits lines of the last code of the set so `pairs` units carry the set discount
function applySet(env, items) {
  const s = setConfig(env);
  if (!s.off || s.codes.length < 2) return items;
  const units = code => items.reduce((n, it) => n + (it.code === code ? it.qty : 0), 0);
  let pairs = Math.min(...s.codes.map(units));
  if (!pairs) return items;
  const last = s.codes[s.codes.length - 1];
  const out = [];
  for (const it of items) {
    if (it.code !== last || !pairs) { out.push(it); continue; }
    const n = Math.min(pairs, it.qty);
    pairs -= n;
    out.push({ ...it, qty: n, price_cents: it.price_cents - s.off, set: true });
    if (it.qty > n) out.push({ ...it, qty: it.qty - n });
  }
  return out;
}

function shippingConfig(env) {
  const all = (env.SHIP_COUNTRIES || "ES").split(",").map(s => s.trim().toUpperCase()).filter(Boolean);
  return {
    zones: {
      ES: { countries: ["ES"], cents: int(env.SHIPPING_ES_CENTS, 0) },                      // mainland + Balearics
      ISL: { countries: ["ES"], cents: int(env.SHIPPING_ISL_CENTS, int(env.SHIPPING_EU_CENTS, 0)) }, // Canarias, Ceuta, Melilla
      EU: { countries: all.filter(c => c !== "ES"), cents: int(env.SHIPPING_EU_CENTS, 0) },
    },
    freeFrom: int(env.SHIPPING_FREE_FROM_CENTS, 0), // 0 = never free
  };
}

const ZONE_NAMES = { ES: "Envío — España peninsular y Baleares", ISL: "Envío — Canarias, Ceuta y Melilla", EU: "Shipping — EU" };
// Spanish postcodes outside the 5 € zone: 35/38 Canarias, 51 Ceuta, 52 Melilla
const isIslandPostcode = pc => /^(35|38|51|52)\d{3}$/.test(String(pc || "").replace(/\s/g, ""));
function zoneMismatch(o) {
  const a = o.shipping_json ? (JSON.parse(o.shipping_json).address || {}) : {};
  return o.zone === "ES" && a.country === "ES" && isIslandPostcode(a.postal_code);
}

// what the browser sends ({sku, qty}) → lines with name and price from D1
async function readItems(env, raw) {
  // merge duplicated SKUs and validate quantities
  const wanted = new Map();
  for (const it of raw.slice(0, 20)) {
    const sku = String(it.sku || "");
    const qty = int(it.qty, 0);
    if (!sku || qty < 1) continue;
    wanted.set(sku, Math.min(MAX_QTY, (wanted.get(sku) || 0) + qty));
  }
  if (!wanted.size) throw fail(400, "empty_cart", "Your bag is empty");

  // read prices from D1
  const skus = [...wanted.keys()];
  const { results: rows } = await env.DB.prepare(
    `SELECT v.sku, v.size, v.stock, v.product_code, p.name, p.price_cents FROM variants v
       JOIN products p ON p.code = v.product_code
      WHERE p.active = 1 AND v.sku IN (${skus.map(() => "?").join(",")})`
  ).bind(...skus).all();
  const bySku = new Map(rows.map(r => [r.sku, r]));
  const items = skus.map(sku => {
    const r = bySku.get(sku);
    if (!r) throw fail(409, "unavailable", `${sku} is no longer available`);
    return { sku, code: r.product_code, name: r.name, size: r.size, qty: wanted.get(sku), price_cents: r.price_cents };
  });
  return items;
}

/* ---------- discount codes ---------- */
const euros = c => `€${c % 100 ? (c / 100).toFixed(2) : c / 100}`;
// Lines already carry the Muji Set price: a code comes off on top of it. Shipping is never discounted.
async function findDiscount(env, code, lines) {
  const no = m => fail(409, "bad_code", m);
  const d = await env.DB.prepare("SELECT d.*, p.name AS product_name FROM discounts d LEFT JOIN products p ON p.code = d.product_code WHERE d.code = ? AND d.active = 1")
    .bind(String(code).trim().toUpperCase().slice(0, 40)).first();
  if (!d) throw no("This code isn't valid.");
  const sum = ls => ls.reduce((t, l) => t + l.price_cents * l.qty, 0);
  const eligible = l => d.scope !== "product" || l.code === d.product_code;
  const base = sum(lines.filter(eligible));
  if (!base) throw no(`This code is only for ${d.product_name}.`);
  if (d.scope === "min" && base < d.min_cents) throw no(`This code works from ${euros(d.min_cents)}, shipping not included.`);
  return { code: d.code, eligible, base, off: d.kind === "percent" ? Math.round(base * d.value / 100) : Math.min(d.value, base) };
}
// Spreads the discount over the units to the exact cent (a line can split in two prices). full_cents = price before the code
function applyDiscount(lines, d) {
  const out = [];
  let seen = 0, given = 0;
  for (const l of lines) {
    if (!d.eligible(l)) { out.push(l); continue; }
    seen += l.price_cents * l.qty;
    const share = Math.round(d.off * seen / d.base) - given;
    given += share;
    const each = Math.floor(share / l.qty), extra = share % l.qty;
    if (l.qty > extra) out.push({ ...l, qty: l.qty - extra, price_cents: l.price_cents - each, full_cents: l.price_cents });
    if (extra) out.push({ ...l, qty: extra, price_cents: l.price_cents - each - 1, full_cents: l.price_cents });
  }
  return out;
}
async function quoteDiscount(req, env) {
  const b = await body(req);
  if (!Array.isArray(b.items) || !b.items.length) throw fail(400, "empty_cart", "Your bag is empty");
  const d = await findDiscount(env, b.code, applySet(env, await readItems(env, b.items)));
  return json({ code: d.code, off: d.off });
}

/* ---------- checkout ---------- */
async function checkout(req, env) {
  if (!env.STRIPE_SECRET_KEY) throw fail(503, "stripe_not_configured", "The shop is not open yet");
  const b = await body(req);
  if (!Array.isArray(b.items) || !b.items.length) throw fail(400, "empty_cart", "Your bag is empty");

  // anti-abuse: a visitor can't keep more than a few checkouts open (each one holds stock)
  const ipHash = await sha256(`${req.headers.get("CF-Connecting-IP") || "local"}|${env.ADMIN_TOKEN || ""}`);
  const open = await env.DB.prepare(
    `SELECT COUNT(*) AS n FROM orders WHERE ip_hash = ? AND status = 'pending' AND created_at > datetime('now', '-${HOLD_MINUTES + 5} minutes')`
  ).bind(ipHash).first();
  if (open && open.n >= MAX_OPEN_PER_IP) throw fail(429, "too_many_checkouts", "You already have a checkout open. Finish it or wait a few minutes.");

  const ship = shippingConfig(env);
  const zone = ship.zones[b.zone] ? b.zone : "ES";
  if (!ship.zones[zone].countries.length) throw fail(400, "zone_unavailable", "We don't ship there yet");

  const items = await readItems(env, b.items);

  let lines = applySet(env, items); // priced lines (stock is held per SKU, from items)
  const discount = b.code ? await findDiscount(env, b.code, lines) : null; // before holding stock: a bad code holds nothing
  if (discount) lines = applyDiscount(lines, discount);

  // hold stock atomically: each UPDATE only succeeds if enough units remain
  const holds = await env.DB.batch(items.map(it =>
    env.DB.prepare("UPDATE variants SET stock = stock - ? WHERE sku = ? AND stock >= ?").bind(it.qty, it.sku, it.qty)
  ));
  const failed = items.filter((_, i) => holds[i].meta.changes !== 1);
  if (failed.length) {
    await release(env, items.filter((_, i) => holds[i].meta.changes === 1));
    throw fail(409, "sold_out", `Sold out: ${failed.map(f => `${f.name} (${f.size})`).join(", ")}`);
  }

  const orderId = crypto.randomUUID();
  const subtotal = lines.reduce((s, it) => s + it.price_cents * it.qty, 0);
  await env.DB.prepare(
    `INSERT INTO orders (id, items_json, subtotal_cents, zone, ip_hash, discount_code, discount_cents, number)
     VALUES (?, ?, ?, ?, ?, ?, ?, (SELECT COALESCE(MAX(number), 1000) + 1 FROM orders))`
  ).bind(orderId, JSON.stringify(lines), subtotal, zone, ipHash, discount ? discount.code : null, discount ? discount.off : 0).run();

  const shipCents = ship.freeFrom > 0 && subtotal >= ship.freeFrom ? 0 : ship.zones[zone].cents;
  const site = (env.SITE_URL || "").replace(/\/+$/, "");
  const currency = env.CURRENCY || "eur";

  const params = {
    mode: "payment",
    client_reference_id: orderId,
    "metadata[order_id]": orderId,
    "payment_intent_data[metadata][order_id]": orderId,
    success_url: `${site}/gracias.html?session_id={CHECKOUT_SESSION_ID}`,
    cancel_url: `${site}/?from=checkout`,
    expires_at: String(Math.floor(Date.now() / 1000) + HOLD_MINUTES * 60 + 60),
    locale: "auto",
    billing_address_collection: "auto",
    "phone_number_collection[enabled]": "true",
    "shipping_options[0][shipping_rate_data][type]": "fixed_amount",
    "shipping_options[0][shipping_rate_data][display_name]": ZONE_NAMES[zone] || "Shipping",
    "shipping_options[0][shipping_rate_data][delivery_estimate][minimum][unit]": "week",
    "shipping_options[0][shipping_rate_data][delivery_estimate][minimum][value]": "1",
    "shipping_options[0][shipping_rate_data][delivery_estimate][maximum][unit]": "week",
    "shipping_options[0][shipping_rate_data][delivery_estimate][maximum][value]": "2",
    "shipping_options[0][shipping_rate_data][fixed_amount][amount]": String(shipCents),
    "shipping_options[0][shipping_rate_data][fixed_amount][currency]": currency,
  };
  if (env.STRIPE_INVOICES === "1") params["invoice_creation[enabled]"] = "true"; // Stripe charges per invoice
  ship.zones[zone].countries.forEach((c, i) => { params[`shipping_address_collection[allowed_countries][${i}]`] = c; });
  lines.forEach((it, i) => {
    params[`line_items[${i}][quantity]`] = String(it.qty);
    params[`line_items[${i}][price_data][currency]`] = currency;
    params[`line_items[${i}][price_data][unit_amount]`] = String(it.price_cents);
    params[`line_items[${i}][price_data][product_data][name]`] = `${it.name} — ${it.size}${it.set ? " (Muji Set price)" : ""}${it.full_cents ? ` (code ${discount.code})` : ""}`;
    params[`line_items[${i}][price_data][product_data][metadata][sku]`] = it.sku;
  });
  // Payment methods (card, Apple Pay, Google Pay) are chosen in the Stripe Dashboard, not here.

  let session;
  try {
    session = await stripe(env, "POST", "checkout/sessions", params, `checkout-${orderId}`);
  } catch (err) {
    await release(env, items);
    await setStatus(env, orderId, "cancelled");
    throw err;
  }
  await env.DB.prepare("UPDATE orders SET stripe_session = ? WHERE id = ?").bind(session.id, orderId).run();
  return json({ url: session.url });
}

async function release(env, items) {
  if (!items.length) return;
  await env.DB.batch(items.map(it =>
    env.DB.prepare("UPDATE variants SET stock = stock + ? WHERE sku = ?").bind(it.qty, it.sku)
  ));
}
const setStatus = (env, id, status) =>
  env.DB.prepare("UPDATE orders SET status = ?, updated_at = datetime('now') WHERE id = ?").bind(status, id).run();

async function stripe(env, method, path, params, idempotencyKey) {
  const headers = { Authorization: `Bearer ${env.STRIPE_SECRET_KEY}`, "Content-Type": "application/x-www-form-urlencoded" };
  if (idempotencyKey) headers["Idempotency-Key"] = idempotencyKey;
  const base = env.STRIPE_API_BASE || "https://api.stripe.com"; // override only for local tests
  const res = await fetch(`${base}/v1/${path}`, {
    method,
    headers,
    body: params ? new URLSearchParams(params).toString() : undefined,
  });
  const data = await res.json();
  if (!res.ok) {
    console.error("stripe", res.status, data.error && data.error.message);
    throw Object.assign(fail(502, "stripe_error", "Payment provider error"), { stripeStatus: res.status, stripeCode: data.error && data.error.code });
  }
  return data;
}

/* ---------- order state changes (webhook + cron) ---------- */
async function markPaid(env, ord, s) {
  if (ord.status === "paid") return false;
  if (ord.status === "expired" || ord.status === "cancelled") {
    // stock was already released; take it again (never below 0 — check the admin if it oversold)
    await env.DB.batch(JSON.parse(ord.items_json).map(it =>
      env.DB.prepare("UPDATE variants SET stock = MAX(0, stock - ?) WHERE sku = ?").bind(it.qty, it.sku)));
  }
  const shipping = s.collected_information?.shipping_details || s.shipping_details || null;
  const r = await env.DB.prepare(
    "UPDATE orders SET status = 'paid', total_cents = ?, email = ?, shipping_json = ?, payment_intent = ?, updated_at = datetime('now') WHERE id = ? AND status != 'paid'"
  ).bind(
    s.amount_total ?? null,
    s.customer_details?.email ?? null,
    shipping ? JSON.stringify({ ...shipping, phone: s.customer_details?.phone ?? null }) : null,
    typeof s.payment_intent === "string" ? s.payment_intent : (s.payment_intent?.id ?? null),
    ord.id,
  ).run();
  if (r.meta.changes !== 1) return false; // another delivery got here first
  const fresh = await env.DB.prepare("SELECT * FROM orders WHERE id = ?").bind(ord.id).first();
  await Promise.allSettled([queueEmail(env, fresh, "order_shop"), queueEmail(env, fresh, "order_buyer")]);
  return true;
}

async function markExpired(env, ord) {
  if (ord.status !== "pending") return false;
  const r = await env.DB.prepare("UPDATE orders SET status = 'expired', updated_at = datetime('now') WHERE id = ? AND status = 'pending'").bind(ord.id).run();
  if (r.meta.changes === 1) await release(env, JSON.parse(ord.items_json));
  return r.meta.changes === 1;
}

/* ---------- webhook ---------- */
async function webhook(req, env) {
  const raw = await req.text();
  const ok = await verifyStripeSignature(raw, req.headers.get("Stripe-Signature") || "", env.STRIPE_WEBHOOK_SECRET);
  if (!ok) return json({ error: "bad_signature" }, 400);

  const event = JSON.parse(raw);
  const s = event.data && event.data.object;
  if (s && s.metadata && s.metadata.appointment_id) { await appointmentEvent(env, event.type, s); return json({ received: true }); }
  const orderId = s && (s.client_reference_id || (s.metadata && s.metadata.order_id));
  if (!orderId) return json({ received: true });

  const ord = await env.DB.prepare("SELECT * FROM orders WHERE id = ?").bind(orderId).first();
  if (!ord) return json({ received: true });

  switch (event.type) {
    case "checkout.session.completed":
      if (s.payment_status === "paid") await markPaid(env, ord, s); // else wait for async_payment_succeeded
      break;
    case "checkout.session.async_payment_succeeded":
      await markPaid(env, ord, s);
      break;
    case "checkout.session.expired":
    case "checkout.session.async_payment_failed":
      await markExpired(env, ord);
      break;
    case "charge.refunded": // also covered by the cron if this event is not enabled in Stripe
      await applyRefund(env, ord, await stripeRefunded(env, s.payment_intent)); // ask Stripe: events can arrive out of order
      break;
  }
  return json({ received: true });
}

// Stripe-Signature: t=timestamp,v1=hex(HMAC_SHA256(secret, `${t}.${body}`))
export async function verifyStripeSignature(payload, header, secret, toleranceSec = 300) {
  if (!secret || !header) return false;
  let t = 0;
  const sigs = [];
  for (const kv of header.split(",")) {
    const [k, v] = kv.split("=");
    if (k === "t") t = int(v, 0);
    if (k === "v1") sigs.push(v);
  }
  if (!t || !sigs.length || Math.abs(Date.now() / 1000 - t) > toleranceSec) return false;
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${t}.${payload}`));
  const hex = [...new Uint8Array(mac)].map(b => b.toString(16).padStart(2, "0")).join("");
  return sigs.some(sig => timingSafeEqual(sig, hex));
}

/* ---------- cron: fix checkouts whose webhook never arrived ---------- */
export async function reconcile(env) {
  if (!env.STRIPE_SECRET_KEY) return { checked: 0 };
  const { results } = await env.DB.prepare(
    `SELECT * FROM orders WHERE status = 'pending' AND created_at < datetime('now', '-${HOLD_MINUTES + 5} minutes') LIMIT 50`
  ).all();
  let fixed = 0;
  for (const ord of results) {
    try {
      if (!ord.stripe_session) { // crashed between hold and Stripe → just give the stock back
        if (await markExpired(env, ord)) fixed++;
        continue;
      }
      let s = await stripe(env, "GET", `checkout/sessions/${ord.stripe_session}`);
      if (s.status === "open") s = await stripe(env, "POST", `checkout/sessions/${ord.stripe_session}/expire`, {});
      if (s.status === "complete" && s.payment_status === "paid") { if (await markPaid(env, ord, s)) fixed++; }
      else if (s.status === "expired") { if (await markExpired(env, ord)) fixed++; }
    } catch (err) { console.error("reconcile", ord.id, err.message); }
  }
  return { checked: results.length, fixed };
}

/* ---------- refunds ---------- */
// Total given back for an order, as Stripe sees it (failed and cancelled refunds don't count)
async function stripeRefunded(env, pi) {
  const list = await stripe(env, "GET", `refunds?payment_intent=${encodeURIComponent(pi)}&limit=100`);
  return list.data.filter(x => x.status !== "failed" && x.status !== "canceled").reduce((t, x) => t + x.amount, 0);
}
// Writes the new total once, whoever gets here first (panel, webhook or cron), and emails both sides
async function applyRefund(env, ord, total) {
  const cur = await env.DB.prepare("SELECT * FROM orders WHERE id = ?").bind(ord.id).first();
  if (cur.status !== "paid" || total === cur.refunded_cents) return false;
  const full = total >= (cur.total_cents || 0);
  const r = await env.DB.prepare(
    `UPDATE orders SET refunded_cents = ?, refunded_at = datetime('now'), updated_at = datetime('now'),
            return_status = CASE WHEN return_status = 'requested' AND ? THEN 'closed' ELSE return_status END
      WHERE id = ? AND refunded_cents = ?`
  ).bind(total, total > cur.refunded_cents ? 1 : 0, cur.id, cur.refunded_cents).run();
  if (r.meta.changes !== 1) return false;
  const data = { amount: total - cur.refunded_cents, total, full };
  if (data.amount > 0) await Promise.allSettled([queueEmail(env, cur, "refund_buyer", data, total), queueEmail(env, cur, "refund_shop", data, total)]);
  else await queueEmail(env, cur, "refund_failed_shop", data, `${cur.refunded_cents}-${total}`); // the bank sent the money back
  return true;
}
async function paymentIntentOf(env, o) {
  if (o.payment_intent) return o.payment_intent;
  const s = await stripe(env, "GET", `checkout/sessions/${o.stripe_session}`);
  const pi = typeof s.payment_intent === "string" ? s.payment_intent : s.payment_intent?.id;
  if (!pi) throw fail(409, "no_payment", "Este pedido no tiene un pago que devolver");
  await env.DB.prepare("UPDATE orders SET payment_intent = ? WHERE id = ?").bind(pi, o.id).run();
  return pi;
}
// Refunds made (or failed) in the Stripe dashboard during the last 7 days
export async function syncRefunds(env) {
  if (!env.STRIPE_SECRET_KEY) return 0;
  const since = Math.floor(Date.now() / 1000) - 7 * 86400;
  const list = await stripe(env, "GET", `refunds?created[gte]=${since}&limit=100`);
  let fixed = 0;
  for (const pi of new Set(list.data.map(x => x.payment_intent).filter(Boolean))) {
    const o = await env.DB.prepare("SELECT * FROM orders WHERE payment_intent = ? AND status = 'paid'").bind(pi).first();
    if (!o) { await syncAppointmentRefund(env, pi); continue; }
    const seen = list.data.filter(x => x.payment_intent === pi && x.status !== "failed" && x.status !== "canceled").reduce((t, x) => t + x.amount, 0);
    if (seen === o.refunded_cents) continue;
    if (await applyRefund(env, o, await stripeRefunded(env, pi))) fixed++;
  }
  return fixed;
}
async function restockOrder(env, o) {
  const r = await env.DB.prepare("UPDATE orders SET restocked = 1, updated_at = datetime('now') WHERE id = ? AND restocked = 0").bind(o.id).run();
  if (r.meta.changes === 1) await release(env, JSON.parse(o.items_json));
  return r.meta.changes === 1;
}

/* ---------- returns: the buyer asks from devolucion.html ---------- */
async function requestReturn(req, env) {
  const b = await body(req);
  const number = int(String(b.number || "").replace(/\D/g, ""), 0);
  const email = String(b.email || "").trim().toLowerCase();
  const reason = String(b.reason || "").trim().slice(0, 600);
  if (!number || !/^\S+@\S+\.\S+$/.test(email)) throw fail(400, "bad_request", "Enter your order number and the email you used to pay.");
  const o = await env.DB.prepare("SELECT * FROM orders WHERE number = ? AND lower(email) = ? AND status = 'paid'").bind(number, email).first();
  if (!o) throw fail(404, "not_found", "We can't find that order. Check the number and the email you used to pay.");
  if (o.refunded_cents >= (o.total_cents || 0)) throw fail(409, "refunded", "This order has already been refunded.");
  const r = await env.DB.prepare(
    "UPDATE orders SET return_status = 'requested', return_reason = ?, return_at = datetime('now'), updated_at = datetime('now') WHERE id = ? AND return_status IS NULL"
  ).bind(reason, o.id).run();
  if (r.meta.changes === 1) {
    const fresh = await env.DB.prepare("SELECT * FROM orders WHERE id = ?").bind(o.id).first();
    await Promise.allSettled([queueEmail(env, fresh, "return_shop"), queueEmail(env, fresh, "return_buyer")]);
  }
  return json({ ok: true, ref: `#${o.number}`, shipped: o.fulfillment === "shipped", already: r.meta.changes !== 1, emailed: emailOn(env) });
}

/* ---------- private appointments (citas.html) ----------
   The hour is held while the buyer pays and confirmed only by Stripe.
   The address is the secret APPOINTMENT_ADDRESS: never in this repo, never sent before payment. */
const MAX_HOLDS_PER_IP = 2;
const apptOn = env => !!(env.STRIPE_SECRET_KEY && env.APPOINTMENT_ADDRESS);
const apptFee = env => int(env.APPOINTMENT_FEE_CENTS, 2000);
const list = v => String(v || "").split(",").map(x => x.trim()).filter(Boolean);
// 'YYYY-MM-DDTHH:MM' in Madrid, so slots compare as plain text
const madrid = ms => new Date(ms).toLocaleString("sv-SE", { timeZone: "Europe/Madrid" }).slice(0, 16).replace(" ", "T");
function slotText(slot, lang = "en") {
  const [d, t] = slot.split("T");
  const day = new Intl.DateTimeFormat(lang === "es" ? "es-ES" : "en-GB", { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" }).format(new Date(`${d}T00:00:00Z`));
  return `${day}, ${t}`;
}

// Every opening hour from today to the horizon, with its state: free | booked | closed | past
async function calendar(env, noticeHours) {
  const now = Date.now(), from = madrid(now + noticeHours * 3600000), today = madrid(now).slice(0, 10);
  const [{ results: live }, { results: blocks }] = await Promise.all([
    env.DB.prepare("SELECT slot FROM appointments WHERE status IN ('pending', 'paid') AND slot >= ?").bind(today).all(),
    env.DB.prepare("SELECT slot FROM appointment_blocks WHERE slot >= ?").bind(today).all(),
  ]);
  const booked = new Set(live.map(x => x.slot)), closed = new Set(blocks.map(x => x.slot));
  const weekdays = list(env.APPOINTMENT_WEEKDAYS || "1,2,3,4,5,6"), hours = list(env.APPOINTMENT_HOURS || "10:00,11:00,14:00,15:00,16:00,17:00");
  const days = [];
  for (let i = 0; i <= int(env.APPOINTMENT_DAYS_AHEAD, 30); i++) {
    const d = new Date(Date.parse(`${today}T00:00:00Z`) + i * 86400000), date = d.toISOString().slice(0, 10);
    if (!weekdays.includes(String(d.getUTCDay()))) continue;
    days.push({ date, closed: closed.has(date), slots: hours.map(time => {
      const slot = `${date}T${time}`;
      return { slot, time, state: booked.has(slot) ? "booked" : closed.has(date) || closed.has(slot) ? "closed" : slot < from ? "past" : "free" };
    }) });
  }
  return days;
}
const publicCalendar = env => calendar(env, int(env.APPOINTMENT_NOTICE_HOURS, 24));
const findSlot = (days, slot) => days.flatMap(d => d.slots).find(x => x.slot === slot);

async function slots(env) {
  const open = apptOn(env);
  const days = open ? await publicCalendar(env) : [];
  return json({ open, fee: apptFee(env), minutes: int(env.APPOINTMENT_MINUTES, 60),
    days: days.map(d => ({ date: d.date, times: d.slots.filter(x => x.state === "free").map(x => x.time) })) });
}

async function book(req, env) {
  if (!apptOn(env)) throw fail(503, "appointments_closed", "Appointments are not open yet.");
  const b = await body(req);
  const slot = String(b.slot || ""), name = String(b.name || "").replace(/\s+/g, " ").trim().slice(0, 80);
  if (name.length < 2) throw fail(400, "bad_name", "Tell us your name.");
  const taken = () => fail(409, "slot_taken", "That time has just been taken. Pick another one.");
  if (findSlot(await publicCalendar(env), slot)?.state !== "free") throw taken();

  const ipHash = await sha256(`${req.headers.get("CF-Connecting-IP") || "local"}|${env.ADMIN_TOKEN || ""}`);
  const held = await env.DB.prepare(
    `SELECT COUNT(*) AS n FROM appointments WHERE ip_hash = ? AND status = 'pending' AND created_at > datetime('now', '-${HOLD_MINUTES + 5} minutes')`
  ).bind(ipHash).first();
  if (held.n >= MAX_HOLDS_PER_IP) throw fail(429, "too_many_checkouts", "You already have a booking open. Finish it or wait a few minutes.");

  const id = crypto.randomUUID(), fee = apptFee(env), site = siteUrl(env);
  const r = await env.DB.prepare("INSERT INTO appointments (id, slot, name, fee_cents, ip_hash) VALUES (?, ?, ?, ?, ?) ON CONFLICT DO NOTHING")
    .bind(id, slot, name, fee, ipHash).run();
  if (r.meta.changes !== 1) throw taken(); // two people at once: the unique index lets one in

  const title = `Private appointment — ${slotText(slot)}`;
  let session;
  try {
    session = await stripe(env, "POST", "checkout/sessions", {
      mode: "payment",
      submit_type: "book",
      client_reference_id: id,
      "metadata[appointment_id]": id,
      "payment_intent_data[metadata][appointment_id]": id,
      "payment_intent_data[description]": title,
      success_url: `${site}/citas.html?session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${site}/citas.html#book`,
      expires_at: String(Math.floor(Date.now() / 1000) + HOLD_MINUTES * 60 + 60),
      locale: "auto",
      "phone_number_collection[enabled]": "true",
      "line_items[0][quantity]": "1",
      "line_items[0][price_data][currency]": env.CURRENCY || "eur",
      "line_items[0][price_data][unit_amount]": String(fee),
      "line_items[0][price_data][product_data][name]": title,
      "line_items[0][price_data][product_data][description]": "DDD private showroom, Madrid. You'll get the address once you've paid.",
    }, `appointment-${id}`);
  } catch (err) {
    await setAppointment(env, id, "expired");
    throw err;
  }
  await env.DB.prepare("UPDATE appointments SET stripe_session = ? WHERE id = ?").bind(session.id, id).run();
  return json({ id, url: session.url });
}
const setAppointment = (env, id, status) =>
  env.DB.prepare("UPDATE appointments SET status = ?, updated_at = datetime('now') WHERE id = ? AND status = 'pending'").bind(status, id).run();

async function confirmAppointment(env, id, s) {
  const r = await env.DB.prepare(
    "UPDATE appointments SET status = 'paid', email = ?, phone = ?, payment_intent = ?, updated_at = datetime('now') WHERE id = ? AND status = 'pending'"
  ).bind(s.customer_details?.email ?? null, s.customer_details?.phone ?? null, typeof s.payment_intent === "string" ? s.payment_intent : (s.payment_intent?.id ?? null), id).run();
  if (r.meta.changes !== 1) return;
  const a = await env.DB.prepare("SELECT * FROM appointments WHERE id = ?").bind(id).first();
  await Promise.allSettled([queueEmail(env, a, "appt_buyer"), queueEmail(env, a, "appt_shop")]);
}
async function appointmentEvent(env, type, s) {
  const id = s.metadata.appointment_id;
  if (type === "checkout.session.completed" && s.payment_status === "paid") await confirmAppointment(env, id, s);
  if (type === "checkout.session.async_payment_succeeded") await confirmAppointment(env, id, s);
  if (type === "checkout.session.expired" || type === "checkout.session.async_payment_failed") await setAppointment(env, id, "expired");
  if (type === "charge.refunded") await syncAppointmentRefund(env, s.payment_intent);
}
async function syncAppointmentRefund(env, pi) {
  const a = await env.DB.prepare("SELECT id FROM appointments WHERE payment_intent = ?").bind(pi).first();
  if (a) await env.DB.prepare("UPDATE appointments SET refunded_cents = ?, updated_at = datetime('now') WHERE id = ?").bind(await stripeRefunded(env, pi), a.id).run();
}
// Asks Stripe how the payment ended. The hour is only freed once Stripe says nobody can pay for it any more
async function settleAppointment(env, a) {
  let s = await stripe(env, "GET", `checkout/sessions/${a.stripe_session}`);
  if (s.status === "open") s = await stripe(env, "POST", `checkout/sessions/${a.stripe_session}/expire`, {});
  if (s.status === "complete" && s.payment_status === "paid") await confirmAppointment(env, a.id, s);
  else if (s.status === "expired") await setAppointment(env, a.id, "expired");
}
async function releaseAppointment(req, env) {
  const b = await body(req);
  const a = await env.DB.prepare("SELECT * FROM appointments WHERE id = ? AND status = 'pending'").bind(String(b.id || "")).first();
  if (a && a.stripe_session) await settleAppointment(env, a);
  return json({ ok: true });
}
export async function reconcileAppointments(env) {
  if (!env.STRIPE_SECRET_KEY) return;
  const { results } = await env.DB.prepare(
    `SELECT * FROM appointments WHERE status = 'pending' AND created_at < datetime('now', '-${HOLD_MINUTES + 5} minutes') LIMIT 50`
  ).all();
  for (const a of results) {
    try { a.stripe_session ? await settleAppointment(env, a) : await setAppointment(env, a.id, "expired"); }
    catch (err) { console.error("appointment", a.id, err.message); }
  }
}
async function appointment(url, env) {
  const sid = url.searchParams.get("session_id") || "";
  if (!/^cs_[A-Za-z0-9_]+$/.test(sid)) throw fail(400, "bad_session");
  const a = await env.DB.prepare("SELECT * FROM appointments WHERE stripe_session = ?").bind(sid).first();
  if (!a) throw fail(404, "not_found");
  return json({ status: a.status, when: slotText(a.slot), ...(a.status === "paid" ? { address: env.APPOINTMENT_ADDRESS, emailed: emailOn(env) } : {}) });
}

/* ---------- thank-you page ---------- */
async function order(url, env) {
  const sid = url.searchParams.get("session_id") || "";
  if (!/^cs_[A-Za-z0-9_]+$/.test(sid)) throw fail(400, "bad_session");
  const o = await env.DB.prepare("SELECT number, status, items_json, total_cents FROM orders WHERE stripe_session = ?").bind(sid).first();
  if (!o) throw fail(404, "not_found");
  return json({
    ref: `#${o.number}`,
    status: o.status,
    total: o.total_cents,
    items: JSON.parse(o.items_json).map(({ name, size, qty }) => ({ name, size, qty })),
  });
}

/* ---------- emails (only if RESEND_API_KEY is set) ----------
   queueEmail writes the email down and tries to send it at once; the cron retries what failed. */
const emailOn = env => !!(env.RESEND_API_KEY && env.MAIL_FROM);
const MAX_EMAIL_TRIES = 12;

async function sendEmail(env, { to, subject, html, replyTo }, key) {
  if (!to) throw new Error("no recipient");
  const headers = { Authorization: `Bearer ${env.RESEND_API_KEY}`, "Content-Type": "application/json" };
  if (key) headers["Idempotency-Key"] = key;
  const res = await fetch(`${env.RESEND_API_BASE || "https://api.resend.com"}/emails`, { // override only for local tests
    method: "POST",
    headers,
    body: JSON.stringify({ from: env.MAIL_FROM, to: [to], subject, html, reply_to: replyTo || env.SHOP_EMAIL || undefined }),
  });
  if (!res.ok) throw new Error(`${res.status} ${(await res.text()).slice(0, 200)}`);
}
async function queueEmail(env, o, kind, data = null, ref = "") {
  if (!emailOn(env)) return false;
  const key = `${o.id}:${kind}${ref !== "" ? `:${ref}` : ""}`;
  const r = await env.DB.prepare("INSERT OR IGNORE INTO emails (key, order_id, kind, data_json) VALUES (?, ?, ?, ?)")
    .bind(key, o.id, kind, data ? JSON.stringify(data) : null).run();
  if (r.meta.changes !== 1) return false; // already written: sent, or waiting for the cron
  return deliver(env, { key, order_id: o.id, kind, data_json: data ? JSON.stringify(data) : null, attempts: 0 });
}
async function deliver(env, row) {
  try {
    const table = row.kind.startsWith("appt_") ? "appointments" : "orders";
    const o = await env.DB.prepare(`SELECT * FROM ${table} WHERE id = ?`).bind(row.order_id).first();
    await sendEmail(env, EMAILS[row.kind](env, o, row.data_json ? JSON.parse(row.data_json) : {}), row.key);
    await env.DB.prepare("UPDATE emails SET status = 'sent', attempts = attempts + 1, error = NULL, sent_at = datetime('now') WHERE key = ?").bind(row.key).run();
    return true;
  } catch (err) {
    console.error("email", row.kind, err.message);
    await env.DB.prepare("UPDATE emails SET attempts = attempts + 1, error = ?, status = ? WHERE key = ?")
      .bind(err.message.slice(0, 300), row.attempts + 1 >= MAX_EMAIL_TRIES ? "failed" : "pending", row.key).run();
    return false;
  }
}
export async function retryEmails(env) {
  if (!emailOn(env)) return;
  const { results } = await env.DB.prepare("SELECT * FROM emails WHERE status = 'pending' AND created_at < datetime('now', '-1 minutes') ORDER BY created_at LIMIT 10").all();
  for (const row of results) await deliver(env, row);
}

// Email layout: tables + inline styles (Outlook, Gmail), JPG/PNG from assets/email (no WebP in email)
const siteUrl = env => (env.SITE_URL || "").replace(/\/+$/, "");
const F_HEAD = "'Arial Narrow',Impact,'Helvetica Neue',Arial,sans-serif", F_MONO = "'IBM Plex Mono','Courier New',monospace";
const label = t => `<p style="margin:28px 0 8px;font:12px/1.4 ${F_MONO};letter-spacing:.06em;color:#a59d8b">${t}</p>`;
const button = (href, t) => `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:28px 0 0"><tr><td bgcolor="#ede3cc" style="background:#ede3cc"><a href="${escHtml(href)}" style="display:inline-block;padding:14px 20px;font:14px/1 ${F_MONO};color:#0a0d14;text-decoration:none">${t}</a></td></tr></table>`;
const small = t => `<p style="margin:24px 0 0;font-size:13px;line-height:1.5;color:#a59d8b">${t}</p>`;
const link = (href, t) => `<a style="color:#ede3cc" href="${escHtml(href)}">${t}</a>`;

// opts: { lang, hero, preheader }. preheader = the grey line next to the subject in the inbox
function emailShell(env, title, inner, { lang = "en", hero = false, preheader = "" } = {}) {
  const site = siteUrl(env);
  return `<!doctype html><html lang="${lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="color-scheme" content="dark"><meta name="supported-color-schemes" content="dark"><title>${title}</title></head>
<body style="margin:0;padding:0;background:#0a0d14;color:#ede3cc">
  <div style="display:none;max-height:0;overflow:hidden;color:#0a0d14">${preheader}</div>
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" bgcolor="#0a0d14" style="background:#0a0d14"><tr><td align="center" style="padding:24px 12px 48px">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;font-family:'Helvetica Neue',Helvetica,Arial,sans-serif;color:#ede3cc;text-align:left">
      <tr><td align="center" style="padding:0 0 16px"><a href="${site}/"><img src="${site}/assets/apple-touch-icon.png" width="88" height="88" alt="DESTROY DAT DENIM" style="display:block;border:0;color:#ede3cc"></a></td></tr>
      ${hero ? `<tr><td><img src="${site}/assets/email/hero.jpg" width="560" alt="The Muji Set" style="display:block;width:100%;max-width:560px;height:auto;border:0"></td></tr>` : ""}
      <tr><td style="padding:28px 8px 0">
        <h1 style="margin:0 0 16px;font-family:${F_HEAD};font-size:44px;line-height:.95;font-weight:900;text-transform:uppercase;color:#ede3cc">${title}</h1>
        ${inner}
      </td></tr>
      <tr><td style="padding:40px 8px 0"><p style="margin:0;padding:16px 0 0;border-top:1px solid #2a2f3a;font:12px/1.7 ${F_MONO};color:#a59d8b">DESTROY DAT DENIM — Madrid<br>${link(`${site}/`, "destroydatdenim.com")}</p></td></tr>
    </table>
  </td></tr></table>
</body></html>`;
}
const PHOTOS = { P01: "P01.jpg", P02: "P02.jpg" }; // assets/email
function itemsTable(env, o, lang = "en") {
  const cell = "padding:12px 0;border-bottom:1px solid #2a2f3a;vertical-align:middle";
  const rows = JSON.parse(o.items_json).map(it => {
    const img = PHOTOS[it.code || String(it.sku || "").split("-")[0]];
    return `<tr><td width="76" style="${cell}">${img ? `<img src="${siteUrl(env)}/assets/email/${img}" width="64" height="96" alt="" style="display:block;border:0">` : ""}</td>
      <td style="${cell};font-size:15px;line-height:1.5"><b>${escHtml(it.name)}</b><br><span style="font:12px/1.5 ${F_MONO};color:#a59d8b">${lang === "es" ? "TALLA" : "SIZE"} ${escHtml(it.size)} · ×${it.qty}</span></td>
      <td align="right" style="${cell};font-size:15px;white-space:nowrap">${money((it.full_cents ?? it.price_cents) * it.qty)}</td></tr>`;
  }).join("");
  const line = (t, v, big) => `<tr><td colspan="2" style="padding:${big ? "8px 0 0" : "12px 0 0"};font-size:${big ? 18 : 14}px${big ? ";font-weight:bold" : ";color:#a59d8b"}">${t}</td><td align="right" style="padding:${big ? "8px 0 0" : "12px 0 0"};font-size:${big ? 18 : 14}px;white-space:nowrap${big ? ";font-weight:bold" : ";color:#a59d8b"}">${v}</td></tr>`;
  const ship = o.total_cents == null ? null : o.total_cents - o.subtotal_cents;
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:20px 0 0;color:#ede3cc">${rows}
    ${o.discount_code ? line(`${lang === "es" ? "Código" : "Code"} ${escHtml(o.discount_code)}`, `−${money(o.discount_cents)}`) : ""}${ship > 0 ? line(lang === "es" ? "Envío" : "Shipping", money(ship)) : ""}${line("Total", money(o.total_cents ?? o.subtotal_cents), true)}</table>`;
}
function countryName(code, lang) { try { return new Intl.DisplayNames([lang], { type: "region" }).of(code) || code; } catch { return code; } }
function addressBlock(o, lang = "en") {
  const s = o.shipping_json ? JSON.parse(o.shipping_json) : null;
  if (!s) return "";
  const a = s.address || {};
  return `<p style="margin:0;font-size:15px;line-height:1.55">${escHtml(s.name)}<br>${escHtml(a.line1)}${a.line2 ? `<br>${escHtml(a.line2)}` : ""}<br>${escHtml(a.postal_code)} ${escHtml(a.city)}${a.state ? `, ${escHtml(a.state)}` : ""}<br>${escHtml(countryName(a.country, lang))}${s.phone ? `<br>${escHtml(s.phone)}` : ""}</p>`;
}
const P = t => `<p style="margin:0 0 12px;font-size:16px;line-height:1.55">${t}</p>`;
const returnUrl = env => `${siteUrl(env)}/devolucion.html`;
const panelButton = env => button(`${siteUrl(env)}/admin.html`, "ABRIR EL PANEL →");
const ES = { lang: "es" };

const when = (a, lang) => `<p style="margin:0;font-size:22px;line-height:1.3;font-weight:bold">${slotText(a.slot, lang)}</p>`;
const showroom = env => `${label("ADDRESS")}<p style="margin:0 0 8px;font-size:16px;line-height:1.55">${escHtml(env.APPOINTMENT_ADDRESS)}</p><p style="margin:0;font-size:14px">${link(`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(env.APPOINTMENT_ADDRESS)}`, "Open in Maps")}</p>`;

const EMAILS = {
appt_buyer: (env, a) => ({
  to: a.email,
  subject: `DDD — your private appointment, ${slotText(a.slot)}`,
  html: emailShell(env, "See you in Madrid", `${P(`${escHtml(a.name)}, your appointment is confirmed.`)}${label("WHEN")}${when(a)}${showroom(env)}
    ${small("The showroom is private. Please keep the address to yourself.<br>Need to change something? Just reply to this email.")}`, { preheader: "Your appointment is confirmed. The address is inside." }),
}),
appt_moved: (env, a) => ({
  to: a.email,
  subject: `DDD — your appointment has moved to ${slotText(a.slot)}`,
  html: emailShell(env, "New time", `${P(`${escHtml(a.name)}, we've moved your appointment.`)}${label("WHEN")}${when(a)}${showroom(env)}${small("Doesn't work for you? Just reply to this email.")}`),
}),
appt_cancelled: (env, a, d) => ({
  to: a.email,
  subject: "DDD — your appointment is cancelled",
  html: emailShell(env, "Appointment cancelled", `${P(`${escHtml(a.name)}, your appointment on <b>${slotText(a.slot)}</b> is cancelled.`)}
    ${d.amount > 0 ? P(`We've refunded <b>${money(d.amount)}</b> to the payment method you used. Banks usually take 5 to 10 days to show it.`) : ""}${small("Questions? Just reply to this email.")}`),
}),
appt_shop: (env, a) => ({
  to: env.SHOP_EMAIL,
  subject: `Nueva cita — ${slotText(a.slot, "es")}`,
  html: emailShell(env, "Nueva cita", `${when(a, "es")}${label("CLIENTE")}<p style="margin:0;font-size:16px;line-height:1.55">${escHtml(a.name)}<br>${escHtml(a.email)}${a.phone ? `<br>${escHtml(a.phone)}` : ""}</p>${label("RESERVA")}<p style="margin:0;font-size:16px">${money(a.fee_cents)} pagados</p>${panelButton(env)}`, ES),
  replyTo: a.email,
}),
order_shop: (env, o) => ({
  to: env.SHOP_EMAIL,
  subject: `Nuevo pedido #${o.number} — ${money(o.total_cents)}`,
  html: emailShell(env, `Pedido #${o.number}`, `${zoneMismatch(o) ? `<p style="margin:0 0 12px;padding:12px;border-left:3px solid #c55a2b;font-size:15px;line-height:1.5"><b>Ojo:</b> la dirección es de Canarias, Ceuta o Melilla pero pagó el envío de 5 € (península). Faltan 10 € de envío.</p>` : ""}
    ${itemsTable(env, o, "es")}${label("ENVIAR A")}${addressBlock(o, "es")}${label("CORREO DEL CLIENTE")}<p style="margin:0;font-size:15px">${escHtml(o.email)}</p>${panelButton(env)}`, ES),
  replyTo: o.email,
}),
order_buyer: (env, o) => ({
  to: o.email,
  subject: `DDD — order #${o.number} confirmed`,
  html: emailShell(env, "Thank you", `${P(`Your order <b>#${o.number}</b> is confirmed. It's a pre-order: delivery takes 1–2 weeks. We'll email you when it ships.`)}
    ${itemsTable(env, o)}${label("SHIPPING TO")}${addressBlock(o)}${small(`Changed your mind? ${link(returnUrl(env), "Return or cancel your order")}.<br>Questions? Just reply to this email.`)}`,
    { hero: true, preheader: `Order #${o.number} is confirmed. Delivery in 1–2 weeks.` }),
}),
shipped: (env, o) => ({
  to: o.email,
  subject: `DDD — order #${o.number} is on its way`,
  html: emailShell(env, "On its way", `${P(`Your order <b>#${o.number}</b> has shipped${o.carrier ? ` with ${escHtml(o.carrier)}` : ""}.`)}
    ${o.tracking ? `${label("TRACKING NUMBER")}<p style="margin:0;font:18px/1.4 ${F_MONO}">${escHtml(o.tracking)}</p>` : ""}
    ${itemsTable(env, o)}${label("SHIPPING TO")}${addressBlock(o)}${small(`You have 14 days from delivery to return it, for free. ${link(returnUrl(env), "Start a return")}.`)}`,
    { hero: true, preheader: `Order #${o.number} has shipped.` }),
}),
refund_buyer: (env, o, d) => ({
  to: o.email,
  subject: `DDD — refund for order #${o.number}`,
  html: emailShell(env, "Refund on its way", `${P(`We've refunded <b>${money(d.amount)}</b> of your order <b>#${o.number}</b> to the payment method you used.`)}${P("Banks usually take 5 to 10 days to show it.")}${small("Questions? Just reply to this email.")}`),
}),
refund_shop: (env, o, d) => ({
  to: env.SHOP_EMAIL,
  subject: `Reembolso del pedido #${o.number} — ${money(d.amount)}`,
  html: emailShell(env, `Reembolso #${o.number}`, `${P(`Se han devuelto <b>${money(d.amount)}</b> a ${escHtml(o.email)}${d.full ? " (pedido completo)." : `. Total devuelto: ${money(d.total)} de ${money(o.total_cents)}.`}`)}${o.fulfillment !== "shipped" && d.full ? P("<b>No lo envíes:</b> este pedido aún no había salido.") : ""}${itemsTable(env, o, "es")}${panelButton(env)}`, ES),
  replyTo: o.email,
}),
refund_failed_shop: (env, o, d) => ({
  to: env.SHOP_EMAIL,
  subject: `⚠ Ha fallado un reembolso del pedido #${o.number}`,
  html: emailShell(env, `Reembolso fallido #${o.number}`, `${P(`El banco del cliente ha rechazado ${money(-d.amount)}. Mira el pago en Stripe y habla con el cliente (${escHtml(o.email)}).`)}${panelButton(env)}`, ES),
  replyTo: o.email,
}),
return_shop: (env, o) => ({
  to: env.SHOP_EMAIL,
  subject: `${o.fulfillment === "shipped" ? "Devolución" : "Cancelación"} solicitada — pedido #${o.number}`,
  html: emailShell(env, `${o.fulfillment === "shipped" ? "Devolución" : "Cancelación"} #${o.number}`, `${P(o.fulfillment === "shipped" ? "El cliente quiere devolver este pedido. Mándale la etiqueta o recogida (la devolución la paga la marca) y reembólsalo cuando llegue: el plazo máximo son 14 días." : "El cliente quiere cancelar este pedido antes de que salga. <b>No lo envíes</b> y reembólsalo.")}
    ${o.return_reason ? P(`Motivo: ${escHtml(o.return_reason)}`) : ""}${itemsTable(env, o, "es")}${label("CORREO DEL CLIENTE")}<p style="margin:0;font-size:15px">${escHtml(o.email)}</p>${panelButton(env)}`, ES),
  replyTo: o.email,
}),
return_buyer: (env, o) => ({
  to: o.email,
  subject: `DDD — we got your request for order #${o.number}`,
  html: emailShell(env, o.fulfillment === "shipped" ? "Return requested" : "Cancellation requested", `${P(`We received your request for order <b>#${o.number}</b> on ${escHtml(o.return_at)} UTC.`)}
    ${o.fulfillment === "shipped" ? `${P("Returns are free. We'll write to you with how to send it back. Keep the piece unworn, with its tags.")}${env.RETURN_ADDRESS ? `${label("RETURN ADDRESS")}${P(escHtml(env.RETURN_ADDRESS))}` : ""}` : P("It hasn't shipped yet, so there's nothing to send back.")}
    ${P("You'll get another email when we refund you, within 14 days.")}${itemsTable(env, o)}`),
}),
};

/* ---------- admin ---------- */
async function adminOrders(url, env) {
  const status = url.searchParams.get("status") || "paid";
  const where = status === "all" ? "status != 'cancelled'" : "status = ?";
  const stmt = env.DB.prepare(
    `SELECT id, number, status, fulfillment, carrier, tracking, shipped_at, email, items_json, subtotal_cents, total_cents, shipping_json, zone, created_at, discount_code, discount_cents,
            refunded_cents, refunded_at, restocked, return_status, return_reason, return_at,
            (SELECT COUNT(*) FROM emails e WHERE e.order_id = orders.id AND e.status != 'sent' AND e.attempts > 0) AS emails_failing
       FROM orders WHERE ${where} ORDER BY created_at DESC LIMIT 200`
  );
  const { results } = await (status === "all" ? stmt : stmt.bind(status)).all();
  return json(results.map(({ items_json, shipping_json, ...o }) => ({
    ...o, items: JSON.parse(items_json), shipping: shipping_json ? JSON.parse(shipping_json) : null,
    shipping_short: zoneMismatch({ ...o, shipping_json }), // paid 5 € but lives in Canarias / Ceuta / Melilla
  })));
}

async function adminShip(req, env) {
  const b = await body(req);
  const o = await env.DB.prepare("SELECT * FROM orders WHERE id = ?").bind(String(b.id || "")).first();
  if (!o) throw fail(404, "not_found", "Unknown order");
  if (o.status !== "paid") throw fail(409, "not_paid", "Only paid orders can be shipped");
  if (o.refunded_cents > 0 && o.refunded_cents >= (o.total_cents || 0)) throw fail(409, "refunded", "Este pedido está reembolsado: no lo envíes");
  const carrier = String(b.carrier || "").slice(0, 60), tracking = String(b.tracking || "").slice(0, 120);
  await env.DB.prepare(
    "UPDATE orders SET fulfillment = 'shipped', carrier = ?, tracking = ?, shipped_at = datetime('now'), updated_at = datetime('now') WHERE id = ?"
  ).bind(carrier, tracking, o.id).run();
  const first = o.fulfillment !== "shipped";
  const emailed = first ? await queueEmail(env, o, "shipped") : false;
  return json({ ok: true, emailed });
}

async function paidOrder(b, env) {
  const o = await env.DB.prepare("SELECT * FROM orders WHERE id = ?").bind(String(b.id || "")).first();
  if (!o) throw fail(404, "not_found", "Pedido desconocido");
  if (o.status !== "paid") throw fail(409, "not_paid", "Este pedido no está pagado");
  return o;
}

// Stripe refund with errors the panel can show. The key changes every 5 min so a failed refund can be retried
async function createRefund(env, pi, amount, meta, key) {
  try {
    await stripe(env, "POST", "refunds", { payment_intent: pi, amount: String(amount), reason: "requested_by_customer", ...meta }, `${key}-${Math.floor(Date.now() / 300000)}`);
  } catch (err) {
    if (err.stripeStatus === 401 || err.stripeStatus === 403) throw fail(409, "refund_not_allowed", "La clave de Stripe no permite reembolsar desde aquí. Hazlo en Stripe: el panel se actualiza solo en unos 15 minutos.");
    if (err.stripeCode === "charge_already_refunded") throw fail(409, "already_refunded", "Ya estaba reembolsado en Stripe. Recarga el panel.");
    if (err.stripeStatus === 400 || err.stripeStatus === 402) throw fail(409, "refund_failed", "Stripe no ha aceptado el reembolso (puede que falte saldo). Míralo en Stripe.");
    throw err;
  }
}

async function adminRefund(req, env) {
  const b = await body(req);
  const o = await paidOrder(b, env);
  const amount = int(b.amount_cents, 0), left = (o.total_cents || 0) - o.refunded_cents;
  // the panel says what it was showing: a second click or an old tab can't refund twice
  if (int(b.refunded_cents, -1) !== o.refunded_cents) throw fail(409, "stale", "El pedido ha cambiado. Recarga el panel y míralo otra vez.");
  if (amount < 1 || amount > left) throw fail(400, "bad_amount", `El importe tiene que estar entre 0,01 € y ${money(left)}`);
  const pi = await paymentIntentOf(env, o);
  try {
    await createRefund(env, pi, amount, { "metadata[order_id]": o.id }, `refund-${o.id}-${o.refunded_cents}-${amount}`);
  } catch (err) {
    if (err.code === "already_refunded") await applyRefund(env, o, await stripeRefunded(env, pi));
    throw err;
  }
  await applyRefund(env, o, await stripeRefunded(env, pi));
  if (b.restock) await restockOrder(env, o);
  return json({ ok: true, emailed: emailOn(env) });
}

async function adminRestock(req, env) {
  const o = await paidOrder(await body(req), env);
  if (!(await restockOrder(env, o))) throw fail(409, "restocked", "Estas prendas ya se sumaron al stock");
  return json({ ok: true });
}

async function adminReturnClose(req, env) {
  const o = await paidOrder(await body(req), env);
  await env.DB.prepare("UPDATE orders SET return_status = 'closed', updated_at = datetime('now') WHERE id = ? AND return_status = 'requested'").bind(o.id).run();
  return json({ ok: true });
}

async function adminDiscounts(env) {
  const { results } = await env.DB.prepare(
    `SELECT d.*, p.name AS product_name,
            (SELECT COUNT(*) FROM orders o WHERE o.discount_code = d.code AND o.status = 'paid') AS uses,
            (SELECT COALESCE(SUM(discount_cents), 0) FROM orders o WHERE o.discount_code = d.code AND o.status = 'paid') AS given_cents
       FROM discounts d LEFT JOIN products p ON p.code = d.product_code ORDER BY d.created_at DESC, d.code`
  ).all();
  return json(results);
}
async function adminDiscountCreate(req, env) {
  const b = await body(req), bad = m => fail(400, "bad_request", m);
  const code = String(b.code || "").trim().toUpperCase(), value = Number(b.value);
  if (!/^[A-Z0-9_-]{3,30}$/.test(code)) throw bad("El código lleva de 3 a 30 letras o números, sin espacios, tildes ni ñ.");
  if (!["percent", "fixed"].includes(b.kind) || !Number.isInteger(value) || value < 1 || value > (b.kind === "percent" ? 100 : 1000000)) throw bad(b.kind === "percent" ? "El porcentaje va de 1 a 100, sin decimales." : "Revisa el importe del descuento.");
  if (!["all", "product", "min"].includes(b.scope)) throw bad("Elige a qué se aplica.");
  const product = b.scope === "product" ? String(b.product_code || "") : null, min = b.scope === "min" ? int(b.min_cents, 0) : 0;
  if (b.scope === "min" && min < 1) throw bad("Escribe a partir de qué importe funciona.");
  if (product !== null && !(await env.DB.prepare("SELECT 1 FROM products WHERE code = ?").bind(product).first())) throw bad("Elige el producto.");
  const r = await env.DB.prepare("INSERT OR IGNORE INTO discounts (code, kind, value, scope, product_code, min_cents) VALUES (?, ?, ?, ?, ?, ?)")
    .bind(code, b.kind, value, b.scope, product, min).run();
  if (r.meta.changes !== 1) throw fail(409, "exists", `Ya existe el código ${code}.`);
  return json({ code });
}
async function adminDiscountActive(req, env) {
  const b = await body(req);
  const r = await env.DB.prepare("UPDATE discounts SET active = ? WHERE code = ?").bind(b.active ? 1 : 0, String(b.code || "")).run();
  if (r.meta.changes !== 1) throw fail(404, "not_found", "Ese código ya no existe. Recarga el panel.");
  return json({ ok: true });
}
async function adminDiscountDelete(req, env) {
  const code = String((await body(req)).code || "");
  const r = await env.DB.prepare("DELETE FROM discounts WHERE code = ?1 AND NOT EXISTS (SELECT 1 FROM orders WHERE discount_code = ?1 AND status IN ('paid', 'pending'))").bind(code).run();
  if (r.meta.changes !== 1) throw fail(409, "used", "Este código ya se ha usado: apágalo en vez de borrarlo.");
  return json({ ok: true });
}

async function adminAppointments(env) {
  const { results } = await env.DB.prepare(
    `SELECT id, slot, name, email, phone, fee_cents, refunded_cents,
            (SELECT COUNT(*) FROM emails e WHERE e.order_id = appointments.id AND e.status != 'sent' AND e.attempts > 0) AS emails_failing
       FROM appointments WHERE status = 'paid' ORDER BY slot DESC LIMIT 200`
  ).all();
  const now = madrid(Date.now() - 3600000); // still listed as upcoming while it is happening
  return json({ open: apptOn(env), upcoming: results.filter(a => a.slot >= now).reverse(), past: results.filter(a => a.slot < now), days: await calendar(env, 0) });
}
async function paidAppointment(b, env) {
  const a = await env.DB.prepare("SELECT * FROM appointments WHERE id = ? AND status = 'paid'").bind(String(b.id || "")).first();
  if (!a) throw fail(404, "not_found", "Esta cita ya no está activa. Recarga el panel.");
  return a;
}
async function adminAppointmentCancel(req, env) {
  const b = await body(req), a = await paidAppointment(b, env);
  const left = a.fee_cents - a.refunded_cents;
  let amount = 0;
  if (b.refund && left > 0) {
    if (!a.payment_intent) throw fail(409, "no_payment", "No encuentro el pago de esta cita. Míralo en Stripe.");
    try { await createRefund(env, a.payment_intent, left, { "metadata[appointment_id]": a.id }, `refund-appointment-${a.id}`); }
    catch (err) { if (err.code !== "already_refunded") throw err; }
    amount = left;
  }
  const r = await env.DB.prepare("UPDATE appointments SET status = 'cancelled', refunded_cents = MAX(refunded_cents, ?), updated_at = datetime('now') WHERE id = ? AND status = 'paid'").bind(a.refunded_cents + amount, a.id).run();
  if (r.meta.changes === 1 && amount) await syncAppointmentRefund(env, a.payment_intent).catch(err => console.error(err.message));
  return json({ ok: true, emailed: r.meta.changes === 1 && await queueEmail(env, a, "appt_cancelled", { amount }) });
}
async function adminAppointmentMove(req, env) {
  const b = await body(req), a = await paidAppointment(b, env), slot = String(b.slot || "");
  const free = findSlot(await calendar(env, 0), slot)?.state === "free";
  const r = free && await env.DB.prepare("UPDATE OR IGNORE appointments SET slot = ?, updated_at = datetime('now') WHERE id = ? AND status = 'paid'").bind(slot, a.id).run();
  if (!r || r.meta.changes !== 1) throw fail(409, "slot_taken", "Esa hora ya no está libre. Elige otra.");
  return json({ ok: true, emailed: await queueEmail(env, a, "appt_moved", null, Date.now()) });
}
async function adminAppointmentBlock(req, env) {
  const b = await body(req), slot = String(b.slot || "");
  if (!/^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2})?$/.test(slot)) throw fail(400, "bad_request", "Fecha no válida");
  await env.DB.prepare(b.closed ? "INSERT OR IGNORE INTO appointment_blocks (slot) VALUES (?)" : "DELETE FROM appointment_blocks WHERE slot = ?").bind(slot).run();
  return json({ ok: true });
}

async function adminTestEmail(env) {
  if (!emailOn(env)) throw fail(409, "email_off", "Los correos aún no están activados (falta la clave de Resend)");
  try {
    await sendEmail(env, { to: env.SHOP_EMAIL, subject: "DDD — correo de prueba", html: emailShell(env, "Funciona", P("Los correos automáticos de la tienda están activos."), { lang: "es", hero: true }) });
  } catch (err) { throw fail(409, "email_failed", `Resend ha rechazado el correo: ${err.message}`); }
  return json({ ok: true, to: env.SHOP_EMAIL });
}

async function adminCatalog(env) {
  const { results: prods } = await env.DB.prepare("SELECT * FROM products ORDER BY sort").all();
  const { results: vars } = await env.DB.prepare("SELECT * FROM variants ORDER BY sort").all();
  const { results: held } = await env.DB.prepare("SELECT items_json FROM orders WHERE status = 'pending'").all();
  const holding = {};
  held.forEach(o => JSON.parse(o.items_json).forEach(it => { holding[it.sku] = (holding[it.sku] || 0) + it.qty; }));
  // sold = units people keep; to_ship = the ones still to make / send
  const { results: paid } = await env.DB.prepare("SELECT items_json, fulfillment, restocked, refunded_cents, total_cents FROM orders WHERE status = 'paid'").all();
  const sold = {}, toShip = {};
  for (const o of paid) {
    if (o.restocked || (o.refunded_cents > 0 && o.refunded_cents >= (o.total_cents || 0))) continue;
    for (const it of JSON.parse(o.items_json)) {
      sold[it.sku] = (sold[it.sku] || 0) + it.qty;
      if (o.fulfillment !== "shipped") toShip[it.sku] = (toShip[it.sku] || 0) + it.qty;
    }
  }
  return json(prods.map(p => ({ ...p, variants: vars.filter(v => v.product_code === p.code).map(v => ({ ...v, held: holding[v.sku] || 0, sold: sold[v.sku] || 0, to_ship: toShip[v.sku] || 0 })) })));
}

async function adminStock(req, env) {
  const b = await body(req);
  const stock = int(b.stock, -1);
  if (!b.sku || stock < 0 || stock > 9999) throw fail(400, "bad_request", "Need { sku, stock 0–9999 }");
  const was = b.was === undefined ? null : int(b.was, -1);
  const r = await env.DB.prepare("UPDATE variants SET stock = ?1 WHERE sku = ?2 AND (?3 IS NULL OR stock = ?3)").bind(stock, String(b.sku), was).run();
  if (r.meta.changes !== 1) {
    const v = await env.DB.prepare("SELECT size FROM variants WHERE sku = ?").bind(String(b.sku)).first();
    if (!v) throw fail(404, "not_found", "Unknown size");
    throw fail(409, "stale", `El stock de la talla ${v.size} ha cambiado mientras editabas (alguien ha comprado). Míralo otra vez.`);
  }
  return json({ sku: b.sku, stock });
}

async function adminProduct(req, env) {
  const b = await body(req);
  const p = await env.DB.prepare("SELECT * FROM products WHERE code = ?").bind(String(b.code || "")).first();
  if (!p) throw fail(404, "not_found", "Unknown product");
  const price = b.price_cents === undefined ? p.price_cents : int(b.price_cents, -1);
  if (price < 50 || price > 10000000) throw fail(400, "bad_price", "Price must be at least 0.50");
  const active = b.active === undefined ? p.active : (b.active ? 1 : 0);
  const name = b.name === undefined ? p.name : String(b.name).trim().slice(0, 120) || p.name;
  await env.DB.prepare("UPDATE products SET price_cents = ?, active = ?, name = ? WHERE code = ?").bind(price, active, name, p.code).run();
  return json({ code: p.code, price_cents: price, active, name });
}

async function adminVariant(req, env) {
  const b = await body(req);
  const code = String(b.code || ""), size = String(b.size || "").trim().toUpperCase().slice(0, 12);
  const stock = int(b.stock, 0);
  if (!size || !/^[A-Z0-9/.-]+$/.test(size)) throw fail(400, "bad_size", "Size: letters/numbers only");
  const p = await env.DB.prepare("SELECT code FROM products WHERE code = ?").bind(code).first();
  if (!p) throw fail(404, "not_found", "Unknown product");
  const sku = `${code}-${size.replace(/[^A-Z0-9]/g, "")}`;
  const next = await env.DB.prepare("SELECT COALESCE(MAX(sort), 0) + 1 AS s FROM variants WHERE product_code = ?").bind(code).first();
  const r = await env.DB.prepare("INSERT OR IGNORE INTO variants (sku, product_code, size, stock, sort) VALUES (?, ?, ?, ?, ?)")
    .bind(sku, code, size, Math.max(0, stock), next.s).run();
  if (r.meta.changes !== 1) throw fail(409, "exists", "That size already exists");
  return json({ sku, size, stock });
}
