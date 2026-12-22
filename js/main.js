/* =========================================================
   DDD — interactions
   ========================================================= */
(() => {
  "use strict";

  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => [...el.querySelectorAll(s)];
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  const lerp = (a, b, t) => a + (b - a) * t;
  const fine = matchMedia("(pointer: fine)");
  const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const thumb = n => `assets/thumb/${n}.webp`;
  const big = n => `assets/img/${n}.webp`;
  const imgName = n => (IMG[n] ? `${IMG[n]}.jpg` : `#${n}`);
  const store = {
    get(k) { try { return sessionStorage.getItem(k); } catch { return null; } },
    set(k, v) { try { sessionStorage.setItem(k, v); } catch { /* private mode */ } },
  };

  /* ---------------------------------------------------------
     GATE — rub the raw denim to bleach it away
     --------------------------------------------------------- */
  const gate = $("#gate");
  const canvas = $("#gate-canvas");
  const ctx = canvas.getContext("2d");
  const pctEl = $("#gate-pct");
  const hint = $(".gate__hint");
  // sharp intro photo: 2800px for large/retina screens, 1400px for phones (assets/gate/)
  const under = $(".gate__under");
  const denim = new Image();
  // the jacket fills the whole screen ("cover"); set to true to show the whole photo centred on dark instead
  const fitWhole = () => false;
  const needPx = Math.max(innerWidth, innerHeight * 2 / 3) * Math.min(window.devicePixelRatio || 1, 2);
  denim.src = `assets/gate/denim-${needPx > 1400 ? 2800 : 1400}.webp`;

  const CELL = 40;
  let cells = new Set(), totalCells = 1, dpr = 1, last = null, opened = false, rubbing = false;

  function openGate(instant) {
    if (opened) return;
    opened = true;
    if (instant) gate.style.transition = "none";
    gate.classList.add("is-open");
    document.body.classList.remove("is-gated");
    $(".cursor").classList.remove("is-gate");
    setTimeout(() => gate.remove(), instant ? 0 : 1200);
    document.dispatchEvent(new Event("ddd:gate-open"));
  }

  function paintDenim() {
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = innerWidth, h = innerHeight;
    canvas.width = w * dpr; canvas.height = h * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.globalCompositeOperation = "source-over";
    if (denim.complete && denim.naturalWidth) {
      const nw = denim.naturalWidth, nh = denim.naturalHeight;
      const s = fitWhole(w, h) ? Math.min(w / nw, h / nh) : Math.max(w / nw, h / nh);
      const iw = nw * s, ih = nh * s, x = (w - iw) / 2, y = (h - ih) / 2;
      ctx.fillStyle = "#0a0d14"; ctx.fillRect(0, 0, w, h);
      ctx.imageSmoothingQuality = "high";
      ctx.drawImage(denim, x, y, iw, ih);
      // the bleached layer underneath gets exactly the same frame
      Object.assign(under.style, { backgroundImage: `url("${denim.src}")`, backgroundSize: `${iw}px ${ih}px`, backgroundPosition: `${x}px ${y}px`, backgroundRepeat: "no-repeat" });
    } else {
      ctx.fillStyle = "#101a2e"; ctx.fillRect(0, 0, w, h);
    }
    ctx.fillStyle = "rgba(10,13,20,.25)"; ctx.fillRect(0, 0, w, h);
    cells = new Set();
    totalCells = Math.ceil(w / CELL) * Math.ceil(h / CELL);
  }

  function dab(x, y, r) {
    const g = ctx.createRadialGradient(x, y, 0, x, y, r);
    g.addColorStop(0, "rgba(0,0,0,1)");
    g.addColorStop(.55, "rgba(0,0,0,.85)");
    g.addColorStop(1, "rgba(0,0,0,0)");
    ctx.fillStyle = g;
    ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill();
  }

  function mark(x, y, r) {
    const c0 = Math.floor((x - r * .7) / CELL), c1 = Math.floor((x + r * .7) / CELL);
    const r0 = Math.floor((y - r * .7) / CELL), r1 = Math.floor((y + r * .7) / CELL);
    for (let c = c0; c <= c1; c++) for (let rr = r0; rr <= r1; rr++) if (c >= 0 && rr >= 0) cells.add(c + "," + rr);
  }

  function rub(x, y) {
    ctx.globalCompositeOperation = "destination-out";
    const R = Math.max(46, Math.min(innerWidth, innerHeight) * .085);
    const from = last || { x, y };
    const dist = Math.hypot(x - from.x, y - from.y);
    const steps = Math.max(1, Math.ceil(dist / (R * .35)));
    for (let i = 1; i <= steps; i++) {
      const px = lerp(from.x, x, i / steps), py = lerp(from.y, y, i / steps);
      dab(px, py, R * (.8 + Math.random() * .4));
      mark(px, py, R);
      // bleach splatter
      if (Math.random() < .35) {
        const a = Math.random() * Math.PI * 2, d = R * (1 + Math.random() * 1.2);
        dab(px + Math.cos(a) * d, py + Math.sin(a) * d, R * (.08 + Math.random() * .18));
      }
    }
    last = { x, y };
    const pct = clamp(Math.round(cells.size / totalCells * 100 * 1.6), 0, 100);
    pctEl.textContent = String(pct).padStart(2, "0");
    hint.classList.add("is-hidden");
    if (pct >= 100) openGate();
  }

  // the gate shows on every visit — except when coming back from the Stripe checkout
  if (new URLSearchParams(location.search).get("from") === "checkout") {
    openGate(true);
  } else {
    paintDenim();
    denim.onload = paintDenim;
    addEventListener("resize", () => { if (!opened) paintDenim(); });
    canvas.addEventListener("pointerdown", e => { rubbing = true; last = null; rub(e.clientX, e.clientY); });
    canvas.addEventListener("pointermove", e => {
      // mouse rubs just by moving; touch/pen needs contact
      if (e.pointerType === "mouse" || rubbing) rub(e.clientX, e.clientY);
    });
    addEventListener("pointerup", () => { rubbing = false; last = null; });
    canvas.addEventListener("pointerleave", () => { last = null; });
    $("#gate-skip").addEventListener("click", () => openGate());
    addEventListener("keydown", e => { if (!opened && (e.key === "Enter" || e.key === "Escape")) openGate(); });
  }

  /* ---------------------------------------------------------
     CURSOR
     --------------------------------------------------------- */
  const cursor = { el: $(".cursor"), label: $(".cursor__label"), x: innerWidth / 2, y: innerHeight / 2, tx: innerWidth / 2, ty: innerHeight / 2 };
  if (!opened) cursor.el.classList.add("is-gate");
  if (fine.matches) {
    addEventListener("pointermove", e => { cursor.tx = e.clientX; cursor.ty = e.clientY; }, { passive: true });
    document.addEventListener("pointerover", e => {
      const t = e.target.closest("[data-cursor]");
      cursor.el.classList.toggle("is-big", !!t);
      cursor.label.textContent = t ? t.dataset.cursor : "d'";
    });
    (function loop() {
      cursor.x = lerp(cursor.x, cursor.tx, .25);
      cursor.y = lerp(cursor.y, cursor.ty, .25);
      cursor.el.style.transform = `translate(${cursor.x}px, ${cursor.y}px)`;
      requestAnimationFrame(loop);
    })();
  }

  /* ---------------------------------------------------------
     CLOCK (Madrid time)
     --------------------------------------------------------- */
  const clockEl = $("#clock");
  const fmt = new Intl.DateTimeFormat("es-ES", { timeZone: "Europe/Madrid", hour: "2-digit", minute: "2-digit", second: "2-digit" });
  const tickClock = () => { clockEl.textContent = fmt.format(new Date()); };
  tickClock(); setInterval(tickClock, 1000);
  $("#year").textContent = new Date().getFullYear();

  /* ---------------------------------------------------------
     HERO — bleach torch + random rips in the type
     --------------------------------------------------------- */
  const hero = $(".hero");
  const heroMedia = $(".hero__media");
  const bleachImg = $(".hero__img--bleach");
  let torch = { r: 0, tr: 0 };
  if (fine.matches) {
    heroMedia.dataset.cursor = "BLEACH";
    heroMedia.addEventListener("pointermove", e => {
      const b = heroMedia.getBoundingClientRect();
      bleachImg.style.setProperty("--mx", `${e.clientX - b.left}px`);
      bleachImg.style.setProperty("--my", `${e.clientY - b.top}px`);
      torch.tr = 150;
    });
    heroMedia.addEventListener("pointerleave", () => { torch.tr = 0; });
    (function torchLoop() {
      torch.r = lerp(torch.r, torch.tr, .12);
      bleachImg.style.setProperty("--r", `${torch.r.toFixed(1)}px`);
      requestAnimationFrame(torchLoop);
    })();
  }
  if (!reduced) {
    const glitch = () => {
      hero.classList.add("is-glitch");
      setTimeout(() => hero.classList.remove("is-glitch"), 260 + Math.random() * 300);
      setTimeout(glitch, 2200 + Math.random() * 3800);
    };
    setTimeout(glitch, 2500);
  }

  /* ---------------------------------------------------------
     LIGHTBOX
     --------------------------------------------------------- */
  const lb = $("#lightbox"), lbImg = $("#lightbox-img"), lbCap = $("#lightbox-cap");
  let lastFocus = null;
  function openLightbox(n, cap, showCap = true) {
    lastFocus = document.activeElement;
    lbImg.src = big(n);
    lbImg.alt = cap;
    lbCap.textContent = showCap ? imgName(n) : "";
    lb.hidden = false;
    document.body.classList.add("is-locked");
    $(".lightbox__close", lb).focus();
  }
  function closeLightbox() {
    lb.hidden = true; lbImg.removeAttribute("src");
    document.body.classList.remove("is-locked");
    lastFocus && lastFocus.focus();
  }
  lb.addEventListener("click", closeLightbox);

  /* ---------------------------------------------------------
     COASTAL — horizontal scroll pinned to vertical scroll
     --------------------------------------------------------- */
  const coastal = $("#coastal"), track = $("#coastal-track");
  track.innerHTML = COASTAL.map((s, i) => `
    <figure class="shot" data-cursor="VIEW" data-i="${i}">
      <img src="${thumb(s.n)}" alt="${s.cap}" loading="lazy" decoding="async">
      <figcaption class="mono"><b>${imgName(s.n)}</b></figcaption>
    </figure>`).join("") + `
    <div class="coastal__end"><p>End of<br>tide.</p></div>`;
  $$(".shot", track).forEach(f => f.addEventListener("click", () => {
    const s = COASTAL[f.dataset.i]; openLightbox(s.n, s.cap);
  }));
  const wide = matchMedia("(min-width: 900px)");
  const DUSK = [127, 152, 189], NIGHT = [15, 21, 36];
  function sizeCoastal() {
    if (wide.matches) {
      const extra = track.scrollWidth - innerWidth;
      coastal.style.height = `${innerHeight + Math.max(0, extra)}px`;
    } else {
      coastal.style.height = "";
      track.style.transform = "";
    }
  }
  function updateCoastal() {
    if (!wide.matches) return;
    const top = coastal.offsetTop, h = coastal.offsetHeight - innerHeight;
    const p = clamp((scrollY - top) / h, 0, 1);
    const extra = track.scrollWidth - innerWidth;
    track.style.transform = `translate3d(${-p * extra}px,0,0)`;
    const c = DUSK.map((v, i) => Math.round(lerp(v, NIGHT[i], clamp(p * 1.3, 0, 1))));
    coastal.style.backgroundColor = `rgb(${c})`;
    coastal.classList.toggle("coastal--dark", p > .35);
    $("#tide").textContent = p < .33 ? "LOW" : p < .7 ? "RISING" : "HIGH";
  }

  /* ---------------------------------------------------------
     VERDE — ddd stickers scattered over the green wall
     (seeded, so every visit gets the same wall)
     --------------------------------------------------------- */
  const wall = $("#verde-stickers");
  if (wall) {
    let seed = 1212;
    const rnd = () => (seed = seed * 16807 % 2147483647) / 2147483647;
    const cols = 4, rows = 4, html = [];
    for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
      if (r === 0 && c < 2) continue;                      // keep the title clear
      if ((r + c) % 3 === 1) continue;                     // black patches dropped: white cut-outs only
      const w = 7 + rnd() * 4;                             // % of the wall width
      const x = (c + .15 + rnd() * .45) * (100 / cols);
      const y = (r + .15 + rnd() * .4) * (100 / rows);
      const rot = (rnd() * 36 - 18).toFixed(1);
      html.push(`<img class="sticker" src="assets/img/verde/ddd-cut.webp" alt="" loading="lazy" decoding="async" draggable="false" style="--x:${x.toFixed(1)}%;--y:${y.toFixed(1)}%;--w:${w.toFixed(1)}%;--r:${rot}deg">`);
    }
    wall.innerHTML = html.join("");
  }

  /* ---------------------------------------------------------
     VERDE — plant shoot carousel (swipe / drag / arrows / keys)
     --------------------------------------------------------- */
  const reel = $("#verde-track");
  if (reel) {
    const slides = [...reel.children];
    const count = $("#verde-count");
    const [prev, next] = document.querySelectorAll("[data-reel]");
    const at = k => slides[k].offsetLeft - slides[0].offsetLeft; // scrollLeft that brings slide k to the start
    const current = () => {
      let i = 0;
      slides.forEach((s, k) => { if (at(k) <= reel.scrollLeft + 4) i = k; });
      return reel.scrollLeft + reel.clientWidth >= reel.scrollWidth - 4 ? slides.length - 1 : i;
    };
    let idx = 0, settle;
    const paint = () => {
      const i = idx;
      count.textContent = `${String(i + 1).padStart(2, "0")} / ${String(slides.length).padStart(2, "0")}`;
      prev.disabled = i === 0;
      next.disabled = i === slides.length - 1;
    };
    const go = d => {
      // the last photos share one scroll position: going back, skip to the first one that really moves
      const max = reel.scrollWidth - reel.clientWidth;
      let i = Math.max(0, Math.min(slides.length - 1, idx + d));
      while (d < 0 && i > 0 && at(i) >= max - 4) i--;
      idx = i;
      paint();
      reel.scrollTo({ left: at(i), behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
    };
    prev.addEventListener("click", () => go(-1));
    next.addEventListener("click", () => go(1));
    reel.addEventListener("keydown", e => {
      if (e.key === "ArrowRight") { e.preventDefault(); go(1); }
      if (e.key === "ArrowLeft") { e.preventDefault(); go(-1); }
    });
    // after any scroll (swipe, drag, trackpad, arrows) settles, read where we really are
    reel.addEventListener("scroll", () => { clearTimeout(settle); settle = setTimeout(() => { idx = current(); paint(); }, 140); }, { passive: true });
    // mouse drag (touch already swipes natively)
    let startX = 0, startLeft = 0, dragging = false, moved = false;
    reel.addEventListener("pointerdown", e => {
      if (e.pointerType !== "mouse") return;
      dragging = true; moved = false; startX = e.clientX; startLeft = reel.scrollLeft;
    });
    addEventListener("pointermove", e => {
      if (!dragging) return;
      const dx = e.clientX - startX;
      if (Math.abs(dx) > 4) { moved = true; reel.classList.add("is-drag"); }
      reel.scrollLeft = startLeft - dx;
    });
    addEventListener("pointerup", () => {
      if (!dragging) return;
      dragging = false;
      if (moved) { const left = reel.scrollLeft; reel.classList.remove("is-drag"); reel.scrollLeft = left; idx = current(); go(0); }
    });
    paint();
  }

  /* ---------------------------------------------------------
     THE DOOR — stop-motion scrubbed by scroll
     --------------------------------------------------------- */
  const door = $("#doorway"), doorImg = $("#door-img");
  const frames = [];
  Object.entries(DOOR).forEach(([k, seq]) => {
    const all = [];
    seq.range.forEach(([a, b]) => { for (let n = a; n <= b; n++) all.push(n); });
    const keep = Math.min(seq.keep || all.length, all.length);
    for (let i = 0; i < keep; i++) {
      const n = all[keep === 1 ? 0 : Math.round(i * (all.length - 1) / (keep - 1))];
      frames.push({ src: `assets/frames/${k}${n}.webp`, look: k, n });
    }
  });
  $("#door-total").textContent = String(frames.length).padStart(3, "0");
  let framesLoaded = false, doorIdx = -1, playing = null;
  function preloadFrames() {
    if (framesLoaded) return; framesLoaded = true;
    frames.forEach(f => { const im = new Image(); im.src = f.src; f.img = im; });
  }
  new IntersectionObserver(es => es.forEach(e => e.isIntersecting && preloadFrames()), { rootMargin: "150% 0px" }).observe(door);
  function showFrame(i) {
    i = clamp(i, 0, frames.length - 1);
    if (i === doorIdx) return;
    doorIdx = i;
    const f = frames[i];
    doorImg.src = f.src;
    $("#door-frame").textContent = String(i + 1).padStart(3, "0");
    $("#door-ref").textContent = `${DOOR[f.look].label} · ${IMG[f.n] || "SEQ_" + f.n}`;
    $$("#door-looks li").forEach(li => li.classList.toggle("is-on", li.dataset.look === f.look));
  }
  function updateDoor() {
    if (playing) return;
    const top = door.offsetTop, h = door.offsetHeight - innerHeight;
    const p = clamp((scrollY - top) / h, 0, 1);
    showFrame(Math.round(p * (frames.length - 1)));
  }
  $("#door-play").addEventListener("click", e => {
    const btn = e.currentTarget;
    if (playing) {
      clearInterval(playing); playing = null;
      btn.textContent = "▶ PLAY LOOP"; btn.setAttribute("aria-pressed", "false");
      updateDoor();
    } else {
      preloadFrames();
      let i = doorIdx < 0 ? 0 : doorIdx;
      playing = setInterval(() => { i = (i + 1) % frames.length; doorIdx = -1; showFrame(i); }, 1000 / 9);
      btn.textContent = "■ STOP"; btn.setAttribute("aria-pressed", "true");
    }
  });
  showFrame(0);

  /* ---------------------------------------------------------
     ASPHALT — pile of flash prints you can drag around
     --------------------------------------------------------- */
  const table = $("#asphalt-table");
  table.innerHTML = ASPHALT.map((s, i) => `
    <figure class="print" data-i="${i}" data-cursor="DRAG">
      <img src="${thumb(s.n)}" alt="${s.cap}" loading="lazy" decoding="async">
    </figure>`).join("");
  const prints = $$(".print", table);
  prints.forEach(p => {
    const im = $("img", p);
    const setOrient = () => p.classList.toggle("print--land", im.naturalWidth > im.naturalHeight * 1.1);
    im.complete ? setOrient() : im.addEventListener("load", setOrient, { once: true });
  });
  const pileMode = matchMedia("(pointer: fine) and (min-width: 761px)");
  let z = 10;
  function scatter(animate) {
    if (!pileMode.matches) { prints.forEach(p => { p.style.left = p.style.top = p.style.transform = p.style.zIndex = ""; }); return; }
    const W = table.clientWidth, H = table.clientHeight;
    prints.forEach((p, i) => {
      const w = p.offsetWidth || 260, h = p.offsetHeight || 400;
      // loose grid + jitter so the pile covers the whole table
      const cols = 5, col = i % cols, row = Math.floor(i / cols), rows = Math.ceil(prints.length / cols);
      const x = (col + .5) / cols * W - w / 2 + (Math.random() - .5) * W * .12;
      const y = (row + .5) / rows * H - h / 2 + (Math.random() - .5) * H * .12;
      p.style.transition = animate ? "left .7s cubic-bezier(.3,.7,.3,1.1), top .7s cubic-bezier(.3,.7,.3,1.1), transform .7s" : "none";
      p.style.left = `${clamp(x, 0, W - w)}px`;
      p.style.top = `${clamp(y, 0, H - h)}px`;
      p.style.transform = `rotate(${(Math.random() - .5) * 22}deg)`;
      p.style.zIndex = ++z;
    });
  }
  prints.forEach(p => {
    let sx, sy, ox, oy, moved = false, id = null;
    p.addEventListener("pointerdown", e => {
      if (!pileMode.matches) return;
      id = e.pointerId; p.setPointerCapture(id);
      sx = e.clientX; sy = e.clientY; ox = p.offsetLeft; oy = p.offsetTop; moved = false;
      p.style.transition = "box-shadow .2s, transform .25s";
      p.style.zIndex = ++z;
      p.classList.add("is-dragging");
      p.style.transform = p.style.transform.replace(/ scale\([^)]*\)/, "") + " scale(1.04)";
    });
    p.addEventListener("pointermove", e => {
      if (id !== e.pointerId) return;
      const dx = e.clientX - sx, dy = e.clientY - sy;
      if (Math.abs(dx) + Math.abs(dy) > 4) moved = true;
      p.style.left = `${clamp(ox + dx, -60, table.clientWidth - p.offsetWidth + 60)}px`;
      p.style.top = `${clamp(oy + dy, -40, table.clientHeight - p.offsetHeight + 40)}px`;
    });
    const end = e => {
      if (id !== e.pointerId) return;
      id = null; p.classList.remove("is-dragging");
      p.style.transform = p.style.transform.replace(/ scale\([^)]*\)/, "");
    };
    p.addEventListener("pointerup", e => {
      const wasDrag = moved; end(e);
      if (!wasDrag) { const s = ASPHALT[p.dataset.i]; openLightbox(s.n, s.cap, false); }
    });
    p.addEventListener("pointercancel", end);
    // keyboard / coarse pointers: plain click opens
    p.addEventListener("click", () => { if (!pileMode.matches) { const s = ASPHALT[p.dataset.i]; openLightbox(s.n, s.cap, false); } });
  });
  $("#shuffle").addEventListener("click", () => scatter(true));
  pileMode.addEventListener("change", () => scatter(false));

  /* ---------------------------------------------------------
     PIECES + DRAWER
     --------------------------------------------------------- */
  const grid = $("#pieces-grid");
  const specHTML = spec => Object.entries(spec).map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join("");
  const setGrid = $("#pieces-set");
  const euro = n => `€${n}`;
  const bundleFull = b => b.bundle.reduce((s, c) => s + (PIECES.find(x => x.code === c)?.price || 0), 0);
  const card = (p, i) => `
    <li class="piece reveal">
      <button class="piece__btn" type="button" data-i="${i}" data-cursor="OPEN" aria-label="Open ${p.name}">
        <div class="piece__media">
          <img class="piece__flat" src="${p.cover || thumb(p.flat)}" alt="${p.name}${p.cover ? "" : ", flat lay"}" loading="lazy" decoding="async">
          <img class="piece__worn" src="${p.hover || thumb(p.worn[0])}" alt="" loading="lazy" decoding="async">
          ${p.preorder ? `<span class="piece__stamp mono">Pre-order</span>` : ""}
        </div>
        <div class="tagcard">
          <span class="tagcard__hole"></span>
          <p class="tagcard__code mono"><span>DDD—${p.code}</span><span>${p.set ? p.series : "1 of 1"}</span></p>
          <h3 class="tagcard__name">${p.name}</h3>
          ${p.preorder ? `<p class="tagcard__pre mono">Pre-order · ${p.preorder}</p>` : ""}
          ${p.price ? `<p class="tagcard__price mono">${euro(p.price)}${p.bundle ? ` <s>${euro(bundleFull(p))}</s>` : ""}</p>` : ""}
        </div>
      </button>
    </li>`;
  const cards = keep => PIECES.map((p, i) => keep(p) ? card(p, i) : "").join("");
  setGrid.innerHTML = cards(p => p.set);
  grid.innerHTML = cards(p => !p.set);

  const drawer = $("#drawer");
  function contactHref(piece) {
    if (CONFIG.email) return `mailto:${CONFIG.email}?subject=${encodeURIComponent(`DDD ${piece.code} — ${piece.name}`)}`;
    if (CONFIG.instagramHandle) return `https://instagram.com/${CONFIG.instagramHandle}`;
    return "#";
  }
  function openDrawer(i) {
    const p = PIECES[i];
    lastFocus = document.activeElement;
    $("#drawer-gallery").innerHTML = (p.gallery || [p.flat, ...p.worn].map(big)).map((src, k) =>
      `<img src="${src}" alt="${p.name} — ${p.gallery || k ? "worn" : "flat lay"}" loading="${k < 2 ? "eager" : "lazy"}" decoding="async">`).join("");
    $("#drawer-code").innerHTML = `<span>DDD—${p.code}</span><span>${p.series}</span>`;
    $("#drawer-title").textContent = p.name;
    $("#drawer-spec").innerHTML = specHTML(p.spec) + (p.preorder ? `<dt>Status</dt><dd class="drawer__pre">Pre-order · ${p.preorder}</dd>` : "") + `<dt>Price</dt><dd>${p.price ? euro(p.price) + (p.bundle ? ` <s>${euro(bundleFull(p))}</s>` : "") : "On request"}</dd>`;
    $("#drawer-note").textContent = p.note;
    const ask = $("#drawer-ask");
    ask.href = contactHref(p);
    ask.target = CONFIG.email ? "" : "_blank";
    drawer.hidden = false;
    $("#drawer-gallery").scrollTop = 0;
    document.body.classList.add("is-locked");
    $(".drawer__close", drawer).focus();
    document.dispatchEvent(new CustomEvent("ddd:open-piece", { detail: p })); // js/shop.js adds sizes + bag
    history.replaceState(null, "", `#${p.code.toLowerCase()}`); // shareable link: …/#p01
  }
  function closeDrawer() {
    if (drawer.hidden) return;
    drawer.hidden = true;
    if (/^#p\d+$/i.test(location.hash)) history.replaceState(null, "", location.pathname + location.search);
    document.body.classList.remove("is-locked");
    lastFocus && lastFocus.focus();
  }
  $$("#pieces .piece__btn").forEach(b => b.addEventListener("click", () => openDrawer(+b.dataset.i)));
  // links like …/#p01 open that piece (after the gate, which still shows on every visit)
  function pieceFromHash() {
    const m = location.hash.match(/^#(p\d+)$/i);
    const i = m ? PIECES.findIndex(p => p.code.toLowerCase() === m[1].toLowerCase()) : -1;
    if (i >= 0 && drawer.hidden) {
      $("#pieces").scrollIntoView({ behavior: "instant" });
      openDrawer(i);
    }
  }
  addEventListener("hashchange", pieceFromHash);
  if (opened) pieceFromHash(); else document.addEventListener("ddd:gate-open", () => setTimeout(pieceFromHash, 500), { once: true });
  $$("[data-close]", drawer).forEach(b => b.addEventListener("click", closeDrawer));
  addEventListener("keydown", e => {
    if (e.key !== "Escape") return;
    if (!lb.hidden) closeLightbox();
    else if (!drawer.hidden) closeDrawer();
  });

  /* ---------------------------------------------------------
     FOOTER CONTACT
     --------------------------------------------------------- */
  const ig = $("#contact-ig"), mail = $("#contact-mail");
  if (CONFIG.instagramHandle) { ig.href = `https://instagram.com/${CONFIG.instagramHandle}`; ig.textContent = `Instagram — @${CONFIG.instagramHandle}`; }
  else { ig.removeAttribute("href"); ig.textContent = "Instagram — soon"; }
  if (CONFIG.email) { mail.href = `mailto:${CONFIG.email}`; mail.textContent = CONFIG.email; }
  else { mail.removeAttribute("href"); mail.textContent = "Email — soon"; }

  /* ---------------------------------------------------------
     ABOUT FILM — plays only while on screen, muted by default
     --------------------------------------------------------- */
  const film = $("#about-video"), sound = $("#about-sound");
  if (film) {
    new IntersectionObserver(es => es.forEach(e => {
      if (e.isIntersecting) film.play().catch(() => {}); else film.pause();
    }), { threshold: .35 }).observe(film);
    sound.addEventListener("click", () => {
      film.muted = !film.muted;
      sound.setAttribute("aria-pressed", String(!film.muted));
      sound.textContent = film.muted ? "Sound off" : "Sound on";
      if (film.paused) film.play().catch(() => {});
    });
  }

  /* ---------------------------------------------------------
     REVEALS + ACTIVE NAV
     --------------------------------------------------------- */
  $$(".path, .section-title, .coastal__intro, .door__text, .asphalt__intro, .pieces__intro, .miya__name, .miya__manifesto").forEach(el => el.classList.add("reveal"));
  const io = new IntersectionObserver(es => es.forEach(e => {
    if (e.isIntersecting) { e.target.classList.add("is-in"); io.unobserve(e.target); }
  }), { threshold: .15 });
  $$(".reveal").forEach(el => io.observe(el));

  const navLinks = $$(".bar__nav a");
  const navIO = new IntersectionObserver(es => es.forEach(e => {
    if (e.isIntersecting) navLinks.forEach(a => a.classList.toggle("is-active", a.getAttribute("href") === `#${e.target.id}`));
  }), { rootMargin: "-45% 0px -50% 0px" });
  ["coastal", "verde", "doorway", "asphalt", "pieces", "about"].forEach(id => navIO.observe(document.getElementById(id)));

  /* ---------------------------------------------------------
     SCROLL / RESIZE LOOP
     --------------------------------------------------------- */
  let ticking = false;
  function onScroll() {
    if (ticking) return; ticking = true;
    requestAnimationFrame(() => { updateCoastal(); updateDoor(); ticking = false; });
  }
  function onResize() { sizeCoastal(); scatter(false); onScroll(); }
  addEventListener("scroll", onScroll, { passive: true });
  addEventListener("resize", onResize);
  addEventListener("load", onResize);
  onResize();
})();
