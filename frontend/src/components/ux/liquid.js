/**
 * Liquid surface: the shared drawing engine.
 *
 * Several components in this library are made of shapes that join and part like
 * liquid. This file draws those shapes on the graphics chip (WebGL 2), so that:
 *   - Shapes merge with a true smooth blend, and pinch apart with a neck.
 *   - Outlines stay sharp and exactly as wide as the theme says at any size, in every browser.
 *   - The surface has a soft sheen that follows the cursor, like light on a drop.
 *   - The edge can reach out towards a nearby cursor, the way liquid is drawn to a finger.
 *   - A press can send a ripple through the shape: a ring of light that swells the edge as it passes.
 *   - A shape can be part-filled with a second tone that has a moving surface, for progress.
 *   - The top and bottom edges can carry waves, for outlines that react to typing.
 *
 * It is built to be cheap:
 *   - One graphics context is shared by every component on the page, however many there are.
 *   - Nothing is drawn unless something moved.
 *   - Each component only draws its own small rectangle.
 * If the browser has no WebGL 2, `liquidSurface` returns null and the component
 * falls back to its plain version, so nothing breaks.
 *
 * The real control (button, checkbox, slider) is always ordinary HTML on top.
 * This only draws the shape behind it.
 */

const VERT = `#version 300 es
in vec2 a; void main(){ gl_Position = vec4(a, 0.0, 1.0); }`;

const FRAG = `#version 300 es
precision highp float;
out vec4 o;
uniform vec2 uSize;            // size of this drawing, in device pixels
uniform float uBase;           // where this drawing starts inside the shared canvas
uniform vec4 uShape[20];       // centre x, centre y, half width, half height
uniform float uRound[20];      // corner radius
uniform int uCount;
uniform float uBlend;          // how far apart shapes still join
uniform int uOutline;          // 0 = solid, 1 = outline with an inner fill
uniform vec4 uInk;             // main colour
uniform vec4 uInner;           // inner colour, for the outline look
uniform float uBorder;         // outline thickness
uniform vec2 uLight;           // where the cursor is
uniform float uGloss;          // strength of the sheen, 0 to 1
uniform float uDpr;
uniform vec3 uRipple[4];       // x, y, age (0 to 1; below 0 means none)
uniform vec2 uRippleLook;      // how far a ripple travels, and how much it swells the edge
uniform vec3 uLevel;           // x the fill has reached, wave height, time; x below 0 means none
uniform vec4 uLevelInk;        // the fill's colour
uniform float uWaveTop[24];    // waves along the top edge, left to right
uniform float uWaveBottom[24];
uniform vec3 uWaveSpan;        // left x, right x, middle y; right below left means none

float box(vec2 p, vec2 b, float r){ r = min(r, min(b.x, b.y)); vec2 q = abs(p) - b + r; return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r; }
// A smooth minimum: where two shapes come close, their edges flow into each other.
float join(float a, float b, float k){ float h = max(k - abs(a - b), 0.0) / k; return min(a, b) - h * h * k * 0.25; }

void main(){
  vec2 p = vec2(gl_FragCoord.x, uSize.y - (gl_FragCoord.y - uBase));
  float d = 1e5;
  for (int i = 0; i < 20; i++) {
    if (i >= uCount) break;
    if (uShape[i].z <= 0.0 || uShape[i].w <= 0.0) continue;
    d = join(d, box(p - uShape[i].xy, uShape[i].zw, uRound[i]), uBlend);
  }
  // Waves on the top and bottom edges.
  if (uWaveSpan.y > uWaveSpan.x) {
    float t = clamp((p.x - uWaveSpan.x) / (uWaveSpan.y - uWaveSpan.x), 0.0, 1.0) * 23.0;
    int i = int(min(floor(t), 22.0));
    float f = t - float(i);
    float h = p.y < uWaveSpan.z ? mix(uWaveTop[i], uWaveTop[i + 1], f) : mix(uWaveBottom[i], uWaveBottom[i + 1], f);
    d -= h * smoothstep(0.0, 0.12, t / 23.0) * smoothstep(0.0, 0.12, 1.0 - t / 23.0);
  }
  // Ripples: each is a ring that grows from where it started, lifting the edge as it passes.
  float ring = 0.0;
  for (int i = 0; i < 4; i++) {
    float age = uRipple[i].z;
    if (age < 0.0) continue;
    float away = length(p - uRipple[i].xy) - age * uRippleLook.x;
    ring += exp(-(away * away) / (160.0 * uDpr * uDpr)) * pow(1.0 - age, 1.5);
  }
  d -= ring * uRippleLook.y;
  float edge = clamp(0.5 - d, 0.0, 1.0);
  if (edge <= 0.0) { o = vec4(0.0); return; }

  // Treat the shape as a low dome and light it from the cursor.
  vec2 slope = vec2(dFdx(d), -dFdy(d));
  float depth = clamp(-d / (9.0 * uDpr), 0.0, 1.0);
  vec3 normal = normalize(vec3(slope * (1.0 - depth) * 1.4, 1.0));
  vec3 toLight = normalize(vec3(uLight - p, 70.0 * uDpr));
  float shine = pow(max(dot(normal, normalize(toLight + vec3(0.0, 0.0, 1.0))), 0.0), 28.0);
  float glow = exp(-dot(uLight - p, uLight - p) / (2600.0 * uDpr * uDpr));

  // The part-fill, with a surface that moves like liquid.
  float filled = 0.0;
  if (uLevel.x >= 0.0) {
    float surface = uLevel.x + (sin(p.y * 0.19 / uDpr + uLevel.z * 5.0) + sin(p.y * 0.07 / uDpr - uLevel.z * 3.1) * 0.6) * uLevel.y;
    filled = clamp(0.5 - (p.x - surface), 0.0, 1.0);
  }

  vec4 c;
  if (uOutline == 0) {
    c = uInk;
    c.rgb = mix(c.rgb, uLevelInk.rgb, filled * uLevelInk.a);
    // Lighten a dark surface, darken a light one, so the sheen shows on any colour.
    float lum = dot(c.rgb, vec3(0.299, 0.587, 0.114));
    vec3 toward = lum < 0.5 ? vec3(1.0) : vec3(0.0);
    c.rgb = mix(c.rgb, toward, min(1.0, uGloss * (shine * 0.4 + glow * 0.12) * (lum < 0.5 ? 1.0 : 0.3) + ring * 0.16));
  } else {
    float inside = clamp(0.5 - (d + uBorder), 0.0, 1.0);
    vec4 inner = uInner;
    // An empty inside takes the outline's colour, so light and ripples tint it instead of turning it black.
    if (inner.a <= 0.0) inner.rgb = uInk.rgb;
    inner = vec4(mix(inner.rgb, uLevelInk.rgb, filled * step(0.001, uLevelInk.a)), mix(inner.a, max(inner.a, uLevelInk.a), filled));
    inner.a = min(1.0, inner.a + uGloss * glow * 0.10 + ring * 0.12);
    c = mix(uInk, inner, inside);
  }
  o = vec4(c.rgb * c.a, c.a) * edge;
}`;

