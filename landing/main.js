/* =========================================================
   ARGUS · landing page scripts
   Edit CONFIG to wire real links and the contract address.
   ========================================================= */
const CONFIG = {
  chromeStoreUrl: "",      // Chrome Web Store listing for the Argus extension
  xUrl: "",                // official X account
  telegramUrl: "",         // official Telegram
  contractAddress: "",     // $ARGUS mint, once launched
};

const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
const finePointer = window.matchMedia("(pointer: fine)").matches;
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];

/* ---------------- config wiring ---------------- */
function wireConfig() {
  const map = { chrome: CONFIG.chromeStoreUrl, x: CONFIG.xUrl, telegram: CONFIG.telegramUrl };
  $$("[data-link]").forEach((a) => {
    const channel = a.dataset.link;
    const url = map[channel];
    if (!url) {
      if (channel !== "chrome") a.remove();
      return;
    }
    a.href = url;
    a.target = "_blank";
    a.rel = "noopener noreferrer";
    if (channel === "chrome" && a.firstChild?.nodeType === Node.TEXT_NODE) a.firstChild.textContent = "Add to Chrome ";
  });
  if (CONFIG.chromeStoreUrl) $("[data-chrome-release]").textContent = "Install Argus from the Chrome Web Store.";
  if (CONFIG.contractAddress) {
    $("[data-ca]").textContent = CONFIG.contractAddress;
    const btn = $("[data-copy-ca]");
    btn.disabled = false;
    btn.addEventListener("click", async () => {
      try { await navigator.clipboard.writeText(CONFIG.contractAddress); } catch { /* clipboard blocked */ }
      const label = btn.querySelector("span");
      label.textContent = "Copied";
      setTimeout(() => (label.textContent = "Copy"), 1600);
    });
  }
  const y = $("[data-year]"); if (y) y.textContent = new Date().getFullYear();
}

/* ---------------- shared pointer state ---------------- */
const pointer = { x: innerWidth / 2, y: innerHeight * 0.35, nx: 0, ny: 0 };
window.addEventListener("pointermove", (e) => {
  pointer.x = e.clientX; pointer.y = e.clientY;
  pointer.nx = (e.clientX / innerWidth) * 2 - 1;
  pointer.ny = -((e.clientY / innerHeight) * 2 - 1);
}, { passive: true });

/* ---------------- header, menu, active link ---------------- */
function initHeader() {
  const html = document.documentElement;
  const onScroll = () => html.classList.toggle("scrolled", scrollY > 20);
  onScroll(); addEventListener("scroll", onScroll, { passive: true });

  const burger = $(".burger"), menu = $(".mobile-menu");
  const setOpen = (open) => {
    html.classList.toggle("menu-open", open);
    burger.setAttribute("aria-expanded", String(open));
    menu.hidden = !open;
  };
  burger.addEventListener("click", () => setOpen(menu.hidden));
  $$("a", menu).forEach((a) => a.addEventListener("click", () => setOpen(false)));

  const links = $$(".nav-links a");
  const sections = links.map((a) => $(a.getAttribute("href"))).filter(Boolean);
  const io = new IntersectionObserver((entries) => {
    entries.forEach((e) => {
      if (!e.isIntersecting) return;
      links.forEach((a) => a.classList.toggle("active", a.getAttribute("href") === "#" + e.target.id));
    });
  }, { rootMargin: "-45% 0px -50% 0px" });
  sections.forEach((s) => io.observe(s));
}

/* ---------------- reveal on scroll ---------------- */
function initReveal() {
  const io = new IntersectionObserver((entries) => {
    entries.forEach((e) => { if (e.isIntersecting) { e.target.classList.add("in"); io.unobserve(e.target); } });
  }, { threshold: 0.15, rootMargin: "0px 0px -6% 0px" });
  $$("[data-reveal]").forEach((el) => io.observe(el));
}

/* ---------------- glass spotlight + 3D tilt ---------------- */
function initPointerFx() {
  if (!finePointer) return;
  document.documentElement.classList.add("has-pointer");
  initCursorEye();

  document.addEventListener("pointermove", (e) => {
    const g = e.target.closest && e.target.closest(".card, .panel-box");
    if (!g) return;
    const r = g.getBoundingClientRect();
    g.style.setProperty("--mx", e.clientX - r.left + "px");
    g.style.setProperty("--my", e.clientY - r.top + "px");
  }, { passive: true });
}

