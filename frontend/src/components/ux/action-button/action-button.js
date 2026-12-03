import { liquidSurface, rippleSet } from "../liquid.js";
import { asciiSurface } from "../ascii-surface.js";

// One shared, hidden status line. Screen readers read out whatever is written to it.
let statusLine;
function announce(message) {
  if (!message) return;
  if (!statusLine) {
    statusLine = document.createElement("div");
    statusLine.className = "ui-sr";
    statusLine.setAttribute("role", "status");
    document.body.append(statusLine);
  }
  statusLine.textContent = "";
  requestAnimationFrame(() => { statusLine.textContent = message; });
}

/**
 * Runs an async action from a button and walks it through
 * idle -> loading -> success, or idle -> loading -> error (retry).
 *
 * @param {HTMLButtonElement} button
 * @param {(event: MouseEvent) => Promise<unknown>} action  Reject or throw to show the retry state.
 * @param {{ spinnerDelay?: number, minBusy?: number, hold?: number }} [options]
 * @returns {() => void} Call it to remove the behaviour.
 */
export function actionButton(button, action, options = {}) {
  const { spinnerDelay = 150, minBusy = 500, hold = 1600 } = options;
  const faces = [...button.querySelectorAll("[data-face]")];
  const wait = (ms) => new Promise((done) => setTimeout(done, ms));
  let run = 0;
  let resetTimer;

  function show(state, speak) {
    // "pending" is the short gap before the loading state appears: the button
    // already ignores clicks but still looks idle.
    const face = state === "pending" ? "idle" : state;
    const busy = state === "pending" || state === "loading";
    button.dataset.state = state;
    button.setAttribute("aria-busy", String(busy));
    // aria-disabled, not disabled: the button keeps keyboard focus while it works.
    if (busy) button.setAttribute("aria-disabled", "true");
    else button.removeAttribute("aria-disabled");
    for (const el of faces) el.setAttribute("aria-hidden", String(el.dataset.face !== face));
    if (speak) announce(faces.find((el) => el.dataset.face === face)?.textContent.trim());
  }

  async function onClick(event) {
    const state = button.dataset.state;
    if (state === "pending" || state === "loading" || state === "success") {
      event.preventDefault();
      return;
    }
    const id = ++run;
    clearTimeout(resetTimer);
    show("pending");

    let shownAt = 0;
    const spinnerTimer = setTimeout(() => {
      if (id !== run) return;
      shownAt = performance.now();
      show("loading", true);
    }, spinnerDelay);

    let ok = true;
    try { await action(event); } catch { ok = false; }
    clearTimeout(spinnerTimer);
    if (id !== run) return;

    if (shownAt) {
      const left = minBusy - (performance.now() - shownAt);
      if (left > 0) await wait(left);
      if (id !== run) return;
    }

    show(ok ? "success" : "error", true);
    if (ok) resetTimer = setTimeout(() => { if (id === run) show("idle"); }, hold);
  }

  button.addEventListener("click", onClick);
  show(button.dataset.state || "idle");

  return () => {
    run++;
    clearTimeout(resetTimer);
    button.removeEventListener("click", onClick);
  };
}

