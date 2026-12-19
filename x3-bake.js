/* FableCut x3-bake — render 360 clips at full quality from the camera's raw lens files.

   The editor previews a 360 clip from its light equirect proxy; the final picture is
   rendered on the server straight from the two Insta360 X3 fisheye files (the
   recording's sidecar names them), through the station's render.py, with the clip's
   camera evaluated for every frame by view360.js — the same numbers the editor uses.

     planClip(clip, media, sidecar, fromT, toT) → {first, count, projection, views:[[yaw, pitch, roll, fov], …]}
                         frames of the recording that clip time fromT…toT shows, and the view on each
     viewsJson(plan)  → render.py's views.json (format 1)

   Command line (on the station, after `. env.sh`):
     node x3-bake.js --out exports/ski.mp4 [--project project.json] [--size 1080x1920] [--jobs 8]
                     [--crf 18] [--preset medium] [--render ~/tesla-video-station/scripts/insta360/render.py]
   bakes a timeline made of back-to-back 360 clips (one picture lane; their sound is the
   recording's own) into one file: each clip rendered from the lenses, joined without
   re-encoding. Anything else on the timeline (titles, other footage) is not drawn here.

   For the editor's server (an export rendered there — POST /api/x3/bake):
     checkBake(body, frames) → {first, count, projection, views, size}   a request checked (or a 400)
     createBaker({ dir, render, python }) → { request(files, req), get(id), file(name) }
       one bake at a time: recording frames first…first+count−1 through one view each, at the
       export's size, into dir/<key>.mp4 (key = what was asked and the files' sizes and times,
       so the same request is rendered once); progress from render.py --progress. */
"use strict";
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { spawn, spawnSync } = require("node:child_process");
const crypto = require("node:crypto");
const View360 = require("./view360");

const SRC_FPS = 30000 / 1001;

function fpsOf(sidecar) {
  const f = String((sidecar && sidecar.fps) || "30000/1001").split("/");
  return f.length === 2 ? +f[0] / +f[1] : +f[0];
}

/** Frames and views of one clip between clip-local times fromT and toT (default: the whole clip). */
function planClip(clip, sidecar, fromT = 0, toT = clip.duration) {
  const p = clip.props || {};
  if ((p.speed != null && +p.speed !== 1) || (clip.keyframes && clip.keyframes.speed && clip.keyframes.speed.length))
    throw new Error(`clip ${clip.id}: a 360 clip plays at speed 1 for now (speed ${p.speed})`);
  const fps = fpsOf(sidecar);
  const first = Math.round(((+clip.in || 0) + fromT) * fps);
  const count = Math.max(1, Math.round(((+clip.in || 0) + toT) * fps) - first);
  const total = sidecar && sidecar.frames ? +sidecar.frames : Infinity;
  if (first + count > total) throw new Error(`clip ${clip.id}: needs frames ${first}…${first + count - 1}, the recording has ${total}`);
  const views = [];
  let projection = "flat";
  for (let j = 0; j < count; j++) {
    const v = View360.viewAt(clip, fromT + j / fps);
    projection = v.projection;
    views.push([+v.yaw.toFixed(4), +v.pitch.toFixed(4), +v.roll.toFixed(4), +v.fov.toFixed(4)]);
  }
  return { first, count, projection, views, fps };
}

function viewsJson(plan) {
  return { version: 1, start: plan.first, projection: plan.projection, views: plan.views };
}

function mediaPath(dataDir, src) {
  const rel = decodeURIComponent(String(src)).replace(/^\/+/, "");
  const full = path.resolve(dataDir, rel);
  if (!full.startsWith(path.resolve(dataDir) + path.sep)) throw new Error(`${src} is outside the data folder`);
  return full;
}

