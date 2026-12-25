/* FableCut speech-ui — “Voices & takes” in the Transcript tab: listen to the clips first, then edit.

   The server hears every clip (speech.js): who speaks, when, and what. Here the owner sees the phrases of each file, corrects
   them, says which are take marks, and puts whole phrases on the timeline. “In the edit” watches the open sequence: a phrase cut
   in the middle, a take mark or a second take that is still heard, each with a button that puts it right.
   Loaded after app.js and uses its functions; the rules are in speech-lines.js. */
(function () {
  "use strict";
  if (new URLSearchParams(location.search).has("exportJob")) return;
  const L = self.FableCutLines, LS = "fc.speech", E = (s) => escapeHtml(String(s ?? ""));
  const opt = { on: false, auto: true, model: "large-v3", language: "uk", show: "all", ...(() => { try { return JSON.parse(localStorage.getItem(LS)) || {}; } catch { return {}; } })() };
  const keep = () => { try { localStorage.setItem(LS, JSON.stringify(opt)); } catch { } };
  const S = { root: null, el: null, d: null, asked: "", loading: false, lines: new Map(), sig: "", issues: [], editing: null, tried: new Set(), timer: 0, at: 0 };
  const COLORS = ["#7b6cff", "#22b8a6", "#f5a742", "#e76a9b", "#4f8cff", "#9ccc52"];
  const hintKey = () => "fc.speech.hint." + (runtime.projectId || "local"), hint = () => { try { return localStorage.getItem(hintKey()) || ""; } catch { return ""; } };
  const post = async (a) => { const r = await fetch("/api/speech", { method: "POST", body: JSON.stringify(a) }), o = await r.json().catch(() => ({})); if (!r.ok) throw new Error(o.error || "the server didn't answer"); return o; };
  const tell = (e) => toast(String(e.message || e));

  /** Media that can hold speech: footage and voice takes, no music and no silent files. */
  const spoken = () => project.media.filter((m) => (m.kind === "video" || m.kind === "audio") && m.audioChannels !== 0 && String(m.src || "").startsWith("/media/") && !/^\/media\/(FILM_|music)/i.test(m.src));
  const linesOf = (src) => S.lines.get(src) || [];
  async function load() {
    if (S.loading) { S.asked = ""; return; } const srcs = spoken().map((m) => m.src); S.asked = srcs.join("|"); S.loading = true;
    try { S.d = await post({ action: "view", srcs }); S.lines = new Map(Object.entries(S.d.files).filter(([, f]) => f).map(([src, f]) => [src, L.lines(f)])); } catch (e) { S.d ||= { available: false, files: {}, voices: [], models: {} }; } finally { S.loading = false; }
    S.sig = ""; auto(); tick(true);
  }
  /** Listening comes before editing: clips nobody has listened to are taken by themselves (once per clip and tab). */
  function auto() {
    if (!opt.auto || !S.d?.available || S.d.job) return; const l = spoken().map((m) => m.src).filter((s) => S.d.files[s] === null && !S.tried.has(s)); if (!l.length) return;
    l.forEach((s) => S.tried.add(s)); listen(l, false, true);
  }
  async function listen(srcs, again, quiet) {
    try { const r = await post({ action: "start", srcs, again, model: opt.model, language: opt.language || null, hint: hint() }); if (!r.started && !quiet) toast("Nothing new to listen to"); load(); } catch (e) { if (!quiet) tell(e); }
  }
  function onEvent(data) { let o = {}; try { o = JSON.parse(data); } catch { } if (o.end && o.error) toast("Listening stopped: " + o.error); clearTimeout(S.timer); S.timer = setTimeout(load, 150); }

  /* ── the edit ── */
  function shots() {
    return transcriptGroups().map((g) => g[0]).filter((c) => !c.keyframes?.speed?.length).map((c) => { const m = getMedia(c.mediaId); return { id: c.id, src: m.src, track: c.track, start: c.start, in: c.in || 0, duration: c.duration, speed: clipSpeed(c), volume: +(c.props?.volume ?? 1) }; }).filter((s) => s.volume > 0.001);
  }
  function findIssues() {
    const sh = shots(), out = L.check(sh, linesOf), seen = new Map();
    // the same words heard twice in the edit: a second take that stayed
    const files = [...new Set(sh.map((s) => s.src))].map((src) => ({ src, lines: linesOf(src).filter((l) => sh.some((s) => s.src === src && s.volume > 0.3 && Math.min(l.end, s.in + s.duration * s.speed) - Math.max(l.start, s.in) > (l.end - l.start) * 0.6)) }));
    for (const g of L.repeats(files)) for (const x of g.slice(1)) { const s = sh.find((s) => s.src === x.file && Math.min(x.line.end, s.in + s.duration * s.speed) > Math.max(x.line.start, s.in)); if (s && !seen.has(x.line)) { seen.set(x.line, 1); out.push({ type: "twice", at: s.start, shot: s.id, src: x.file, line: x.line, like: g[0].line }); } }
    return out.sort((a, b) => a.at - b.at);
  }
  /** Give a shot the whole phrase (or cut the mark off), in one undo step; everything after it moves along. */
  function fit(i) {
    const snap = undoSnapshot(), by = put(i); if (by === null) { toast("There's no room for that: change this shot by hand"); return; } if (by === false) { toastLocked(); return; }
    pushUndo(snap); done(); setTime(Math.max(0, i.at)); toast(`${i.type === "cut" ? "Whole phrase" : "Cut off"} · the video is ${Math.abs(by).toFixed(1)} s ${by < 0 ? "shorter" : "longer"}${careful()}`);
  }
  /** Every place that a new window can put right, in one undo step. */
  function fixAll() {
    const snap = undoSnapshot(), bad = new Set(); let n = 0, by = 0;
    for (let k = 0; k < 300; k++) { const i = findIssues().find((x) => x.from != null && !bad.has(x.shot + x.line.key + x.type)); if (!i) break; const b = put(i); bad.add(i.shot + i.line.key + i.type); if (b === null || b === false) continue; n++; by += b; }
    if (!n) { toast("Nothing here can be put right by itself"); return; } pushUndo(snap); done(); toast(`${n} place${n === 1 ? "" : "s"} put right · the video is ${Math.abs(by).toFixed(1)} s ${by < 0 ? "shorter" : "longer"}${careful()}`);
  }
  /** → seconds added, null: impossible, false: something is locked. */
  function put(i) {
    const m = project.media.find((x) => x.src === i.src), r = L.refit(project.clips, i.first, i.last, i.from, i.to, m?.duration || Infinity); if (!r) return null;
    if (project.clips.some((c) => r.clips.has(c.id) && isGroupLocked(c))) return false;
    for (const c of project.clips) { const n = r.clips.get(c.id); if (n) { Object.assign(c, n); delete c.wordTimes; } }
    for (const k of project.markers || []) if (k.t >= r.at - 0.02) k.t = +(k.t + r.by).toFixed(4); else if (k.t > r.t0 + 0.02) k.t = +Math.max(r.t0, k.t + r.head).toFixed(4);
    if (blurred(i.shot)) S.blur = true; return r.by;
  }
  /** Is something on this shot blurred? Its new seconds may show what the box doesn't cover. */
  function blurred(id) { const a = project.clips.find((c) => c.id === id); return !!a && project.clips.some((c) => +c.props?.blur > 0 && (c === a || (c.mediaId === a.mediaId && c.start < a.start + a.duration && c.start + c.duration > a.start))); }
  const careful = () => { const b = S.blur; S.blur = false; return b ? " · check the blur there: new seconds may show more" : ""; };
  function mute(i) {
    const ids = new Set([i.shot]), c = project.clips.find((c) => c.id === i.shot); if (!c) return; if (isGroupLocked(c)) { toastLocked(); return; }
    pushUndo(); for (const x of project.clips) if (ids.has(x.id)) x.props = { ...(x.props || {}), volume: 0 }; done(); toast("This shot's sound is off");
  }
  function done() { state.dirtyTimeline = true; scheduleSave(); renderInspector(); S.sig = ""; tick(true); }

  /* ── the clips ── */
  function lineOf(b) { const r = b.closest("[data-line]"), src = r?.dataset.src, l = src && linesOf(src).find((x) => x.key === r.dataset.line); return l && { src, l, m: project.media.find((x) => x.src === src) }; }
  /** The phrase with a little air, never into its neighbours. */
  function windowOf(src, l) { const all = linesOf(src), a = Math.max(0, ...all.filter((x) => x.end <= l.start + 0.01 && x !== l).map((x) => x.end)), b = Math.min(Infinity, ...all.filter((x) => x.start >= l.end - 0.01 && x !== l).map((x) => x.start)); return [Math.max(a, l.start - 0.12), Math.min(b, l.end + 0.18)]; }
  function open(x) { const [a, b] = windowOf(x.src, x.l); loadSourceFromMedia(x.m, { in: +a.toFixed(3), out: +b.toFixed(3), time: a }); }
  const ACT = {
    listen(b) { const l = spoken().map((m) => m.src), fresh = l.filter((s) => !S.d.files[s]); listen(fresh.length ? fresh : l, !fresh.length); },
    opts(b) { const o = S.el.page.querySelector(".sp-opts"); o.hidden = !o.hidden; b.setAttribute("aria-expanded", String(!o.hidden)); b.classList.toggle("active", !o.hidden); },
    all() { fixAll(); },
    cancel() { post({ action: "cancel" }).then(load, tell); },
    go(b) { const i = S.issues[+b.dataset.i]; if (i) { goToTranscriptTime(Math.max(0, i.at)); selectClip(i.shot); } },
    fit(b) { const i = S.issues[+b.dataset.i]; if (i) fit(i); },
    mute(b) { const i = S.issues[+b.dataset.i]; if (i) mute(i); },
    play(b) { const x = lineOf(b); if (x) { open(x); setTimeout(() => { if (isSourceMode() && !state.source.playing) playSource(); }, 250); } },
    add(b) { const x = lineOf(b); if (!x) return; const t = state.time; open(x); insertSourceAtPlayhead(); setMonitorMode("program"); if (state.time > t) toast("The phrase is on the timeline"); },
    alt(b) { const x = lineOf(b); if (x) save(x, { text: x.l.alt }); },
    voice(b) { const id = +b.dataset.v, v = S.d.voices.find((x) => x.id === id), n = prompt("Whose voice is this?", v?.name || ""); if (n != null) post({ action: "voice", id, name: n }).then(load, tell); },
    file(b) { listen([b.dataset.src], true); },
    show(b) { opt.show = b.dataset.k; keep(); S.sig = ""; tick(true); },
  };
  const save = (x, o) => post({ action: "line", src: x.src, key: x.l.key, ...o }).then(load, tell);

  /* ── the page ── */
  const SHOW = { all: "All", talk: "Talk", mark: "Take marks", twice: "Repeats", unsure: "To check" };
  const WHAT = { mark: "Take mark is heard", out: "Not for the video", under: "Speech under a quiet shot", twice: "Said twice in the video" };
  const vname = (id) => S.d.voices.find((v) => v.id === id)?.name || `Voice ${id + 1}`;
  function attach(root) {
    S.root = root; const bar = document.createElement("div"); bar.className = "sp-tabs"; bar.innerHTML = '<button type="button" data-sp-tab="">Words</button><button type="button" data-sp-tab="1">Voices &amp; takes<b hidden></b></button>';
    const page = document.createElement("div"); page.className = "sp-page"; root.prepend(bar); root.append(page); S.el = { bar, page };
    page.innerHTML = `<div class="sp-top"><div class="tr-row"><button type="button" class="btn primary" data-sp="listen"></button><button type="button" class="btn" data-sp="opts" aria-expanded="false">Options</button></div>
      <div class="sp-opts" hidden><div class="tr-row"><select data-sp-o="model" title="Accurate takes several seconds per phrase; Quick is for a first look"></select>
      <select data-sp-o="language" title="The language spoken"><option value="">Auto-detect</option>${Object.entries(FableCutTranscribe.LANGUAGES).sort((a, b) => a[1].localeCompare(b[1])).map(([k, n]) => `<option value="${k}">${n}</option>`).join("")}</select></div>
      <div class="tr-row"><input type="search" data-sp-hint spellcheck="false" placeholder="Words to expect: part numbers, terms…" title="Each phrase is then heard twice, with and without these words. Where the two disagree the line is marked To check"></div>
      <label class="sp-auto"><input type="checkbox" data-sp-auto> Listen to new clips by itself</label></div>
      <div class="tr-busy hidden" data-sp-busy><span></span><span class="tr-bar"><i></i></span><button type="button" class="btn tiny" data-sp="cancel">Cancel</button></div></div><div class="sp-body" tabindex="0"></div>`;
    S.el.body = page.querySelector(".sp-body"); S.el.busy = page.querySelector("[data-sp-busy]"); S.el.go = page.querySelector('[data-sp="listen"]'); S.el.hint = page.querySelector("[data-sp-hint]");
    const au = page.querySelector("[data-sp-auto]"); au.checked = opt.auto; au.onchange = () => { opt.auto = au.checked; keep(); auto(); };
    S.el.hint.value = hint(); S.el.hint.onchange = () => { try { localStorage.setItem(hintKey(), S.el.hint.value.trim()); } catch { } };
    bar.onclick = (e) => { const b = e.target.closest("[data-sp-tab]"); if (b) { opt.on = !!b.dataset.spTab; keep(); S.sig = ""; paint(); } };
    page.addEventListener("click", (e) => { const b = e.target.closest("[data-sp]"); if (b && !b.disabled && ACT[b.dataset.sp]) ACT[b.dataset.sp](b); });
    page.addEventListener("change", (e) => {
      const o = e.target.dataset.spO; if (o) { opt[o] = e.target.value; keep(); return; }
      if (e.target.dataset.spKind != null) { const x = lineOf(e.target); if (x) save(x, { kind: e.target.value === L.kind(x.l.text).kind ? "" : e.target.value }); }
    });
    page.addEventListener("dblclick", (e) => { const t = e.target.closest(".sp-text"); if (!t || t.isContentEditable) return; const x = lineOf(t); S.editing = x; t.textContent = x.l.text; t.contentEditable = "plaintext-only"; t.focus(); getSelection().selectAllChildren(t); });
    page.addEventListener("focusout", (e) => { if (S.editing && e.target.classList.contains("sp-text")) { const x = S.editing, v = e.target.textContent; S.editing = null; e.target.contentEditable = "false"; if (v.trim() !== x.l.text) save(x, { text: v }); else { S.sig = ""; tick(true); } } });
    page.addEventListener("keydown", (e) => { e.stopPropagation(); if (e.target.isContentEditable) { if (e.key === "Enter") { e.preventDefault(); e.target.blur(); } if (e.key === "Escape") { e.target.textContent = S.editing.l.text; e.target.blur(); } } });
    if (!S.d) load(); paint();
  }
  const words = (l) => l.words.map((w) => (w[3] < 0.5 ? `<u title="Not sure of this word">${E(w[0])}</u>` : E(w[0]))).join(" ");
  function issue(i, n) {
    const t = i.type === "cut" ? `${i.word ? "A word is cut" : "Phrase isn't whole"}: ${i.head > 0.12 ? `${i.head.toFixed(1)} s missing at the start` : ""}${i.head > 0.12 && i.tail > 0.12 ? ", " : ""}${i.tail > 0.12 ? `${i.tail.toFixed(1)} s missing at the end` : ""}` : WHAT[i.type];
    return `<div class="sp-issue ${i.type}"><button type="button" class="tr-tc" data-sp="go" data-i="${n}">${fmt(i.at)}</button><div><b>${t}</b><span>${E(i.line.text)}</span><p>${i.from != null ? `<button type="button" class="btn tiny primary" data-sp="fit" data-i="${n}">${i.type === "cut" ? "Whole phrase" : "Cut it off"}</button>` : ""}<button type="button" class="btn tiny" data-sp="mute" data-i="${n}">Mute shot</button></p></div></div>`;
  }
  function row(src, l, rep) {
    const c = COLORS[l.voice % COLORS.length];
    return `<div class="sp-line ${l.kind}" data-src="${E(src)}" data-line="${l.key}"><button type="button" class="tr-tc" data-sp="play" title="Hear it">▶ ${fmt(l.start)}</button><div><button type="button" class="sp-who" data-sp="voice" data-v="${l.voice}" style="--c:${c}" title="Name this voice">${E(vname(l.voice))}</button>
      <span class="sp-text" title="Double-click to correct">${l.edited ? E(l.text) : words(l)}</span>${rep ? `<em title="The same words are said ${rep.of} times">Take ${rep.n} of ${rep.of}</em>` : ""}${l.take === "good" ? '<em class="ok">Good take</em>' : ""}${l.why ? `<em>${E(l.why)}</em>` : ""}${l.alt && !l.edited ? `<button type="button" class="sp-alt" data-sp="alt" title="Use this one">or: ${E(l.alt)}</button>` : ""}
      <p><select data-sp-kind aria-label="What this line is">${Object.entries(L.KINDS).map(([k, n]) => `<option value="${k}"${k === l.kind ? " selected" : ""}>${n}</option>`).join("")}</select><button type="button" class="btn tiny" data-sp="add" title="Insert the whole phrase at the playhead">Add to video</button></p></div></div>`;
  }
  function paint() {
    const e = S.el; if (!e) return; S.root.classList.toggle("sp-on", opt.on); e.bar.querySelectorAll("button").forEach((b) => b.classList.toggle("on", !!b.dataset.spTab === opt.on));
    const n = e.bar.querySelector("b"); n.hidden = !S.issues.length; n.textContent = S.issues.length; if (!opt.on || S.editing) return;
    const d = S.d; if (!d) { e.body.innerHTML = '<div class="tr-empty">Loading…</div>'; return; }
    const media = spoken(), fresh = media.filter((m) => !d.files[m.src]), m = e.page.querySelector('[data-sp-o="model"]');
    if (!m.options.length) m.innerHTML = Object.entries(d.models).map(([k, t]) => `<option value="${k}">${t}</option>`).join(""); m.value = opt.model; e.page.querySelector('[data-sp-o="language"]').value = opt.language;
    if (document.activeElement !== e.hint) e.hint.value = hint();
    e.go.textContent = fresh.length ? `Listen to ${fresh.length} clip${fresh.length === 1 ? "" : "s"}` : "Listen again"; e.go.disabled = !d.available || !!d.job || !media.length;
    e.busy.classList.toggle("hidden", !d.job); if (d.job) { e.busy.children[0].textContent = `Listening to ${project.media.find((x) => x.src === d.job.now)?.name || "clips"} (${Math.min(d.job.done + 1, d.job.total)} of ${d.job.total})…`; e.busy.querySelector("i").style.width = `${Math.round(100 * d.job.done / d.job.total)}%`; }
    if (!d.available) { e.body.innerHTML = '<div class="tr-empty">Listening isn\'t set up on this server.</div>'; return; }
    const files = media.filter((x) => d.files[x.src]).map((x) => ({ src: x.src, name: x.name, lines: linesOf(x.src) })), reps = new Map();
    for (const g of L.repeats(files)) g.forEach((x, k) => reps.set(x.line, { n: k + 1, of: g.length }));
    const pick = { all: () => true, talk: (l) => l.kind === "talk", mark: (l) => l.kind !== "talk", twice: (l) => reps.has(l), unsure: (l) => l.unsure }, all = files.flatMap((f) => f.lines), top = e.body.scrollTop;
    e.body.innerHTML = `<h4>In the video <small>${E(openSequenceName())}</small>${S.issues.filter((i) => i.from != null).length > 1 ? '<button type="button" class="btn tiny" data-sp="all" title="Whole phrases everywhere, take marks cut off (one undo step)">Fix all</button>' : ""}</h4>${S.issues.length ? S.issues.map(issue).join("") : `<div class="tr-note">${files.length ? "Every phrase is whole and no take marks are heard." : "Listen to the clips first."}</div>`}
      <h4>In the clips</h4><div class="sp-show">${Object.entries(SHOW).map(([k, t]) => `<button type="button" data-sp="show" data-k="${k}" class="${opt.show === k ? "on" : ""}">${t} <i>${all.filter(pick[k]).length}</i></button>`).join("")}</div>
      ${files.map((f) => { const l = f.lines.filter(pick[opt.show]); return l.length || (opt.show === "all") ? `<section><header><span title="${E(f.name)}">${E(f.name)}</span><button type="button" class="btn tiny" data-sp="file" data-src="${E(f.src)}" ${d.job ? "disabled" : ""}>Listen again</button></header>${l.map((x) => row(f.src, x, reps.get(x))).join("") || '<div class="tr-note">Nobody speaks here.</div>'}</section>` : ""; }).join("")}`;
    e.body.scrollTop = top;
  }
  /** Called with the Transcript tab's own redraws: cheap unless the edit, the files or the lines changed. */
  function tick(force) {
    if (typeof project === "undefined" || !project) return; const now = performance.now(); if (!force && now - S.at < 700) return; S.at = now;
    if (S.d && !S.loading && spoken().map((m) => m.src).join("|") !== S.asked) { load(); return; }
    const sig = silenceSig() + "|" + openSequenceName(); if (!force && sig === S.sig) return; S.sig = sig;
    S.issues = S.d ? findIssues() : []; paint();
  }
  self.FableCutSpeech = { attach, tick, onEvent, issues: () => S.issues, load };
  // the clips are listened to with the tab closed too
  setInterval(() => { if (typeof project !== "undefined" && project?.media && document.visibilityState === "visible") { if (!S.d && !S.loading) load(); else tick(); } }, 3000);
})();