let shared = null;      // one context for the whole page
function context() {
  if (shared !== null) return shared || null;
  shared = false;
  try {
    const canvas = document.createElement("canvas");
    const gl = canvas.getContext("webgl2", { premultipliedAlpha: true, antialias: false, depth: false, stencil: false, powerPreference: "low-power" });
    if (!gl) return null;
    const make = (type, source) => { const s = gl.createShader(type); gl.shaderSource(s, source); gl.compileShader(s); return s; };
    const program = gl.createProgram();
    gl.attachShader(program, make(gl.VERTEX_SHADER, VERT));
    gl.attachShader(program, make(gl.FRAGMENT_SHADER, FRAG));
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return null;
    gl.useProgram(program);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    const at = gl.getAttribLocation(program, "a");
    gl.enableVertexAttribArray(at);
    gl.vertexAttribPointer(at, 2, gl.FLOAT, false, 0, 0);
    const u = {};
    for (const name of ["uSize", "uBase", "uShape", "uRound", "uCount", "uBlend", "uOutline", "uInk", "uInner", "uBorder", "uLight", "uGloss", "uDpr", "uRipple", "uRippleLook", "uLevel", "uLevelInk", "uWaveTop", "uWaveBottom", "uWaveSpan"]) u[name] = gl.getUniformLocation(program, name);
    shared = { canvas, gl, u, lost: false };
    canvas.addEventListener("webglcontextlost", (event) => { event.preventDefault(); shared.lost = true; });
    canvas.addEventListener("webglcontextrestored", () => { shared = null; });
  } catch { shared = false; }
  return shared || null;
}

