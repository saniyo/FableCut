/* x3-local.js: which frames of an Insta360 X3 recording a 360 clip shows when it renders on this
   computer, and what of the lens files that needs. The frame must be the one the editor's proxy
   shows at the same moment (the proxy's frames are the recording's), or the final render would
   drift from what the user saw. */
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const X3Local = require("../x3-local");

const FPS = 30000 / 1001;

test("a clip shows the recording's frame a player shows at that moment", () => {
  const clip = { start: 3.5, in: 3.5, duration: 4.5 };
  // the frame whose time is at or before the media time: 3.5 s is between frames 104 (3.4701 s) and 105 (3.5035 s)
  assert.equal(X3Local.sourceFrame(clip, 3.5, FPS), 104);
  assert.equal(X3Local.sourceFrame(clip, 3.5 + 1 / 30, FPS), 105);
  // exactly on a frame's time it is that frame (float noise doesn't drop it to the one before)
  assert.equal(X3Local.sourceFrame({ start: 0, in: 0 }, 1001 / 30000 * 7, FPS), 7);
  // at 30 fps on a 29.97 fps recording, a frame shows twice about every 33 s and never skips
  const ks = Array.from({ length: 2000 }, (_, f) => X3Local.sourceFrame({ start: 0, in: 0 }, f / 30, FPS));
  for (let i = 1; i < ks.length; i++) assert.ok(ks[i] - ks[i - 1] === 0 || ks[i] - ks[i - 1] === 1);
  // frame 1 starts 33.37 ms in, after the second timeline frame (33.33 ms): repeats at timeline frames 1, 1002, …
  assert.deepEqual(ks.map((k, i) => i && k === ks[i - 1] ? i : 0).filter(Boolean), [1, 1002]);
  // kept inside the recording
  assert.equal(X3Local.sourceFrame({ start: 0, in: 40 }, 0, FPS, 1029), 1028);
  assert.equal(X3Local.sourceFrame({ start: 5, in: 0 }, 4, FPS, 1029), 0);
  assert.equal(X3Local.parseFps("30000/1001"), FPS);
});

test("a clip at another speed shows the recording's frames at that speed — through the editor's media time with a ramp", () => {
  const EditOps = require("../edit-ops");
  assert.equal(X3Local.unsupported({ kind: "video", props: { speed: 2 } }), "");
  const fast = { start: 8, in: 8, duration: 4, props: { speed: 2 } };
  assert.equal(X3Local.sourceFrame(fast, 10, FPS), Math.floor(12 * FPS + 1e-6 * FPS));   // 2 s in at 2× = 4 s of the file
  const ks = Array.from({ length: 30 }, (_, f) => X3Local.sourceFrame(fast, 8 + f / 30, FPS));
  for (let i = 1; i < ks.length; i++) assert.ok(ks[i] - ks[i - 1] >= 1 && ks[i] - ks[i - 1] <= 2, "skips one recording frame in two, never goes back");
  const slow = { start: 0, in: 0, duration: 4, props: { speed: 0.5 } };
  assert.equal(X3Local.sourceFrame(slow, 1, FPS), Math.floor(0.5 * FPS));
  // a speed ramp: the editor's own media time decides (2× then 1×)
  const ramp = { kind: "video", start: 0, in: 0, duration: 4, props: { speed: 1 }, keyframes: { speed: [{ t: 0, v: 2 }, { t: 2, v: 2 }, { t: 2.01, v: 1, ease: "linear" }] } };
  const mt = EditOps.mediaTimeAt(ramp, 3);
  assert.ok(mt > 4.9 && mt < 5.1);
  assert.equal(X3Local.sourceFrame(ramp, 3, FPS, Infinity, EditOps.mediaTimeAt), Math.floor((mt + 1e-6) * FPS));
});

test("the bytes a window of frames needs start at the sync sample before its warm-up", () => {
  // 40 frames, a sync sample every 8, B-frames: decode order I0 P2 B1 P4 B3 … (pts of decode index i)
  const samples = [];
  for (let i = 0; i < 40; i++) {
    const gop = Math.floor(i / 8), j = i % 8;
    const shown = j === 0 ? 0 : j % 2 ? j + 1 : j - 1;   // 0, 2, 1, 4, 3, 6, 5, 7 within a GOP
    samples.push({ offset: i * 1000, size: 1000, pts: (gop * 8 + Math.min(7, shown)) / FPS, key: j === 0 });
  }
  const plan = X3Local.lensPlan({ samples }, [[20, 25]], 6);
  const w = plan.windows[0];
  // frame 20 − 6 = 14 is in the GOP starting at decode index 8
  assert.equal(w.k0, 8);
  assert.ok(w.k1 >= 25 && w.k1 <= 27);
  assert.deepEqual(plan.ranges, [[8000, (w.k1 + 1) * 1000]]);
  // two windows of one recording share what they overlap
  const two = X3Local.lensPlan({ samples }, [[20, 25], [30, 33]], 6);
  assert.equal(two.windows.length, 2);
  assert.equal(two.ranges.length, 1);
  assert.equal(X3Local.WARM, 15);   // as render.py warms the brightness match before each part
});
