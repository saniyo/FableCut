/* x3-rig.js and GET /api/x3/raw | /api/x3/rig: an Insta360 X3 recording's lens files and rig for
   rendering a 360 clip on this computer. No path ever comes from the request — the media id picks the
   sidecar, whose files must lie in FABLECUT_X3_ROOTS — and a numpy .npz is read without numpy. */
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const X3Rig = require("../x3-rig");
const { makeDataDir, seedProject, startServer } = require("./helpers");

/** A stored (uncompressed) zip of .npy float64 arrays — what np.savez writes. */
function npz(arrays) {
  const npy = (shape, data) => {
    let h = `{'descr': '<f8', 'fortran_order': False, 'shape': (${shape.join(", ")}${shape.length === 1 ? "," : ""}), }`;
    while ((10 + h.length + 1) % 64) h += " ";
    h += "\n";
    const b = Buffer.alloc(10 + h.length + 8 * data.length);
    b[0] = 0x93; b.write("NUMPY", 1, "latin1"); b[6] = 1; b[7] = 0; b.writeUInt16LE(h.length, 8); b.write(h, 10, "latin1");
    data.forEach((v, i) => b.writeDoubleLE(v, 10 + h.length + 8 * i));
    return b;
  };
  const locals = [], centrals = [];
  let off = 0;
  for (const [name, [shape, data]] of Object.entries(arrays)) {
    const body = npy(shape, data), fn = Buffer.from(name + ".npy");
    const lh = Buffer.alloc(30); lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt32LE(body.length, 18); lh.writeUInt32LE(body.length, 22); lh.writeUInt16LE(fn.length, 26);
    const ch = Buffer.alloc(46); ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt32LE(body.length, 20); ch.writeUInt32LE(body.length, 24); ch.writeUInt16LE(fn.length, 28); ch.writeUInt32LE(off, 42);
    locals.push(lh, fn, body); centrals.push(ch, fn);
    off += 30 + fn.length + body.length;
  }
  const cd = Buffer.concat(centrals), eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0); eocd.writeUInt16LE(centrals.length / 2, 8); eocd.writeUInt16LE(centrals.length / 2, 10); eocd.writeUInt32LE(cd.length, 12); eocd.writeUInt32LE(off, 16);
  return Buffer.concat([...locals, cd, eocd]);
}

/** A station: allowed/ holds a recording (two lens files, calib, orient), outside/ a file it must not serve. */
function station(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fablecut-x3-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const ok = path.join(dir, "allowed"), out = path.join(dir, "outside");
  fs.mkdirSync(ok); fs.mkdirSync(out);
  fs.writeFileSync(path.join(ok, "VID_00.insv"), Buffer.from("lens A bytes 0123456789"));
  fs.writeFileSync(path.join(ok, "VID_10.insv"), Buffer.from("lens B"));
  fs.writeFileSync(path.join(ok, "notes.txt"), "not a lens");
  fs.writeFileSync(path.join(out, "secret.insv"), "secret");
  fs.writeFileSync(path.join(ok, "calib.json"), JSON.stringify({ params53: "2_1", rel: [0, 0, 0.001], scale: 0.935, frame_offset_b: 0 }));
  const R = [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 0, 1, 0, -1, 0, 0];
  fs.writeFileSync(path.join(ok, "orient.npz"), npz({ R: [[2, 3, 3], R], heading: [[2], [0, 0.5]] }));
  const side = (raw) => JSON.stringify({ format: "fablecut-x3", version: 1, raw, calib: path.join(ok, "calib.json"), orient: path.join(ok, "orient.npz"), frames: 2, fps: "30000/1001", frame: { mode: "follow" } });
  return { dir, ok, out, side };
}

test("x3-rig: reads numpy .npz without numpy", () => {
  const z = X3Rig.readNpz(npz({ R: [[1, 3, 3], [1, 2, 3, 4, 5, 6, 7, 8, 9]], heading: [[3], [0.1, -0.2, 0.3]] }));
  assert.deepEqual(z.R.shape, [1, 3, 3]); assert.deepEqual(Array.from(z.R.data), [1, 2, 3, 4, 5, 6, 7, 8, 9]);
  assert.deepEqual(z.heading.shape, [3]); assert.deepEqual(Array.from(z.heading.data), [0.1, -0.2, 0.3]);
});