// Turns any CSS colour the browser has worked out into four numbers.
// The cursor's light is for light themes only: on a dark surface a white glow reads as a smudge.
// Dark means data-theme="dark" or the .dark class on a parent, or the device set to dark with no light theme set.
export function isDark(el) {
  const set = el.closest('[data-theme], .dark');
  if (set) return set.classList.contains("dark") || set.getAttribute("data-theme") === "dark";
  return matchMedia("(prefers-color-scheme: dark)").matches;
}

const probe = typeof document !== "undefined" ? document.createElement("canvas").getContext("2d", { willReadFrequently: true }) : null;
const seen = new Map();
function rgba(css) {
  if (seen.has(css)) return seen.get(css);
  probe.clearRect(0, 0, 1, 1);
  probe.fillStyle = "#0000";
  probe.fillStyle = css;
  probe.fillRect(0, 0, 1, 1);
  const [r, g, b, a] = probe.getImageData(0, 0, 1, 1).data;
  const value = a ? [r / 255, g / 255, b / 255, a / 255] : [0, 0, 0, 0];
  if (seen.size > 200) seen.clear();
  seen.set(css, value);
  return value;
}

/**
 * @param {HTMLElement} host  The component. It needs `position: relative` and `isolation: isolate`.
 * @param {{ pad?: number }} [options]  pad: room around the host for shapes that reach outside it. Default 16.
 * @returns {null | { draw: (shapes: {x:number,y:number,w:number,h:number,r:number}[], look?: object) => void, remove: () => void }}
 *   draw(shapes, look): shapes are in pixels from the host's top-left corner. look can set:
 *     outline (boolean), blend (px), border (px), gloss (0 to 1), light ([x, y] or null),
 *     ink and inner (CSS colours; by default the surface's own `color` and `caret-color`).
 */
// When something around a surface changes how it should look (a shape, size or theme set on a
// parent, or a colour changed on one), the drawing has to be made again. One watcher serves
// every surface on the page.
const watched = new Map();
let lookWatcher = null;
function watchLooks() {
  if (lookWatcher || typeof MutationObserver === "undefined") return;
  lookWatcher = new MutationObserver((changes) => {
    for (const [host, redo] of watched) {
      if (changes.some((c) => c.target.contains(host))) redo();
    }
  });
  lookWatcher.observe(document.documentElement, {
    attributes: true, subtree: true,
    attributeFilter: ["class", "style", "data-theme", "data-shape", "data-size", "data-variant", "data-width", "data-motion"],
  });
}

