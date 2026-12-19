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
  fs.writeFileSync(path.join(ok, "VID_20260101_120000_00_001.insv"), Buffer.from("lens A bytes 0123456789"));
  fs.writeFileSync(path.join(ok, "VID_20260101_120000_10_001.insv"), Buffer.from("lens B"));
  fs.writeFileSync(path.join(ok, "notes.txt"), "not a lens");
  fs.writeFileSync(path.join(out, "secret.insv"), "secret");
  fs.writeFileSync(path.join(out, "VID_20260101_120000_00_002.insv"), "a phone video's neighbour: outside the roots");
  fs.writeFileSync(path.join(ok, "VID_20260101_120000_00_003.mp4"), "a finished render in work/: an .mp4, not a lens");
  fs.writeFileSync(path.join(ok, "finished.mp4"), "another render");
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
  fs.writeFileSync(sideFile, s.side({ a: path.join(s.ok, "VID_20260101_120000_00_001.insv"), b: path.join(s.ok, "VID_20260101_120000_10_001.insv") }));
  assert.equal(X3Rig.rawFile(sideFile, "a", [s.ok]), fs.realpathSync(path.join(s.ok, "VID_20260101_120000_00_001.insv")));
  assert.throws(() => X3Rig.rawFile(sideFile, "c", [s.ok]), (e) => e.code === 400);
  assert.throws(() => X3Rig.rawFile(sideFile, "a", [s.out]), (e) => e.code === 403);           // not in an allowed root
  const bad = (raw) => { fs.writeFileSync(sideFile, s.side(raw)); return () => X3Rig.rawFile(sideFile, "a", [s.ok]); };
  assert.throws(bad({ a: path.join(s.ok, "..", "outside", "secret.insv") }), (e) => e.code === 403);   // .. leaves the root
  assert.throws(bad({ a: path.join(s.ok, "notes.txt") }), (e) => e.code === 403);                     // not a lens file
  assert.throws(bad({ a: path.join(s.ok, "missing.insv") }), (e) => e.code === 404);
  // only an X3 lens recording, by its name: never an .mp4 (a render, a phone video), never the other lens's name
  assert.throws(bad({ a: path.join(s.ok, "VID_20260101_120000_00_003.mp4") }), (e) => e.code === 403);
  assert.throws(bad({ a: path.join(s.ok, "finished.mp4") }), (e) => e.code === 403);
  assert.throws(bad({ a: path.join(s.ok, "VID_20260101_120000_10_001.insv") }), (e) => e.code === 403);   // lens b's file as lens a
  assert.throws(bad({ a: path.join(s.out, "VID_20260101_120000_00_002.insv") }), (e) => e.code === 403);   // a good name outside the roots
  let linked = false;
  try { fs.symlinkSync(path.join(s.out, "secret.insv"), path.join(s.ok, "link.insv")); linked = true; } catch { /* no symlinks here (Windows without rights) */ }
  if (linked) assert.throws(bad({ a: path.join(s.ok, "link.insv") }), (e) => e.code === 403);        // a link out of the root
});

test("x3-rig: the rig — calibration, orientation per frame, lens file sizes", (t) => {
  const s = station(t), sideFile = path.join(s.ok, "rec.x3.json");
  fs.writeFileSync(sideFile, s.side({ a: path.join(s.ok, "VID_20260101_120000_00_001.insv"), b: path.join(s.ok, "VID_20260101_120000_10_001.insv") }));
  const r = X3Rig.rig(sideFile, [s.ok]);
  assert.equal(r.orient.n, 2); assert.equal(r.orient.R.length, 18); assert.deepEqual(r.orient.heading, [0, 0.5]);
  assert.equal(r.calib.scale, 0.935); assert.equal(r.raw.a.size, 23); assert.equal(r.raw.b.size, 6);
  assert.throws(() => X3Rig.rig(sideFile, [path.join(s.ok, "nowhere")]), (e) => e.code === 404 || e.code === 403);
  // the calibration is a .json and the orientation an .npz — not any file in the roots
  const doc = JSON.parse(fs.readFileSync(sideFile, "utf8"));
  fs.writeFileSync(sideFile, JSON.stringify({ ...doc, calib: path.join(s.ok, "notes.txt") }));
  assert.throws(() => X3Rig.rig(sideFile, [s.ok]), (e) => e.code === 403);
  fs.writeFileSync(sideFile, JSON.stringify({ ...doc, orient: path.join(s.ok, "calib.json") }));
  assert.throws(() => X3Rig.rig(sideFile, [s.ok]), (e) => e.code === 403);
});

