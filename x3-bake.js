/* FableCut x3-bake — 360 clips rendered on the editor's server straight from the camera's raw lens files.

   The editor previews a 360 clip from its light equirect proxy. An export rendered on the server
   (the Export dialog's "Render on: Server", or any agent's export job) first has each 360 clip's
   frames rendered here from the two Insta360 X3 fisheye files its sidecar names, through the
   station's render.py — one view per recording frame, as the tab computed them — and then draws
   the clip from that file (POST /api/x3/bake).

     checkBake(body, frames) → {first, count, projection, views, size}   a request checked (or a 400)
     createBaker({ dir, render, python }) → { request(files, req), get(id), file(name) }
       one bake at a time: recording frames first…first+count−1 through one view each, at the
       export's size, into dir/<key>.mp4 (key = what was asked and the files' sizes and times,
       so the same request is rendered once); progress from render.py --progress.

   (An earlier command-line baker of back-to-back clips is gone: the export does it, at any speed
   and inside compositions too, frame for frame as the editor shows them.) */
"use strict";
const fs = require("node:fs");
const path = require("node:path");
const { spawn } = require("node:child_process");
const crypto = require("node:crypto");

/* ── the editor's server: a clip's frames for an export rendered there ── */
function bad(msg) { return Object.assign(new Error(msg), { code: 400 }); }
/** A bake request checked: one [yaw, pitch, roll, fov] per recording frame first…first+count−1. */
function checkBake(body, frames = Infinity) {
  const b = body || {}, first = b.first, count = b.count;
  if (!Number.isInteger(first) || first < 0) throw bad("first is a frame number ≥ 0");
  if (!Number.isInteger(count) || count < 1 || count > 36000) throw bad("count is 1…36000 frames");
  if (first + count > frames) throw bad(`frames ${first}…${first + count - 1} run past the recording's ${frames}`);
  const projection = b.projection == null ? "flat" : b.projection;
  if (projection !== "flat" && projection !== "planet") throw bad("projection is flat or planet");
  if (!Array.isArray(b.views) || b.views.length !== count) throw bad("views has one [yaw, pitch, roll, fov] per frame");
  const views = b.views.map((v, i) => {
    if (!Array.isArray(v) || v.length !== 4 || !v.every((x) => typeof x === "number" && Number.isFinite(x))) throw bad(`views[${i}] is [yaw, pitch, roll, fov]`);
    if (Math.abs(v[1]) > 90 || Math.abs(v[2]) > 180 || v[3] < 1 || v[3] > 360 || Math.abs(v[0]) > 3600) throw bad(`views[${i}] is out of range`);
    return v.map((x) => +x.toFixed(4));
  });
  const m = /^(\d{2,4})x(\d{2,4})$/.exec(String(b.size || ""));
  if (!m) throw bad("size is WxH");
  const w = +m[1], h = +m[2];
  if (w < 16 || h < 16 || w > 4096 || h > 4096 || w % 2 || h % 2) throw bad("size: even, 16…4096 px a side");
  return { first, count, projection, views, size: `${w}x${h}` };
}
const stampOf = (f) => { try { const st = fs.statSync(f); return [path.basename(f), st.size, Math.round(st.mtimeMs)]; } catch { return [path.basename(String(f)), 0, 0]; } };
/** Bakes for the editor's server, one at a time (render.py uses every core). */
function createBaker({ dir, render, python = "python3", jobs = 8, crf = 14, preset = "fast", keep = 12, env = process.env, spawnFn = spawn } = {}) {
  const all = new Map();
  let chain = Promise.resolve();
  const src = (id) => `/x3bake/${id}.mp4`;
  const view = (j) => ({ id: j.id, status: j.status, progress: +j.progress.toFixed(3), frames: j.req.count, src: j.status === "done" ? src(j.id) : null, error: j.error || null });
  function prune() {
    try {
      const files = fs.readdirSync(dir).filter((n) => /^[0-9a-f]{40}\.mp4$/.test(n))
        .map((n) => ({ n, t: fs.statSync(path.join(dir, n)).mtimeMs })).sort((a, b) => b.t - a.t);
      for (const f of files.slice(keep)) fs.rmSync(path.join(dir, f.n), { force: true });
    } catch { }
  }
  function run(j) {
    return new Promise((resolve) => {
      j.status = "running";
      let work;
      try {
        fs.mkdirSync(dir, { recursive: true });
        work = fs.mkdtempSync(path.join(dir, ".bake-"));
        fs.writeFileSync(path.join(work, "views.json"), JSON.stringify({ version: 1, start: j.req.first, projection: j.req.projection, views: j.req.views }));
      } catch (e) { j.status = "failed"; j.error = String(e.message || e); resolve(); return; }
      const part = path.join(work, "out.mp4"), prog = path.join(work, "p");
      const args = [render, j.files.a, j.files.b, "--calib", j.files.calib, "--orient", j.files.orient, "--views", path.join(work, "views.json"),
        "--frames", `${j.req.first}:${j.req.first + j.req.count}`, "--size", j.req.size, "--jobs", String(jobs), "--crf", String(crf),
        "--preset", preset, "--no-audio", "--progress", prog, "--out", part];
      const nice = process.platform !== "win32";
      let p;
      try { p = spawnFn(nice ? "nice" : python, nice ? ["-n", "10", python, ...args] : args, { env, stdio: ["ignore", "ignore", "pipe"] }); }
      catch (e) { j.status = "failed"; j.error = String(e.message || e); fs.rmSync(work, { recursive: true, force: true }); resolve(); return; }
      let err = "";
      p.stderr.on("data", (d) => { err = (err + d).slice(-4000); });
      const tick = setInterval(() => {
        let n = 0;
        try { for (const f of fs.readdirSync(work)) if (f.startsWith("p.")) n += +fs.readFileSync(path.join(work, f), "utf8") || 0; } catch { }
        j.progress = Math.min(0.99, n / j.req.count);
      }, 500);
      const done = (code, e) => {
        clearInterval(tick);
        if (j.status !== "running") return;
        if (code === 0 && fs.existsSync(part)) {
          try { fs.renameSync(part, j.file); j.status = "done"; j.progress = 1; prune(); }
          catch (x) { j.status = "failed"; j.error = "could not keep the render: " + (x.message || x); }
        } else {
          j.status = "failed";
          j.error = e ? String(e.message || e) : `render.py stopped (exit ${code}): ${err.trim().split("\n").slice(-3).join(" ") || "no message"}`;
        }
        fs.rmSync(work, { recursive: true, force: true });
        resolve();
      };
      p.on("error", (e) => done(-1, e));
      p.on("close", (code) => done(code));
    });
  }
  return {
    /** files: real paths {a, b, calib, orient}; req: checkBake's. */
    request(files, req) {
      const id = crypto.createHash("sha1").update(JSON.stringify({ v: 1, files: ["a", "b", "calib", "orient"].map((k) => stampOf(files[k])), render: stampOf(render), crf, preset, req })).digest("hex");
      const file = path.join(dir, id + ".mp4");
      if (fs.existsSync(file)) {
        try { const now = new Date(); fs.utimesSync(file, now, now); } catch { }   // kept: the newest are pruned last
        return { id, status: "done", progress: 1, frames: req.count, src: src(id), error: null };
      }
      const had = all.get(id);
      if (had && had.status !== "failed") return view(had);
      const j = { id, status: "queued", progress: 0, file, files, req };
      all.set(id, j);
      chain = chain.then(() => run(j));
      return view(j);
    },
    get(id) {
      const j = all.get(id);
      if (j) return view(j);
      return /^[0-9a-f]{40}$/.test(String(id)) && fs.existsSync(path.join(dir, id + ".mp4"))
        ? { id, status: "done", progress: 1, frames: null, src: src(id), error: null } : null;
    },
    /** The file behind /x3bake/<name>, or null. */
    file(name) { return /^[0-9a-f]{40}\.mp4$/.test(String(name)) && fs.existsSync(path.join(dir, name)) ? path.join(dir, name) : null; },
  };
}

module.exports = { checkBake, createBaker };
