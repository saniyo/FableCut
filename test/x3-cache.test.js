/* x3-cache.js: which bytes of an Insta360 X3 lens file a 360 clip needs, and which 4 MB pieces hold them. */
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const C = require("../x3-cache");

test("ranges merge (and join across small gaps); pieces cover them on a fixed grid", () => {
  assert.deepEqual(C.mergeRanges([[10, 20], [0, 5], [18, 30], [40, 40]]), [[0, 5], [10, 30]]);
  assert.deepEqual(C.mergeRanges([[0, 5], [8, 12]], 3), [[0, 12]]);
  const P = C.PIECE, size = 10 * P + 123;
  assert.deepEqual(C.piecesFor([[0, 1]], size), [0]);
  assert.deepEqual(C.piecesFor([[P - 1, P + 1]], size), [0, 1]);
  assert.deepEqual(C.piecesFor([[3 * P, 5 * P]], size), [3, 4]);
  assert.deepEqual(C.piecesFor([[10 * P, size + 999]], size), [10]);      // the last, short piece; nothing past the end
  assert.deepEqual(C.piecesFor([[2 * P + 5, 2 * P + 9], [2 * P + 100, 3 * P]], size), [2]);
});

test("a clip's bytes: from the sync sample at or before its first frame (less warm-up) to its last frame", () => {
  // 64 frames, a sync sample every 16, video and audio interleaved (audio 10 kB after each frame)
  const samples = [];
  let o = 1000;
  for (let i = 0; i < 64; i++) { samples.push({ offset: o, size: 50000, key: i % 16 === 0, pts: i / 30, dur: 1 / 30 }); o += 50000 + 10000; }
  const movie = { samples };
  const r = C.clipByteRanges(movie, 20, 40, 2);    // frames 18…40 → from sync sample 16
  assert.equal(r.k0, 16); assert.equal(r.k1, 40);
  assert.deepEqual(r.ranges, [[samples[16].offset, samples[40].offset + 50000]]);   // audio gaps under 256 kB are taken along
  const r2 = C.clipByteRanges(movie, 0, 5, 15);
  assert.equal(r2.k0, 0);
  assert.equal(C.clipByteRanges(movie, 63, 63, 0).k0, 48);
});