test("x3-rig: a sidecar only from media/x3/ (the station's), never one a client could have put in media/", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fablecut-x3side-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(dir, "x3")); fs.mkdirSync(path.join(dir, "x3", "deeper"));
  for (const f of ["x3/rec.x3.json", "x3/deeper/rec.x3.json", "evil.x3.json", "x3/rec.json"]) fs.writeFileSync(path.join(dir, f), "{}");
  assert.equal(X3Rig.sidecarFile("/media/x3/rec.x3.json", dir), fs.realpathSync(path.join(dir, "x3", "rec.x3.json")));
  assert.equal(X3Rig.sidecarFile("/media/x3/rec%2Ex3.json", dir), fs.realpathSync(path.join(dir, "x3", "rec.x3.json")));
  for (const src of ["/media/evil.x3.json", "/media/x3/deeper/rec.x3.json", "/media/x3/../evil.x3.json", "/media/x3/rec.json",
    "/media/x3/%2e%2e%2fevil.x3.json", "/library/x3/rec.x3.json", "x3/rec.x3.json", "/media/x3/.hidden.x3.json"])
    assert.throws(() => X3Rig.sidecarFile(src, dir), (e) => e.code === 403 || e.code === 400, src);
  assert.throws(() => X3Rig.sidecarFile("/media/x3/missing.x3.json", dir), (e) => e.code === 404);
  let linked = false;
  try { fs.symlinkSync(path.join(dir, "evil.x3.json"), path.join(dir, "x3", "link.x3.json")); linked = true; } catch { /* no symlinks here */ }
  if (linked) assert.throws(() => X3Rig.sidecarFile("/media/x3/link.x3.json", dir), (e) => e.code === 403);   // a link out of media/x3/
});

