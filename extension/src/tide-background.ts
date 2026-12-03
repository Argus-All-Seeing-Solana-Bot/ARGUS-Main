const FRAME_MS = 1000 / 24;
const FIELD_BUDGET = 16_000;
const CANVAS_BUDGET = 410_000;

function clamp(value: number) {
  return Math.min(1, Math.max(0, value));
}

function soften(start: number, end: number, value: number) {
  const t = clamp((value - start) / (end - start));
  return t * t * (3 - 2 * t);
}

function grainTile() {
  const tile = document.createElement('canvas');
  tile.width = tile.height = 128;
  const context = tile.getContext('2d');
  if (!context) return tile;
  const texture = context.createImageData(tile.width, tile.height);
  let seed = 0x67368d21;
  for (let i = 0; i < texture.data.length; i += 4) {
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    const bright = (seed & 1) !== 0;
    texture.data[i] = bright ? 233 : 20;
    texture.data[i + 1] = bright ? 205 : 8;
    texture.data[i + 2] = bright ? 255 : 36;
    texture.data[i + 3] = ((seed >>> 2) & 0x3f) * 1.6;
  }
  context.putImageData(texture, 0, 0);
  return tile;
}

// Value noise for the field: integer hash, smooth bilinear blend, a few octaves.
function hash(x: number, y: number) {
  let h = Math.imul(x, 374761393) + Math.imul(y, 668265263);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
}
function noise(x: number, y: number) {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  let fx = x - ix;
  let fy = y - iy;
  fx = fx * fx * (3 - 2 * fx);
  fy = fy * fy * (3 - 2 * fy);
  const a = hash(ix, iy);
  const b = hash(ix + 1, iy);
  const c = hash(ix, iy + 1);
  const d = hash(ix + 1, iy + 1);
  return a + (b - a) * fx + (c - a) * fy + (a - b - c + d) * fx * fy;
}
function fbm(x: number, y: number) {
  let value = 0;
  let amplitude = 0.5;
  for (let i = 0; i < 3; i++) {
    value += amplitude * noise(x, y);
    const nx = 0.8 * x - 0.6 * y;
    y = 0.6 * x + 0.8 * y;
    x = nx * 2.03 + 11.7;
    y = y * 2.03 + 11.7;
    amplitude *= 0.5;
  }
  return value / 0.875;
}

// Near-black field with violet light: one contour of a domain-warped noise field
// glows as drifting filaments (as on the landing page), never a full-screen wash.
function paintField(frame: ImageData, time: number, welcome: boolean) {
  const { width, height, data } = frame;
  const aspect = width / height;
  const t = time * 0.05;
  const level = 0.5 + Math.sin(time * 0.13) * 0.03;
  const intensity = welcome ? 1 : 0.6;

  for (let y = 0; y < height; y++) {
    const v = y / (height - 1);
    for (let x = 0; x < width; x++) {
      const u = x / (width - 1);
      const px = u * aspect * 2.1;
      const py = v * 2.1;
      const qx = fbm(px + t, py - t * 0.6);
      const qy = fbm(px + 5.2 - t * 0.8, py + 1.3 + t * 0.4);
      const f = fbm(px + 2.4 * qx + t * 0.5, py + 2.4 * qy - t * 0.3);
      const slow = fbm(px * 0.45 - t * 0.4, py * 0.45 + t * 0.3);
      const iso = Math.abs(f - level);
      const filament = Math.exp(-iso * 40);
      const glow = Math.exp(-iso * 9);
      // lighter toward the bottom, where it sits behind the navigation
      const fall = 0.45 + 0.55 * soften(0.15, 1, v);
      const presence = (0.4 + 0.6 * soften(0.32, 0.72, slow)) * fall;
      const body = clamp((glow * 0.42 + filament * 0.95) * presence);
      const lift = clamp(filament * 0.9 * presence);
      const index = (y * width + x) * 4;
      data[index] = 92 + lift * 120;
      data[index + 1] = 22 + lift * 70;
      data[index + 2] = 214 + lift * 41;
      data[index + 3] = body * intensity * 196;
    }
  }
}

