/* =========================================================
   DDD shop API — Cloudflare Worker + D1 + Stripe Checkout
   ---------------------------------------------------------
   GET  /api/products            catalogue + which sizes are available
   POST /api/checkout            { items:[{sku,qty}], zone:"ES"|"EU" } → { url }
   POST /api/webhook             Stripe events (signature checked)
   GET  /api/order?session_id=   status for the thank-you page
   GET  /api/admin/orders        (Bearer ADMIN_TOKEN) latest orders
   POST /api/admin/stock         (Bearer ADMIN_TOKEN) { sku, stock }
   Prices always come from D1, never from the browser.
   ========================================================= */

const MAX_QTY = 5;               // per line
const HOLD_MINUTES = 30;         // Stripe's minimum session lifetime; stock is held meanwhile

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    const cors = corsHeaders(req, env);
    if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });

    try {
      let res;
      const route = `${req.method} ${url.pathname.replace(/\/+$/, "")}`;
      switch (route) {
        case "GET /api/products":      res = await products(env); break;
        case "POST /api/checkout":     res = await checkout(req, env); break;
        case "POST /api/webhook":      return await webhook(req, env); // server to server, no CORS
        case "GET /api/order":         res = await order(url, env); break;
        case "GET /api/admin/orders":  res = await adminOrders(req, env); break;
        case "POST /api/admin/stock":  res = await adminStock(req, env); break;
        case "GET /api/health":        res = json({ ok: true }); break;
        default:                       res = json({ error: "not_found" }, 404);
      }
      for (const [k, v] of Object.entries(cors)) res.headers.set(k, v);
      return res;
    } catch (err) {
      console.error(err);
      const status = err.status || 500;
      return json({ error: err.code || "server_error", message: status < 500 ? err.message : undefined }, status, cors);
    }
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
function requireAdmin(req, env) {
  const token = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
  if (!env.ADMIN_TOKEN || !timingSafeEqual(token, env.ADMIN_TOKEN)) throw fail(401, "unauthorized");
}
function timingSafeEqual(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
const int = (v, d = 0) => (Number.isFinite(parseInt(v, 10)) ? parseInt(v, 10) : d);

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
    products: prods.map(p => ({
      code: p.code,
      name: p.name,
      price: p.price_cents,
      variants: vars.filter(v => v.product_code === p.code).map(v => ({ sku: v.sku, size: v.size, available: v.stock > 0 })),
    })),
  });
}

function shippingConfig(env) {
  const all = (env.SHIP_COUNTRIES || "ES").split(",").map(s => s.trim().toUpperCase()).filter(Boolean);
  return {
    zones: {
      ES: { countries: ["ES"], cents: int(env.SHIPPING_ES_CENTS, 0) },
      EU: { countries: all.filter(c => c !== "ES"), cents: int(env.SHIPPING_EU_CENTS, 0) },
    },
    freeFrom: int(env.SHIPPING_FREE_FROM_CENTS, 0), // 0 = never free
  };
}

/* ---------- checkout ---------- */
async function checkout(req, env) {
  if (!env.STRIPE_SECRET_KEY) throw fail(503, "stripe_not_configured", "Stripe key missing");
  const body = await req.json().catch(() => null);
  if (!body || !Array.isArray(body.items) || !body.items.length) throw fail(400, "empty_cart", "Cart is empty");

  // merge duplicated SKUs and validate quantities
  const wanted = new Map();
  for (const it of body.items.slice(0, 20)) {
    const sku = String(it.sku || "");
    const qty = int(it.qty, 0);
    if (!sku || qty < 1) continue;
    wanted.set(sku, Math.min(MAX_QTY, (wanted.get(sku) || 0) + qty));
  }
  if (!wanted.size) throw fail(400, "empty_cart", "Cart is empty");

  const ship = shippingConfig(env);
  const zone = ship.zones[body.zone] ? body.zone : "ES";
  if (!ship.zones[zone].countries.length) throw fail(400, "zone_unavailable", "We don't ship there yet");

  // read prices from D1
  const skus = [...wanted.keys()];
  const { results: rows } = await env.DB.prepare(
    `SELECT v.sku, v.size, v.stock, p.name, p.price_cents FROM variants v
       JOIN products p ON p.code = v.product_code
      WHERE p.active = 1 AND v.sku IN (${skus.map(() => "?").join(",")})`
  ).bind(...skus).all();
  const bySku = new Map(rows.map(r => [r.sku, r]));
  const items = skus.map(sku => {
    const r = bySku.get(sku);
    if (!r) throw fail(409, "unavailable", `${sku} is no longer available`);
    return { sku, name: r.name, size: r.size, qty: wanted.get(sku), price_cents: r.price_cents };
  });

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
  const subtotal = items.reduce((s, it) => s + it.price_cents * it.qty, 0);
  await env.DB.prepare("INSERT INTO orders (id, items_json, subtotal_cents) VALUES (?, ?, ?)")
    .bind(orderId, JSON.stringify(items), subtotal).run();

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
    "shipping_options[0][shipping_rate_data][display_name]": zone === "ES" ? "Shipping — Spain" : "Shipping — EU",
    "shipping_options[0][shipping_rate_data][fixed_amount][amount]": String(shipCents),
    "shipping_options[0][shipping_rate_data][fixed_amount][currency]": currency,
  };
  ship.zones[zone].countries.forEach((c, i) => { params[`shipping_address_collection[allowed_countries][${i}]`] = c; });
  items.forEach((it, i) => {
    params[`line_items[${i}][quantity]`] = String(it.qty);
    params[`line_items[${i}][price_data][currency]`] = currency;
    params[`line_items[${i}][price_data][unit_amount]`] = String(it.price_cents);
    params[`line_items[${i}][price_data][product_data][name]`] = `${it.name} — ${it.size}`;
    params[`line_items[${i}][price_data][product_data][metadata][sku]`] = it.sku;
  });
  // Payment methods (card, Apple Pay, Google Pay) are chosen in the Stripe Dashboard, not here.

  let session;
  try {
    session = await stripe(env, "POST", "checkout/sessions", params, `checkout-${orderId}`);
  } catch (err) {
    await release(env, items);
    await env.DB.prepare("UPDATE orders SET status = 'cancelled', updated_at = datetime('now') WHERE id = ?").bind(orderId).run();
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
    throw fail(502, "stripe_error", "Payment provider error");
  }
  return data;
}