/**
 * Live button. Optional: the button works without it.
 * With it, three things happen that plain buttons don't do:
 *   - The label changes like a departure board: each letter rolls out and the
 *     next word rolls in, one letter after another.
 *   - The button is its own progress bar. While it works, a tint fills it from
 *     left to right, quick at first and slower as it waits, then finishes the
 *     moment the work is done. If the work fails, the tint drains back.
 *   - On success an outline lifts off the button and fades, like an echo.
 * A soft light also follows the cursor across the button.
 * People who ask their device for reduced motion get letters that simply swap,
 * and no light or echo. The progress fill stays, because it carries information.
 *
 * @param {HTMLButtonElement} button
 * With `gpu` on (the default) the button's body is drawn on the graphics chip:
 * the progress becomes liquid with a moving surface, a press sends a ripple through
 * the button that swells its edge as it passes, the light on it follows the cursor,
 * and the edge swells towards a nearby cursor. Without WebGL 2 it falls back to the
 * plain version by itself.
 *
 * @param {{ estimate?: number, light?: boolean, gpu?: boolean, gloss?: number, ripple?: number, ascii?: boolean | object }} [options]
 *   estimate  Roughly how long the work usually takes, in milliseconds. The fill
 *             reaches about two thirds by then and keeps creeping. Default 2000.
 *   light     The soft light that follows the cursor. Default true.
 *   gpu       Draw the button's body on the graphics chip. Default true.
 *   gloss     Strength of the light on the surface, 0 to 1. Default 0.35.
 *   ripple    How much a press ripple swells the edge, in pixels. 0 turns ripples off. Default 2.
 *   ascii     Build the button entirely from characters in 3D instead of liquid: true, or an object of
 *             settings (see ASCII_DEFAULTS in ascii-surface.js) that can be changed while it runs.
 *             The label stays plain text, and every state and timing is the same. Default false.
 * @returns {() => void} Call it to remove the behaviour.
 */
