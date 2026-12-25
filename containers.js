/* FableCut containers — every project keeps its own files.

   projects.js gives each project a folder; with containers on, that folder holds everything the
   project is made of:

     projects/<id>/input/     what goes in: footage, sounds, voice takes  (= media/ while it is open)
     projects/<id>/output/    what comes out: rendered videos             (= exports/ while it is open)
     projects/<id>/cache/     proxies, waveforms, transcripts             (= analysis/ while it is open)
     projects/<id>/fonts/     copies of the library fonts its titles use
     projects/<id>/history/   versions (history.js)
     projects/<id>/trash/<stamp>/   input files taken out by “Clean input”, with manifest.json
     projects/.trash/<stamp>-<id>/  deleted projects

   media/, exports/ and analysis/ at the top of the data folder are links to the open project's
   folders, moved when another project is opened. The editor, the agents and the scripts go on
   writing to media/ and exports/ as before, and the files land in the right project.

   On when FABLECUT_CONTAINERS=1 (or once turned on: projects/index.json {containers:true}). The first
   start moves the shared folders into the open project and gives every other project hard links to the
   files it uses, so nothing is copied and nothing is lost.

   Clean input: once an output is marked final, the footage makes room. Each video goes to the project's
   trash and a small preview takes its place under the same name, so the project still opens and plays.
   Voice takes, sounds, pictures and media/x3/ stay. Links (to an inbox, a Seafile library) are removed as
   links: what they point at is never touched. The trash is emptied after TRASH_DAYS days. */
"use strict";
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { spawn } = require("child_process");

const TRASH_DAYS = 14;
const LINKS = { media: "input", exports: "output", analysis: "cache" };
const VIDEO = /\.(mp4|mov|m4v|mkv|webm|avi|mts)$/i, AUDIO = /\.(wav|mp3|m4a|aac|ogg|flac|opus)$/i, IMAGE = /\.(jpe?g|png|webp|gif|avif|bmp)$/i;
const PREVIEWABLE = /\.(mp4|mov|m4v)$/i;          // written back under the same name
const PREVIEW_SIDE = 540;
const readJSON = (f) => JSON.parse(fs.readFileSync(f, "utf8").replace(/^\uFEFF/, ""));
function writeJSON(f, o) { fs.mkdirSync(path.dirname(f), { recursive: true }); const t = `${f}.${crypto.randomUUID()}.tmp`; fs.writeFileSync(t, JSON.stringify(o, null, 2)); fs.renameSync(t, f); }
const lstat = (f) => { try { return fs.lstatSync(f); } catch { return null; } };
const kindOf = (f) => (VIDEO.test(f) ? "video" : AUDIO.test(f) ? "audio" : IMAGE.test(f) ? "image" : null);
const err = (code, msg) => Object.assign(new Error(msg), { code });
const stampNow = () => new Date().toISOString().replace(/[-:]/g, "").replace(/\..*/, "").replace("T", "-");

/** Files under dir: [{rel, bytes, mtime, link}] (dot-folders left out; a link counts nothing of its own). */
function walk(dir) {
  const out = [];
  const go = (d, rel) => {
    let list = []; try { list = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of list) {
      if (e.name.startsWith(".") || /\.tmp$|\.part/.test(e.name)) continue;
      const f = path.join(d, e.name), r = rel ? rel + "/" + e.name : e.name;
      if (e.isDirectory()) { if (!e.name.startsWith("fablecut-")) go(f, r); continue; }
      const st = lstat(f); if (!st) continue;
      const link = st.isSymbolicLink();
      let real = st; if (link) { try { real = fs.statSync(f); } catch { real = null; } }
      if (real && real.isDirectory()) continue;
      out.push({ rel: r, bytes: link ? 0 : st.size, size: real ? real.size : 0, mtime: (real || st).mtimeMs, link, missing: !real });
    }
  };
  go(dir, "");
  return out;
}
const sum = (list) => list.reduce((n, f) => n + f.bytes, 0);
/** Every clip of a document: the open sequence, the others and the compositions. */
function clipsOf(doc) {
  return [...(doc.clips || []), ...(doc.sequences || []).flatMap((s) => s.clips || []), ...(doc.comps || []).flatMap((c) => c.clips || [])];
}
const srcRel = (src) => { const m = /^\/media\/([^?]+)/.exec(String(src || "")); if (!m) return null; try { return decodeURIComponent(m[1]); } catch { return null; } };

