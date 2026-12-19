/* x3-bake.js on the editor's server: an export rendered there draws its 360 clips from frames the
   server renders from the camera's lens files (render.py), one bake per clip, one at a time, kept
   under a key of what was asked. Here render.py is a stand-in that writes what the real one would. */
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const X3Bake = require("../x3-bake");
const { seedProject, makeDataDir, startServer } = require("./helpers");

const views = (n, fov = 90) => Array.from({ length: n }, (_, i) => [i, -5, 0, fov]);

test("a bake request is checked before anything runs", () => {
  const ok = X3Bake.checkBake({ first: 10, count: 3, projection: "flat", views: views(3), size: "1080x1920" }, 100);
  assert.deepEqual(ok, { first: 10, count: 3, projection: "flat", views: views(3), size: "1080x1920" });
  const no = (body, frames) => assert.throws(() => X3Bake.checkBake(body, frames), (e) => e.code === 400);
  no({ first: -1, count: 3, views: views(3), size: "1080x1920" });
  no({ first: 0, count: 0, views: [], size: "1080x1920" });
  no({ first: 98, count: 3, views: views(3), size: "1080x1920" }, 100);              // past the recording
  no({ first: 0, count: 3, views: views(2), size: "1080x1920" });                     // one view per frame
  no({ first: 0, count: 1, views: [[0, 95, 0, 90]], size: "1080x1920" });           // pitch out of range
  no({ first: 0, count: 1, views: [[0, 0, 0, "90"]], size: "1080x1920" });          // not a number
  no({ first: 0, count: 1, projection: "fisheye", views: views(1), size: "1080x1920" });
  no({ first: 0, count: 1, views: views(1), size: "1081x1920" });                     // odd
  no({ first: 0, count: 1, views: views(1), size: "../x" });
});

/** A recording the server may read, and a stand-in for render.py (planet views make it fail). */
function station(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fablecut-bake-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const f of ["VID_20260101_120000_00_001.insv", "VID_20260101_120000_10_001.insv", "calib.json", "orient.npz"]) fs.writeFileSync(path.join(dir, f), f);
  const fake = path.join(dir, "render.js");
  fs.writeFileSync(fake, `
const fs = require("fs"), a = process.argv.slice(2), arg = (k) => a[a.indexOf(k) + 1];
const v = JSON.parse(fs.readFileSync(arg("--views"), "utf8")), [f0, f1] = arg("--frames").split(":").map(Number);
if (v.projection === "planet") { process.stderr.write("boom: no planets today\\n"); process.exit(3); }
if (v.views.length !== f1 - f0 || v.start !== f0) { process.stderr.write("views and frames disagree\\n"); process.exit(4); }
fs.writeFileSync(arg("--progress") + ".00.mp4", String(f1 - f0));
fs.writeFileSync(arg("--out"), "baked " + arg("--size") + " " + (f1 - f0) + " " + a.includes("--no-audio"));
`);
  const side = JSON.stringify({ format: "fablecut-x3", version: 1, raw: { a: path.join(dir, "VID_20260101_120000_00_001.insv"), b: path.join(dir, "VID_20260101_120000_10_001.insv") },
    calib: path.join(dir, "calib.json"), orient: path.join(dir, "orient.npz"), frames: 100, fps: "30000/1001" });
  return { dir, fake, side };
}

test("POST /api/x3/bake renders a clip's frames once, polled to the end, the file served under its key", async (t) => {
  const s = station(t);
  const dir = makeDataDir(t, seedProject({ media: [
    { id: "m_x3", name: "rec.mp4", kind: "video", src: "/media/rec.mp4", spherical: { projection: "equirect", sidecar: "/media/x3/rec.x3.json" } },
    { id: "m_flat", name: "a.mp4", kind: "video", src: "/media/a.mp4" }] }));
  fs.mkdirSync(path.join(dir, "media", "x3"), { recursive: true });
  fs.writeFileSync(path.join(dir, "media", "x3", "rec.x3.json"), s.side);
  const { base } = await startServer(t, dir, { FABLECUT_NO_FS_WATCH: "1", FABLECUT_X3_ROOTS: s.dir, FABLECUT_X3_RENDER: s.fake, FABLECUT_X3_PYTHON: process.execPath });
  const post = (body) => fetch(base + "/api/x3/bake", { method: "POST", body: JSON.stringify(body) });
  const body = { media: "m_x3", first: 20, count: 5, projection: "flat", views: views(5), size: "1080x1920" };
  const first = await (await post(body)).json();
  assert.match(first.id, /^[0-9a-f]{40}$/);
  let v = first;
  for (let i = 0; i < 100 && v.status !== "done" && v.status !== "failed"; i++) {
    await new Promise((r) => setTimeout(r, 100));
    v = await (await fetch(base + "/api/x3/bake?id=" + first.id)).json();
  }
  assert.equal(v.status, "done", JSON.stringify(v));
  assert.equal(v.src, `/x3bake/${first.id}.mp4`);
  assert.equal(await (await fetch(base + v.src)).text(), "baked 1080x1920 5 true");
  // the same request again: the file that is there, nothing rendered
  const again = await (await post(body)).json();
  assert.equal(again.status, "done"); assert.equal(again.id, first.id);
  // another view is another bake
  const other = await (await post({ ...body, views: views(5, 100) })).json();
  assert.notEqual(other.id, first.id);
  // render.py failing says why
  const planet = await (await post({ ...body, projection: "planet", views: views(5, 280) })).json();
  let p = planet;
  for (let i = 0; i < 100 && p.status !== "done" && p.status !== "failed"; i++) {
    await new Promise((r) => setTimeout(r, 100));
    p = await (await fetch(base + "/api/x3/bake?id=" + planet.id)).json();
  }
  assert.equal(p.status, "failed"); assert.match(p.error, /boom: no planets today/);
  // refusals
  assert.equal((await post({ ...body, media: "m_flat" })).status, 404);                       // not a 360 file
  assert.equal((await post({ ...body, count: 4 })).status, 400);                              // views don't match
  assert.equal((await post({ ...body, first: 98 })).status, 400);                             // past the recording
  assert.equal((await fetch(base + "/api/x3/bake?id=nope")).status, 404);
  assert.ok([403, 404].includes((await fetch(base + "/x3bake/..%2Fproject.json")).status));
  assert.equal((await fetch(base + "/x3bake/" + "0".repeat(40) + ".mp4")).status, 404);
});
