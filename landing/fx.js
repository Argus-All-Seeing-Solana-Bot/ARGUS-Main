/* ARGUS landing effects: violet tide (WebGL), grain, text scramble, reveals, counters,
   meters, marquee, cycle, lens, eye and base58 noise. Ported from the design handoff
   (argus-fx.js). Honors prefers-reduced-motion. */
(function () {
  if (window.__argusFx) return; window.__argusFx = true;
  var reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  var GL = 'ABCDEFGHJKMNPQRSTUVWXYZ0123456789$#%&*+=<>/', B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
  function rnd(s) { return s[Math.random() * s.length | 0]; }

  /* ---------- violet tide (WebGL) ---------- */
  var FS = [
    'precision highp float;uniform vec2 r;uniform float t;uniform vec2 m;uniform float k;uniform float s;',
    'float h(vec2 p){p=fract(p*vec2(123.34,456.21));p+=dot(p,p+45.32);return fract(p.x*p.y);}',
    'float n(vec2 p){vec2 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);return mix(mix(h(i),h(i+vec2(1,0)),f.x),mix(h(i+vec2(0,1)),h(i+vec2(1,1)),f.x),f.y);}',
    'float fbm(vec2 p){float v=0.,a=.5;mat2 R=mat2(.8,.6,-.6,.8);for(int i=0;i<5;i++){v+=a*n(p);p=R*p*2.03+3.1;a*=.5;}return v;}',
    'void main(){vec2 p=(gl_FragCoord.xy-.5*r)/r.y;vec2 uv=gl_FragCoord.xy/r;float T=t*.04;',
    'vec2 mp=(m-.5*r)/r.y;vec2 dm=p-mp;float md=length(dm);float g=exp(-md*md*5.);',
    'vec2 P=(p+vec2(0.,s*.3))*.7;P+=dm*g*.4;',
    'vec2 q=vec2(fbm(P*1.3+vec2(0.,T)),fbm(P*1.3+vec2(5.2,1.3)-T*.8));',
    'vec2 w=vec2(fbm(P*1.5+2.8*q+vec2(1.7,9.2)+T*1.3),fbm(P*1.5+2.8*q+vec2(8.3,2.8)-T));',
    'float f=fbm(P*1.1+3.2*w);',
    'float a1=smoothstep(1.5,0.,length(p-vec2(.85,.45+sin(T*2.)*.12)));',
    'float a2=smoothstep(1.3,0.,length(p-vec2(-.95,-.65+cos(T*1.6)*.1)));',
    'float a3=smoothstep(1.05,0.,length(p-vec2(.1+sin(T)*.3,-1.+fract(s*.5)*.4)));',
    'float mask=clamp(a1+a2*.75+a3*.5,0.,1.3);',
    'float d=(smoothstep(.24,.92,f)*1.1+.18)*mask*k+g*smoothstep(.15,.85,f)*.7*k;',
    'vec3 c=vec3(.02,.012,.03);',
    'c=mix(c,vec3(.13,.03,.32),smoothstep(.04,.36,d));',
    'c=mix(c,vec3(.42,.1,.92),smoothstep(.3,.86,d));',
    'c=mix(c,vec3(.86,.76,1.),smoothstep(.82,1.4,d)*.55);',
    'c*=1.-.62*pow(length(uv-.5)*1.2,2.);gl_FragColor=vec4(c,1.);}'
  ].join('\n');

  function grainTile() {
    var tile = document.createElement('canvas'); tile.width = tile.height = 180;
    var tc = tile.getContext('2d'), img = tc.createImageData(180, 180);
    for (var i = 0; i < img.data.length; i += 4) { var v = Math.random() * 255; img.data[i] = img.data[i + 1] = img.data[i + 2] = v; img.data[i + 3] = 40; }
    tc.putImageData(img, 0, 0); return tile;
  }

  window.argusTide = function (canvas, grain, opts) {
    opts = opts || {};
    var k = opts.intensity == null ? 1 : opts.intensity, SC = .5;
    var gl = canvas.getContext('webgl', { antialias: false, alpha: false, preserveDrawingBuffer: true });
    if (!gl) return function () {};
    function sh(type, src) { var o = gl.createShader(type); gl.shaderSource(o, src); gl.compileShader(o); return o; }
    var pr = gl.createProgram();
    gl.attachShader(pr, sh(gl.VERTEX_SHADER, 'attribute vec2 p;void main(){gl_Position=vec4(p,0,1);}'));
    gl.attachShader(pr, sh(gl.FRAGMENT_SHADER, FS)); gl.linkProgram(pr); gl.useProgram(pr);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    var loc = gl.getAttribLocation(pr, 'p'); gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
    var uR = gl.getUniformLocation(pr, 'r'), uT = gl.getUniformLocation(pr, 't'), uM = gl.getUniformLocation(pr, 'm'), uK = gl.getUniformLocation(pr, 'k'), uS = gl.getUniformLocation(pr, 's');
    var tile = grainTile(), g = grain && grain.getContext('2d'), pat;
    function resize() {
      canvas.width = Math.max(1, innerWidth * SC | 0); canvas.height = Math.max(1, innerHeight * SC | 0);
      gl.viewport(0, 0, canvas.width, canvas.height);
      if (g) { grain.width = innerWidth; grain.height = innerHeight; pat = g.createPattern(tile, 'repeat'); }
    }
    resize(); addEventListener('resize', resize);
    var mx = innerWidth * .72, my = innerHeight * .3, sx = mx, sy = my, ss = 0;
    function mm(e) { mx = e.clientX; my = e.clientY; }
    addEventListener('pointermove', mm);
    var raf, f = 0, t0 = performance.now();
    function draw(now) {
      var t = (now - t0) / 1000 + 20;
      sx += (mx - sx) * .045; sy += (my - sy) * .045; ss += (scrollY / innerHeight - ss) * .06;
      gl.uniform2f(uR, canvas.width, canvas.height); gl.uniform1f(uT, t);
      gl.uniform2f(uM, sx * SC, (innerHeight - sy) * SC); gl.uniform1f(uK, k); gl.uniform1f(uS, ss);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      if (g && f++ % 3 === 0) {
        g.clearRect(0, 0, grain.width, grain.height); g.save();
        g.translate(-Math.random() * 180, -Math.random() * 180); g.fillStyle = pat;
        g.fillRect(0, 0, grain.width + 180, grain.height + 180); g.restore();
      }
      if (!reduce) raf = requestAnimationFrame(draw);
    }
    raf = requestAnimationFrame(draw);
    return function () { cancelAnimationFrame(raf); removeEventListener('resize', resize); removeEventListener('pointermove', mm); };
  };

  /* ---------- text scramble ---------- */
  function texts(el) { var w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT), a = []; while (w.nextNode()) if (w.currentNode.nodeValue.trim()) a.push(w.currentNode); return a; }
  var running = new WeakMap();
  function scramble(el, dur) {
    if (reduce || running.get(el)) return;
    var nodes = texts(el); if (!nodes.length) return;
    var orig = nodes.map(function (n) { return n.nodeValue; }), total = orig.join('').length, th = [], i = 0;
    orig.forEach(function (o) { for (var j = 0; j < o.length; j++, i++) th.push((i / total) * .72 + Math.random() * .28); });
    running.set(el, true); var t0 = performance.now();
    (function step(now) {
      var p = (now - t0) / dur, kk = 0;
      nodes.forEach(function (n, ni) { var o = orig[ni], s = ''; for (var j = 0; j < o.length; j++, kk++) { var c = o[j]; s += (c === ' ' || p >= th[kk]) ? c : rnd(GL); } n.nodeValue = s; });
      if (p < 1) requestAnimationFrame(step); else { nodes.forEach(function (n, ni) { n.nodeValue = orig[ni]; }); running.set(el, false); }
    })(t0);
  }
  window.argusScramble = scramble;
  document.addEventListener('pointerover', function (e) {
    var el = e.target.closest && e.target.closest('[data-hover-scramble]');
    if (el && !el.contains(e.relatedTarget)) scramble(el, 420);
  });

  /* ---------- live base58 noise ---------- */
  setInterval(function () {
    document.querySelectorAll('[data-b58]').forEach(function (el) {
      var n = +el.getAttribute('data-b58') || 8, s = '';
      for (var j = 0; j < n; j++) s += rnd(B58);
      var t = el.firstChild; if (!t || t.nodeType !== 3) { t = document.createTextNode(''); el.insertBefore(t, el.firstChild); }
      t.nodeValue = s;
    });
  }, reduce ? 800 : 90);

  /* ---------- eye: pupil follows pointer ---------- */
  addEventListener('pointermove', function (e) {
    document.querySelectorAll('[data-eye]').forEach(function (el) {
      var p = el.querySelector('[data-pupil]'); if (!p) return;
      var b = el.getBoundingClientRect(), cx = b.left + b.width / 2, cy = b.top + b.height * (+el.getAttribute('data-eye-y') || .64);
      var dx = e.clientX - cx, dy = e.clientY - cy, d = Math.hypot(dx, dy) || 1, R = +el.getAttribute('data-eye') || 6;
      var m = Math.min(1, d / 400) * R;
      p.style.transform = 'translate(' + (dx / d * m).toFixed(2) + 'px,' + (dy / d * m * .6).toFixed(2) + 'px)';
    });
  });

  /* ---------- element behaviours ---------- */
  var E = 'cubic-bezier(.7,0,.2,1)';
  var seen = new WeakSet();
  var io = new IntersectionObserver(function (es) {
    es.forEach(function (e) { if (e.isIntersecting) { io.unobserve(e.target); fire(e.target); } });
  }, { threshold: .12, rootMargin: '0px 0px -6% 0px' });
  function fire(el) {
    if (el.__rv) el.__rv.play();
    if (el.hasAttribute('data-scramble')) setTimeout(function () { scramble(el, +el.getAttribute('data-scramble') || 1000); }, +el.getAttribute('data-reveal') || 0);
    if (el.hasAttribute('data-count')) count(el);
    if (el.hasAttribute('data-meter') && !reduce) el.animate([{ transform: 'scaleX(0)' }, { transform: 'scaleX(1)' }], { duration: 1400, delay: +el.getAttribute('data-meter') || 0, easing: 'cubic-bezier(.16,.8,.2,1)', fill: 'both' });
  }
  function count(el) {
    var to = +el.getAttribute('data-count'), suf = el.getAttribute('data-suffix') || '', comma = el.hasAttribute('data-comma'), t0 = performance.now(), D = reduce ? 1 : 1600;
    function fmt(v) { v = Math.round(v); return (comma ? v.toLocaleString('en-US') : String(v)) + suf; }
    (function step(now) { var p = Math.min(1, (now - t0) / D), e = 1 - Math.pow(1 - p, 4); el.textContent = fmt(to * e); if (p < 1) requestAnimationFrame(step); })(t0);
  }
  function cycle(el) {
    var list = (el.getAttribute('data-cycle') || '').split('|'), ms = +el.getAttribute('data-cycle-ms') || 2400, i = 0;
    var t = el.querySelector('[data-cycle-text]') || el;
    setInterval(function () { if (!el.isConnected) return; i = (i + 1) % list.length; t.textContent = list[i]; scramble(t, 520); }, ms);
  }
  function setup(el) {
    if (seen.has(el)) return; seen.add(el);
    if (el.hasAttribute('data-reveal') && !reduce) {
      var a = el.animate([{ opacity: 0, transform: 'translateY(32px)', filter: 'blur(10px)' }, { opacity: 1, transform: 'translateY(0)', filter: 'blur(0px)' }],
        { duration: 1200, delay: +el.getAttribute('data-reveal') || 0, easing: 'cubic-bezier(.16,.8,.2,1)', fill: 'both' });
      a.pause(); a.onfinish = function () { a.cancel(); }; el.__rv = a;
    }
    if (el.hasAttribute('data-meter') && !reduce) el.style.transform = 'scaleX(0)';
    if (el.hasAttribute('data-reveal') || el.hasAttribute('data-scramble') || el.hasAttribute('data-count') || el.hasAttribute('data-meter')) io.observe(el);
    if (el.hasAttribute('data-marquee') && !reduce) el.animate([{ transform: 'translateX(0)' }, { transform: 'translateX(-50%)' }], { duration: +el.getAttribute('data-marquee') || 50000, iterations: Infinity });
    if (el.hasAttribute('data-travel') && !reduce) el.animate([{ transform: 'translateX(-4%)' }, { transform: 'translateX(100%)' }], { duration: +el.getAttribute('data-travel') || 4200, iterations: Infinity, easing: 'cubic-bezier(.6,0,.3,1)' });
    if (el.hasAttribute('data-blink') && !reduce) el.animate([{ opacity: 1 }, { opacity: .15 }, { opacity: 1 }], { duration: +el.getAttribute('data-blink') || 1400, iterations: Infinity, easing: 'steps(2,jump-none)' });
    if (el.hasAttribute('data-float') && !reduce) el.animate([{ transform: 'translateY(0)' }, { transform: 'translateY(-' + (el.getAttribute('data-float') || 10) + 'px)' }, { transform: 'translateY(0)' }], { duration: 6000, iterations: Infinity, easing: 'ease-in-out' });
    if (el.hasAttribute('data-spin') && !reduce) el.animate([{ transform: 'rotate(0)' }, { transform: 'rotate(360deg)' }], { duration: +el.getAttribute('data-spin') || 40000, iterations: Infinity });
    if (el.hasAttribute('data-cycle')) cycle(el);
    if (el.hasAttribute('data-lens')) lens(el);
  }
  function lens(el) {
    var layer = el.querySelector('[data-lens-layer]'), ring = el.querySelector('[data-lens-ring]');
    if (!layer) return;
    var tx = .5, ty = .5, x = .5, y = .5, r = 0, hover = false, t0 = performance.now();
    el.addEventListener('pointermove', function (e) { var b = el.getBoundingClientRect(); tx = (e.clientX - b.left) / b.width; ty = (e.clientY - b.top) / b.height; hover = true; });
    el.addEventListener('pointerleave', function () { hover = false; });
    (function step(now) {
      if (!el.isConnected) return;
      var b = el.getBoundingClientRect(), R = Math.max(100, Math.min(170, b.width * .26));
      if (!hover) { var t = (now - t0) / 1000; tx = .55 + Math.sin(t * .42) * .3; ty = .5 + Math.sin(t * .67 + 1) * .3; }
      x += (tx - x) * (hover ? .18 : .05); y += (ty - y) * (hover ? .18 : .05);
      r += ((hover ? R : R * .85) - r) * .08;
      var px = x * b.width, py = y * b.height;
      layer.style.clipPath = 'circle(' + r.toFixed(1) + 'px at ' + px.toFixed(1) + 'px ' + py.toFixed(1) + 'px)';
      if (ring) { ring.style.width = ring.style.height = (2 * r) + 'px'; ring.style.transform = 'translate(' + (px - r) + 'px,' + (py - r) + 'px)'; }
      requestAnimationFrame(step);
    })(t0);
  }
  var SEL = '[data-reveal],[data-scramble],[data-marquee],[data-travel],[data-blink],[data-lens],[data-count],[data-cycle],[data-float],[data-spin],[data-meter]';
  function scan(root) { if (root.matches && root.matches(SEL)) setup(root); if (root.querySelectorAll) root.querySelectorAll(SEL).forEach(setup); }
  new MutationObserver(function (ms) { ms.forEach(function (m) { m.addedNodes.forEach(function (n) { if (n.nodeType === 1) scan(n); }); }); })
    .observe(document.documentElement, { childList: true, subtree: true });
  scan(document);
})();
