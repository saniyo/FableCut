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

/** An in-memory directory handle — the File System Access calls the store makes. */
function memDir() {
  const dirs = new Map(), files = new Map();
  const fileHandle = (name) => ({
    kind: "file", name,
    async getFile() { const b = files.get(name); if (!b) throw new Error("NotFoundError"); return { async text() { return Buffer.from(b).toString("utf8"); }, async arrayBuffer() { return b.slice().buffer; }, slice: (a, e) => ({ async arrayBuffer() { return b.slice(a, e).buffer; } }) }; },
    async createWritable() { const parts = []; return { async write(d) { parts.push(typeof d === "string" ? Buffer.from(d) : Buffer.from(d)); }, async close() { files.set(name, new Uint8Array(Buffer.concat(parts))); } }; },
  });
  return {
    kind: "directory", files,
    async getDirectoryHandle(n, o = {}) { if (!dirs.has(n)) { if (!o.create) throw new Error("NotFoundError"); dirs.set(n, memDir()); } return dirs.get(n); },
    async getFileHandle(n, o = {}) { if (!files.has(n) && !o.create) throw new Error("NotFoundError"); return fileHandle(n); },
    dirs,
  };
}

test("a cached piece damaged on disk is caught on reading, and fetched again on request even though the index has it", async (t) => {
  const P = C.PIECE, size = P + 1000, data = new Uint8Array(size).map((_, i) => i % 251);
  const file = { name: "VID_20260101_120000_00_001.insv", size, mtime: 1 };
  const realFetch = global.fetch;
  let asked = 0;
  global.fetch = async (url, o) => {
    asked++;
    const [a, b] = /bytes=(\d+)-(\d+)/.exec(o.headers.Range).slice(1).map(Number);
    return new Response(data.slice(a, b + 1), { status: 206 });
  };
  t.after(() => { global.fetch = realFetch; });
  const store = new C.Store(memDir(), "folder", "test");
  await store.fetch(file, "/raw", [0, 1]);
  assert.equal(asked, 2);
  assert.deepEqual(Array.from((await store.readPiece(file, 1)).slice(0, 3)), [Array.from(data)[P], Array.from(data)[P + 1], Array.from(data)[P + 2]]);
  // half of piece 0 lost on disk: reading it says so (and doesn't hand out short bytes)
  const folder = await store.folder(file);
  folder.files.set("c0.bin", folder.files.get("c0.bin").slice(0, P / 2));
  await assert.rejects(store.readPiece(file, 0), (e) => e.code === "damaged" && e.piece === 0);
  // without force the index says it is here, so nothing is fetched; with force it is fetched and reads whole again
  await store.fetch(file, "/raw", [0]);
  assert.equal(asked, 2);
  await store.fetch(file, "/raw", [0], { force: true });
  assert.equal(asked, 3);
  assert.equal((await store.readPiece(file, 0)).length, P);
});
