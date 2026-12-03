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
            <option value="ES">Spain</option>
            <option value="EU">EU</option>
          </select>
        </label>
        <dl class="bag__sum">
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

  function totals() {
    const lines = bag.read().filter(l => bySku.has(l.sku));
    const sub = lines.reduce((s, l) => s + bySku.get(l.sku).product.price * l.qty, 0);
    const z = cat.shipping.zones[zoneSel.value] || cat.shipping.zones.ES;
    const ship = !lines.length ? 0 : cat.shipping.freeFrom > 0 && sub >= cat.shipping.freeFrom ? 0 : z.cents;
    return { lines, sub, ship, total: sub + ship };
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
      const img = piece ? `assets/thumb/${piece.flat}.webp` : "";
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

    const t = totals();
    $("[data-bag-subtotal]", panel).textContent = fmt(t.sub);
    $("[data-bag-shipping]", panel).textContent = t.lines.length ? (t.ship ? fmt(t.ship) : "Free") : "—";
    $("[data-bag-total]", panel).textContent = fmt(t.total);
    const blocked = clean.some(l => !bySku.get(l.sku).variant.available);
    $("[data-bag-checkout]", panel).disabled = !clean.length || blocked;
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
        body: JSON.stringify({ items, zone: zoneSel.value }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.url) { location.href = data.url; return; }
      if (res.status === 409) { await load(); paint(); refreshDrawer(); }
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
    const ask = $("#drawer-ask");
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
  document.addEventListener("ddd:open-piece", e => { if (cat) fillDrawer(e.detail); else current = e.detail; });

  /* ---------- prices on the piece tags ---------- */
  function priceTags() {
    $$(".piece__btn[data-i]").forEach(btn => {
      const piece = PIECES[+btn.dataset.i];
      const p = piece && byCode.get(piece.code);
      $(".tagcard__price", btn)?.remove();
      if (!p) return;
      const tag = document.createElement("p");
      tag.className = "tagcard__price mono";
      tag.textContent = p.variants.some(v => v.available) ? fmt(p.price) : "Sold out";
      $(".tagcard", btn).appendChild(tag);
    });
  }

  /* ---------- start ---------- */
  load().then(() => {
    document.body.classList.add("has-shop");
    $(".bar__clock", bar).prepend(bagBtn);
    priceTags();
    paint();
    refreshDrawer();
    // back from a cancelled Stripe checkout → reopen the bag
    if (new URLSearchParams(location.search).get("from") === "checkout") openBag();
  }).catch(() => { /* shop offline → archive mode, nothing changes */ });
})();
