/* FableCut follow — keep a tracked subject in the frame by keying the camera.

   The editor tracks a subject (tracker.js) and hands the path here; this turns it
   into keyframes:
   · a 360 clip: the subject's direction on the sphere per sample, [t, yaw, pitch, q]
     (degrees, the panorama's frame — view360.js) → viewYaw / viewPitch keys;
   · an ordinary clip: the subject's place on the clip's picture, [t, u, v, q]
     (fractions) → x / y keys.
   hold: "here" keeps the subject where it is in the frame at the start time,
   "centre" puts it in the middle. smooth (0…1) steadies the camera (a Gaussian
   over ~smooth seconds); the keys are thinned to the few a straight line between
   them can't stand in for. Yaw is unwrapped first, so the path is continuous
   through ±180, and keys stay close enough that the editor's short-way
   interpolation follows the real turn.
   Zero dependencies; a plain script in the editor (global `FableCutFollow`) and
   required by the tests. */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.FableCutFollow = api;
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  const wrap180 = (a) => { const r = ((a + 180) % 360 + 360) % 360 - 180; return r === -180 ? 180 : r; };
  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);

  /** Degrees made continuous: each step taken the short way round. */
  function unwrap(list) {
    const out = [];
    for (let i = 0; i < list.length; i++) out.push(i ? out[i - 1] + wrap180(list[i] - list[i - 1]) : list[i]);
    return out;
  }
  /** Gaussian smoothing over time (sigma seconds). The window is symmetric and narrows towards the ends,
   *  so a steady move stays exactly as it was (no lean) and the first and last samples keep their values. */
  function smoothSeries(ts, vs, sigma) {
    if (!(sigma > 0) || vs.length < 3) return vs.slice();
    const t0 = ts[0], t1 = ts[ts.length - 1];
    return vs.map((_, i) => {
      const half = Math.min(4 * sigma, ts[i] - t0, t1 - ts[i]) + 1e-9;
      let s = 0, w = 0;
      for (let j = 0; j < vs.length; j++) {
        const d = ts[j] - ts[i];
        if (d < -half) continue;
        if (d > half) break;
        const k = Math.exp(-0.5 * (d / sigma) ** 2);
        s += k * vs[j]; w += k;
      }
      return s / w;
    });
  }
  /** Ramer–Douglas–Peucker on several columns at once: keeps sample i where any column strays from the line by more than its tolerance. */
  function thin(ts, cols, tols) {
    const n = ts.length;
    if (n <= 2) return ts.map((_, i) => i);
    const keep = new Uint8Array(n); keep[0] = keep[n - 1] = 1;
    const stack = [[0, n - 1]];
    while (stack.length) {
      const [a, b] = stack.pop();
      let worst = 1, at = -1;
      for (let i = a + 1; i < b; i++) {
        const u = (ts[i] - ts[a]) / Math.max(1e-9, ts[b] - ts[a]);
        let e = 0;
        for (let c = 0; c < cols.length; c++) e = Math.max(e, Math.abs(cols[c][i] - (cols[c][a] + (cols[c][b] - cols[c][a]) * u)) / tols[c]);
        if (e > worst) { worst = e; at = i; }
      }
      if (at >= 0) { keep[at] = 1; stack.push([a, at], [at, b]); }
    }
    return [...keep.keys()].filter((i) => keep[i]);
  }
  /** Keys i…j kept, plus extra ones wherever a column jumps more than `maxStep` between two kept keys. */
  function capSteps(idx, col, maxStep) {
    const out = [idx[0]];
    for (let k = 1; k < idx.length; k++) {
      const a = out[out.length - 1], b = idx[k];
      if (Math.abs(col[b] - col[a]) > maxStep && b - a > 1) {
        const parts = Math.ceil(Math.abs(col[b] - col[a]) / maxStep);
        for (let p = 1; p < parts; p++) { const i = Math.round(a + (b - a) * p / parts); if (i > out[out.length - 1] && i < b) out.push(i); }
      }
      out.push(b);
    }
    return out;
  }
  const r2 = (v) => +v.toFixed(2);

  /**
   * 360: samples [[t, yaw, pitch, q], …] (the subject's direction; t = clip seconds) → {viewYaw, viewPitch} keys.
   * camera0 {yaw, pitch}: the camera at `from` (for hold "here"); subject0 = the sample at `from`.
   */
  function keys360(samples, { hold = "here", camera0 = null, from = samples[0][0], smooth = 0.2, tol = 0.25 } = {}) {
    if (samples.length < 2) return null;
    const ts = samples.map((s) => s[0]);
    const sigma = clamp(+smooth || 0, 0, 1) * 0.8;
    let yaw = smoothSeries(ts, unwrap(samples.map((s) => s[1])), sigma);
    let pitch = smoothSeries(ts, samples.map((s) => s[2]), sigma);
    // the offset that keeps the subject where it was in the frame at `from` (exact in yaw; pitch close to it off-centre)
    let i0 = 0;
    for (let i = 1; i < ts.length; i++) if (Math.abs(ts[i] - from) < Math.abs(ts[i0] - from)) i0 = i;
    const dy = hold === "here" && camera0 ? wrap180(camera0.yaw - yaw[i0]) : 0;
    const dp = hold === "here" && camera0 ? camera0.pitch - pitch[i0] : 0;
    yaw = yaw.map((v) => v + dy);
    pitch = pitch.map((v) => clamp(v + dp, -90, 90));
    const idx = capSteps(thin(ts, [yaw, pitch], [tol, tol]), yaw, 90);
    return {
      viewYaw: idx.map((i) => ({ t: +ts[i].toFixed(3), v: r2(wrap180(yaw[i])), ease: "linear" })),
      viewPitch: idx.map((i) => ({ t: +ts[i].toFixed(3), v: r2(pitch[i]), ease: "linear" })),
    };
  }

  /**
   * An ordinary clip: samples [[t, u, v, q], …] (the subject on the clip's picture, fractions) → {x, y} keys.
   * size(t) → {dw, dh}: the picture's size on the canvas at clip time t; xy0 {x, y}: the clip's position at `from`.
   */
  function keysFlat(samples, { hold = "here", size, xy0 = { x: 0, y: 0 }, from = samples[0][0], smooth = 0.2, tol = 1.5 } = {}) {
    if (samples.length < 2) return null;
    const ts = samples.map((s) => s[0]);
    const sigma = clamp(+smooth || 0, 0, 1) * 0.8;
    const us = smoothSeries(ts, samples.map((s) => s[1]), sigma), vs = smoothSeries(ts, samples.map((s) => s[2]), sigma);
    let i0 = 0;
    for (let i = 1; i < ts.length; i++) if (Math.abs(ts[i] - from) < Math.abs(ts[i0] - from)) i0 = i;
    const s0 = size(ts[i0]);
    // canvas point the subject should stay on, measured from the canvas centre
    const tx = hold === "centre" ? 0 : xy0.x + (us[i0] - 0.5) * s0.dw, ty = hold === "centre" ? 0 : xy0.y + (vs[i0] - 0.5) * s0.dh;
    const xs = [], ys = [];
    for (let i = 0; i < ts.length; i++) { const s = size(ts[i]); xs.push(tx - (us[i] - 0.5) * s.dw); ys.push(ty - (vs[i] - 0.5) * s.dh); }
    const idx = thin(ts, [xs, ys], [tol, tol]);
    return {
      x: idx.map((i) => ({ t: +ts[i].toFixed(3), v: Math.round(xs[i]), ease: "linear" })),
      y: idx.map((i) => ({ t: +ts[i].toFixed(3), v: Math.round(ys[i]), ease: "linear" })),
    };
  }

  /** A channel's keys with the range t0…t1 replaced by `fresh` (keys outside it stay). */
  function mergeKeys(existing, fresh, t0, t1) {
    const keep = (existing || []).filter((k) => k.t < t0 - 1e-4 || k.t > t1 + 1e-4);
    return [...keep, ...fresh].sort((a, b) => a.t - b.t);
  }

  /* ── Following by colour (people, clothes, cars: things that bend and turn) ──
     The template tracker (tracker.js) matches a rigid patch: right for a logo or a
     corner, lost when a skier turns. Here the subject is its colours instead: a
     histogram of hue / saturation (and grey levels) inside the region against the
     ring around it, so colours the surroundings share count for little
     ("ratio histogram"), and each frame a mean shift climbs to where those colours
     are densest near the last place. */
  const HB = 18, SB = 4, GB = 4, NB = HB * SB + GB;
  function binOf(r, g, b) {
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn, s = mx ? d / mx : 0;
    if (s < 0.18 || mx < 40) return HB * SB + Math.min(GB - 1, mx >> 6);   // greys by brightness
    let h = mx === r ? (g - b) / d : mx === g ? 2 + (b - r) / d : 4 + (r - g) / d;
    h = (h < 0 ? h + 6 : h) / 6;
    return Math.min(HB - 1, Math.floor(h * HB)) * SB + Math.min(SB - 1, Math.floor((s - 0.18) / 0.82 * SB));
  }
  /** The subject's colour model from the box {cx, cy, w, h} (px) of an RGBA frame W × H. */
  function colourModel(rgba, W, H, box) {
    const O = new Float64Array(NB), B = new Float64Array(NB);
    // inside: the box's ellipse; the surroundings: the rest of a box three times its size
    const x0 = Math.max(0, Math.floor(box.cx - 1.5 * box.w)), x1 = Math.min(W - 1, Math.ceil(box.cx + 1.5 * box.w));
    const y0 = Math.max(0, Math.floor(box.cy - 1.5 * box.h)), y1 = Math.min(H - 1, Math.ceil(box.cy + 1.5 * box.h));
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
      const i = (y * W + x) * 4, k = binOf(rgba[i], rgba[i + 1], rgba[i + 2]);
      const dx = (x - box.cx) / (box.w / 2), dy = (y - box.cy) / (box.h / 2), r2 = dx * dx + dy * dy;
      if (r2 <= 1) O[k] += 1 - r2; else B[k] += 1;   // inside: weighted to the centre; the ring round it: the surroundings
    }
    // a colour counts by how much likelier it is inside than around (log ratio, never below 0): the snow a box
    // takes in with a skier counts for nothing, the suit for a lot
    const so = O.reduce((a, b) => a + b, 0) || 1, sb = B.reduce((a, b) => a + b, 0) || 1;
    const ratio = new Float32Array(NB);
    let mx = 0;
    for (let k = 0; k < NB; k++) { const o = O[k] / so, bg = B[k] / sb; ratio[k] = o > 0.003 ? Math.max(0, Math.log((o + 0.002) / (bg + 0.002))) : 0; mx = Math.max(mx, ratio[k]); }
    for (let k = 0; k < NB; k++) ratio[k] /= mx || 1;
    return { ratio, w: box.w, h: box.h, distinct: mx >= Math.log(1.5) };   // distinct: some colour is at least 1.5× as likely inside
  }
  /** Mean shift from (cx, cy): where the model's colours are densest within its box size. → {cx, cy, q} (q: mean likeness in the box, 0…1). */
  function colourStep(rgba, W, H, model, cx, cy) {
    const hw = model.w / 2, hh = model.h / 2;
    let q = 0;
    for (let it = 0; it < 12; it++) {
      let sx = 0, sy = 0, sw = 0, n = 0;
      const x0 = Math.max(0, Math.floor(cx - hw)), x1 = Math.min(W - 1, Math.ceil(cx + hw)), y0 = Math.max(0, Math.floor(cy - hh)), y1 = Math.min(H - 1, Math.ceil(cy + hh));
      for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
        const i = (y * W + x) * 4, w = model.ratio[binOf(rgba[i], rgba[i + 1], rgba[i + 2])];
        sx += w * x; sy += w * y; sw += w; n++;
      }
      q = n ? sw / n : 0;
      if (sw < 1e-6) break;
      const nx = sx / sw, ny = sy / sw, moved = Math.hypot(nx - cx, ny - cy);
      cx = nx; cy = ny;
      if (moved < 0.3) break;
    }
    return { cx, cy, q };
  }
  /** A colour tracker with the shape of tracker.js's: step(rgba) → {cx, cy, q, lost}; shift(dx, dy).
   *  It follows the point that was clicked: the mean shift settles on the centre of the subject's colours
   *  near it, and the click's offset from that centre (on the first frame) is kept — otherwise the camera
   *  would hold the colours' centre where the click was, the subject shifted by the difference. */
  function createColourTracker(first, W, H, box) {
    const model = colourModel(first, W, H, box);
    const s0 = colourStep(first, W, H, model, box.cx, box.cy);
    const ox = box.cx - s0.cx, oy = box.cy - s0.cy;
    let cx = s0.cx, cy = s0.cy, vx = 0, vy = 0;
    const q0 = s0.q || 1e-6;
    const flat = !model.distinct || !(q0 > 0.02);
    return {
      flat, q0, offset: [ox, oy],
      step(rgba) {
        const r = colourStep(rgba, W, H, model, cx + vx * 0.5, cy + vy * 0.5);
        const q = Math.min(1, r.q / q0);
        if (q < 0.15 || r.cx < 0 || r.cy < 0 || r.cx >= W || r.cy >= H) return { cx: cx + ox, cy: cy + oy, q, lost: true };
        vx = r.cx - cx; vy = r.cy - cy; cx = r.cx; cy = r.cy;
        return { cx: cx + ox, cy: cy + oy, q, lost: false };
      },
      shift(dx, dy) { cx += dx; cy += dy; },
    };
  }

  /** x / y keys kept so the frame stays on the picture where the picture covers the canvas:
   *  |x| ≤ (dw − W) / 2 (and y). room: {x, y} in px, or null on an axis the picture doesn't cover. → share of keys clamped per axis. */
  /** Where the follow is weak — the subject turned, was covered or blurred — so the user checks those moments:
   *  [[t0, t1], …] (sample times) where the match quality stays below `below` for at least `min` samples in a row.
   *  WEAK: the level per method (the colour match runs lower than the detail match for the same certainty). */
  const WEAK = { colour: 0.5, detail: 0.6 };
  function uncertain(samples, below, min = 3) {
    const out = [];
    let start = -1;
    for (let i = 0; i <= samples.length; i++) {
      const weak = i < samples.length && samples[i][3] < below;
      if (weak && start < 0) start = i;
      if (!weak && start >= 0) {
        if (i - start >= min) out.push([samples[start][0], samples[i - 1][0]]);
        start = -1;
      }
    }
    return out;
  }
  function clampToRoom(keys, room) {
    const out = { x: 0, y: 0 };
    for (const ax of ["x", "y"]) {
      const lim = room[ax];
      if (lim == null || !keys[ax]) continue;
      let n = 0;
      for (const k of keys[ax]) { const v = Math.max(-lim, Math.min(lim, k.v)); if (v !== k.v) { n++; k.v = Math.round(v); } }
      out[ax] = keys[ax].length ? n / keys[ax].length : 0;
    }
    return out;
  }

  return { unwrap, smoothSeries, thin, keys360, keysFlat, mergeKeys, wrap180, binOf, colourModel, colourStep, createColourTracker, clampToRoom, uncertain, WEAK };
});