test("GET /api/x3/raw serves a lens file's byte ranges by media id; refuses other media and files outside the roots", async (t) => {
  const s = station(t);
  const project = seedProject({ media: [
    { id: "m_x3", name: "rec.mp4", kind: "video", src: "/media/rec.mp4", spherical: { projection: "equirect", sidecar: "/media/x3/rec.x3.json" } },
    { id: "m_bad", name: "bad.mp4", kind: "video", src: "/media/bad.mp4", spherical: { projection: "equirect", sidecar: "/media/x3/bad.x3.json" } },
    { id: "m_flat", name: "a.mp4", kind: "video", src: "/media/a.mp4" },
    // a client's own sidecar: uploaded to media/, aimed at a render in the roots
    { id: "m_evil", name: "evil.mp4", kind: "video", src: "/media/evil.mp4", spherical: { projection: "equirect", sidecar: "/media/evil.x3.json" } }] });
  const dir = makeDataDir(t, project);
  fs.mkdirSync(path.join(dir, "media", "x3"), { recursive: true });
  fs.writeFileSync(path.join(dir, "media", "x3", "rec.x3.json"), s.side({ a: path.join(s.ok, "VID_20260101_120000_00_001.insv"), b: path.join(s.ok, "VID_20260101_120000_10_001.insv") }));
  fs.writeFileSync(path.join(dir, "media", "x3", "bad.x3.json"), s.side({ a: path.join(s.out, "secret.insv"), b: path.join(s.ok, "VID_20260101_120000_10_001.insv") }));
  const { base } = await startServer(t, dir, { FABLECUT_NO_FS_WATCH: "1", FABLECUT_X3_ROOTS: s.ok });
  const r = await fetch(base + "/api/x3/raw?media=m_x3&lens=a", { headers: { Range: "bytes=7-12" } });
  assert.equal(r.status, 206); assert.equal(r.headers.get("content-range"), "bytes 7-12/23"); assert.equal(await r.text(), "bytes ");
  assert.equal((await fetch(base + "/api/x3/raw?media=m_bad&lens=a")).status, 403);     // the sidecar points outside the roots
  assert.equal((await fetch(base + "/api/x3/raw?media=m_flat&lens=a")).status, 404);    // not a 360 file
  assert.equal((await fetch(base + "/api/x3/raw?media=m_x3&lens=../../x")).status, 400);
  const rig = await (await fetch(base + "/api/x3/rig?media=m_x3")).json();
  assert.equal(rig.orient.n, 2); assert.equal(rig.raw.a.size, 23);
  // the attack: upload a sidecar through the editor's own upload, then ask for it — refused, whatever it names
  const evil = s.side({ a: path.join(s.ok, "finished.mp4"), b: path.join(s.ok, "VID_20260101_120000_10_001.insv") });
  const up = await (await fetch(base + "/api/upload?name=evil.x3.json", { method: "POST", body: evil })).json();
  assert.ok(up.src && !/\/x3\//.test(decodeURIComponent(up.src)), "an upload lands in media/, never media/x3/");
  for (const q of ["/api/x3/raw?media=m_evil&lens=a", "/api/x3/rig?media=m_evil"]) assert.equal((await fetch(base + q)).status, 403, q);
  assert.equal((await fetch(base + "/api/x3/bake", { method: "POST", body: JSON.stringify({ media: "m_evil", first: 0, count: 1, views: [[0, 0, 0, 90]], size: "1080x1920" }) })).status, 403);
  // …nor can the files API put it into media/x3/ (or make the folder, or move it, or rename into it)
  const files = (body) => fetch(base + "/api/files", { method: "POST", body: JSON.stringify(body) });
  assert.notEqual((await files({ action: "move", from: "/media/evil.x3.json", to: "/media/x3/" })).status, 200);
  assert.notEqual((await files({ action: "move", from: "/media/evil.x3.json", to: "/media/x3/rec2.x3.json" })).status, 200);
  assert.notEqual((await files({ action: "mkdir", dir: "x3/sub" })).status, 200);
  assert.notEqual((await files({ action: "move", from: "/media/x3", to: "/media/old-x3" })).status, 200);
  assert.notEqual((await files({ action: "trash", paths: ["/media/x3/rec.x3.json"] })).status, 200);
  assert.ok(!fs.existsSync(path.join(dir, "media", "x3", "evil.x3.json")) && !fs.existsSync(path.join(dir, "media", "x3", "rec2.x3.json")));
  assert.ok(fs.existsSync(path.join(dir, "media", "x3", "rec.x3.json")), "the station's sidecar is untouched");
});

test("PUT /api/project refuses a 360 file whose sidecar isn't /media/x3/<name>.x3.json — when it is written, not only when read", async (t) => {
  const project = seedProject({ revision: 3, media: [
    { id: "m_x3", name: "rec.mp4", kind: "video", src: "/media/rec.mp4", spherical: { projection: "equirect", sidecar: "/media/x3/rec.x3.json" } },
    { id: "m_old", name: "old.mp4", kind: "video", src: "/media/old.mp4", spherical: { projection: "equirect", sidecar: "/media/old.x3.json" } }] });
  const dir = makeDataDir(t, project);
  const { base } = await startServer(t, dir, { FABLECUT_NO_FS_WATCH: "1" });
  const put = (doc) => fetch(base + "/api/project", { method: "PUT", body: JSON.stringify(doc) }).then(async (r) => ({ status: r.status, body: await r.json() }));
  let rev = 3;
  const withSidecar = (id, sidecar) => ({ ...project, revision: ++rev, media: project.media.map((m) => m.id === id ? { ...m, spherical: { projection: "equirect", sidecar } } : m) });
  for (const bad of ["/media/qa_evil.x3.json", "/media/x3/../qa_evil.x3.json", "/media/x3/%2e%2e/qa_evil.x3.json", "/media/X3/../qa_evil.x3.json"]) {
    const r = await put(withSidecar("m_x3", bad));
    assert.equal(r.status, 400, bad); assert.match(r.body.error, /m_x3: spherical\.sidecar is \/media\/x3\//);
  }
  // a good one saves; an old value already on disk, unchanged, doesn't stop the editor saving the rest
  assert.equal((await put(withSidecar("m_x3", "/media/x3/other.x3.json"))).status, 200);
  assert.equal((await put({ ...project, name: "renamed", revision: ++rev })).status, 200);
});
