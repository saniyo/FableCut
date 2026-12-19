/* follow.js: a tracked subject → camera keys (the clip window's Track mode and
   fablecut_track {follow}): through the ±180 seam, holding where it is or in the
   centre, smoothing without lean, thinning, merging into keys already there; and
   tracker.js's shift (the 360 tracker re-centres its view every frame). */
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const Follow = require("../follow");
const View360 = require("../view360");
const Tracker = require("../tracker");
const near = (a, b, eps, msg) => assert.ok(Math.abs(a - b) <= eps, `${msg || ""} ${a} ≉ ${b}`);
/** The editor's yaw between two keys (linear ease): the short way round. */
function yawAt(keys, t) {
  if (t <= keys[0].t) return keys[0].v;
  for (let i = 1; i < keys.length; i++) if (t <= keys[i].t) {
    const a = keys[i - 1], b = keys[i];
    return View360.lerpYaw(a.v, b.v, (t - a.t) / (b.t - a.t));
  }
  return keys[keys.length - 1].v;
}

test("360: a subject turning through ±180 is held in the centre, the keys turn the short way", () => {
  const S = [];
  for (let i = 0; i <= 90; i++) { const t = i / 30; S.push([t, View360.wrap180(150 + 40 * t + 5 * Math.sin(3 * t)), -10 + 3 * t, 0.9]); }
  const k = Follow.keys360(S, { hold: "centre", smooth: 0 });
  assert.ok(k.viewYaw.length < S.length / 3, `thinned: ${k.viewYaw.length} keys`);
  for (const [t, y, p] of S) {
    near(View360.wrap180(yawAt(k.viewYaw, t) - y), 0, 0.3, `yaw at ${t}`);
  }
  for (let i = 1; i < k.viewYaw.length; i++) assert.ok(Math.abs(View360.wrap180(k.viewYaw[i].v - k.viewYaw[i - 1].v)) <= 90.01);
  assert.ok(k.viewYaw.every((x) => x.v > -180 && x.v <= 180));
  assert.doesNotThrow(() => View360.checkView({ kind: "video", props: {}, keyframes: k }));
});

test("360: hold 'here' keeps the camera exactly where it was at the start time; a full turn gets keys every ≤ 90°", () => {
  const S = [];
  for (let i = 0; i <= 60; i++) { const t = i / 30; S.push([t, View360.wrap180(40 + 360 * t / 2), 0, 1]); }   // a whole turn in 2 s
  const k = Follow.keys360(S, { hold: "here", camera0: { yaw: 25, pitch: 8 }, from: 1, smooth: 0.5 });
  near(View360.wrap180(yawAt(k.viewYaw, 1) - 25), 0, 0.3, "camera at from");
  const p1 = k.viewPitch.find((x) => Math.abs(x.t - 1) < 0.05) || k.viewPitch[0];
  near(p1.v, 8, 0.01, "pitch offset");
  for (let i = 1; i < k.viewYaw.length; i++) assert.ok(Math.abs(View360.wrap180(k.viewYaw[i].v - k.viewYaw[i - 1].v)) <= 90.01, "steps ≤ 90°");
  // and it really goes round once: the summed short-way steps add up to ~360°
  let turn = 0; for (let i = 1; i < k.viewYaw.length; i++) turn += View360.wrap180(k.viewYaw[i].v - k.viewYaw[i - 1].v);
  near(turn, 360, 1, "one full turn");
});

test("smoothing: a steady move stays as it was (no lean at the ends); jitter is calmed", () => {
  const ts = [...Array(61).keys()].map((i) => i / 30);
  const line = ts.map((t) => 10 + 20 * t);
  const sm = Follow.smoothSeries(ts, line, 0.4);
  sm.forEach((v, i) => near(v, line[i], 1e-9, `t ${ts[i]}`));
  const noisy = ts.map((t, i) => 5 + (i % 2 ? 1 : -1));
  const calm = Follow.smoothSeries(ts, noisy, 0.3);
  assert.ok(Math.max(...calm.slice(5, -5).map((v) => Math.abs(v - 5))) < 0.2);
});

test("an ordinary clip: x / y keys keep the subject where it was, or move it to the centre", () => {
  const size = () => ({ dw: 1404, dh: 2496 });   // a 9:16 picture at scale 1.3 on 1080×1920
  const S = [];
  for (let i = 0; i <= 60; i++) { const t = i / 30; S.push([t, 0.4 + 0.1 * t, 0.55, 0.95]); }
  const here = Follow.keysFlat(S, { hold: "here", size, xy0: { x: 12, y: -30 }, from: 0, smooth: 0 });
  near(here.x[0].v, 12, 0.5); near(here.y[0].v, -30, 0.5);
  // canvas x of the subject = x + (u - 0.5)·dw stays put
  const at = (keys, t) => { for (let i = 1; i < keys.length; i++) if (t <= keys[i].t) { const a = keys[i - 1], b = keys[i]; return a.v + (b.v - a.v) * (t - a.t) / (b.t - a.t); } return keys[keys.length - 1].v; };
  for (const [t, u] of S) near(at(here.x, t) + (u - 0.5) * 1404, 12 + (0.4 - 0.5) * 1404, 2, `held at ${t}`);
  const centre = Follow.keysFlat(S, { hold: "centre", size, from: 0, smooth: 0 });
  for (const [t, u, v] of S) { near(at(centre.x, t) + (u - 0.5) * 1404, 0, 2); near(at(centre.y, t) + (v - 0.5) * 2496, 0, 2); }
  assert.equal(here.x.length, 2);   // a straight move needs two keys
});