export function liveButton(button, options = {}) {
  const { estimate = 2000, light = true, gpu = true, gloss = 0.35, ripple = 2, ascii = false } = options;
  const span = (name) => { const el = document.createElement("span"); el.className = name; el.setAttribute("aria-hidden", "true"); return el; };
  const under = span("ui-btn__under");
  const bar = span("ui-btn__bar");
  const sheen = span("ui-btn__sheen");
  const echo = span("ui-btn__echo");
  under.append(bar, sheen);
  button.prepend(under);
  button.append(echo);
  button.setAttribute("data-live", "");

  const still = () =>
    matchMedia("(prefers-reduced-motion: reduce)").matches || !!button.closest('[data-motion="reduce"]');

  // Split each label into letters, so they can roll one after another.
  const faces = [...button.querySelectorAll("[data-face]")];
  const original = new Map();
  faces.forEach((face) => {
    original.set(face, face.innerHTML);
    let n = 0;
    [...face.childNodes].forEach((node) => {
      if (node.nodeType !== 3 || !node.textContent.trim()) return;
      const letters = document.createDocumentFragment();
      // Screen readers get the whole word once; the separate letters are hidden from them.
      const whole = document.createElement("span");
      whole.className = "ui-sr";
      whole.textContent = node.textContent;
      letters.append(whole);
      for (const ch of node.textContent) {
        const el = document.createElement("span");
        el.className = "ui-btn__ch";
        el.setAttribute("aria-hidden", "true");
        el.style.setProperty("--i", n++);
        el.textContent = ch;
        letters.append(el);
      }
      node.replaceWith(letters);
    });
  });
  const faceFor = (state) => faces.find((f) => f.dataset.face === (state === "pending" ? "idle" : state));

  // The body, drawn on the graphics chip when it can be.
  // With `ascii`, the body is a cloud of characters instead (same states, same timings).
  let chars = null;
  if (gpu && ascii) {
    let readLast = performance.now(), lastValue = 0, speed = 0;
    chars = asciiSurface(button, () => {
      const now = performance.now(), dt = Math.min(0.05, (now - readLast) / 1000 || 0.016);
      readLast = now;
      const calm = still();
      ripples.step(dt);
      speed += (Math.min(1, Math.abs(value - lastValue) / dt * 2.2) - speed) * Math.min(1, dt * 6);
      lastValue = value;
      const w = button.offsetWidth, filling = value > 0.001 && value < 0.999;
      return {
        filled: button.dataset.variant !== "bordered",
        level: value > 0.001 ? value * w : null,
        levelWave: calm || !filling ? 0 : 1.6,
        frontSpeed: calm ? 0 : Math.max(speed, filling ? 0.35 : 0),
        ripples: calm ? [] : ripples.list,
        reach: Math.max(120, w),
        light: light ? pointer : null,
        quiet: labelBox(),
        still: calm,
        time: now / 1000,
      };
    }, ascii === true ? {} : ascii);
    if (chars) button.setAttribute("data-ascii", "");
  }
  const surface = gpu && !chars ? liquidSurface(button, { onLook: () => repaint() }) : null;
  const ripples = rippleSet(0.8);
  let pointer = null, paintFrame = 0, paintLast = 0;
  if (surface || chars) button.setAttribute("data-gpu", "");
  // Where the current label sits, so the characters can part around it.
  function labelBox() {
    const face = faceFor(button.dataset.state || "idle");
    if (!face) return null;
    const b = button.getBoundingClientRect(), f = face.getBoundingClientRect();
    const sx = b.width ? button.offsetWidth / b.width : 1;           // undo any press scale
    return { x: (f.left - b.left) * sx - 4, y: (f.top - b.top) * sx - 2, w: f.width * sx + 8, h: f.height * sx + 4 };
  }
  function paint(now = performance.now()) {
    paintFrame = 0;
    if (!surface) return;
    const dt = Math.min(0.05, (now - paintLast) / 1000 || 0.016);
    paintLast = now;
    const calm = still();
    const active = !calm && ripples.step(dt);
    const w = button.offsetWidth, h = button.offsetHeight;
    const radius = Math.min(parseFloat(getComputedStyle(button).borderTopLeftRadius) || 0, h / 2);
    const shapes = [{ x: 0, y: 0, w, h, r: radius }];
    const filling = value > 0.001 && value < 0.999;
    surface.draw(shapes, {
      outline: button.dataset.variant === "bordered",
      blend: 12,
      gloss: calm || !light ? 0 : gloss,
      light: pointer,
      ripples: ripples.list,
      rippleReach: Math.max(120, w),
      rippleSwell: ripple,
      level: value > 0.001 ? value * w : null,
      levelWave: calm || !filling ? 0 : 1.6,
      time: now / 1000,
    });
    // Keep drawing while a ripple is travelling or the liquid's surface is moving.
    if (active || (filling && !calm)) paintFrame = requestAnimationFrame(paint);
  }
  const repaint = () => { if (chars) { if (still()) chars.redraw(); else chars.start(); } if (surface && !paintFrame) { paintLast = performance.now(); paintFrame = requestAnimationFrame(paint); } };

  // Progress: fast at first, slower as it waits, never quite full until the work is done.
  let frame = 0;
  let value = 0;
  const set = (v) => { value = v; button.style.setProperty("--ui-btn-progress", v.toFixed(4)); repaint(); };
  function creep(startedAt) {
    const run = (now) => {
      set(0.92 * (1 - Math.exp(-(now - startedAt) / (estimate * 0.9))));
      frame = requestAnimationFrame(run);
    };
    frame = requestAnimationFrame(run);
  }
  function glide(to, ms, then) {
    cancelAnimationFrame(frame);
    const from = value, startedAt = performance.now();
    const run = (now) => {
      const t = Math.min(1, (now - startedAt) / ms);
      set(from + (to - from) * (1 - (1 - t) ** 3));
      if (t < 1) frame = requestAnimationFrame(run);
      else then?.();
    };
    frame = requestAnimationFrame(run);
  }

  let before = button.dataset.state || "idle";
  const states = new MutationObserver(() => {
    const now = button.dataset.state;
    repaint();                       // shape, size or variant may have changed, not only the state
    if (now === before) return;
    const old = faceFor(before), next = faceFor(now);
    if (old && old !== next) {
      old.setAttribute("data-leaving", "");
      setTimeout(() => old.removeAttribute("data-leaving"), 280);
    }
    if (now === "loading") { cancelAnimationFrame(frame); set(0); creep(performance.now()); }
    if (before === "loading" && (now === "success" || now === "error")) {
      button.setAttribute("data-filling", "");
      const done = () => setTimeout(() => { button.removeAttribute("data-filling"); set(0); }, 220);
      if (now === "success") glide(1, 220, done);    // finishes the moment the work is done
      else glide(0, 380, done);                      // drains back on failure
    }
    if (now === "success" && !still()) {
      echo.animate(
        [{ outlineOffset: "0px", opacity: 0.9 }, { outlineOffset: "10px", opacity: 0 }],
        { duration: 700, easing: "cubic-bezier(.2,.7,.2,1)" }
      );
    }
    // Success sends one ripple out from the middle.
    if (now === "success" && ripple) ripples.add(button.offsetWidth / 2, button.offsetHeight / 2);
    before = now;
    repaint();
  });
  states.observe(button, { attributes: true, attributeFilter: ["data-state", "data-variant", "data-size", "data-shape", "data-block"] });

  // A soft light drifts after the cursor, a little behind it.
  const spot = { x: 0, y: 0, tx: 0, ty: 0, frame: 0 };
  function drift() {
    spot.x += (spot.tx - spot.x) * 0.18;
    spot.y += (spot.ty - spot.y) * 0.18;
    button.style.setProperty("--ui-btn-mx", spot.x.toFixed(1) + "px");
    button.style.setProperty("--ui-btn-my", spot.y.toFixed(1) + "px");
    spot.frame = Math.abs(spot.tx - spot.x) + Math.abs(spot.ty - spot.y) > 0.3 ? requestAnimationFrame(drift) : 0;
  }
  function onNear(event) {
    if (event.pointerType !== "mouse" || still()) return;
    const r = button.getBoundingClientRect();
    if (!r.width) return;
    if (surface || chars) {
      const x = event.clientX - r.left, y = event.clientY - r.top;
      const close = x > -60 && y > -60 && x < r.width + 60 && y < r.height + 60;
      if (close || pointer) { pointer = close ? [x, y] : null; repaint(); }
    }
    const close = event.clientX > r.left - 28 && event.clientX < r.right + 28 &&
                  event.clientY > r.top - 28 && event.clientY < r.bottom + 28;
    if (!close) { button.removeAttribute("data-near"); return; }
    spot.tx = event.clientX - r.left;
    spot.ty = event.clientY - r.top;
    if (!button.hasAttribute("data-near")) { spot.x = spot.tx; spot.y = spot.ty; button.setAttribute("data-near", ""); }
    if (!spot.frame) spot.frame = requestAnimationFrame(drift);
  }
  if (light || surface || chars) window.addEventListener("pointermove", onNear, { passive: true });
  // A press starts a ripple where it landed. A keyboard press starts one in the middle.
  const onPress = (event) => {
    if (!(surface || chars) || !ripple || still()) return;
    const r = button.getBoundingClientRect();
    ripples.add(event.clientX - r.left, event.clientY - r.top);
    repaint();
  };
  const onKeyPress = (event) => {
    if (!(surface || chars) || !ripple || still() || event.repeat || (event.key !== "Enter" && event.key !== " ")) return;
    ripples.add(button.offsetWidth / 2, button.offsetHeight / 2);
    repaint();
  };
  button.addEventListener("pointerdown", onPress);
  button.addEventListener("keydown", onKeyPress);
  button.addEventListener("pointerenter", repaint);
  button.addEventListener("pointerleave", repaint);
  const resize = surface ? new ResizeObserver(repaint) : null;
  resize?.observe(button);
  repaint();

  return () => {
    cancelAnimationFrame(frame);
    cancelAnimationFrame(spot.frame);
    cancelAnimationFrame(paintFrame);
    resize?.disconnect();
    button.removeEventListener("pointerdown", onPress);
    button.removeEventListener("keydown", onKeyPress);
    button.removeEventListener("pointerenter", repaint);
    button.removeEventListener("pointerleave", repaint);
    surface?.remove();
    chars?.remove();
    button.removeAttribute("data-ascii");
    button.removeAttribute("data-gpu");
    states.disconnect();
    window.removeEventListener("pointermove", onNear);
    faces.forEach((face) => { face.innerHTML = original.get(face); face.removeAttribute("data-leaving"); });
    under.remove();
    echo.remove();
    ["data-live", "data-near", "data-filling"].forEach((a) => button.removeAttribute(a));
    button.style.removeProperty("--ui-btn-progress");
  };
}