test("x3-rig: lens files only from the sidecar and only inside the allowed roots", (t) => {
  const s = station(t), sideFile = path.join(s.ok, "rec.x3.json");
  fs.writeFileSync(sideFile, s.side({ a: path.join(s.ok, "VID_00.insv"), b: path.join(s.ok, "VID_10.insv") }));
  assert.equal(X3Rig.rawFile(sideFile, "a", [s.ok]), fs.realpathSync(path.join(s.ok, "VID_00.insv")));
  assert.throws(() => X3Rig.rawFile(sideFile, "c", [s.ok]), (e) => e.code === 400);
  assert.throws(() => X3Rig.rawFile(sideFile, "a", [s.out]), (e) => e.code === 403);           // not in an allowed root
  const bad = (raw) => { fs.writeFileSync(sideFile, s.side(raw)); return () => X3Rig.rawFile(sideFile, "a", [s.ok]); };
  assert.throws(bad({ a: path.join(s.ok, "..", "outside", "secret.insv") }), (e) => e.code === 403);   // .. leaves the root
  assert.throws(bad({ a: path.join(s.ok, "notes.txt") }), (e) => e.code === 403);                     // not a lens file
  assert.throws(bad({ a: path.join(s.ok, "missing.insv") }), (e) => e.code === 404);
  let linked = false;
  try { fs.symlinkSync(path.join(s.out, "secret.insv"), path.join(s.ok, "link.insv")); linked = true; } catch { /* no symlinks here (Windows without rights) */ }
  if (linked) assert.throws(bad({ a: path.join(s.ok, "link.insv") }), (e) => e.code === 403);        // a link out of the root
});

test("x3-rig: the rig — calibration, orientation per frame, lens file sizes", (t) => {
  const s = station(t), sideFile = path.join(s.ok, "rec.x3.json");
  fs.writeFileSync(sideFile, s.side({ a: path.join(s.ok, "VID_00.insv"), b: path.join(s.ok, "VID_10.insv") }));
  const r = X3Rig.rig(sideFile, [s.ok]);
  assert.equal(r.orient.n, 2); assert.equal(r.orient.R.length, 18); assert.deepEqual(r.orient.heading, [0, 0.5]);
  assert.equal(r.calib.scale, 0.935); assert.equal(r.raw.a.size, 23); assert.equal(r.raw.b.size, 6);
  assert.throws(() => X3Rig.rig(sideFile, [path.join(s.ok, "nowhere")]), (e) => e.code === 404 || e.code === 403);
});

test("GET /api/x3/raw serves a lens file's byte ranges by media id; refuses other media and files outside the roots", async (t) => {
  const s = station(t);
  const project = seedProject({ media: [
    { id: "m_x3", name: "rec.mp4", kind: "video", src: "/media/rec.mp4", spherical: { projection: "equirect", sidecar: "/media/rec.x3.json" } },
    { id: "m_bad", name: "bad.mp4", kind: "video", src: "/media/bad.mp4", spherical: { projection: "equirect", sidecar: "/media/bad.x3.json" } },
    { id: "m_flat", name: "a.mp4", kind: "video", src: "/media/a.mp4" }] });
  const dir = makeDataDir(t, project);
  fs.mkdirSync(path.join(dir, "media"), { recursive: true });
  fs.writeFileSync(path.join(dir, "media", "rec.x3.json"), s.side({ a: path.join(s.ok, "VID_00.insv"), b: path.join(s.ok, "VID_10.insv") }));
  fs.writeFileSync(path.join(dir, "media", "bad.x3.json"), s.side({ a: path.join(s.out, "secret.insv"), b: path.join(s.ok, "VID_10.insv") }));
  const { base } = await startServer(t, dir, { FABLECUT_NO_FS_WATCH: "1", FABLECUT_X3_ROOTS: s.ok });
  const r = await fetch(base + "/api/x3/raw?media=m_x3&lens=a", { headers: { Range: "bytes=7-12" } });
  assert.equal(r.status, 206); assert.equal(r.headers.get("content-range"), "bytes 7-12/23"); assert.equal(await r.text(), "bytes ");
  assert.equal((await fetch(base + "/api/x3/raw?media=m_bad&lens=a")).status, 403);     // the sidecar points outside the roots
  assert.equal((await fetch(base + "/api/x3/raw?media=m_flat&lens=a")).status, 404);    // not a 360 file
  assert.equal((await fetch(base + "/api/x3/raw?media=m_x3&lens=../../x")).status, 400);
  const rig = await (await fetch(base + "/api/x3/rig?media=m_x3")).json();
  assert.equal(rig.orient.n, 2); assert.equal(rig.raw.a.size, 23);
});
