/* =========================================================
   ARGUS · background + hero mark
   One full-screen WebGL pass: a dark, grainy, domain-warped violet field,
   and the Argus mark rendered *inside* that same field — the flow swirls
   around it, warps its edges, bleeds light out of it and eats into it.
   The iris follows the pointer; the eye blinks; the signal tears now and then.
   The mark is placed over the [data-mark] box in the hero.
   ========================================================= */
(() => {
  const canvas = document.getElementById("bg");
  const markEl = document.querySelector("[data-mark]");
  const gl = canvas && canvas.getContext("webgl", { antialias: false, alpha: false, powerPreference: "high-performance" });
  if (!gl) { document.documentElement.classList.add("no-webgl"); return; }
  const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;

  const VS = "attribute vec2 p;void main(){gl_Position=vec4(p,0.,1.);}";
  const FS = `
#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif
uniform vec2 R; uniform float T; uniform vec2 M; uniform float S;
uniform vec2 C; uniform float Z; uniform vec2 G; uniform float B; uniform float I; uniform float uGl;

float h(vec2 p){p=fract(p*vec2(123.34,456.21));p+=dot(p,p+45.32);return fract(p.x*p.y);}
float n(vec2 p){vec2 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);
  return mix(mix(h(i),h(i+vec2(1.,0.)),f.x),mix(h(i+vec2(0.,1.)),h(i+vec2(1.,1.)),f.x),f.y);}
float fbm(vec2 p){float v=0.,a=.5;mat2 r=mat2(.8,.6,-.6,.8);
  for(int i=0;i<5;i++){v+=a*n(p);p=r*p*2.03+11.7;a*=.5;}return v;}
float fbm3(vec2 p){float v=0.,a=.5;mat2 r=mat2(.8,.6,-.6,.8);
  for(int i=0;i<3;i++){v+=a*n(p);p=r*p*2.03+11.7;a*=.5;}return v;}

// equilateral triangle, centroid at origin, pointing up; r = half side
float tri(vec2 p,float r){const float k=1.7320508;p.x=abs(p.x)-r;p.y=p.y+r/k;
  if(p.x+k*p.y>0.)p=vec2(p.x-k*p.y,-k*p.x-p.y)/2.;p.x-=clamp(p.x,-2.*r,0.);return -length(p)*sign(p.y);}

// ivory parts of the mark (argus-mark.svg, units of its viewBox, centred on the eye)
float ivoryD(vec2 q,float b){
  float t=abs(tri(q,35.5))-2.2;
  vec2 e=q; e.y/=max(b,.06);
  float ah=9.4*(1.-(e.x*e.x)/400.);
  float a=max((abs(e.y)-ah)*b,abs(e.x)-20.);
  return min(t,a);
}

void main(){
  vec2 fc=gl_FragCoord.xy;

  // signal tear: a few horizontal bands slip sideways
  float bh=R.y*.016, bi=floor(fc.y/bh), tk=floor(T*16.);
  float tear=step(.996-uGl*.06,h(vec2(bi,tk)));
  fc.x+=tear*(h(vec2(bi+3.,tk))-.5)*R.x*.045;

  vec2 uv=(fc-.5*R)/R.y;
  vec2 c=(C-.5*R)/R.y;
  vec2 mp=(fc-C)/Z*71.;
  float md=length(mp)/71.;

  // the field, swirling around the eye
  float tt=T*.045;
  vec2 p=uv*1.25+M*.06+vec2(0.,S*.3);
  vec2 d=p-c*1.25;
  float sw=exp(-length(d)*1.7);
  float ang=sw*(1.7+.7*sin(T*.21));
  p=c*1.25+mat2(cos(ang),-sin(ang),sin(ang),cos(ang))*d;
  vec2 q=vec2(fbm(p+vec2(0.,tt)),fbm(p+vec2(5.2,1.3)-tt));
  vec2 w=vec2(fbm(p+3.2*q+vec2(1.7,9.2)+tt*1.4),fbm(p+3.2*q+vec2(8.3,2.8)-tt));
  float f=fbm(p+3.*w);

  float g0=fbm(p*.5+vec2(tt*.7,-tt*.5));
  vec3 deep=mix(vec3(.15,.02,.40),vec3(.30,.03,.44),.5+.5*sin(uv.x*1.4+uv.y*.9+T*.08));
  // near-black base; the slow layer only adds a faint glow, never a wash
  vec3 col=vec3(.006,.003,.011)+deep*.09*smoothstep(.45,.75,g0);
  // purple lives in wisps: only the upper tail of the warped field lights up
  float iso=abs(f-.5+.04*sin(T*.13));        // one contour of the field: always present, always moving
  float fil=exp(-iso*42.), glo=exp(-iso*10.);
  col+=deep*(glo*.5+fil*1.5)*(.4+.6*smoothstep(.3,.7,g0));
  col=mix(col,vec3(.5,.12,1.),pow(smoothstep(.56,.86,f+.3*length(q-.5)),3.)*.6);
  col+=vec3(.86,.42,1.)*pow(smoothstep(.64,.92,f+w.x*.25),4.)*.4;
  col+=vec3(.98,.92,.84)*pow(smoothstep(.6,.95,f*w.y*1.55),6.)*.12;
  // compress highlights so no region can flood the frame
  col=col/(1.+col*1.4)*1.25;
  col+=vec3(.34,.06,.85)*.2*exp(-md*2.3)*(.55+.45*f);

  if(md<.95){
    float aa=71./Z*1.3;
    // the mark is carried by the same flow
    vec2 wp=mp+(vec2(fbm3(mp*.045+vec2(T*.25,0.)+w),fbm3(mp*.045+vec2(3.1,-T*.22)+q))-.5)*(4.6+18.*(1.-I));
    float iv=ivoryD(wp,B);
    float cv=1.-smoothstep(-aa,aa,iv);

    // dissolve: noise decides where the field shows through the mark
    float dn=fbm3(mp*.055+vec2(T*.08,-T*.06)+w*1.8);
    float rv=smoothstep(dn-.14,dn+.02,I*1.15);
    cv*=rv;
    float holes=smoothstep(.6,.74,fbm3(mp*.09+vec2(-T*.11,T*.07)+w*2.2));
    cv*=1.-holes*.7;

    vec3 ivory=vec3(.98,.93,.84);
    vec3 iCol=mix(ivory,col*2.4+vec3(.22,.05,.52),.22+smoothstep(.5,.8,dn)*.6);
    float sh=1.1+uGl*2.;
    float cr=1.-smoothstep(-aa,aa,ivoryD(wp+vec2(sh,0.),B));
    float cb=1.-smoothstep(-aa,aa,ivoryD(wp-vec2(sh,0.),B));
    col=mix(col,iCol,cv);
    col.r+=max(cr*rv-cv,0.)*.55;
    col.b+=max(cb*rv-cv,0.)*.8;
    col+=vec3(.46,.11,.96)*exp(-max(iv,0.)*.2)*.38*rv;

    // iris + pupil
    vec2 e=wp; e.y/=max(B,.06);
    float ah=9.4*(1.-(e.x*e.x)/400.);
    float alm=max((abs(e.y)-ah)*B,abs(e.x)-20.);
    float ir=length(e-G);
    float irs=ir-9.5;
    if(B<.97) irs=max(irs,alm);
    float ic=(1.-smoothstep(-aa,aa,irs))*rv;
    float a=atan(e.y-G.y,e.x-G.x);
    float rr=clamp(ir/9.5,0.,1.);
    vec3 irisC=mix(vec3(.8,.58,1.),vec3(.46,.11,.96),smoothstep(.1,.8,rr));
    irisC*=.74+.36*fbm3(vec2(a*3.3,rr*3.)+T*.12);
    irisC=mix(irisC,vec3(.16,.02,.42),smoothstep(.8,1.,rr));
    col=mix(col,irisC,ic);
    col+=vec3(.46,.11,.96)*exp(-max(irs,0.)*.28)*.55*rv;
    float pc=(1.-smoothstep(-aa,aa,ir-3.8))*ic;
    col=mix(col,vec3(.063,.05,.094),pc);
    float sp=(1.-smoothstep(-aa,aa,length(e-G-vec2(2.6,2.8))-1.2))*ic;
    col=mix(col,vec3(1.),sp*.85);
  }

  // vignette, faint scanlines, heavy animated grain
  col*=1.-.62*smoothstep(.45,1.4,length(uv*vec2(.8,1.)));
  col*=.955+.045*sin(fc.y*1.5708);
  col+=(h(fc*.731+fract(T*7.31)*91.7)-.5)*.085;
  gl_FragColor=vec4(max(col,0.),1.);
}`;

  const sh = (type, src) => {
    const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) console.warn(gl.getShaderInfoLog(s));
    return s;
  };
  const prog = gl.createProgram();
  gl.attachShader(prog, sh(gl.VERTEX_SHADER, VS));
  gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, FS));
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) { document.documentElement.classList.add("no-webgl"); return; }
  gl.useProgram(prog);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  const loc = gl.getAttribLocation(prog, "p");
  gl.enableVertexAttribArray(loc);
  gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
  const U = {};
  ["R", "T", "M", "S", "C", "Z", "G", "B", "I", "uGl"].forEach((k) => (U[k] = gl.getUniformLocation(prog, k)));

  let scale = 1;
  function resize() {
    const dpr = devicePixelRatio || 1;
    scale = dpr > 1.2 ? Math.min(dpr, 2) * 0.62 : 0.8; // soft field; grain hides the upscale
    canvas.width = Math.max(1, Math.round(innerWidth * scale));
    canvas.height = Math.max(1, Math.round(innerHeight * scale));
    gl.viewport(0, 0, canvas.width, canvas.height);
  }
  resize();
  addEventListener("resize", resize);

  // ---- state ----
  const ptr = { x: innerWidth / 2, y: innerHeight / 2, moved: -1e9 };
  addEventListener("pointermove", (e) => { ptr.x = e.clientX; ptr.y = e.clientY; ptr.moved = performance.now(); }, { passive: true });
  let mx = 0, my = 0, sc = 0, lx = 0, ly = 0, sacc = { x: 0, y: 0, t: 0 };
  let nextBlink = 3.2, blinkAt = -1, glUntil = -1, nextGl = 4.5;
  const hero = markEl && markEl.closest(".hero");
  const textEl = hero && hero.querySelector(".hero-inner");
  const sideBySide = matchMedia("(min-width: 901px)");
  if (hero) hero.addEventListener("click", (e) => { if (!e.target.closest("a, button")) { glUntil = t + 0.3; blinkAt = t; } });
  // ?t=SECONDS starts the animation clock later (for checking how the field evolves)
  const t0 = performance.now() - (Number(new URLSearchParams(location.search).get("t")) || 0) * 1000;
  let t = 0;

  function frame(now) {
    t = reduce ? 30 : (now - t0) / 1000;
    mx += ((ptr.x / innerWidth) * 2 - 1 - mx) * 0.03;
    my += (-((ptr.y / innerHeight) * 2 - 1) - my) * 0.03;
    sc += (scrollY / innerHeight - sc) * 0.08;

    // mark placement
    let cx = -9999, cy = -9999, z = 1;
    if (markEl) {
      const r = markEl.getBoundingClientRect();
      const side = r.width * 0.92; // triangle side, CSS px
      const ex = r.left + r.width / 2;
      let ey = r.top + r.height / 2;
      // side by side: centre the triangle's box (not the eye) on the text block.
      // The eye sits at the centroid, 10.25/71 of a side below the box centre.
      if (textEl && sideBySide.matches) {
        const tr = textEl.getBoundingClientRect();
        ey = tr.top + tr.height / 2 + side * (10.25 / 71);
      }
      if (ey > -r.height && ey < innerHeight + r.height) {
        cx = ex * scale;
        cy = (innerHeight - ey) * scale;
        z = side * scale;
      }
      // gaze: follow the pointer, wander when idle
      const idle = now - ptr.moved > 2600;
      let tx, ty;
      if (idle) {
        if (t > sacc.t) sacc = { x: (Math.random() * 2 - 1) * 0.85, y: (Math.random() * 2 - 1) * 0.7, t: t + 0.8 + Math.random() * 1.8 };
        tx = sacc.x; ty = sacc.y;
      } else {
        tx = Math.max(-1, Math.min(1, (ptr.x - ex) / (innerWidth * 0.4)));
        ty = Math.max(-1, Math.min(1, -(ptr.y - ey) / (innerHeight * 0.4)));
      }
      const k = idle ? 0.2 : 0.1;
      lx += (tx - lx) * k; ly += (ty - ly) * k;
    }

    let b = 1;
    if (!reduce && t > nextBlink && blinkAt < 0) blinkAt = t;
    if (blinkAt >= 0) {
      const p = (t - blinkAt) / 0.26;
      b = p < 1 ? 1 - Math.sin(p * Math.PI) * 0.95 : 1;
      if (p >= 1) { blinkAt = -1; nextBlink = t + 3.5 + Math.random() * 4.5; }
    }
    if (!reduce && t > nextGl && glUntil < t) { glUntil = t + 0.1 + Math.random() * 0.18; nextGl = t + 3.5 + Math.random() * 6; }
    const glitch = t < glUntil ? 1 : 0;
    const intro = reduce ? 1 : Math.min(1, Math.max(0, (t - 0.25) / 2.6));
    const introE = 1 - Math.pow(1 - intro, 3);

    gl.uniform2f(U.R, canvas.width, canvas.height);
    gl.uniform1f(U.T, t);
    gl.uniform2f(U.M, mx, my);
    gl.uniform1f(U.S, sc);
    gl.uniform2f(U.C, cx, cy);
    gl.uniform1f(U.Z, z);
    gl.uniform2f(U.G, lx * 4.2, ly * 1.9);
    gl.uniform1f(U.B, b);
    gl.uniform1f(U.I, introE);
    gl.uniform1f(U.uGl, glitch);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  function loop(now) {
    requestAnimationFrame(loop);
    if (document.hidden) return;
    frame(now);
  }
  if (reduce) {
    const once = () => requestAnimationFrame(frame);
    once();
    addEventListener("pointermove", once, { passive: true });
    addEventListener("scroll", once, { passive: true });
    addEventListener("resize", once);
  } else requestAnimationFrame(loop);
})();