/* ---------------- pixel eye that trails the cursor ---------------- */
function initCursorEye() {
  const cv = $(".eye-cursor");
  if (!cv) return;
  const ctx = cv.getContext("2d");
  const COLS = 15, ROWS = 9, CELL = 3;            // 45 × 27 CSS px
  const HW = 7.4, HH = 4.6;                       // almond half-width / half-height in cells
  const dpr = Math.min(devicePixelRatio || 1, 2);
  const c = CELL * dpr;
  cv.width = COLS * c; cv.height = ROWS * c;
  cv.style.width = COLS * CELL + "px"; cv.style.height = ROWS * CELL + "px";

  let ex = pointer.x, ey = pointer.y, ix = 0, iy = 0, dil = 0, shown = false;
  let nextBlink = performance.now() + 2500, blinkAt = -1, hot = false;
  const almond = (x, y, b) => Math.abs(x) < HW && Math.abs(y) < HH * b * (1 - (x / HW) ** 2);

  document.addEventListener("pointerover", (e) => { hot = !!(e.target.closest && e.target.closest("a, button, summary, .eye-stage")); }, { passive: true });
  document.addEventListener("mouseout", (e) => { if (!e.relatedTarget) { shown = false; cv.style.opacity = "0"; } });
  addEventListener("pointermove", () => { if (!shown) { shown = true; cv.style.opacity = "1"; } }, { passive: true });

  (function frame(now) {
    requestAnimationFrame(frame);
    // trail a little below-right of the pointer, with lag
    const tx = pointer.x + 20, ty = pointer.y + 22;
    const k = reduceMotion ? 1 : 0.16;
    ex += (tx - ex) * k; ey += (ty - ey) * k;
    cv.style.transform = `translate3d(${(ex - (COLS * CELL) / 2).toFixed(1)}px, ${(ey - (ROWS * CELL) / 2).toFixed(1)}px, 0)`;

    // the iris looks at the pointer it is chasing
    const dx = pointer.x - ex, dy = pointer.y - ey, len = Math.hypot(dx, dy) || 1;
    const reach = Math.min(1, len / 30);
    ix += ((dx / len) * reach * 3.1 - ix) * 0.25;
    iy += ((dy / len) * reach * 1.5 - iy) * 0.25;
    dil += ((hot ? 0.9 : 0) - dil) * 0.2;

    let b = 1;
    if (!reduceMotion && now > nextBlink && blinkAt < 0) blinkAt = now;
    if (blinkAt >= 0) {
      const p = (now - blinkAt) / 200;
      b = p < 1 ? Math.max(0.08, 1 - Math.sin(p * Math.PI)) : 1;
      if (p >= 1) { blinkAt = -1; nextBlink = now + 2500 + Math.random() * 4000; }
    }

    ctx.clearRect(0, 0, cv.width, cv.height);
    for (let j = 0; j < ROWS; j++) {
      for (let i = 0; i < COLS; i++) {
        const x = i - (COLS - 1) / 2, y = j - (ROWS - 1) / 2;
        if (!almond(x, y, b)) continue;
        const edge = !almond(x * 1.2, y * 1.28, b) || b < 0.3;
        let col;
        if (edge) col = "#a370ff";
        else {
          const d = Math.hypot(x - ix, (y - iy) * 1.1);
          if (d < 1.1 + dil) col = "#050407";
          else if (d < 2.9) col = (i + j) % 2 && d > 2.1 ? "#4c0fb0" : "#761cf4";
          else col = "#faeed7";
          if (Math.abs(x - ix - 1) < 0.5 && Math.abs(y - iy + 1) < 0.5 && d < 2.9) col = "#ffffff";
        }
        ctx.fillStyle = col;
        ctx.fillRect(i * c, j * c, c, c);
      }
    }
  })(performance.now());
}

/* ---------------- count-up stats ---------------- */
function initCounters() {
  const io = new IntersectionObserver((entries) => {
    entries.forEach((e) => {
      if (!e.isIntersecting) return;
      io.unobserve(e.target);
      const el = e.target, end = +el.dataset.count, suffix = el.dataset.suffix || "";
      const fmt = (v) => (el.dataset.format === "comma" ? v.toLocaleString("en-US") : String(v)) + suffix;
      if (reduceMotion || end === 0) { el.textContent = fmt(end); return; }
      const dur = 1800, t0 = performance.now();
      (function tick(now) {
        const p = Math.min(1, (now - t0) / dur), ease = 1 - Math.pow(1 - p, 4);
        el.textContent = fmt(Math.round(end * ease));
        if (p < 1) requestAnimationFrame(tick);
      })(t0);
    });
  }, { threshold: 0.6 });
  $$("[data-count]").forEach((el) => io.observe(el));
}

