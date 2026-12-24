/* Private appointments (citas.html): pick day + hour → Stripe → confirmation with the address.
   Hours, fee and address all come from the Worker (api/src/index.js). */
(() => {
  "use strict";
  const $ = id => document.getElementById(id);
  const HOLD = "ddd-appointment"; // booking left at Stripe: its hour is freed if they come back without paying
  const MAIL = "destroydatdenim@gmail.com";
  const DOWN = `We can't load the calendar right now. Try again in a few minutes or write to ${MAIL}.`;
  const store = { get: () => { try { return sessionStorage.getItem(HOLD); } catch { return null; } }, set: v => { try { v ? sessionStorage.setItem(HOLD, v) : sessionStorage.removeItem(HOLD); } catch {} } };
  const utc = d => new Date(`${d}T00:00:00Z`);
  const fmt = (d, o) => new Intl.DateTimeFormat("en-GB", { ...o, timeZone: "UTC" }).format(utc(d));
  const long = d => fmt(d, { weekday: "long", day: "numeric", month: "long" });
  const form = $("book");
  let data, day = null, time = null;

  async function call(path, body) {
    const r = await fetch(SHOP.api + path, body ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : undefined);
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw Object.assign(new Error(d.message || "Something went wrong. Try again."), { code: d.error });
    return d;
  }

  function button(parent, html, label, pressed, onClick) {
    const b = document.createElement("button");
    b.type = "button"; b.innerHTML = html; b.setAttribute("aria-label", label); b.setAttribute("aria-pressed", pressed);
    if (onClick) b.addEventListener("click", onClick); else b.disabled = true;
    parent.append(b);
    return b;
  }

  function drawDays() {
    const cal = $("cal"), byDate = new Map(data.days.map(d => [d.date, d]));
    cal.innerHTML = ["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"].map(d => `<span class="mono" aria-hidden="true">${d}</span>`).join("");
    const first = utc(data.days[0].date), last = utc(data.days.at(-1).date);
    first.setUTCDate(first.getUTCDate() - (first.getUTCDay() + 6) % 7);
    let month = null;
    for (const d = first; d <= last; d.setUTCDate(d.getUTCDate() + 1)) {
      const date = d.toISOString().slice(0, 10), free = !!byDate.get(date)?.times.length;
      const m = date.slice(0, 7), tag = m !== month ? `<small>${fmt(date, { month: "short" })}</small>` : "";
      month = m;
      button(cal, `${tag}${d.getUTCDate()}`, long(date) + (free ? "" : ", not available"), date === day,
        free ? () => { if (day !== date) time = null; day = date; draw(); cal.querySelector('[aria-pressed="true"]').focus({ preventScroll: true }); $("times-box").scrollIntoView({ block: "nearest" }); } : null);
    }
  }
  function drawTimes() {
    $("times-box").hidden = !day;
    if (!day) return;
    $("times-title").textContent = long(day);
    $("times").innerHTML = "";
    data.days.find(d => d.date === day).times.forEach(t =>
      button($("times"), t, t, t === time, () => { time = t; draw(); $("times").querySelector('[aria-pressed="true"]').focus(); }));
  }
  function draw() {
    drawDays(); drawTimes();
    $("msg").textContent = "";
    $("summary").textContent = day && time ? `${long(day)}, ${time}. ${data.minutes} minutes, Madrid.` : "Choose a day and a time.";
    $("pay").disabled = !(day && time);
  }

  async function load() {
    data = await call("/api/slots");
    const any = data.open && data.days.some(d => d.times.length);
    form.hidden = !any;
    $("status").textContent = any ? "" : data.open ? "Every appointment is taken for now. New dates open every day." : "Appointments open soon.";
    $("status").hidden = any;
    if (!any) return;
    if (day && !data.days.find(d => d.date === day)?.times.length) day = null;
    if (!day || !data.days.find(d => d.date === day).times.includes(time)) time = null;
    const fee = data.fee % 100 ? (data.fee / 100).toFixed(2) : data.fee / 100;
    $("pay").textContent = `BOOK AND PAY €${fee} →`;
    draw();
  }

  form.addEventListener("submit", async e => {
    e.preventDefault();
    if (!day || !time) return;
    $("pay").disabled = true; $("msg").textContent = "";
    try {
      const r = await call("/api/appointment", { slot: `${day}T${time}`, name: form.elements.name.value });
      store.set(r.id);
      location.href = r.url;
    } catch (err) {
      const text = err instanceof TypeError ? "No connection. Try again." : err.message;
      if (err.code === "slot_taken") await load().catch(() => {});
      $("msg").textContent = text;
      $("pay").disabled = !(day && time);
    }
  });

  async function confirmed(sid) {
    $("intro").hidden = $("status").hidden = true;
    $("done").hidden = false;
    const say = (title, text) => { $("done-title").textContent = title; $("done-text").textContent = text; };
    say("One moment", "We're confirming your payment.");
    for (let i = 0; i < 8; i++) { // Stripe's webhook can arrive a few seconds after the redirect
      const a = await call(`/api/appointment?session_id=${encodeURIComponent(sid)}`).catch(() => null);
      if (a?.status === "paid") {
        store.set(null);
        say("See you in Madrid", `Your appointment is confirmed.${a.emailed ? " We've sent the details to your email." : ""} The showroom is private, so please keep the address to yourself.`);
        $("d-when").textContent = a.when; $("d-where").textContent = a.address;
        $("d-map").href = `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(a.address)}`;
        $("details").hidden = false; $("done-title").focus();
        return;
      }
      if (a?.status === "cancelled" || a?.status === "expired") return say("Not booked", `This appointment is no longer active. Questions? Write to ${MAIL}.`);
      await new Promise(r => setTimeout(r, 2500));
    }
    say("Almost there", `Your payment is still being confirmed. You'll get an email with the address as soon as it's done. Nothing after an hour? Write to ${MAIL}.`);
  }

  async function start() {
    const sid = new URLSearchParams(location.search).get("session_id");
    if (sid) return confirmed(sid);
    const held = store.get();
    if (held) { store.set(null); await call("/api/appointment/release", { id: held }).catch(() => {}); }
    await load().catch(() => { $("status").hidden = false; $("status").textContent = DOWN; });
    if (location.hash === "#book" && !form.hidden) form.scrollIntoView();
  }
  start();
  addEventListener("pageshow", e => { if (e.persisted) start(); }); // Back button from Stripe
})();
