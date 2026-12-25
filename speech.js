/* FableCut speech — who says what and when, heard on this computer (speech.py), kept per file beside the word transcripts.

   FABLECUT_SPEECH = "python|speech.py|--voices|DIR" turns it on. One run at a time; files of the open project only.
   analysis/speech/<file>.json holds {v, src, model, language, hint, seconds, created, talk, lines, edits}; voices.json in the
   same folder holds the project's voices with the names the owner gave them. The words also become the file's transcript, so
   the Transcript tab and fablecut_transcribe read the same ones. Everything stays on this computer. */
"use strict";
const fs = require("fs"), path = require("path"), { spawn } = require("child_process");
const L = require("./speech-lines.js");
const MODELS = { "large-v3": "Accurate", small: "Quick" };
const NEAR = 0.45;                                     // two voices this alike (cosine) are one person

function createSpeech({ dir, resolveSrc, transcripts, cmd = process.env.FABLECUT_SPEECH || "", broadcast = () => { } }) {
  const err = (code, m) => Object.assign(new Error(m), { code }), say = (d = {}) => broadcast("speech", JSON.stringify(d));
  let job = null, last = null;
  const real = () => { fs.mkdirSync(dir, { recursive: true }); return fs.realpathSync(dir); };          // the folder behind the link: the project may change during a run
  const readJSON = (f, d) => { try { return JSON.parse(fs.readFileSync(f, "utf8")); } catch { return d; } };
  const write = (f, o) => { const t = f + ".tmp-" + process.pid; fs.writeFileSync(t, JSON.stringify(o)); fs.renameSync(t, f); };
  const at = (src) => { const f = resolveSrc(src); if (!f || !fs.existsSync(f)) return null; return { file: fs.realpathSync(f), name: transcripts.names(f).name }; };
  const voices = (d) => readJSON(path.join(d, "voices.json"), []);

  /** One file's document, or null. Its words are made the transcript when the file has none. */
  function get(src) {
    const a = at(src); if (!a) return null; const d = readJSON(path.join(dir, a.name), null); if (!d) return null;
    if (transcripts.get(src) === false) words(src, d); return d;
  }
  function words(src, d) { try { transcripts.put(src, { model: d.model, language: d.language, duration: d.seconds, created: d.created, words: d.lines.flatMap((l) => l.words.map((w) => w.slice(0, 3))) }); broadcast("transcript", JSON.stringify({ src })); } catch { } }
  /** The project's own number for each voice of a run: the same person keeps theirs. */
  function known(d, got) {
    const all = voices(d), map = new Map(), used = new Set();
    for (const v of got) {
      const near = v.voice ? all.filter((x) => x.voice && !used.has(x.id)).map((x) => [x, x.voice.reduce((s, y, k) => s + y * v.voice[k], 0)]).sort((a, b) => b[1] - a[1])[0] : null;
      let x = near && near[1] > NEAR ? near[0] : null;
      if (!x) { x = { id: Math.max(-1, ...all.map((y) => y.id)) + 1, name: "", voice: v.voice || null }; all.push(x); }
      map.set(v.id, x.id); used.add(x.id);
    }
    write(path.join(d, "voices.json"), all); return map;
  }

  /** Listen to files. again: also those already heard. */
  function start({ srcs = [], again = false, model = "large-v3", language = null, hint = "" }) {
    if (!cmd) throw err(501, "listening isn't set up on this server"); if (job) throw err(409, "already listening: wait for it, or cancel it");
    if (!MODELS[model]) throw err(400, `model must be ${Object.keys(MODELS).join(" or ")}`); if (language && !/^[a-z]{2,3}$/.test(language)) throw err(400, "language is a code such as uk or en");
    const d = real(), todo = [...new Set(srcs.map(String))].slice(0, 500).map((src) => ({ src, ...at(src) })).filter((x) => x.file && (again || !fs.existsSync(path.join(d, x.name)))); if (!todo.length) return { started: 0 };
    hint = String(hint || "").replace(/\s+/g, " ").trim().slice(0, 400);
    const [bin, ...args] = cmd.split("|"), p = spawn("nice", ["-n", "10", bin, ...args, "--model", model, ...(language ? ["--lang", language] : []), ...(hint ? ["--hint", hint] : []), ...todo.map((x) => x.file)], { stdio: ["ignore", "pipe", "pipe"] });
    const j = job = { p, d, total: todo.length, done: 0, now: todo[0].src, failed: [], map: null, cancelled: false }; let buf = "", e = "";
    const took = (o) => {
      if (o.voices && !j.map && o.all) { j.map = known(d, o.all); return; }
      const x = todo.find((y) => y.file === o.file); if (!x) return;
      const f = path.join(d, x.name), old = readJSON(f, null), edits = {};
      for (const [k, v] of Object.entries(old?.edits || {})) { const l = o.lines.find((l) => Math.abs(l.start - +k) < 0.4 && L.alike(l.text, old.lines.find((q) => L.key(q) === k)?.text || "") > 0.3); if (l) edits[L.key(l)] = v; }
      const doc = { v: 1, src: x.src, model, language, hint, seconds: o.seconds, created: new Date().toISOString(), talk: o.talk, lines: o.lines.map((l) => ({ ...l, voice: j.map?.get(l.voice) ?? l.voice })), edits }; for (const l of doc.lines) { const t = edits[L.key(l)]?.text; if (t) { l.first = l.words; l.words = spread(t.split(" "), l.words); } } write(f, doc);
      j.done++; j.now = todo[j.done]?.src || null; if (real() === d) words(x.src, doc); say({ src: x.src });
    };
    p.stdout.setEncoding("utf8"); p.stdout.on("data", (c) => { buf += c; for (let k; (k = buf.indexOf("\n")) >= 0;) { const s = buf.slice(0, k); buf = buf.slice(k + 1); if (s.startsWith("{")) try { took(JSON.parse(s)); } catch (x) { e += x.message; } } });
    p.stderr.on("data", (c) => { e = (e + c).slice(-2000); }); p.on("error", (x) => { e = x.message; });
    j.end = new Promise((ok) => p.on("close", (code) => { job = null; last = j.cancelled ? { stopped: true, done: j.done } : code || j.done < j.total ? { error: (e.trim().split("\n").pop() || "it stopped before the end").slice(0, 300), done: j.done } : { done: j.done }; say({ end: true, ...last }); ok(last); }));
    say(); return { started: todo.length };
  }
  function cancel() { if (!job) return false; job.cancelled = true; job.p.kill("SIGTERM"); return true; }
  /** Everything the panel shows for these files. */
  function view(srcs) {
    const files = {}; for (const s of srcs.slice(0, 2000)) { const d = get(s); files[s] = d && { lines: d.lines, edits: d.edits || {}, seconds: d.seconds, model: d.model, language: d.language, hint: d.hint, created: d.created }; }
    return { available: !!cmd, models: MODELS, job: job && { total: job.total, done: job.done, now: job.now }, last, voices: voices(dir).map(({ id, name }) => ({ id, name })), files };
  }
  /** Correct a line: what it is, or its words (their times are spread again). Empty text or kind "" goes back to what was heard. */
  function edit({ src, key, kind, text }) {
    const a = at(src), f = a && path.join(dir, a.name), d = a && readJSON(f, null); if (!d) throw err(404, "this file hasn't been listened to");
    const l = d.lines.find((x) => L.key(x) === key); if (!l) throw err(404, "no such line"); if (kind && !L.KINDS[kind]) throw err(400, "kind is talk, mark or out");
    const e = { ...(d.edits?.[key] || {}) };
    if (kind !== undefined) { if (kind) e.kind = kind; else delete e.kind; }
    if (text !== undefined) {
      const t = String(text).replace(/\s+/g, " ").trim().slice(0, 600), was = l.words.map((w) => w[0]).join(" "); l.first ||= l.words;
      if (!t || t === l.first.map((w) => w[0]).join(" ")) { delete e.text; l.words = l.first; delete l.first; } else if (t !== was) { e.text = t; l.words = spread(t.split(" "), l.first); }
    }
    d.edits = { ...(d.edits || {}), [key]: e }; if (!Object.keys(e).length) delete d.edits[key]; write(f, d); if (text !== undefined) words(src, d); say({ src }); return { src, key, ...e };
  }
  /** New words over the time of the old ones: as many → word by word, else by length. */
  function spread(t, old) {
    if (t.length === old.length) return t.map((w, k) => [w, old[k][1], old[k][2], 1]);
    const a = old[0][1], b = old[old.length - 1][2], sum = t.reduce((n, w) => n + w.length + 1, 0); let n = 0; const r = (x) => Math.round(x * 100) / 100;
    return t.map((w) => { const s = a + (b - a) * n / sum; n += w.length + 1; return [w, r(s), r(a + (b - a) * (n - 1) / sum), 1]; });
  }
  function name({ id, name }) { const d = real(), all = voices(d), v = all.find((x) => x.id === id); if (!v) throw err(404, "no such voice"); v.name = String(name || "").replace(/\s+/g, " ").trim().slice(0, 40); write(path.join(d, "voices.json"), all); say(); return { id, name: v.name }; }
  function act(a) {
    if (a.action === "view") return view(Array.isArray(a.srcs) ? a.srcs.map(String) : []);
    if (a.action === "start") return start(a); if (a.action === "cancel") return { cancelled: cancel() };
    if (a.action === "line") return edit(a); if (a.action === "voice") return name(a);
    throw err(400, "action is view, start, cancel, line or voice");
  }
  /** Listen to files anywhere on this computer, nothing kept: for the planner's drafts. */
  function once(files, { language = null, model = "large-v3", timeout = 3600000 } = {}) {
    if (!cmd || !files.length) return Promise.resolve([]); const [bin, ...args] = cmd.split("|");
    return new Promise((ok, no) => { const p = spawn("nice", ["-n", "10", bin, ...args, "--model", model, ...(language ? ["--lang", language] : []), ...files], { stdio: ["ignore", "pipe", "ignore"] }); let o = ""; const t = setTimeout(() => p.kill("SIGKILL"), timeout); p.stdout.setEncoding("utf8"); p.stdout.on("data", (c) => { o += c; }); p.on("error", no); p.on("close", (c) => { clearTimeout(t); if (c) no(new Error("listening failed")); else ok(o.split("\n").filter((s) => s.startsWith("{")).map((s) => JSON.parse(s)).filter((x) => x.file)); }); });
  }
  return { available: !!cmd, act, view, start, cancel, get, edit, once, get job() { return job; }, idle: () => job?.end };
}
module.exports = { createSpeech, MODELS };