export function liquidSurface(host, options = {}) {
  const ctx = context();
  if (!ctx) return null;
  const pad = options.pad ?? 16;
  const canvas = document.createElement("canvas");
  canvas.className = "ui-liquid";
  canvas.setAttribute("aria-hidden", "true");
  Object.assign(canvas.style, { position: "absolute", left: -pad + "px", top: -pad + "px", zIndex: "-1", pointerEvents: "none" });
  host.prepend(canvas);
  const pen = canvas.getContext("2d");
  const shapeData = new Float32Array(80), roundData = new Float32Array(20), rippleData = new Float32Array(12);
  const waveTop = new Float32Array(24), waveBottom = new Float32Array(24);
  const resample = (from, to, scale) => { for (let i = 0; i < 24; i++) { const t = (i / 23) * (from.length - 1), a = Math.floor(t); to[i] = (from[a] + ((from[Math.min(from.length - 1, a + 1)] ?? 0) - from[a]) * (t - a)) * scale; } };

  function draw(shapes, look = {}) {
    const now = context();
    if (!now || now.lost) return;
    const { gl, u } = now;
    const dpr = Math.min(2, window.devicePixelRatio || 1);           // sharper than this costs battery and shows no gain
    const w = host.offsetWidth + pad * 2, h = host.offsetHeight + pad * 2;
    if (!host.offsetWidth) return;
    const W = Math.round(w * dpr), H = Math.round(h * dpr);
    if (canvas.width !== W || canvas.height !== H) { canvas.width = W; canvas.height = H; canvas.style.width = w + "px"; canvas.style.height = h + "px"; }
    if (now.canvas.width < W || now.canvas.height < H) { now.canvas.width = Math.max(now.canvas.width, W); now.canvas.height = Math.max(now.canvas.height, H); }

    const count = Math.min(20, shapes.length);
    for (let i = 0; i < count; i++) {
      const s = shapes[i];
      shapeData[i * 4] = (s.x + s.w / 2 + pad) * dpr; shapeData[i * 4 + 1] = (s.y + s.h / 2 + pad) * dpr;
      shapeData[i * 4 + 2] = Math.max(0, s.w / 2) * dpr; shapeData[i * 4 + 3] = Math.max(0, s.h / 2) * dpr;
      roundData[i] = Math.max(0, s.r) * dpr;
    }
    const style = getComputedStyle(canvas);
    const ink = rgba(look.ink || style.color), inner = rgba(look.inner || style.caretColor);
    const light = look.light || [-9999, -9999];

    gl.viewport(0, now.canvas.height - H, W, H);
    gl.enable(gl.SCISSOR_TEST);
    gl.scissor(0, now.canvas.height - H, W, H);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.uniform2f(u.uSize, W, H);
    gl.uniform1f(u.uBase, now.canvas.height - H);
    gl.uniform4fv(u.uShape, shapeData);
    gl.uniform1fv(u.uRound, roundData);
    gl.uniform1i(u.uCount, count);
    gl.uniform1f(u.uBlend, Math.max(0.001, (look.blend ?? 10) * dpr));
    gl.uniform1i(u.uOutline, look.outline ? 1 : 0);
    gl.uniform4f(u.uInk, ink[0], ink[1], ink[2], ink[3]);
    gl.uniform4f(u.uInner, inner[0], inner[1], inner[2], inner[3]);
    gl.uniform1f(u.uBorder, (look.border ?? (parseFloat(getComputedStyle(host).getPropertyValue("--ui-border")) || 1)) * dpr);   // follows the theme's outline width
    gl.uniform2f(u.uLight, (light[0] + pad) * dpr, (light[1] + pad) * dpr);
    gl.uniform1f(u.uGloss, look.light && !isDark(host) ? look.gloss ?? 0.5 : 0);   // no cursor nearby, or a dark theme: no sheen
    gl.uniform1f(u.uDpr, dpr);
    // Ripples, the part-fill and edge waves are all optional.
    const ripples = look.ripples || [];
    for (let i = 0; i < 4; i++) {
      const r = ripples[i];
      rippleData[i * 3] = r ? (r.x + pad) * dpr : 0; rippleData[i * 3 + 1] = r ? (r.y + pad) * dpr : 0; rippleData[i * 3 + 2] = r ? r.age : -1;
    }
    gl.uniform3fv(u.uRipple, rippleData);
    gl.uniform2f(u.uRippleLook, (look.rippleReach ?? 120) * dpr, (look.rippleSwell ?? 2) * dpr);
    const level = look.level == null ? -1 : (look.level + pad) * dpr;
    gl.uniform3f(u.uLevel, level, (look.levelWave ?? 1.5) * dpr, (look.time ?? 0));
    const levelInk = rgba(look.levelInk || style.outlineColor);
    gl.uniform4f(u.uLevelInk, levelInk[0], levelInk[1], levelInk[2], levelInk[3]);
    if (look.wave) {
      resample(look.wave.top, waveTop, dpr); resample(look.wave.bottom, waveBottom, dpr);
      gl.uniform1fv(u.uWaveTop, waveTop); gl.uniform1fv(u.uWaveBottom, waveBottom);
      gl.uniform3f(u.uWaveSpan, (look.wave.from + pad) * dpr, (look.wave.to + pad) * dpr, (look.wave.middle + pad) * dpr);
    } else gl.uniform3f(u.uWaveSpan, 0, -1, 0);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

    // Copy just this component's rectangle out of the shared canvas.
    pen.clearRect(0, 0, W, H);
    pen.drawImage(now.canvas, 0, 0, W, H, 0, 0, W, H);   // the drawing sits in the top-left corner of the shared canvas
  }

  if (options.onLook) {
    let soon = 0, later = 0;
    // Once straight away, and once more after colours and corners have finished easing.
    // What the surface looks like, as text. Nothing is redrawn unless this changes, so a part
    // that updates its own styles while it animates cannot set off an endless loop.
    const looksLike = () => {
      const a = getComputedStyle(host), b = getComputedStyle(canvas);
      return [a.borderTopLeftRadius, a.width, a.height, ...["--ui-r", "--ui-border", "--ui-accent", "--ui-ink", "--ui-bg", "--ui-surface", "--ui-line-strong", "--ui-h-sm", "--ui-h-md", "--ui-h-lg"].map((n) => a.getPropertyValue(n)), b.color, b.caretColor, b.outlineColor, host.dataset.variant].join("|");
    };
    let seen = looksLike();
    watched.set(host, () => {
      const nowLooks = looksLike();
      if (nowLooks === seen) return;
      seen = nowLooks;
      if (!soon) soon = requestAnimationFrame(() => { soon = 0; options.onLook(); });
      clearTimeout(later);
      later = setTimeout(options.onLook, 380);
    });
    watchLooks();
  }
  return { draw, remove: () => { watched.delete(host); canvas.remove(); } };
}