/* ---------------- product demo: X feed → click → side panel ---------------- */
function initDemo() {
  const root = $("[data-demo]");
  if (!root) return;
  const sticky = $(".demo-sticky", root), stage = $(".demo-stage", root), canvas = $(".demo-canvas", root);
  const chrome = $(".chrome", root), scroller = $(".x-scroller", root);
  const target = $(".xp-target", root), btn = $("[data-argus-target]", root), cursor = $(".cursor", root);
  const ap = $(".ap", root), apView = $(".ap-view", root), apInner = $(".ap-inner", root);
  const steps = $$(".demo-steps li", root), bar = $(".demo-progress i", root);

  const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));
  const seg = (p, a, b) => clamp((p - a) / (b - a));
  const ease = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
  const lerp = (a, b, t) => a + (b - a) * t;

  let CW = 1280, CH = 780, scale = 1, compact = null;
  function layout() {
    const isCompact = document.documentElement.clientWidth < 760;
    if (isCompact !== compact) {
      compact = isCompact;
      chrome.classList.toggle("compact", compact);
      CW = compact ? 420 : 1280; CH = compact ? 760 : 780;
      canvas.style.width = CW + "px"; canvas.style.height = CH + "px";
    }
    const r = stage.getBoundingClientRect();
    scale = Math.min(r.width / CW, r.height / CH);
    canvas.style.setProperty("--s", scale.toFixed(4));
  }

  // centre of an element inside the (unscaled) chrome window
  const local = (el) => {
    const a = el.getBoundingClientRect(), c = chrome.getBoundingClientRect();
    return { x: (a.left - c.left + a.width / 2) / scale, y: (a.top - c.top + a.height / 2) / scale };
  };

  let lastP = -1;
  function render(force) {
    const r = root.getBoundingClientRect();
    const total = r.height - sticky.offsetHeight;
    const p = clamp(-r.top / total);
    if (!force && Math.abs(p - lastP) < 0.0002) return;
    lastP = p;

    // 1 · the feed scrolls until the post sits under the tabs
    const feedMax = Math.max(0, target.offsetTop - (compact ? 10 : 24));
    scroller.style.transform = `translate3d(0, ${-feedMax * ease(seg(p, 0.02, 0.26))}px, 0)`;

    // 2 · the pointer travels to the Argus eye on that post and clicks
    const t = local(btn);
    const sx = CW * (compact ? 0.55 : 0.62), sy = CH * 0.96;
    const m = ease(seg(p, 0.27, 0.39));
    let x = lerp(sx, t.x - 4, m), y = lerp(sy, t.y - 3, m) - Math.sin(m * Math.PI) * 30;
    const away = ease(seg(p, 0.47, 0.56));
    x += away * (compact ? 20 : 160); y += away * 40;
    cursor.style.transform = `translate3d(${x}px, ${y}px, 0)`;
    cursor.style.opacity = String(clamp(seg(p, 0.24, 0.28) - away));

    btn.classList.toggle("hover", p >= 0.375 && p < 0.47);
    const down = p >= 0.41 && p < 0.44;
    btn.classList.toggle("press", down);
    cursor.classList.toggle("down", down);
    btn.classList.toggle("busy", p >= 0.43 && p < 0.7);
    btn.classList.toggle("done", p >= 0.7);
    target.classList.toggle("lit", p >= 0.41);

    // 3 · Chrome opens the side panel and Argus checks the post
    chrome.classList.toggle("panel-open", p >= 0.44);
    const state = p < 0.53 ? "busy1" : p < 0.68 ? "busy2" : "result";
    if (ap.dataset.state !== state) ap.dataset.state = state;

    // 4 · result: the panel scrolls down to the candidate card
    const apMax = Math.max(0, apInner.scrollHeight - apView.clientHeight);
    const k = state === "result" ? ease(seg(p, 0.74, 0.95)) : 0;
    apInner.style.transform = `translate3d(0, ${-apMax * 0.62 * k}px, 0)`;

    const step = p < 0.27 ? 0 : p < 0.44 ? 1 : p < 0.68 ? 2 : 3;
    steps.forEach((s, i) => s.classList.toggle("on", i === step));
    bar.style.width = (p * 100).toFixed(2) + "%";
  }

  let ticking = false;
  addEventListener("scroll", () => {
    if (ticking) return;
    ticking = true;
    requestAnimationFrame(() => { ticking = false; render(); });
  }, { passive: true });
  addEventListener("resize", () => { layout(); render(true); });
  // X reflows while the panel opens; keep the pointer in place during it
  chrome.addEventListener("transitionend", () => render(true));
  layout(); render(true);
  if (document.fonts) document.fonts.ready.then(() => { layout(); render(true); });
}