function main(argv) {
  const opt = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith("--")) throw new Error(`unexpected argument ${a}`);
    opt[a.slice(2)] = argv[i + 1] && !argv[i + 1].startsWith("--") ? argv[++i] : true;
  }
  if (!opt.out) throw new Error("--out <file.mp4> is required");
  const dataDir = process.env.FABLECUT_DATA_DIR || __dirname;
  const doc = JSON.parse(fs.readFileSync(opt.project || path.join(dataDir, "project.json"), "utf8"));
  const size = opt.size || `${doc.width}x${doc.height}`;
  const render = opt.render || path.join(os.homedir(), "tesla-video-station/scripts/insta360/render.py");
  const python = opt.python || "python3";
  const media = new Map((doc.media || []).map((m) => [m.id, m]));
  const off = new Set(doc.disabledTracks || []);
  const visual = (doc.clips || []).filter((c) => /^V\d+$/.test(c.track) && !c.disabled && !off.has(c.track)).sort((a, b) => a.start - b.start);
  const clips = visual.filter((c) => c.kind === "video" && View360.isSpherical(media.get(c.mediaId)));
  if (!clips.length) throw new Error("no 360 clips on the timeline");
  if (clips.length !== visual.length) throw new Error(`the timeline has ${visual.length - clips.length} other picture clip(s): this command bakes only back-to-back 360 clips`);
  let t = 0;
  for (const c of clips) {
    if (Math.abs(c.start - t) > 0.5 / (doc.fps || 30)) throw new Error(`clip ${c.id} starts at ${c.start}s, not where the one before ends (${t}s): gaps and overlaps aren't baked here`);
    t = c.start + c.duration;
  }
  const work = fs.mkdtempSync(path.join(path.dirname(path.resolve(opt.out)), ".x3bake-"));
  const parts = [];
  const t0 = Date.now();
  // frame counts from the timeline's running total, so rounding never drifts across cuts
  let done = 0;
  clips.forEach((c, i) => {
    const m = media.get(c.mediaId);
    const sidecar = JSON.parse(fs.readFileSync(mediaPath(dataDir, m.spherical.sidecar), "utf8"));
    const fps = fpsOf(sidecar);
    const n = Math.round((c.start + c.duration) * fps) - done;
    const plan = planClip(c, sidecar, 0, n / fps);
    plan.count = n; plan.views = plan.views.slice(0, n);
    while (plan.views.length < n) plan.views.push(plan.views[plan.views.length - 1]);
    done += n;
    const vfile = path.join(work, `views_${i}.json`), out = path.join(work, `part_${String(i).padStart(2, "0")}.mp4`);
    fs.writeFileSync(vfile, JSON.stringify(viewsJson(plan)));
    const args = ["-n", "10", python, render, sidecar.raw.a, sidecar.raw.b, "--calib", sidecar.calib, "--orient", sidecar.orient,
      "--views", vfile, "--frames", `${plan.first}:${plan.first + n}`, "--size", size, "--jobs", String(opt.jobs || 8),
      "--crf", String(opt.crf || 18), "--preset", String(opt.preset || "medium"), "--out", out];
    console.log(`[${i + 1}/${clips.length}] ${c.id} ${c.name || ""}: frames ${plan.first}…${plan.first + n - 1}, ${plan.projection}`);
    const r = spawnSync("nice", args, { stdio: ["ignore", "inherit", "inherit"] });
    if (r.status !== 0) throw new Error(`render.py failed on clip ${c.id} (exit ${r.status})`);
    parts.push(out);
  });
  const list = path.join(work, "list.txt");
  fs.writeFileSync(list, parts.map((p) => `file '${p}'`).join("\n") + "\n");
  const r = spawnSync("ffmpeg", ["-v", "error", "-y", "-f", "concat", "-safe", "0", "-i", list, "-c", "copy", "-movflags", "+faststart", opt.out], { stdio: "inherit" });
  if (r.status !== 0) throw new Error("joining the parts failed");
  if (!opt.keep) fs.rmSync(work, { recursive: true, force: true });
  console.log(`baked ${clips.length} clip(s), ${done} frames in ${Math.round((Date.now() - t0) / 1000)} s → ${opt.out}`);
}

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

module.exports = { planClip, viewsJson, checkBake, createBaker, SRC_FPS };

if (require.main === module) {
  try { main(process.argv.slice(2)); }
  catch (e) { console.error("x3-bake:", e.message); process.exit(1); }
}