function createContainers({ projects, dataDir, projectFile, libraryDir, inboxDir = null, busy = () => null, ffmpeg = "ffmpeg", trashDays = TRASH_DAYS, log = () => { } }) {
  const DIR = projects.DIR, TRASH = path.join(DIR, ".trash");
  const home = (id) => path.join(DIR, id), part = (id, p) => path.join(home(id), p);
  const metaFile = (id) => path.join(home(id), "meta.json");
  const meta = (id) => { try { return readJSON(metaFile(id)); } catch { return { id }; } };
  const setMeta = (id, o) => { const m = { ...meta(id), ...o }; for (const k of Object.keys(m)) if (m[k] == null) delete m[k]; writeJSON(metaFile(id), m); return m; };
  const enabled = () => { try { return readJSON(projects.INDEX).containers === true; } catch { return false; } };
  const jobs = new Map();          // project id → { kind, state, done, total, error }

  function make(id) { for (const p of Object.values(LINKS)) fs.mkdirSync(part(id, p), { recursive: true }); }
  /** media/, exports/, analysis/ → this project's folders. */
  function link(id) {
    make(id);
    for (const [name, p] of Object.entries(LINKS)) {
      const at = path.join(dataDir, name), st = lstat(at), to = path.join("projects", id, p);
      if (st && !st.isSymbolicLink()) throw new Error(`${name}/ is a real folder, not a link to a project`);
      if (st && fs.readlinkSync(at) === to) continue;
      const tmp = `${at}.${crypto.randomUUID().slice(0, 8)}.link`;
      fs.symlinkSync(to, tmp, "dir"); fs.renameSync(tmp, at);
    }
    for (const d of ["frames", "proxies"]) fs.mkdirSync(path.join(part(id, "cache"), d), { recursive: true });
  }
  /** One file into another project: a hard link (no space), a copy across disks, a link as a link. */
  function share(from, to) {
    const st = lstat(from);
    if (!st || lstat(to)) return false;
    fs.mkdirSync(path.dirname(to), { recursive: true });
    if (st.isSymbolicLink()) { let t = fs.readlinkSync(from); if (!path.isAbsolute(t)) t = path.resolve(path.dirname(from), t); fs.symlinkSync(t, to); return true; }
    if (!st.isFile()) return false;
    try { fs.linkSync(from, to); } catch { fs.copyFileSync(from, to); fs.utimesSync(to, st.atime, st.mtime); }
    return true;
  }
  const refs = (doc) => [...new Set((doc.media || []).map((m) => srcRel(m.src)).filter(Boolean))];
  /** The files a document names, and 360 sidecars, from one input folder to another. */
  function shareRefs(doc, fromInput, toInput) {
    let n = 0;
    for (const r of [...refs(doc), ...(doc.media || []).map((m) => m.spherical && srcRel(m.spherical.sidecar)).filter(Boolean)]) {
      const a = path.join(fromInput, r), b = path.join(toInput, r);
      if (a.startsWith(fromInput + path.sep) && b.startsWith(toInput + path.sep) && share(a, b)) n++;
    }
    return n;
  }
  function shareAll(from, to) { let n = 0; for (const f of walk(from)) if (share(path.join(from, f.rel), path.join(to, f.rel))) n++; return n; }

  function enable() {
    const act = projects.activeId();
    if (!enabled()) {
      for (const [name, p] of Object.entries(LINKS)) {
        const at = path.join(dataDir, name), st = lstat(at);
        if (st && !st.isSymbolicLink()) { fs.mkdirSync(home(act), { recursive: true }); if (lstat(part(act, p))) { shareAll(at, part(act, p)); fs.renameSync(at, `${at}.before-containers`); } else fs.renameSync(at, part(act, p)); }
      }
      for (const p of projects.list({ archived: "all" }).projects) {
        make(p.id);
        if (p.id !== act) { try { shareRefs(projects.readDoc(p.id), part(act, "input"), part(p.id, "input")); } catch { } }
      }
      writeJSON(projects.INDEX, { ...readJSON(projects.INDEX), containers: true });
      log("containers: every project has its own folder now");
    }
    link(act);
  }
  // projects.js calls these
  projects.hooks.beforeOpen = (id) => { if (!enabled()) return; if (meta(id).stored) throw err(409, "the files of this project are on another storage: bring them back first"); const why = busy() || (runningJob() && "input files are being cleaned"); if (why) throw err(409, `wait: ${why}, then open another project`); };
  projects.hooks.opened = (id) => { if (enabled()) link(id); };
  projects.hooks.added = (id) => { if (enabled()) make(id); };
  projects.hooks.copied = (from, to) => { if (enabled()) shareAll(part(from, "input"), part(to, "input")); };
  projects.hooks.template = (source, to, doc) => { if (enabled() && source && fs.existsSync(part(source, "input"))) shareRefs(doc, part(source, "input"), part(to, "input")); };
  projects.hooks.remove = (id) => { if (!enabled()) return false; fs.mkdirSync(TRASH, { recursive: true }); const to = path.join(TRASH, `${stampNow()}-${id}`); fs.renameSync(home(id), to); writeJSON(path.join(to, "deleted.json"), { id, at: Date.now() }); return true; };
  /** Some of a project's folders into the trash of deleted things, once another storage holds a compared copy (storages.js). */
  function setAside(id, parts) {
    const to = path.join(TRASH, `${stampNow()}-${id}`), files = parts.flatMap((p) => walk(part(id, p)).filter((f) => !f.missing).map((f) => ({ ...f, rel: `${p}/${f.rel}` })));
    fs.mkdirSync(to, { recursive: true }); writeJSON(path.join(to, "deleted.json"), { id, at: Date.now(), stored: true });
    for (const p of parts) if (lstat(part(id, p))) fs.renameSync(part(id, p), path.join(to, p));
    make(id); return { bytes: files.reduce((n, f) => n + f.size, 0), files: files.map((f) => f.rel) };
  }
  const runningJob = () => [...jobs.values()].some((j) => j.state === "running");

  /* ── reading ── */
  const trashOf = (id) => { let l = []; try { l = fs.readdirSync(part(id, "trash")); } catch { } return l.map((s) => { try { return { stamp: s, ...readJSON(path.join(part(id, "trash"), s, "manifest.json")) }; } catch { return null; } }).filter(Boolean).sort((a, b) => b.at - a.at); };
  const outputs = (id) => walk(part(id, "output")).filter((f) => VIDEO.test(f.rel) || AUDIO.test(f.rel)).sort((a, b) => b.mtime - a.mtime);
  const canClean = (id) => { try { const l = cleanable(id); return { files: l.length, bytes: sum(l) }; } catch { return { files: 0, bytes: 0 }; } };
  function brief(id) {
    const m = meta(id), input = walk(part(id, "input")), out = outputs(id), final = m.final && out.some((f) => f.rel === m.final) ? m.final : null;
    const j = jobs.get(id);
    return { input: { files: input.length, bytes: sum(input), linked: input.filter((f) => f.link).length }, output: { files: out.length, bytes: sum(out) }, final,
      cleaned: m.cleaned || null, canRestore: !!(m.cleaned && trashOf(id).length), cleanable: canClean(id),
      status: m.cleaned ? "cleaned" : final ? "final" : "editing", inbox: m.inbox || null, stored: m.stored ? { storage: m.stored.storage, at: m.stored.at, bytes: m.stored.bytes } : null, stage: m.stage || null, posted: m.posted || null, job: j || null, trash: trashOf(id).reduce((n, t) => n + (t.bytes || 0), 0) };
  }
  function deleted() {
    let l = []; try { l = fs.readdirSync(TRASH); } catch { }
    return l.map((d) => { try { const o = readJSON(path.join(TRASH, d, "deleted.json")); return { dir: d, ...o, bytes: sum(walk(path.join(TRASH, d))) }; } catch { return null; } }).filter(Boolean);
  }
  function inbox() {
    if (!inboxDir) return [];
    const used = new Map(projects.list({ archived: "all" }).projects.map((p) => [meta(p.id).inbox, p.name]).filter(([k]) => k));
    let l = []; try { l = fs.readdirSync(inboxDir, { withFileTypes: true }); } catch { }
    return l.filter((e) => e.isDirectory() && !e.name.startsWith(".")).map((e) => { const f = inboxFiles(e.name); return { name: e.name, files: f.length, bytes: f.reduce((n, x) => n + x.size, 0), project: used.get(e.name) || null }; }).filter((x) => x.files).sort((a, b) => b.name.localeCompare(a.name));
  }
  const inboxFiles = (name) => walk(path.join(inboxDir, name)).filter((f) => !f.missing && kindOf(f.rel));
  function list() {
    let disk = null; try { const s = fs.statfsSync(dataDir); disk = { free: s.bavail * s.bsize, total: s.blocks * s.bsize }; } catch { }
    if (!enabled()) return { enabled: false, disk };
    const l = projects.list({ archived: "all" });
    const all = l.projects.map((p) => ({ ...p, ...brief(p.id) })), gone = deleted();
    return { enabled: true, active: l.active, projects: all, disk, inbox: inbox(), trashDays,
      trash: { bytes: all.reduce((n, p) => n + p.trash, 0) + gone.reduce((n, d) => n + d.bytes, 0), deleted: gone.filter((d) => !d.stored).length } };
  }
  /** Fonts from library/fonts that the project's titles use; copies are kept in the project. */
  function fonts(id, doc) {
    const want = new Set(clipsOf(doc).map((c) => c.props && c.kind === "text" && c.props.font).filter(Boolean)), out = [];
    let l = []; try { l = fs.readdirSync(path.join(libraryDir, "fonts")); } catch { }
    for (const f of l) if (want.has(f.replace(/\.[^.]+$/, ""))) {
      const from = path.join(libraryDir, "fonts", f), to = path.join(part(id, "fonts"), f);
      try { if (!lstat(to)) { fs.mkdirSync(path.dirname(to), { recursive: true }); fs.copyFileSync(from, to); } out.push({ rel: f, name: f, bytes: fs.statSync(from).size, size: fs.statSync(from).size, link: false, missing: false, used: true }); } catch { }
    }
    return out;
  }
  function detail(id) {
    projects.mustExist(id);
    const doc = projects.readDoc(id), by = new Map((doc.media || []).map((m) => [srcRel(m.src), m]));
    const used = new Set(clipsOf(doc).map((c) => c.mediaId));
    const g = { footage: [], voice: [], sound: [], fonts: fonts(id, doc), other: [] };
    for (const f of walk(part(id, "input"))) {
      const m = by.get(f.rel), k = m && m.voice ? "voice" : { video: "footage", image: "footage", audio: "sound" }[kindOf(f.rel)] || "other";
      g[k].push({ rel: f.rel, name: (m && m.name) || f.rel, bytes: f.bytes, size: f.size, link: f.link, missing: f.missing, used: !!(m && used.has(m.id)) });
    }
    for (const k of Object.keys(g)) g[k].sort((a, b) => (b.size || b.bytes) - (a.size || a.bytes));
    const p = projects.list({ archived: "all" }).projects.find((x) => x.id === id);
    return { ...p, ...brief(id), groups: g, outputs: outputs(id).map((f) => ({ name: f.rel, bytes: f.size, mtime: f.mtime })) };
  }
  /** A file of a project's input or output, for playing and downloading. */
  function fileOf(id, which, name) {
    projects.mustExist(id);
    if (which !== "output" && which !== "input") throw err(400, "part is output or input");
    const root = part(id, which), f = path.normalize(path.join(root, String(name || "")));
    if (!f.startsWith(root + path.sep) || f.slice(root.length).split(path.sep).some((x) => x.startsWith("."))) throw err(403, "not a file of this project");
    if (!fs.existsSync(f)) throw err(404, "no such file");
    return f;
  }

  /* ── doing ── */
  function markFinal(id, name) {
    projects.mustExist(id);
    if (name != null && !outputs(id).some((f) => f.rel === name)) throw err(404, "no such output");
    if (name == null && meta(id).cleaned) throw err(409, "the input was cleaned: the final video stays marked");
    setMeta(id, { final: name || null });
    return brief(id);
  }
  const run = (cmd, args) => new Promise((ok, no) => { const p = spawn(cmd, args, { stdio: ["ignore", "pipe", "pipe"], windowsHide: true }); let o = "", e = ""; p.stdout.on("data", (d) => o += d); p.stderr.on("data", (d) => e = (e + d).slice(-600)); p.on("error", no); p.on("exit", (c) => c === 0 ? ok(o) : no(new Error(e.trim().split("\n").pop() || `${cmd} ended with ${c}`))); });
  const length = async (f) => +(await run("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries", "format=duration", "-of", "csv=p=0", f])).trim();
  async function preview(from, to) {
    const s = PREVIEW_SIDE, args = ["-v", "error", "-y", "-i", from, "-map", "0:v:0", "-map", "0:a?", "-vf", `scale='if(lt(iw,ih),min(iw,${s}),-2)':'if(lt(iw,ih),-2,min(ih,${s}))'`,
      "-fps_mode", "passthrough", "-c:v", "libx264", "-preset", "veryfast", "-crf", "26", "-g", "30", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "128k", "-movflags", "+faststart", "-f", "mp4", to];
    if (process.platform === "win32") await run(ffmpeg, args); else await run("nice", ["-n", "10", ffmpeg, ...args]);
    const [a, b] = await Promise.all([length(from), length(to)]);
    if (!(Math.abs(a - b) < 0.15)) throw new Error("the preview has another length");
  }
  /** What “Clean input” would take: videos of input/, but not voice takes, sounds, pictures or media/x3/. */
  function cleanable(id) {
    const doc = projects.readDoc(id), named = new Set(refs(doc)), small = (meta(id).cleaned || {}).small || {};
    return walk(part(id, "input")).filter((f) => kindOf(f.rel) === "video" && !f.rel.startsWith("x3/") && !f.missing && !(!f.link && small[f.rel] === f.size)).map((f) => ({ ...f, named: named.has(f.rel) }))
      .filter((f) => !f.named || PREVIEWABLE.test(f.rel));
  }
  function clean(id, { seen } = {}) {
    projects.mustExist(id);
    const b = brief(id);
    if (!b.final) throw err(409, "mark one output as final first");
    if (seen !== true) throw err(400, "confirm that the final video was watched (seen: true)");
    if (b.job && b.job.state === "running") throw err(409, "already cleaning");
    const why = id === projects.activeId() && busy(); if (why) throw err(409, `wait: ${why}`);
    const list = cleanable(id);
    if (!list.length) throw err(409, b.cleaned ? "the input of this project was already cleaned" : "there is no footage to clean");
    const j = { kind: "clean", state: "running", done: 0, total: list.length, error: null, kept: [] };
    jobs.set(id, j);
    j.promise = (async () => {
      const stamp = stampNow(), dir = path.join(part(id, "trash"), stamp), man = { kind: "input", at: Date.now(), bytes: 0, files: [] }, asIs = {};
      const save = () => writeJSON(path.join(dir, "manifest.json"), man);
      save();
      for (const f of list) {
        const at = path.join(part(id, "input"), f.rel), to = path.join(dir, "files", f.rel), tmp = path.join(dir, "preview.part.mp4");
        try {
          let small = null;
          if (f.named) {
            await preview(at, tmp);
            small = fs.statSync(tmp).size;
            if (small > f.size * 0.7) { fs.rmSync(tmp, { force: true }); if (!f.link) asIs[f.rel] = f.size; j.done++; continue; }   // already small: it stays as it is
          }
          fs.mkdirSync(path.dirname(to), { recursive: true });
          man.files.push({ rel: f.rel, bytes: f.bytes, preview: small }); man.bytes += f.bytes; save();   // noted before it moves
          fs.renameSync(at, to);
          if (small != null) fs.renameSync(tmp, at);
        } catch (e) { fs.rmSync(tmp, { force: true }); if (!lstat(at) && lstat(to)) fs.renameSync(to, at); man.files = man.files.filter((x) => x.rel !== f.rel); man.bytes = man.files.reduce((n, x) => n + x.bytes, 0); save(); j.kept.push({ rel: f.rel, why: e.message }); }
        j.done++;
      }
      const was = meta(id).cleaned || { bytes: 0, files: 0, small: {} }, small = { ...was.small, ...asIs };
      for (const f of man.files) { if (f.preview != null) small[f.rel] = f.preview; else delete small[f.rel]; }
      if (man.files.length) setMeta(id, { cleaned: { at: man.at, bytes: was.bytes + man.bytes, files: was.files + man.files.length, small } });
      else fs.rmSync(dir, { recursive: true, force: true });
      for (const d of ["proxies", "x3bake", "frames"]) { const c = path.join(part(id, "cache"), d); if (lstat(c)) { for (const n of fs.readdirSync(c)) fs.rmSync(path.join(c, n), { recursive: true, force: true }); } }   // made again when asked for
      j.state = man.files.length ? "done" : "failed"; if (!man.files.length) j.error = j.kept.length ? "no file could be cleaned: " + j.kept[0].why : "the footage is already small";
    })().catch((e) => { j.state = "failed"; j.error = e.message; });
    return { id, started: true, files: list.length, bytes: sum(list) };
  }
  /** The full files back from the trash, over their previews. */
  function takeBack(id) {
    projects.mustExist(id);
    const c = meta(id).cleaned; if (!c) throw err(409, "the input of this project wasn't cleaned");
    if (runningJob()) throw err(409, "wait for the cleaning to finish");
    const why = id === projects.activeId() && busy(); if (why) throw err(409, `wait: ${why}`);
    const all = trashOf(id); if (!all.length) throw err(410, "the files are no longer in the trash");
    let n = 0;
    for (const man of all) { const dir = path.join(part(id, "trash"), man.stamp); for (const f of man.files) {   // newest first
      const from = path.join(dir, "files", f.rel); let to = path.join(part(id, "input"), f.rel); const st = lstat(to);
      if (!lstat(from)) continue;
      if (st && (f.preview == null || st.size !== f.preview)) { const e = path.extname(to); to = to.slice(0, -e.length) + "_full" + e; }   // something else has the name now
      else if (st) fs.unlinkSync(to);
      fs.mkdirSync(path.dirname(to), { recursive: true }); fs.renameSync(from, to); n++;
    } fs.rmSync(dir, { recursive: true, force: true }); }
    setMeta(id, { cleaned: null }); jobs.delete(id);
    return { id, restored: n };
  }
  /** Empty the trash: everything (all: true), or what is older than trashDays. */
  function purge({ all = false, now = Date.now() } = {}) {
    let bytes = 0; const old = now - trashDays * 86400000;
    let ids = []; try { ids = fs.readdirSync(DIR).filter((n) => /^p_[a-z0-9]{4,24}$/.test(n)); } catch { }
    for (const id of ids) for (const t of trashOf(id)) if (/^\d{8}-\d{6}$/.test(t.stamp) && (all || t.at < old) && !(jobs.get(id) && jobs.get(id).state === "running")) { bytes += t.bytes || 0; fs.rmSync(path.join(part(id, "trash"), t.stamp), { recursive: true, force: true }); }
    for (const d of deleted()) if (/^\d{8}-\d{6}-p_[a-z0-9]{4,24}$/.test(d.dir) && (all || d.at < old)) { bytes += d.bytes; fs.rmSync(path.join(TRASH, d.dir), { recursive: true, force: true }); }
    return { bytes };
  }
  /** Archive, also the open project: the last one used before it is opened (or an empty one). */
  function archive(id) {
    projects.mustExist(id);
    if (id === projects.activeId()) {
      const next = projects.list().projects.find((p) => p.id !== id && !p.unreadable);
      if (next) projects.open(next.id); else projects.create({ name: "Untitled Project", template: "vertical-1080" });
    }
    projects.archive(id, true);
    return { id, active: projects.activeId(), from: id };
  }
  /** A new project with an inbox folder's files copied into its input. */
  async function fromInbox({ name, folder, template = "vertical-1080" }) {
    if (!inboxDir) throw err(400, "this server has no inbox folder");
    if (!folder || /[\\/]|^\./.test(folder) || !fs.existsSync(path.join(inboxDir, folder))) throw err(404, "no such inbox folder");
    const files = inboxFiles(folder), need = files.reduce((n, f) => n + f.size, 0);
    if (!files.length) throw err(400, "there is no video, sound or picture in it");
    const st = fs.statfsSync(dataDir); if (st.bavail * st.bsize < need + 2e9) throw err(507, `not enough room: it needs ${(need / 1e9).toFixed(1)} GB and 2 GB to spare`);
    const made = projects.create({ name: name || folder, template, open: false }), id = made.id, input = part(id, "input");
    try {
      const doc = projects.readDoc(id);
      for (const f of files) {
        const to = path.join(input, f.rel); fs.mkdirSync(path.dirname(to), { recursive: true });
        await fs.promises.copyFile(path.join(inboxDir, folder, f.rel), to);
        doc.media.push({ id: "m_" + crypto.randomBytes(4).toString("hex"), name: path.basename(f.rel), kind: kindOf(f.rel), src: "/media/" + f.rel.split("/").map(encodeURIComponent).join("/") });
      }
      projects.writeDoc(id, doc); setMeta(id, { inbox: folder });
    } catch (e) { fs.rmSync(home(id), { recursive: true, force: true }); throw e; }
    return { ...projects.open(id), files: files.length };
  }
  /** Bring the projects of another FableCut data folder in (hard links where the disk allows; it is only read). */
  function importCopy(from, { inbox: boxes = {} } = {}) {
    if (!enabled()) throw new Error("turn containers on first");
    const src = path.resolve(from), idx = readJSON(path.join(src, "projects", "index.json")), done = [];
    for (const id of fs.readdirSync(path.join(src, "projects")).filter((n) => /^p_[a-z0-9]{4,24}$/.test(n))) {
      if (fs.existsSync(home(id))) { done.push({ id, skipped: "already here" }); continue; }
      const old = path.join(src, "projects", id), act = id === idx.active, doc = readJSON(act ? path.join(src, "project.json") : path.join(old, "project.json"));
      if (!(doc.clips || []).length && !(doc.media || []).length) { done.push({ id, name: doc.name, skipped: "empty" }); continue; }
      make(id);
      writeJSON(path.join(home(id), "project.json"), doc);
      { const st = fs.statSync(act ? path.join(src, "project.json") : path.join(old, "project.json")); fs.utimesSync(path.join(home(id), "project.json"), st.atime, st.mtime); }
      const input = part(id, "input"), files = act ? shareAll(path.join(src, "media"), input) : shareRefs(doc, path.join(src, "media"), input);
      const out = act ? shareAll(path.join(src, "exports"), part(id, "output")) : 0;
      if (act) for (const d of ["music-maps", "transcripts", "audio"]) if (lstat(path.join(src, "analysis", d))) fs.cpSync(path.join(src, "analysis", d), path.join(part(id, "cache"), d), { recursive: true, preserveTimestamps: true });
      // proxies are named after the file's path: the same proxy under its new name
      const key = (f, st) => crypto.createHash("sha1").update(f + "|" + st.size + "|" + Math.round(st.mtimeMs)).digest("hex").slice(0, 10);
      let px = []; try { px = fs.readdirSync(path.join(src, "analysis", "proxies")); } catch { }
      fs.mkdirSync(path.join(part(id, "cache"), "proxies"), { recursive: true });
      for (const f of walk(input)) { let st; try { st = fs.statSync(path.join(input, f.rel)); } catch { continue; } const a = key(path.join(src, "media", f.rel), st), b = key(path.join(dataDir, "media", f.rel), st); for (const n of px) if (n.includes("-" + a + "-")) share(path.join(src, "analysis", "proxies", n), path.join(part(id, "cache"), "proxies", n.replace(a, b))); }
      if (lstat(path.join(old, "history"))) fs.cpSync(path.join(old, "history"), part(id, "history"), { recursive: true, preserveTimestamps: true });
      if (lstat(path.join(old, "thumb.jpg"))) fs.copyFileSync(path.join(old, "thumb.jpg"), part(id, "thumb.jpg"));
      const m = readJSON(path.join(old, "meta.json")); if (boxes[id]) m.inbox = boxes[id]; m.imported = src; writeJSON(metaFile(id), m);
      let lib = []; try { lib = fs.readdirSync(path.join(src, "library", "fonts")); } catch { }
      for (const f of lib) { const to = path.join(libraryDir, "fonts", f); if (!lstat(to)) fs.copyFileSync(path.join(src, "library", "fonts", f), to); }
      done.push({ id, name: doc.name, files, outputs: out, active: act });
    }
    return done;
  }
  async function act(a = {}) {
    if (!enabled()) throw err(409, "projects don't have their own folders on this server");
    switch (a.action) {
      case "final": return { id: a.id, ...markFinal(a.id, a.name ?? null) };
      case "clean": return clean(a.id, a);
      case "take_back": return takeBack(a.id);
      case "empty_trash": if (a.confirm !== true) throw err(400, "confirm: true"); return purge({ all: true });
      case "archive": return archive(a.id);
      case "from_inbox": return fromInbox(a);
      default: throw err(400, `unknown action ${JSON.stringify(a.action)} (final|clean|take_back|empty_trash|archive|from_inbox)`);
    }
  }
  return { enabled, enable, link, list, detail, fileOf, act, clean, takeBack, purge, archive, fromInbox, markFinal, importCopy, cleanable, brief, jobs, meta, setMeta, setAside };
}
module.exports = { createContainers, walk, clipsOf, srcRel, TRASH_DAYS };
