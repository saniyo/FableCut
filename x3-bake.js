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
   re-encoding. Anything else on the timeline (titles, other footage) is not drawn here. */
"use strict";
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { spawnSync } = require("node:child_process");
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

module.exports = { planClip, viewsJson, SRC_FPS };

if (require.main === module) {
  try { main(process.argv.slice(2)); }
  catch (e) { console.error("x3-bake:", e.message); process.exit(1); }
}
