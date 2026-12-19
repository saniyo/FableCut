/* FableCut sphere-map (TSG) — the whole sphere of a 360 clip at one moment, for an agent to look at:
   the equirect panorama frame with a degree grid (every 30°, labelled), the camera's frame
   outlined on it (yellow), its centre (a yellow dot) and the top of its picture (a cyan dot,
   so a roll shows). Yaw is labelled along the equator, pitch at the left edge. The editor's
   server draws it on an RGB frame ffmpeg decoded — no browser.

   Geometry is view360.js's (the same as the editor's sphere map and render.py): the panorama's
   centre is yaw 0, pitch 0; x = (yaw / 360 + 0.5)·W, y = (0.5 − pitch / 180)·H.

     drawOverlay(rgb, W, H, view, canvasW, canvasH)   draws onto a W×H rgb24 buffer, in place
     xOfYaw(yaw, W) · yOfPitch(pitch, H)              where the grid lines go
   Zero dependencies (a 5×7 bitmap font for the numbers). */
"use strict";
const View360 = require("./view360");

const xOfYaw = (yaw, W) => ((View360.wrap180(yaw) / 360) + 0.5) * W;
const yOfPitch = (pitch, H) => (0.5 - pitch / 180) * H;

/* 5×7 glyphs, rows top to bottom, bit 4 = left column */
const FONT = {
  "0": [14, 17, 19, 21, 25, 17, 14], "1": [4, 12, 4, 4, 4, 4, 14], "2": [14, 17, 1, 2, 4, 8, 31], "3": [31, 2, 4, 2, 1, 17, 14],
  "4": [2, 6, 10, 18, 31, 2, 2], "5": [31, 16, 30, 1, 1, 17, 14], "6": [6, 8, 16, 30, 17, 17, 14], "7": [31, 1, 2, 4, 8, 8, 8],
  "8": [14, 17, 17, 14, 17, 17, 14], "9": [14, 17, 17, 15, 1, 2, 12], "-": [0, 0, 0, 31, 0, 0, 0], "+": [0, 4, 4, 31, 4, 4, 0],
  "°": [12, 18, 18, 12, 0, 0, 0], " ": [0, 0, 0, 0, 0, 0, 0],
};

function blend(rgb, W, H, x, y, c, a) {
  x |= 0; y |= 0;
  if (x < 0 || y < 0 || x >= W || y >= H) return;
  const i = (y * W + x) * 3;
  rgb[i] = rgb[i] + (c[0] - rgb[i]) * a; rgb[i + 1] = rgb[i + 1] + (c[1] - rgb[i + 1]) * a; rgb[i + 2] = rgb[i + 2] + (c[2] - rgb[i + 2]) * a;
}
function dot(rgb, W, H, cx, cy, r, c, a = 1) {
  for (let y = Math.floor(cy - r); y <= Math.ceil(cy + r); y++)
    for (let x = Math.floor(cx - r); x <= Math.ceil(cx + r); x++)
      if ((x - cx) ** 2 + (y - cy) ** 2 <= r * r) blend(rgb, W, H, x, y, c, a);
}
/** A line, `width` px wide (short steps of dots). */
function line(rgb, W, H, x0, y0, x1, y1, c, a, width = 1) {
  const n = Math.max(1, Math.ceil(Math.hypot(x1 - x0, y1 - y0)));
  for (let i = 0; i <= n; i++) {
    const x = x0 + (x1 - x0) * i / n, y = y0 + (y1 - y0) * i / n;
    if (width <= 1) blend(rgb, W, H, x, y, c, a); else dot(rgb, W, H, x, y, width / 2, c, a);
  }
}
/** Text in the bitmap font, `s` px per font pixel, with a dark outline so it reads on any picture. */
function text(rgb, W, H, str, x, y, s, c) {
  const glyphs = [...String(str)].map((ch) => FONT[ch] || FONT[" "]);
  for (const pass of [0, 1]) {
    glyphs.forEach((g, gi) => {
      for (let r = 0; r < 7; r++) for (let col = 0; col < 5; col++) {
        if (!(g[r] >> (4 - col) & 1)) continue;
        const px = x + (gi * 6 + col) * s, py = y + r * s;
        for (let dy = 0; dy < s; dy++) for (let dx = 0; dx < s; dx++) {
          if (pass === 0) for (const [ox, oy] of [[-1, 0], [1, 0], [0, -1], [0, 1]]) blend(rgb, W, H, px + dx + ox, py + dy + oy, [0, 0, 0], 0.85);
          else blend(rgb, W, H, px + dx, py + dy, c, 1);
        }
      }
    });
  }
}
const textWidth = (str, s) => String(str).length * 6 * s - s;

function drawOverlay(rgb, W, H, view, canvasW, canvasH) {
  const s = Math.max(1, Math.round(W / 720)), grid = [255, 255, 255];
  // the grid: every 30°, the equator and yaw 0 a little brighter
  for (let yaw = -150; yaw <= 180; yaw += 30) {
    const x = Math.min(W - 1, Math.round(xOfYaw(yaw, W)));
    line(rgb, W, H, x, 0, x, H - 1, grid, yaw === 0 ? 0.55 : 0.3);
    const label = yaw === 180 ? "180" : String(yaw);
    text(rgb, W, H, label, Math.min(W - textWidth(label, s) - 2, x + 3 * s), Math.round(H / 2) + 3 * s, s, [255, 255, 255]);
  }
  for (let pitch = -60; pitch <= 60; pitch += 30) {
    const y = Math.round(yOfPitch(pitch, H));
    line(rgb, W, H, 0, y, W - 1, y, grid, pitch === 0 ? 0.55 : 0.3);
    if (pitch) text(rgb, W, H, (pitch > 0 ? "+" : "") + pitch, 3 * s, y + 3 * s, s, [255, 255, 255]);
  }
  // the camera's frame, lifting the pen where it crosses the panorama's left / right edge
  const pts = View360.frameOutline(view, canvasW, canvasH, 32), yellow = [255, 209, 102];
  for (let i = 0; i < pts.length; i++) {
    const [u0, v0] = pts[i], [u1, v1] = pts[(i + 1) % pts.length];
    if (Math.abs(u1 - u0) > 0.5) continue;
    line(rgb, W, H, u0 * W, v0 * H, u1 * W, v1 * H, yellow, 1, 3 * s);
  }
  const [cu, cv] = View360.sampleOf(view, canvasW / 2, canvasH / 2, canvasW, canvasH);
  dot(rgb, W, H, cu * W, cv * H, 5 * s, yellow);
  const [tu, tv] = View360.sampleOf(view, canvasW / 2, 0, canvasW, canvasH);   // the top edge's middle: shows the roll
  dot(rgb, W, H, tu * W, tv * H, 4 * s, [80, 220, 255]);
}

module.exports = { drawOverlay, xOfYaw, yOfPitch, FONT };