// The same field as paintField, computed on the GPU so it can redraw every display frame.
const FIELD_SHADER = `
precision mediump float;
uniform vec2 R; uniform float T; uniform float K;
float h(vec2 p){p=fract(p*vec2(123.34,456.21));p+=dot(p,p+45.32);return fract(p.x*p.y);}
float n(vec2 p){vec2 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);
  return mix(mix(h(i),h(i+vec2(1.,0.)),f.x),mix(h(i+vec2(0.,1.)),h(i+vec2(1.,1.)),f.x),f.y);}
float fbm(vec2 p){float v=0.,a=.5;mat2 r=mat2(.8,.6,-.6,.8);
  for(int i=0;i<4;i++){v+=a*n(p);p=r*p*2.03+11.7;a*=.5;}return v/.9375;}
float sm(float a,float b,float x){float t=clamp((x-a)/(b-a),0.,1.);return t*t*(3.-2.*t);}
void main(){
  vec2 uv=gl_FragCoord.xy/R; uv.y=1.-uv.y;
  float t=T*.05;
  vec2 p=vec2(uv.x*R.x/R.y,uv.y)*2.1;
  vec2 q=vec2(fbm(p+vec2(t,-t*.6)),fbm(p+vec2(5.2-t*.8,1.3+t*.4)));
  float f=fbm(p+2.4*q+vec2(t*.5,-t*.3));
  float slow=fbm(p*.45+vec2(-t*.4,t*.3));
  float iso=abs(f-(.5+sin(T*.13)*.03));
  float fil=exp(-iso*40.), glo=exp(-iso*9.);
  float pres=(.4+.6*sm(.32,.72,slow))*(.45+.55*sm(.15,1.,uv.y));
  float body=clamp((glo*.42+fil*.95)*pres,0.,1.);
  float lift=clamp(fil*.9*pres,0.,1.);
  vec3 c=vec3(92.+lift*120.,22.+lift*70.,214.+lift*41.)/255.;
  float a=body*K*.77;
  gl_FragColor=vec4(c*a,a);
}`;

function gpuField() {
  const surface = document.createElement('canvas');
  const gl = surface.getContext('webgl', {
    alpha: true,
    antialias: false,
    depth: false,
    preserveDrawingBuffer: true,
    powerPreference: 'low-power',
  });
  if (!gl) return null;
  const shader = (type: number, source: string) => {
    const s = gl.createShader(type)!;
    gl.shaderSource(s, source);
    gl.compileShader(s);
    return s;
  };
  const program = gl.createProgram()!;
  gl.attachShader(program, shader(gl.VERTEX_SHADER, 'attribute vec2 p;void main(){gl_Position=vec4(p,0.,1.);}'));
  gl.attachShader(program, shader(gl.FRAGMENT_SHADER, FIELD_SHADER));
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return null;
  gl.useProgram(program);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  const position = gl.getAttribLocation(program, 'p');
  gl.enableVertexAttribArray(position);
  gl.vertexAttribPointer(position, 2, gl.FLOAT, false, 0, 0);
  const size = gl.getUniformLocation(program, 'R');
  const clock = gl.getUniformLocation(program, 'T');
  const strength = gl.getUniformLocation(program, 'K');
  return {
    surface,
    resize(width: number, height: number) {
      surface.width = width;
      surface.height = height;
      gl.viewport(0, 0, width, height);
    },
    render(time: number, intensity: number) {
      if (gl.isContextLost()) return false;
      gl.uniform2f(size, surface.width, surface.height);
      gl.uniform1f(clock, time);
      gl.uniform1f(strength, intensity);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      return true;
    },
  };
}

