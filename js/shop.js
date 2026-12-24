/* =========================================================
   DDD — shop: sizes, bag and Stripe checkout.
   Turns on only when SHOP.api answers. Prices and stock come
   from the Worker (D1); PIECES (data.js) gives photos and texts.
   ========================================================= */
(() => {
  "use strict";
  if (typeof SHOP === "undefined" || !SHOP.api) return;

  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => [...el.querySelectorAll(s)];
  const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const KEY = "ddd-bag";

  let cat = null;               // { currency, shipping, products }
  const bySku = new Map();      // sku → { product, variant }
  const byCode = new Map();     // code → product
  let fmt = n => String(n);

  const bag = {
    read() { try { return JSON.parse(localStorage.getItem(KEY)) || []; } catch { return []; } },
    write(lines) { try { localStorage.setItem(KEY, JSON.stringify(lines)); } catch { /* private mode */ } paint(); },
    add(sku) {
      const lines = bag.read();
      const l = lines.find(x => x.sku === sku);
      if (l) l.qty = Math.min(5, l.qty + 1); else lines.push({ sku, qty: 1 });
      bag.write(lines);
    },
    set(sku, qty) { bag.write(bag.read().map(l => (l.sku === sku ? { ...l, qty } : l)).filter(l => l.qty > 0)); },
    count() { return bag.read().reduce((s, l) => s + l.qty, 0); },
  };

  async function load() {
    const res = await fetch(`${SHOP.api}/api/products`, { headers: { Accept: "application/json" } });
    if (!res.ok) throw new Error("shop offline");
    cat = await res.json();
    bySku.clear(); byCode.clear();
    cat.products.forEach(p => { byCode.set(p.code, p); p.variants.forEach(v => bySku.set(v.sku, { product: p, variant: v })); });
    const nf = new Intl.NumberFormat("en-IE", { style: "currency", currency: cat.currency.toUpperCase() });
    const nf0 = new Intl.NumberFormat("en-IE", { style: "currency", currency: cat.currency.toUpperCase(), maximumFractionDigits: 0 });
    fmt = cents => (cents % 100 ? nf : nf0).format(cents / 100);
  }

  /* ---------- bag button in the top bar ---------- */
  const bar = $(".bar");
  const bagBtn = document.createElement("button");
  bagBtn.type = "button";
  bagBtn.className = "bar__bag mono";
  bagBtn.setAttribute("aria-haspopup", "dialog");
  bagBtn.dataset.cursor = "BAG";

  /* ---------- bag panel ---------- */
  const panel = document.createElement("div");
  panel.className = "bag";
  panel.hidden = true;
  panel.setAttribute("role", "dialog");
  panel.setAttribute("aria-modal", "true");
  panel.setAttribute("aria-labelledby", "bag-title");
  panel.innerHTML = `
    <div class="bag__scrim" data-bag-close></div>
    <aside class="bag__panel">
      <header class="bag__head mono">
        <h2 id="bag-title">BAG <span data-bag-count>0</span></h2>
        <button type="button" data-bag-close>CLOSE ✕</button>
      </header>
      <ul class="bag__lines" data-bag-lines></ul>
      <footer class="bag__foot mono">
        <label class="bag__zone">SHIP TO
          <select data-bag-zone>
            <option value="ES">Spain (mainland &amp; Balearics)</option>
            <option value="ISL">Canary Is., Ceuta &amp; Melilla</option>
            <option value="EU">EU</option>
          </select>
        </label>
        <form class="bag__code" data-bag-code novalidate>
          <label for="bag-code">DISCOUNT CODE</label>
          <input id="bag-code" name="code" autocomplete="off" autocapitalize="characters" spellcheck="false" maxlength="30" aria-describedby="bag-code-msg">
          <button type="submit">APPLY</button>
          <p id="bag-code-msg" data-bag-code-msg role="status"></p>
        </form>
        <dl class="bag__sum">
          <dt data-bag-deal hidden>Muji Set</dt><dd data-bag-deal hidden></dd>
          <dt data-bag-off hidden></dt><dd data-bag-off hidden></dd>
          <dt>Subtotal</dt><dd data-bag-subtotal>—</dd>
          <dt>Shipping</dt><dd data-bag-shipping>—</dd>
          <dt>Total</dt><dd data-bag-total>—</dd>
        </dl>
        <p class="bag__msg" data-bag-msg role="status"></p>
        <button class="bag__checkout" type="button" data-bag-checkout>CHECKOUT →</button>
        <p class="bag__note">Card · Apple Pay · Google Pay — secure payment by Stripe</p>
      </footer>
    </aside>`;
  document.body.appendChild(panel);
  const zoneSel = $("[data-bag-zone]", panel);
  try { zoneSel.value = localStorage.getItem("ddd-zone") || "ES"; } catch { /* */ }

  /* ---------- discount code: the Worker says what it takes off this bag ---------- */
  const codeForm = $("[data-bag-code]", panel), codeIn = codeForm.elements.code;
  let code = "", quote = null;  // quote = { sig, off } or { sig, error }
  try { code = localStorage.getItem("ddd-code") || ""; } catch { /* */ }
  codeIn.value = code;
  function setCode(c) {
    code = c; quote = null;
    try { c ? localStorage.setItem("ddd-code", c) : localStorage.removeItem("ddd-code"); } catch { /* */ }
    paint();
  }
  const cart = lines => lines.map(({ sku, qty }) => ({ sku, qty }));
  async function askQuote(lines) {
    const q = quote = { sig: code + JSON.stringify(cart(lines)), off: 0, wait: true };
    try {
      const r = await fetch(`${SHOP.api}/api/discount`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ code, items: cart(lines) }) });
      const d = await r.json();
      if (r.ok) q.off = d.off; else q.error = d.error === "bad_code" ? d.message : "We can't check this code right now.";
    } catch { q.error = "We can't check this code right now."; }
    q.wait = false;
    if (q === quote) paint(); // the bag may have changed meanwhile
  }
  function paintCode(t) {
    const on = !!(code && t.lines.length);
    if (on && (!quote || quote.sig !== code + JSON.stringify(cart(t.lines)))) askQuote(t.lines);
    const ok = on && !quote.wait && !quote.error;
    $$("[data-bag-off]", panel).forEach(el => { el.hidden = !ok; });
    $("dt[data-bag-off]", panel).textContent = `Code ${code}`;
    $("dd[data-bag-off]", panel).textContent = ok ? `−${fmt(quote.off)}` : "";
    $("button", codeForm).textContent = code ? "REMOVE" : "APPLY";
    codeIn.readOnly = !!code;
    codeForm.hidden = !t.lines.length;
    $("[data-bag-code-msg]", panel).textContent = on && !quote.wait && quote.error || "";
  }
  codeForm.addEventListener("submit", e => {
    e.preventDefault(); say("");
    if (code) { codeIn.value = ""; setCode(""); codeIn.focus(); return; }
    codeIn.value = codeIn.value.trim().toUpperCase();
    if (codeIn.value) setCode(codeIn.value);
  });

  function totals() {
    const lines = bag.read().filter(l => bySku.has(l.sku));
    const full = lines.reduce((s, l) => s + bySku.get(l.sku).product.price * l.qty, 0);
    const deal = setDeal(lines);
    const off = code && quote && quote.sig === code + JSON.stringify(cart(lines)) ? quote.off : 0;
    const sub = full - deal - off;
    const z = cat.shipping.zones[zoneSel.value] || cat.shipping.zones.ES;
    const ship = !lines.length ? 0 : cat.shipping.freeFrom > 0 && sub >= cat.shipping.freeFrom ? 0 : z.cents;
    return { lines, deal, sub, ship, total: sub + ship };
  }
  // jacket + pants in the bag → set price (same rule as the Worker)
  function setDeal(lines) {
    const s = cat.set;
    if (!s || !s.off) return 0;
    const units = code => lines.reduce((n, l) => n + (bySku.get(l.sku).product.code === code ? l.qty : 0), 0);
    return Math.min(...s.codes.map(units)) * s.off;
  }

  function paint() {
    if (!cat) return;
    // forget SKUs that no longer exist
    const raw = bag.read();
    const clean = raw.filter(l => bySku.has(l.sku));
    if (clean.length !== raw.length) { try { localStorage.setItem(KEY, JSON.stringify(clean)); } catch { /* */ } }

    const n = clean.reduce((s, l) => s + l.qty, 0);
    bagBtn.textContent = `BAG (${n})`;
    $("[data-bag-count]", panel).textContent = n ? `(${n})` : "";

    $("[data-bag-lines]", panel).innerHTML = clean.length ? clean.map(l => {
      const { product: p, variant: v } = bySku.get(l.sku);
      const piece = (typeof PIECES !== "undefined" ? PIECES : []).find(x => x.code === p.code);
      const img = piece ? (piece.cover || `assets/thumb/${piece.flat}.webp`) : "";
      return `<li class="bag__line${v.available ? "" : " is-out"}">
        <div class="bag__img">${img ? `<img src="${img}" alt="" loading="lazy">` : ""}</div>
        <div class="bag__info">
          <p class="bag__name">${esc(p.name)}</p>
          <p class="mono">SIZE ${esc(v.size)}${v.available ? "" : " — SOLD OUT"}</p>
          <div class="bag__qty mono">
            <button type="button" data-sku="${esc(l.sku)}" data-q="${l.qty - 1}" aria-label="Remove one">−</button>
            <span>${l.qty}</span>
            <button type="button" data-sku="${esc(l.sku)}" data-q="${Math.min(5, l.qty + 1)}" aria-label="Add one">+</button>
          </div>
        </div>
        <p class="bag__price mono">${fmt(p.price * l.qty)}</p>
      </li>`;
    }).join("") : `<li class="bag__empty mono">Your bag is empty.</li>`;

    paintCode({ lines: clean });
    const t = totals();
    $$("[data-bag-deal]", panel).forEach(el => { el.hidden = !t.deal; });
    $("dd[data-bag-deal]", panel).textContent = t.deal ? `−${fmt(t.deal)}` : "";
    $("[data-bag-subtotal]", panel).textContent = fmt(t.sub);
    $("[data-bag-shipping]", panel).textContent = t.lines.length ? (t.ship ? fmt(t.ship) : "Free") : "—";
    $("[data-bag-total]", panel).textContent = fmt(t.total);
    const blocked = clean.some(l => !bySku.get(l.sku).variant.available);
    $("[data-bag-checkout]", panel).disabled = !clean.length || blocked || !!(code && quote && quote.wait);
    if (blocked) say("Remove sold out sizes to continue.");
  }

  const say = m => { $("[data-bag-msg]", panel).textContent = m || ""; };

  let lastFocus = null;
  function openBag() {
    lastFocus = document.activeElement;
    say(""); paint();
    panel.hidden = false;
    document.body.classList.add("is-locked");
    $(".bag__head button", panel).focus();
  }
  function closeBag() {
    panel.hidden = true;
    if ($("#drawer") && $("#drawer").hidden) document.body.classList.remove("is-locked");
    lastFocus && lastFocus.focus();
  }

  panel.addEventListener("click", e => {
    if (e.target.closest("[data-bag-close]")) return closeBag();
    const q = e.target.closest("[data-sku]");
    if (q) { say(""); bag.set(q.dataset.sku, Math.max(0, +q.dataset.q)); }
  });
  zoneSel.addEventListener("change", () => { try { localStorage.setItem("ddd-zone", zoneSel.value); } catch { /* */ } paint(); });
  addEventListener("keydown", e => { if (e.key === "Escape" && !panel.hidden) { e.stopImmediatePropagation(); closeBag(); } }, true);
  bagBtn.addEventListener("click", openBag);

  /* ---------- checkout ---------- */
  $("[data-bag-checkout]", panel).addEventListener("click", async e => {
    const btn = e.currentTarget;
    const items = bag.read().filter(l => bySku.has(l.sku)).map(({ sku, qty }) => ({ sku, qty }));
    if (!items.length) return;
    btn.disabled = true; btn.textContent = "OPENING CHECKOUT…"; say("");
    try {
      const res = await fetch(`${SHOP.api}/api/checkout`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ items, zone: zoneSel.value, code: code && !(quote && quote.error) ? code : undefined }), // a rejected code is already shown as not applied
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.url) { location.href = data.url; return; }
      if (res.status === 409) { quote = null; await load(); paint(); refreshDrawer(); }
      say(data.message || "Something went wrong. Try again.");
    } catch {
      say("Can't reach the shop right now. Try again in a moment.");
    }
    btn.textContent = "CHECKOUT →";
    btn.disabled = false;
    paint();
  });

  /* ---------- piece drawer: price, sizes, add to bag ---------- */
  const drawer = $("#drawer");
  let current = null;
  function refreshDrawer() { if (current && drawer && !drawer.hidden) fillDrawer(current); }

  function fillDrawer(piece) {
    current = piece;
    $(".buy", drawer)?.remove();
    $(".info", drawer)?.remove();
    const ask = $("#drawer-ask");
    if (piece.bundle) return fillBundle(piece, ask);
    const p = byCode.get(piece.code);
    if (!p) { ask.hidden = false; return; }
    ask.hidden = true;
    $("#drawer-title").textContent = p.name;
    const spec = $("#drawer-spec");
    const dds = $$("dt", spec);
    const priceDt = dds.find(dt => dt.textContent === "Price");
    if (priceDt) priceDt.nextElementSibling.textContent = fmt(p.price);

    const anyIn = p.variants.some(v => v.available);
    const buy = document.createElement("form");
    buy.className = "buy";
    buy.noValidate = true;
    buy.innerHTML = `
      <fieldset class="buy__sizes">
        <legend class="mono">SIZE</legend>
        ${p.variants.map(v => `
          <label class="buy__size${v.available ? "" : " is-out"}">
            <input type="radio" name="sku" value="${esc(v.sku)}" ${v.available ? "" : "disabled"}>
            <span class="mono">${esc(v.size)}</span>
          </label>`).join("")}
      </fieldset>
      <button class="buy__add mono" type="submit" ${anyIn ? "" : "disabled"}>${anyIn ? "ADD TO BAG" : "SOLD OUT"}</button>
      <p class="buy__msg mono" role="status"></p>`;
    $("#drawer-note").after(buy);
    buy.after(infoBlock(piece));

    // single available size → preselect it
    const open = p.variants.filter(v => v.available);
    if (open.length === 1) $(`input[value="${CSS.escape(open[0].sku)}"]`, buy).checked = true;

    buy.addEventListener("submit", e => {
      e.preventDefault();
      const sel = $("input[name=sku]:checked", buy);
      const msg = $(".buy__msg", buy);
      if (!sel) { msg.textContent = "Choose a size."; return; }
      bag.add(sel.value);
      const btn = $(".buy__add", buy);
      btn.textContent = "ADDED ✓"; btn.classList.add("is-done");
      msg.innerHTML = `<button type="button" class="buy__view">VIEW BAG →</button>`;
      $(".buy__view", msg).addEventListener("click", openBag);
      setTimeout(() => { btn.textContent = "ADD TO BAG"; btn.classList.remove("is-done"); }, 1400);
    });
    buy.addEventListener("change", () => { $(".buy__msg", buy).textContent = ""; });
  }
  /* the Muji Set: one size per piece, both go in the bag */
  function setPrice(piece) {
    const parts = piece.bundle.map(c => byCode.get(c));
    if (parts.some(x => !x)) return null;
    const full = parts.reduce((s, x) => s + x.price, 0);
    return { parts, full, price: full - ((cat.set && cat.set.off) || 0) };
  }
  function fillBundle(piece, ask) {
    const sp = setPrice(piece);
    if (!sp) { ask.hidden = false; return; }
    ask.hidden = true;
    const priceDt = $$("dt", $("#drawer-spec")).find(dt => dt.textContent === "Price");
    if (priceDt) priceDt.nextElementSibling.innerHTML = `${fmt(sp.price)} <s>${fmt(sp.full)}</s>`;
    const anyIn = sp.parts.every(x => x.variants.some(v => v.available));
    const buy = document.createElement("form");
    buy.className = "buy";
    buy.noValidate = true;
    buy.innerHTML = sp.parts.map((x, k) => `
      <fieldset class="buy__sizes">
        <legend class="mono">${esc(x.name.replace(/^The Muji /i, "").toUpperCase())} SIZE</legend>
        ${x.variants.map(v => `
          <label class="buy__size${v.available ? "" : " is-out"}">
            <input type="radio" name="sku${k}" value="${esc(v.sku)}" ${v.available ? "" : "disabled"}>
            <span class="mono">${esc(v.size)}</span>
          </label>`).join("")}
      </fieldset>`).join("") + `
      <button class="buy__add mono" type="submit" ${anyIn ? "" : "disabled"}>${anyIn ? "ADD SET TO BAG" : "SOLD OUT"}</button>
      <p class="buy__msg mono" role="status"></p>`;
    $("#drawer-note").after(buy);
    buy.after(infoBlock(piece));
    buy.addEventListener("submit", e => {
      e.preventDefault();
      const sel = sp.parts.map((_, k) => $(`input[name=sku${k}]:checked`, buy));
      const msg = $(".buy__msg", buy);
      if (sel.some(x => !x)) { msg.textContent = "Choose a size for each piece."; return; }
      sel.forEach(x => bag.add(x.value));
      const btn = $(".buy__add", buy);
      btn.textContent = "ADDED ✓"; btn.classList.add("is-done");
      msg.innerHTML = `<button type="button" class="buy__view">VIEW BAG →</button>`;
      $(".buy__view", msg).addEventListener("click", openBag);
      setTimeout(() => { btn.textContent = "ADD SET TO BAG"; btn.classList.remove("is-done"); }, 1400);
    });
    buy.addEventListener("change", () => { $(".buy__msg", buy).textContent = ""; });
  }
  /* size guide + shipping & returns, under the add button */
  function infoBlock(piece) {
    const wrap = document.createElement("div");
    wrap.className = "info";
    const g = typeof SIZE_GUIDES !== "undefined" && piece.guide ? SIZE_GUIDES[piece.guide] : null;
    const rows = g ? Object.entries(g.rows) : [];
    const guide = !g ? "" : `
      <details class="info__item">
        <summary class="mono">Size guide</summary>
        ${rows.length ? `<div class="info__scroll"><table class="info__table mono">
            <thead><tr><th>Size</th>${g.cols.map(c => `<th>${esc(c)}</th>`).join("")}</tr></thead>
            <tbody>${rows.map(([size, vals]) => `<tr><th>${esc(size)}</th>${vals.map(v => `<td>${esc(v)}</td>`).join("")}</tr>`).join("")}</tbody>
          </table></div><p class="info__small">Garment measured flat, in cm.</p>`
          : `<p>Measurements on request — <a href="${esc(contactLink(piece))}">ask us</a> and we'll measure it for you.</p>`}
        ${g.note ? `<p class="info__small">${esc(g.note)}</p>` : ""}
      </details>`;
    const z = cat.shipping.zones;
    const free = cat.shipping.freeFrom > 0 ? ` Free from ${fmt(cat.shipping.freeFrom)}.` : "";
    wrap.innerHTML = guide + `
      <details class="info__item">
        <summary class="mono">Shipping &amp; returns</summary>
        <p>Spain ${fmt(z.ES.cents)}${z.ISL ? ` · Canary Is., Ceuta &amp; Melilla ${fmt(z.ISL.cents)}` : ""} · EU ${fmt(z.EU.cents)}.${free} Delivery in ${esc(SHOP.dispatch || "a few days")}.</p>
        <p>${SHOP.returnsDays || 14}-day returns. <a href="devolucion.html">Return or cancel an order</a> · <a href="legal.html#envios">Full policy</a></p>
      </details>`;
    return wrap;
  }
  function contactLink(piece) {
    const C = typeof CONFIG !== "undefined" ? CONFIG : {};
    if (C.email) return `mailto:${C.email}?subject=${encodeURIComponent(`Size — ${piece.name}`)}`;
    if (C.instagramHandle) return `https://instagram.com/${C.instagramHandle}`;
    return "legal.html#aviso";
  }

  document.addEventListener("ddd:open-piece", e => { if (cat) fillDrawer(e.detail); else current = e.detail; });

  /* ---------- prices on the piece tags ---------- */
  function priceTags() {
    $$(".piece__btn[data-i]").forEach(btn => {
      const piece = PIECES[+btn.dataset.i];
      if (piece && piece.bundle) {
        const sp = setPrice(piece);
        if (sp) $(".tagcard__price", btn).innerHTML = `${fmt(sp.price)} <s>${fmt(sp.full)}</s>`;
        return;
      }
      const p = piece && byCode.get(piece.code);
      $(".tagcard__price", btn)?.remove();
      if (!p) return;
      const tag = document.createElement("p");
      tag.className = "tagcard__price mono";
      tag.textContent = p.variants.some(v => v.available) ? fmt(p.price) : "Sold out";
      $(".tagcard", btn).appendChild(tag);
    });
  }

  /* ---------- Google: product data (price, availability) ---------- */
  function structuredData() {
    const items = (typeof PIECES !== "undefined" ? PIECES : []).filter(pc => byCode.has(pc.code)).map(pc => {
      const p = byCode.get(pc.code);
      return {
        "@context": "https://schema.org",
        "@type": "Product",
        name: p.name,
        description: pc.note,
        sku: p.code,
        brand: { "@type": "Brand", name: "Destroy Dat Denim" },
        image: (pc.gallery || [pc.flat, ...pc.worn].map(n => `assets/img/${n}.webp`)).slice(0, 4).map(src => new URL(src, location.href).href),
        url: new URL(`#${p.code.toLowerCase()}`, location.href.split("#")[0]).href,
        offers: {
          "@type": "Offer",
          priceCurrency: cat.currency.toUpperCase(),
          price: (p.price / 100).toFixed(2),
          availability: p.variants.some(v => v.available) ? "https://schema.org/InStock" : "https://schema.org/SoldOut",
          itemCondition: "https://schema.org/NewCondition",
        },
      };
    });
    if (!items.length) return;
    const el = document.createElement("script");
    el.type = "application/ld+json";
    el.textContent = JSON.stringify(items);
    document.head.appendChild(el);
  }

  /* ---------- start ---------- */
  load().then(() => {
    document.body.classList.add("has-shop");
    $(".bar__clock", bar).prepend(bagBtn);
    priceTags();
    structuredData();
    paint();
    refreshDrawer();
    // back from a cancelled Stripe checkout → reopen the bag
    if (new URLSearchParams(location.search).get("from") === "checkout") openBag();
  }).catch(() => { /* shop offline → archive mode, nothing changes */ });
})();
