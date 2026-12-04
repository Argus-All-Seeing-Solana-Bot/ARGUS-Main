/* ARGUS landing: page logic.
   - starts the violet tide background (fx.js)
   - hero demo: a 13-step loop at 850 ms per step
   - use cases: the item nearest 45% of the viewport drives the sticky stage;
     under 900px each item shows its own screen inline instead
   - engine tiles: launch feed, hash grids and trade-row highlight on a 1.9 s tick
   All demo data is illustrative. */
(() => {
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];

  /* ---------- background ---------- */
  (function startTide() {
    if (window.argusTide) window.argusTide($('#tide'), $('#grain'), { intensity: 0.9 });
    else setTimeout(startTide, 40);
  })();

  /* ---------- hero demo ---------- */
  const H = (name) => $(`[data-h="${name}"]`);
  const hero = {
    cursor: H('cursor'), eye: H('eye'), tip: H('tip'), post: H('post'), mint: H('mint'), scan: H('scan'),
    panel: H('panel'), checking: H('checking'), result: H('result'), t1: H('t1'), t2: H('t2'), t3: H('t3'),
    status: H('status'), dot: H('status-dot'), clock: H('clock'), phases: $$('.phase', H('phases')),
  };
  const CURSOR = [[150, 120], [70, 50], [2, 4], [2, 4], [120, -110], [150, -150]];
  const STATUS = [
    ['Scrolling x.com', '#9a91a6'],
    ['Eye pressed · reading post', '#a370ff'],
    ['Verifying on Solana', '#a370ff'],
    ['Match · exact address', '#5bf0a2'],
  ];
  function renderHero(st) {
    const [cx, cy] = CURSOR[Math.min(st, 5)];
    hero.cursor.style.transform = `translate(${cx}px, ${cy}px) scale(${st === 2 ? 0.82 : 1})`;
    hero.cursor.style.opacity = st >= 5 ? '0' : '1';
    hero.eye.classList.toggle('on', st >= 1 && st <= 4);
    hero.tip.classList.toggle('on', st === 1 || st === 2);
    hero.post.classList.toggle('lit', st >= 3 && st <= 11);
    hero.mint.classList.toggle('on', st >= 4);
    hero.panel.classList.toggle('on', st >= 3);
    hero.checking.classList.toggle('on', st >= 3 && st < 6);
    hero.result.classList.toggle('on', st >= 6);
    hero.t1.classList.toggle('ok', st >= 3);
    hero.t2.classList.toggle('ok', st >= 4);
    hero.t3.classList.toggle('ok', st >= 5);
    const phase = st < 2 ? 0 : st < 4 ? 1 : st < 6 ? 2 : 3;
    const [label, color] = STATUS[phase];
    hero.status.textContent = label;
    hero.status.style.color = color;
    hero.dot.style.background = color;
    hero.dot.style.boxShadow = `0 0 8px ${color}`;
    hero.phases.forEach((p, i) => {
      p.classList.toggle('done', i < phase);
      p.classList.toggle('now', i === phase);
    });
    if (st === 3 && !reduce && hero.scan.animate) {
      hero.scan.animate(
        [{ top: '0%', opacity: 1 }, { top: '100%', opacity: 1 }, { top: '100%', opacity: 0 }],
        { duration: 1100, easing: 'cubic-bezier(.7,0,.2,1)' },
      );
    }
  }
  const pad = (v) => String(v).padStart(2, '0');
  function tickClock() {
    const d = new Date();
    hero.clock.textContent = `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())} UTC`;
  }
  tickClock();
  setInterval(tickClock, 1000);
  if (reduce) renderHero(7);
  else {
    let step = 0;
    renderHero(step);
    setInterval(() => {
      if (document.hidden) return;
      step = (step + 1) % 13;
      renderHero(step);
    }, 850);
  }

  /* ---------- use cases ---------- */
  const items = $$('.uc-item');
  const screens = $$('.uc-screen');
  const stage = $('.uc-stage');
  const head = $('[data-uc-head]');
  const progress = $('[data-uc-progress]');
  const narrow = matchMedia('(max-width: 900px)');
  let active = -1;

  function activate(i) {
    if (i === active) return;
    active = i;
    items.forEach((el, j) => el.classList.toggle('is-active', narrow.matches || j === i));
    screens.forEach((el, j) => {
      el.classList.toggle('is-active', j === i);
      el.classList.toggle('is-before', j < i);
    });
    const it = items[i];
    head.textContent = `${$('.uc-num span', it).textContent} / 08 — ${$('.uc-title', it).textContent}`;
    progress.style.height = `${((i + 1) / 8) * 100}%`;
  }
  function nearest() {
    if (narrow.matches) return;
    const line = innerHeight * 0.45;
    let best = active < 0 ? 0 : active;
    let bestD = Infinity;
    items.forEach((el, i) => {
      const r = el.getBoundingClientRect();
      const d = line < r.top ? r.top - line : line > r.bottom ? line - r.bottom : 0;
      if (d < bestD) { bestD = d; best = i; }
    });
    activate(best);
  }
  let raf = 0;
  addEventListener('scroll', () => {
    if (raf) return;
    raf = requestAnimationFrame(() => { raf = 0; nearest(); });
  }, { passive: true });
  items.forEach((el, i) =>
    el.addEventListener('click', () => {
      if (narrow.matches) return;
      scrollTo({ top: el.getBoundingClientRect().top + scrollY - innerHeight * 0.3, behavior: reduce ? 'auto' : 'smooth' });
    }),
  );
  // Under 900px the sticky stage is hidden: move each screen into its item, and back again.
  function placeScreens() {
    screens.forEach((screen, i) => {
      if (narrow.matches) $('.uc-slot', items[i]).append(screen);
      else stage.append(screen);
    });
    active = -1;
    activate(0);
    nearest();
  }
  narrow.addEventListener('change', placeScreens);
  placeScreens();

  /* ---------- engine tiles (illustrative data) ---------- */
  const LAUNCHES = [
    ['CR', 'Croak Society', '$CROAK', 'pump.fun', 'links post ✓', 'yes'],
    ['HB', 'hat boy', '$HATB', 'Meteora DBC', 'no X link', 'no'],
    ['MC', 'Moon Clerk', '$CLERK', 'pump.fun', 'links post ✓', 'yes'],
    ['PX', 'pixel monk', '$MONK', 'pump.fun', 'links profile', 'prof'],
    ['NO', 'Night Oracle', '$ORCL', 'Meteora DBC', 'no X link', 'no'],
    ['FS', 'frog season', '$FSZN', 'pump.fun', 'links post ✓', 'yes'],
    ['TR', 'trench rat', '$RAT', 'pump.fun', 'links profile', 'prof'],
  ];
  const TIMES = ['now', '9s', '22s', '41s', '1m'];
  const feed = $('[data-feed]');
  const rows = TIMES.map((t, i) => {
    const row = document.createElement('div');
    row.className = `feed-row${i === 0 ? ' new' : ''}`;
    row.innerHTML = '<span class="ab"></span><div class="nm"><b></b> <span></span></div><span class="lk"></span><span class="t"></span>';
    $('.t', row).textContent = t;
    feed.append(row);
    return row;
  });

  const BASE = Array.from({ length: 64 }, (_, i) => (((i * 37 + 11) % 7) < 3 ? 1 : 0));
  const cells = (host) => BASE.map((on) => {
    const s = document.createElement('span');
    if (on) s.className = 'on';
    host.append(s);
    return s;
  });
  const hashA = cells($('[data-hash="a"]'));
  const hashB = cells($('[data-hash="b"]'));
  cells($('[data-lens-bits]'));
  const hashDist = $('[data-hash-dist]');
  const trades = $$('[data-trades] > div');

  function tick(tk) {
    rows.forEach((row, i) => {
      const l = LAUNCHES[(tk * 6 + LAUNCHES.length * 4 - i) % LAUNCHES.length];
      $('.ab', row).textContent = l[0];
      $('.nm b', row).textContent = l[1];
      $('.nm span', row).textContent = `${l[2]} · ${l[3]}`;
      const link = $('.lk', row);
      link.textContent = l[4];
      link.className = `lk ${l[5]}`;
    });
    const dist = [0, 2, 1, 3][tk % 4];
    const flips = new Set();
    for (let j = 0; j < dist; j++) flips.add((tk * 13 + j * 23) % 64);
    hashA.forEach((s, i) => { s.className = BASE[i] ? 'on' : ''; });
    hashB.forEach((s, i) => { s.className = flips.has(i) ? 'diff' : BASE[i] ? 'on' : ''; });
    hashDist.textContent = `${dist}/64`;
    trades.forEach((row, i) => row.classList.toggle('on', i === tk % 4));
  }
  let tk = 0;
  tick(tk);
  if (!reduce) setInterval(() => { if (!document.hidden) tick(++tk); }, 1900);
})();