/* ---------------- launch watcher feed (illustrative) ---------------- */
function initFeed() {
  const feed = $(".feed");
  if (!feed) return;
  const pool = [
    ["🦉", "Owl of Minerva", "OWL", "pump.fun", true],
    ["🌙", "Moon Veil", "VEIL", "Meteora DBC", true],
    ["🐸", "Croak Society", "CROAK", "pump.fun", true],
    ["🔮", "Orbling", "ORB", "pump.fun", false],
    ["🦋", "Night Moth", "MOTH", "Meteora DBC", true],
    ["👁️", "Third Glance", "GLANCE", "pump.fun", true],
    ["🐈‍⬛", "Nox Cat", "NOX", "pump.fun", false],
    ["✨", "Glint", "GLINT", "Meteora DBC", true],
    ["🪐", "Saturnine", "SAT", "pump.fun", true],
    ["🐺", "Lunar Pack", "PACK", "pump.fun", false],
  ];
  let i = 0;
  const rows = [];
  const row = ([em, name, tk, src, linked]) => {
    const el = document.createElement("div");
    el.className = "feed-row";
    el.innerHTML = `<div class="feed-av">${em}</div>
      <div><div class="feed-name">${name}<span>$${tk}</span></div><div class="feed-src">${src}</div></div>
      <span class="feed-link ${linked ? "" : "none"}">${linked ? "links post" : "no post"}</span>
      <span class="feed-time" data-age="0">now</span>`;
    return el;
  };
  const push = () => {
    const el = row(pool[i++ % pool.length]);
    feed.prepend(el); rows.unshift(el);
    while (rows.length > 6) rows.pop().remove();
    rows.forEach((r, j) => {
      const age = $(".feed-time", r);
      const a = +age.dataset.age + (j ? 2 : 0);
      age.dataset.age = a; age.textContent = a ? a + "s" : "now";
    });
  };
  for (let k = 0; k < 5; k++) push();
  if (reduceMotion) return;
  let vis = false;
  new IntersectionObserver(([e]) => (vis = e.isIntersecting)).observe(feed);
  setInterval(() => { if (vis && !document.hidden) push(); }, 2200);
}

/* ---------------- hash comparison (illustrative) ---------------- */
function initHashCompare() {
  const a = $('[data-hgrid="a"]'), b = $('[data-hgrid="b"]'), dist = $("[data-hdist]");
  if (!a) return;
  for (let i = 0; i < 64; i++) { a.appendChild(document.createElement("i")); b.appendChild(document.createElement("i")); }
  const ca = $$("i", a), cb = $$("i", b);
  const draw = () => {
    const bits = ca.map(() => Math.random() > 0.52);
    const flips = Math.random() > 0.55 ? [] : [Math.floor(Math.random() * 64), Math.floor(Math.random() * 64)].filter((v, i, arr) => arr.indexOf(v) === i);
    ca.forEach((c, i) => { c.className = bits[i] ? "on" : ""; });
    cb.forEach((c, i) => {
      const flipped = flips.includes(i);
      c.className = flipped ? "diff" : bits[i] ? "on" : "";
    });
    dist.textContent = `${flips.length}/64`;
    dist.style.color = flips.length ? "var(--amber)" : "var(--mint)";
  };
  draw();
  if (!reduceMotion) setInterval(() => { if (!document.hidden) draw(); }, 2600);
}

/* ---------------- coin edge thickness ---------------- */
function initCoin() {
  const edge = $(".coin-edge");
  if (!edge) return;
  for (let z = -13; z <= 13; z += 1.5) {
    const i = document.createElement("i");
    i.style.transform = `translateZ(${z}px)`;
    edge.appendChild(i);
  }
}

/* ---------------- boot ---------------- */
function boot() {
  wireConfig();
  initHeader();
  initReveal();
  initPointerFx();
  initCounters();
  initDemo();
  initFeed();
  initHashCompare();
  initCoin();
  requestAnimationFrame(() => document.documentElement.classList.add("ready"));
}
if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot);
else boot();