/**
 * Keeps track of ripples for a component. Call add() on a press, step() every frame
 * (it returns false once they have all faded), and pass `list` to draw() as `ripples`.
 */
export function rippleSet(life = 0.75) {
  const list = [];
  return {
    list,
    add(x, y) { list.push({ x, y, age: 0 }); if (list.length > 4) list.shift(); },
    step(dt) {
      for (const r of list) r.age += dt / life;
      while (list.length && list[0].age >= 1) list.shift();
      return list.length > 0;
    },
  };
}

/**
 * A small helper most liquid components share: the shape that reaches towards a nearby cursor.
 * Give it the cursor's position relative to the host, and it returns one extra shape to add
 * (or null when the cursor is inside the host or too far away).
 */
export function reachShape(pointer, host, strength = 1) {
  if (!pointer || !strength) return null;
  const [x, y] = pointer, w = host.offsetWidth, h = host.offsetHeight;
  // The nearest point on the host's edge, and how far the cursor is from it.
  const nx = Math.max(0, Math.min(w, x)), ny = Math.max(0, Math.min(h, y));
  const away = Math.hypot(x - nx, y - ny);
  if (away <= 0 || away > 36) return null;
  // A bump that grows out of the edge towards the cursor. It always touches the host, so it never floats free.
  // It is a wide circle sitting mostly inside the host, so what shows is a gentle swelling, not a point.
  const r = 18 * strength * (1 - away / 36);
  const cx = nx - ((x - nx) / away) * r * 0.55, cy = ny - ((y - ny) / away) * r * 0.55;
  return { x: cx - r, y: cy - r, w: r * 2, h: r * 2, r };
}

/**
 * A soft light on an ordinary element that follows the cursor: the same look as the
 * light on the graphics-chip surfaces, for parts that do not need one. It draws the light
 * as a background image on top of the element's own colour. Mouse only, and off for reduced motion.
 *
 * @param {HTMLElement} el
 * @param {{ gloss?: number, reach?: number, size?: number }} [options]
 *   gloss  Strength, 0 to 1. 0 turns it off. Default 0.35.
 *   reach  How far outside the element the cursor still lights it, in pixels. Default 40.
 *   size   Radius of the light, in pixels. Default 90.
 * @returns {() => void} Call it to remove the light.
 */
export function cursorLight(el, options = {}) {
  const { gloss = 0.35, reach = 40, size = 90 } = options;
  if (!el || !gloss) return () => {};
  const still = () =>
    matchMedia("(prefers-reduced-motion: reduce)").matches || !!el.closest('[data-motion="reduce"]');
  let lit = false, frame = 0, at = null;
  function paint() {
    frame = 0;
    const box = el.getBoundingClientRect();
    const x = at[0] - box.left, y = at[1] - box.top;
    const near = !still() && !isDark(el) && x > -reach && y > -reach && x < box.width + reach && y < box.height + reach;
    if (near) {
      el.style.backgroundImage = `radial-gradient(circle ${size}px at ${x.toFixed(1)}px ${y.toFixed(1)}px, rgb(255 255 255 / ${(gloss * 0.4).toFixed(3)}), transparent)`;
      lit = true;
    } else if (lit) { el.style.backgroundImage = ""; lit = false; }
  }
  function onMove(event) {
    if (event.pointerType !== "mouse") return;
    at = [event.clientX, event.clientY];
    if (!frame) frame = requestAnimationFrame(paint);
  }
  window.addEventListener("pointermove", onMove, { passive: true });
  return () => {
    window.removeEventListener("pointermove", onMove);
    cancelAnimationFrame(frame);
    el.style.backgroundImage = "";
  };
}