export function mountTide(canvas: HTMLCanvasElement) {
  const output = canvas.getContext('2d');
  const field = document.createElement('canvas');
  const paintContext = field.getContext('2d');
  if (!output || !paintContext) return;
  const context = output;
  const fieldContext = paintContext;
  // GPU path: redraw every display frame. CPU path (no WebGL): the original 24 fps painter.
  let gpu = gpuField();

  const pattern = context.createPattern(grainTile(), 'repeat');
  const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
  const app = document.getElementById('app');
  const events = new AbortController();
  let frame: ImageData | undefined;
  let request = 0;
  let previous = 0;
  let nextDraw = 0;
  let time = 0;
  let welcome = false;

  function paint() {
    if (!frame) return;
    const { width, height } = canvas;
    let source: HTMLCanvasElement = field;
    if (gpu && gpu.render(time, welcome ? 1 : 0.6)) source = gpu.surface;
    else {
      gpu = null;
      paintField(frame, time, welcome);
      fieldContext.putImageData(frame, 0, 0);
    }
    context.clearRect(0, 0, width, height);
    context.drawImage(source, 0, 0, width, height);

    const burst = ((time + 6.1) % 9.4) - 8.9;
    if (!motion.matches && burst > 0) {
      const drift = Math.sin((burst / 0.5) * Math.PI) ** 2;
      const row = Math.floor(source.height * (0.73 + Math.sin(time * 0.8) * 0.09));
      const band = Math.max(1, Math.round(source.height * 0.008));
      for (let i = 0; i < 3; i++) {
        const y = row + i * band * 3;
        const targetY = (y / source.height) * height;
        const targetH = (band / source.height) * height;
        const shift = (i % 2 ? -1 : 1) * width * 0.045 * drift;
        context.clearRect(0, targetY, width, targetH);
        context.drawImage(source, 0, y, source.width, band, shift, targetY, width, targetH);
      }
    }

    if (!pattern) return;
    // film grain re-rolls at 24 fps, independent of the field's frame rate
    const step = Math.floor(time * 24) % 19;
    const offsetX = (step * 53) % 128;
    const offsetY = (step * 29) % 128;
    context.save();
    context.globalCompositeOperation = 'source-atop';
    context.globalAlpha = welcome ? 0.91 : 0.74;
    context.fillStyle = pattern;
    context.translate(offsetX, offsetY);
    context.fillRect(-offsetX, -offsetY, width, height);
    context.restore();
  }

  function tick(timestamp: number) {
    request = 0;
    if (document.hidden || motion.matches || !frame) return;
    if (previous) time += Math.min(100, timestamp - previous) / 1000;
    previous = timestamp;
    if (gpu) paint();
    else if (timestamp >= nextDraw) {
      nextDraw = timestamp - ((timestamp - nextDraw) % FRAME_MS) + FRAME_MS;
      paint();
    }
    request = requestAnimationFrame(tick);
  }

  function schedule() {
    cancelAnimationFrame(request);
    request = 0;
    previous = 0;
    nextDraw = 0;
    if (document.hidden || !frame) return;
    paint();
    if (!motion.matches) request = requestAnimationFrame(tick);
  }

  function resize() {
    const { clientWidth: width, clientHeight: height } = canvas;
    if (!width || !height) {
      frame = undefined;
      schedule();
      return;
    }
    const canvasScale = Math.min(1, Math.sqrt(CANVAS_BUDGET / (width * height)));
    const fieldScale = Math.min(1, Math.sqrt(FIELD_BUDGET / (width * height)));
    canvas.width = Math.max(2, Math.round(width * canvasScale));
    canvas.height = Math.max(2, Math.round(height * canvasScale));
    field.width = Math.max(2, Math.round(width * fieldScale));
    field.height = Math.max(2, Math.round(height * fieldScale));
    frame = fieldContext.createImageData(field.width, field.height);
    // the GPU field renders at 60% of the output; the glow is soft, so the upscale is invisible
    gpu?.resize(Math.max(2, Math.round(canvas.width * 0.6)), Math.max(2, Math.round(canvas.height * 0.6)));
    schedule();
  }

  function updateScene() {
    const phase = app?.dataset.phase;
    const view = document.body.dataset.view ?? 'matches';
    const nextWelcome = view === 'matches' && (!phase || phase === 'empty' || phase === 'unsupported');
    if (nextWelcome === welcome) return;
    welcome = nextWelcome;
    schedule();
  }

  const scene = new MutationObserver(updateScene);
  scene.observe(document.body, { attributes: true, attributeFilter: ['data-view'] });
  if (app) scene.observe(app, { attributes: true, attributeFilter: ['data-phase'] });
  const size = new ResizeObserver(resize);
  size.observe(canvas);
  document.addEventListener('visibilitychange', schedule, { signal: events.signal });
  motion.addEventListener('change', schedule, { signal: events.signal });
  updateScene();

  return () => {
    events.abort();
    scene.disconnect();
    size.disconnect();
    cancelAnimationFrame(request);
  };
}