/* ---------- webhook ---------- */
async function webhook(req, env) {
  const raw = await req.text();
  const ok = await verifyStripeSignature(raw, req.headers.get("Stripe-Signature") || "", env.STRIPE_WEBHOOK_SECRET);
  if (!ok) return json({ error: "bad_signature" }, 400);

  const event = JSON.parse(raw);
  const s = event.data && event.data.object;
  const orderId = s && (s.client_reference_id || (s.metadata && s.metadata.order_id));
  if (!orderId) return json({ received: true });

  const ord = await env.DB.prepare("SELECT * FROM orders WHERE id = ?").bind(orderId).first();
  if (!ord) return json({ received: true });

  switch (event.type) {
    case "checkout.session.completed":
    case "checkout.session.async_payment_succeeded": {
      if (s.payment_status !== "paid" && event.type === "checkout.session.completed") break; // wait for async
      if (ord.status === "paid") break;
      if (ord.status === "expired" || ord.status === "cancelled") {
        // stock was already released; take it again (may go to 0, never below)
        await env.DB.batch(JSON.parse(ord.items_json).map(it =>
          env.DB.prepare("UPDATE variants SET stock = MAX(0, stock - ?) WHERE sku = ?").bind(it.qty, it.sku)));
      }
      const shipping = s.collected_information?.shipping_details || s.shipping_details || null;
      await env.DB.prepare(
        "UPDATE orders SET status = 'paid', total_cents = ?, email = ?, shipping_json = ?, updated_at = datetime('now') WHERE id = ?"
      ).bind(s.amount_total ?? null, s.customer_details?.email ?? null, shipping ? JSON.stringify({ ...shipping, phone: s.customer_details?.phone ?? null }) : null, orderId).run();
      break;
    }
    case "checkout.session.expired":
    case "checkout.session.async_payment_failed": {
      if (ord.status !== "pending") break;
      await release(env, JSON.parse(ord.items_json));
      await env.DB.prepare("UPDATE orders SET status = 'expired', updated_at = datetime('now') WHERE id = ?").bind(orderId).run();
      break;
    }
  }
  return json({ received: true });
}

// Stripe-Signature: t=timestamp,v1=hex(HMAC_SHA256(secret, `${t}.${body}`))
export async function verifyStripeSignature(payload, header, secret, toleranceSec = 300) {
  if (!secret || !header) return false;
  const parts = {};
  const sigs = [];
  for (const kv of header.split(",")) {
    const [k, v] = kv.split("=");
    if (k === "t") parts.t = v;
    if (k === "v1") sigs.push(v);
  }
  const t = int(parts.t, 0);
  if (!t || !sigs.length || Math.abs(Date.now() / 1000 - t) > toleranceSec) return false;
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${t}.${payload}`));
  const hex = [...new Uint8Array(mac)].map(b => b.toString(16).padStart(2, "0")).join("");
  return sigs.some(sig => timingSafeEqual(sig, hex));
}

/* ---------- thank-you page ---------- */
async function order(url, env) {
  const sid = url.searchParams.get("session_id") || "";
  if (!/^cs_[A-Za-z0-9_]+$/.test(sid)) throw fail(400, "bad_session");
  const o = await env.DB.prepare("SELECT id, status, items_json, total_cents FROM orders WHERE stripe_session = ?").bind(sid).first();
  if (!o) throw fail(404, "not_found");
  return json({
    ref: o.id.slice(0, 8).toUpperCase(),
    status: o.status,
    total: o.total_cents,
    items: JSON.parse(o.items_json).map(({ name, size, qty }) => ({ name, size, qty })),
  });
}

/* ---------- admin ---------- */
async function adminOrders(req, env) {
  requireAdmin(req, env);
  const { results } = await env.DB.prepare(
    "SELECT id, status, email, items_json, total_cents, shipping_json, created_at FROM orders WHERE status != 'cancelled' ORDER BY created_at DESC LIMIT 100"
  ).all();
  return json(results.map(o => ({ ...o, items: JSON.parse(o.items_json), shipping: o.shipping_json ? JSON.parse(o.shipping_json) : null, items_json: undefined, shipping_json: undefined })));
}

async function adminStock(req, env) {
  requireAdmin(req, env);
  const b = await req.json().catch(() => ({}));
  const stock = int(b.stock, -1);
  if (!b.sku || stock < 0) throw fail(400, "bad_request", "Need { sku, stock >= 0 }");
  const r = await env.DB.prepare("UPDATE variants SET stock = ? WHERE sku = ?").bind(stock, String(b.sku)).run();
  if (r.meta.changes !== 1) throw fail(404, "not_found", "Unknown sku");
  return json({ sku: b.sku, stock });
}