test("merging: keys outside the tracked range stay, inside it are replaced", () => {
  const old = [{ t: 0, v: 1 }, { t: 1, v: 2 }, { t: 2, v: 3 }, { t: 3.5, v: 4 }];
  const merged = Follow.mergeKeys(old, [{ t: 0.9, v: 10 }, { t: 2.5, v: 11 }], 0.9, 2.5);
  assert.deepEqual(merged.map((k) => [k.t, k.v]), [[0, 1], [0.9, 10], [2.5, 11], [3.5, 4]]);
});

test("tracker.shift moves the tracked point with a re-centred view", () => {
  const W = 64, H = 64;
  let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const base = Array.from({ length: (W + 16) * H }, () => rnd() * 255);   // a random texture, shifted by ox
  const img = (ox) => { const g = new Float32Array(W * H); for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) g[y * W + x] = base[y * (W + 16) + x - ox + 8]; return g; };
  const tr = Tracker.createTracker(img(0), W, H, { cx: 31.5, cy: 31.5, w: 16, h: 16 }, { search: 10 });
  let r = tr.step(img(3));            // the texture moved 3 px right
  near(r.cx, 34.5, 0.6);
  tr.shift(31.5 - r.cx, 0);           // the next view is centred on it again
  r = tr.step(img(0));                // …so the texture sits back where it started
  near(r.cx, 31.5, 0.6);
});

test("following by colour: a green subject on white snow is found again after it moves and the view re-centres", () => {
  const W = 120, H = 120;
  const frame = (cx, cy) => {   // snow, dark trees along the top, a green figure at (cx, cy)
    const d = new Uint8ClampedArray(W * H * 4);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4, tree = y < 25 && (x * 7 + y * 3) % 11 < 6, fig = Math.abs(x - cx) < 8 && Math.abs(y - cy) < 10;
      const [r, g, b] = fig ? [40, 200, 50] : tree ? [20, 45, 25] : [235, 238, 242];
      d[i] = r; d[i + 1] = g; d[i + 2] = b; d[i + 3] = 255;
    }
    return d;
  };
  const tr = Follow.createColourTracker(frame(60, 60), W, H, { cx: 60, cy: 60, w: 30, h: 30 });
  assert.equal(tr.flat, false);
  let r = tr.step(frame(66, 57));             // it moved 6 px right, 3 up
  near(r.cx, 66, 1.5); near(r.cy, 57, 1.5); assert.equal(r.lost, false);
  tr.shift(60 - r.cx, 60 - r.cy);             // the view re-centres on it
  r = tr.step(frame(61, 61));                 // …and it is near the middle again
  near(r.cx, 61, 1.5); near(r.cy, 61, 1.5);
  assert.equal(tr.step(frame(-100, -100)).lost, true);   // gone from the picture: lost
  // a spot whose colours are everywhere (plain snow) has nothing to follow
  assert.equal(Follow.createColourTracker(frame(-100, -100), W, H, { cx: 60, cy: 80, w: 20, h: 20 }).flat, true);
});

test("following by colour holds the point that was clicked, not the colours' centre beside it", () => {
  const W = 120, H = 120;
  const frame = (cx, cy) => { const d = new Uint8ClampedArray(W * H * 4); for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = (y * W + x) * 4, fig = Math.abs(x - cx) < 8 && Math.abs(y - cy) < 10; const [r, g, b] = fig ? [40, 200, 50] : [235, 238, 242]; d[i] = r; d[i + 1] = g; d[i + 2] = b; d[i + 3] = 255; } return d; };
  // clicked 5 px right of and 6 px above the figure's middle (say, its shoulder)
  const tr = Follow.createColourTracker(frame(60, 60), W, H, { cx: 65, cy: 54, w: 30, h: 30 });
  near(tr.offset[0], 5, 1); near(tr.offset[1], -6, 1);
  const r = tr.step(frame(70, 57));   // the figure moved +10, −3
  near(r.cx, 75, 1.5); near(r.cy, 51, 1.5);
});

test("x / y keys stay on the picture where it covers the canvas, and say how often that held them back", () => {
  const keys = { x: [{ t: 0, v: 0 }, { t: 1, v: 150 }, { t: 2, v: -400 }], y: [{ t: 0, v: 10 }] };
  const hit = Follow.clampToRoom(keys, { x: 100, y: null });
  assert.deepEqual(keys.x.map((k) => k.v), [0, 100, -100]);
  assert.deepEqual(keys.y.map((k) => k.v), [10]);   // an axis the picture doesn't cover moves freely
  near(hit.x, 2 / 3, 1e-9); assert.equal(hit.y, 0);
});

test("weak stretches of a follow are reported so they can be checked: a few weak frames running, not a single blip", () => {
  const q = [0.9, 0.9, 0.4, 0.9, 0.45, 0.42, 0.41, 0.48, 0.9, 0.9, 0.3, 0.35, 0.2];
  const samples = q.map((v, i) => [i / 10, 0, 0, v]);
  assert.deepEqual(Follow.uncertain(samples, 0.5), [[0.4, 0.7], [1, 1.2]]);   // the lone 0.4 at 0.2 s is a blip
  assert.deepEqual(Follow.uncertain(samples, 0.5, 1), [[0.2, 0.2], [0.4, 0.7], [1, 1.2]]);
  assert.deepEqual(Follow.uncertain(samples, 0.1), []);
  assert.ok(Follow.WEAK.colour < Follow.WEAK.detail);
});
