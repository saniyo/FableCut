/* FableCut projects-panel — the panel that slides out of the left edge (containers.js is the server side).

   Projects in the top bar (or Ctrl+O) opens it: this project with its Input and Output, the other
   projects, History (saved versions and renders), Archive, Storage, and + New project (empty, or from
   an inbox folder). An output marked Final unlocks Clean input. The older dashboard with templates,
   tags, notes and backups stays behind “More options”.

   On only when the server keeps a folder per project (GET /api/containers → enabled); otherwise the
   Projects button opens the dashboard as before. Loaded after app.js and uses its functions. */
(function () {
  "use strict";
  if (new URLSearchParams(location.search).has("exportJob")) return;
  const E = escapeHtml, U = encodeURIComponent, el = (id) => document.getElementById(id);
  const S = { on: false, open: false, view: "this", list: null, one: null, versions: [], q: "", busy: false, timer: 0, moreOut: false, seq: 0 };
  const I = {
    film: '<g fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><rect x="3" y="5" width="18" height="14" rx="2"/><path d="M8 5v14M16 5v14M3 12h18"/></g>',
    grid: '<path fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
    clock: '<g fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3.5 2"/></g>',
    box: '<g fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round"><rect x="3" y="4" width="18" height="5" rx="1"/><path d="M5 9v10h14V9M10 13h4"/></g>',
    disk: '<g fill="none" stroke="currentColor" stroke-width="1.8"><ellipse cx="12" cy="6" rx="8" ry="3"/><path d="M4 6v12c0 1.7 3.6 3 8 3s8-1.3 8-3V6M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3"/></g>',
    mic: '<g fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/></g>',
    note: '<g fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="7" cy="18" r="3"/><circle cx="18" cy="15" r="3"/><path d="M10 18V6l11-2v11"/></g>',
    type: '<path fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" d="M5 6h14M12 6v13M9 19h6"/>',
    file: '<path fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" d="M6 3h8l4 4v14H6zM14 3v4h4"/>',
  };
  Object.assign(I, {
    spark: '<path fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" d="M12 3l2 6 6 2-6 2-2 6-2-6-6-2 6-2zM19 16l.8 2.2L22 19l-2.2.8L19 22l-.8-2.2L16 19l2.2-.8z"/>',
    stop: '<rect x="7" y="7" width="10" height="10" rx="2" fill="currentColor"/>',
  });
  const ico = (n) => `<svg viewBox="0 0 24 24" aria-hidden="true">${I[n]}</svg>`;
  const size = (b) => b >= 1e9 ? (b / 1e9).toFixed(b < 1e10 ? 1 : 0) + " GB" : b >= 1e6 ? (b / 1e6).toFixed(b < 1e7 ? 1 : 0) + " MB" : b > 0 ? Math.max(0.1, b / 1e6).toFixed(1) + " MB" : "0 MB";
  const when = (t) => { const d = new Date(t); return d.toLocaleDateString("en-GB", { day: "numeric", month: "short" }) + ", " + d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" }); };
  const day = (t) => new Date(t).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: new Date(t).getFullYear() === new Date().getFullYear() ? undefined : "numeric" });
  const files = (n) => `${n} file${n === 1 ? "" : "s"}`;
  const tag = (s) => ({ final: '<span class="pp-tag ok">Final ready</span>', cleaned: '<span class="pp-tag cl">Input cleaned</span>', editing: '<span class="pp-tag ed">Editing</span>' })[s] || "";
  const fileUrl = (id, name, dl) => `/api/containers/file?id=${U(id)}&part=output&name=${U(name)}${dl ? "&download=1" : ""}`;
  const thumb = (p) => p && p.thumb ? `<img src="/api/projects/thumb?id=${U(p.id)}&v=${p.thumb}" alt="" loading="lazy">` : '<span class="pp-noimg"></span>';
  const btn = (act, label, data = "", cls = "") => `<button type="button" class="pp-btn ${cls}" data-act="${act}" ${data}>${label}</button>`;
  const of = (id) => (S.list?.projects || []).find((p) => p.id === id);
  const cur = () => of(S.list?.active);

  /** raw: prose that is escaped wherever it is shown, so its quotes stay (planner-panel.js). */
  async function api(url, body, raw = false) {
    try {
      const r = await fetch(url, body ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : { cache: "no-store" });
      const o = await r.json().catch(() => ({}));
      if (!r.ok) { toast(o.error || `Request failed (${r.status})`); return null; }
      return raw ? o : FableCutGuard.clean(o);
    } catch { toast("The editor server did not answer"); return null; }
  }
  const post = (action, o = {}) => api("/api/containers", { action, ...o });

  /* ── the shell ── */
  const root = document.createElement("div");
  root.id = "ppRoot"; root.className = "pp"; root.hidden = true;
  root.innerHTML = `<div class="pp-scrim" data-act="close"></div>
  <aside class="pp-drawer" role="dialog" aria-modal="true" aria-label="Projects" tabindex="-1">
    <nav class="pp-nav"><div class="pp-brand">Projects<button type="button" class="pp-x" data-act="close" aria-label="Close">✕</button></div>
      <button type="button" class="pp-new" data-act="new">+ New project</button>
      ${[["this", "film", "This project"], ["all", "grid", "Open project"], ["next", "spark", "Future projects"], ["hist", "clock", "History"], ["arch", "box", "Archive"], ["disk", "disk", "Storage"]].map(([v, i, t]) => `<button type="button" class="pp-item" data-view="${v}"${v === "next" ? " hidden" : ""}>${ico(i)}${t}<em></em></button>`).join("")}
      <button type="button" class="pp-more" data-act="more">More options: templates, tags, backup</button>
      <div class="pp-disk"></div></nav>
    <section class="pp-pane"><div class="pp-top"></div><div class="pp-scroll"></div></section>
  </aside><div class="pp-modal" hidden></div>`;
  document.body.append(root);
  const q = (s) => root.querySelector(s), top = q(".pp-top"), body = q(".pp-scroll"), modal = q(".pp-modal");

  function head(h, sub, right = "") { const html = `<div class="pp-grow"><h1>${h}</h1><p>${sub}</p></div>${right}`; if (top.dataset.html !== html) { top.innerHTML = html; top.dataset.html = html; } }
  function put(html) { if (body.dataset.html === html) return; const y = body.scrollTop; body.innerHTML = html; body.dataset.html = html; body.scrollTop = y; }

  /** What planner-panel.js plugs in: views, what they load, their buttons, and pieces of Storage and Archive. */
  const kit = { S, E, U, btn, api, size, day, when, files, ask, ico, root, body, modal, head, put, of, views: {}, wide: [], loaders: [], badges: [], calm: [] };
  function render() {
    q(".pp-pane").classList.toggle("wide", kit.wide.includes(S.view)); for (const f of kit.badges) f();
    for (const b of root.querySelectorAll(".pp-item")) b.setAttribute("aria-current", String(b.dataset.view === S.view));
    const L = S.list; if (!L) { head("Projects", "Loading…"); put(""); return; }
    const live = L.projects.filter((p) => !p.archived), arch = L.projects.filter((p) => p.archived);
    q('[data-view="all"] em').textContent = live.length; q('[data-view="arch"] em').textContent = arch.length || "";
    if (L.disk) q(".pp-disk").innerHTML = `Server disk<div class="pp-bar"><i style="width:${Math.round((1 - L.disk.free / L.disk.total) * 100)}%"></i></div>${size(L.disk.free)} free of ${size(L.disk.total)}`;
    ({ this: viewThis, all: () => viewAll(live), hist: viewHist, arch: () => viewArch(arch), disk: viewDisk, ...kit.views })[S.view]();
  }

  /* ── views ── */
  const cleanable = (p) => p.cleanable && p.cleanable.files > 0 && p.final && !(p.job && p.job.state === "running");
  function viewThis() {
    const p = S.one; if (!p) { head("This project", "Loading…"); put(""); return; }
    const running = p.job && p.job.state === "running", g = p.groups;
    head(E(p.name), `${p.modified ? "Edited " + when(p.modified) + " · " : ""}${pjFmtDur(p.duration)} · ${p.width}×${p.height} &nbsp;${tag(p.status)}`, btn("view", "Versions", 'data-to="hist"') + btn("archive", "Archive", `data-id="${p.id}"`));
    const names = (l) => E(l.slice(0, 4).map((f) => f.name.replace(/\.[^.]+$/, "")).join(", ")) + (l.length > 4 ? "…" : "");
    const amount = (l) => { const own = l.reduce((n, f) => n + f.bytes, 0), links = l.filter((f) => f.link).length; return l.length ? `${l.length} · ${links === l.length ? "links" : size(own)}` : "0"; };
    const line = (i, t, l, sub) => l.length || sub ? `<details class="pp-group"${S["d_" + t] ? " open" : ""} data-group="${t}"><summary class="pp-row">${ico(i)}<div><b>${t}</b><small>${l.length ? names(l) : sub}</small></div><span>${amount(l)}</span></summary>${l.map((f) => `<div class="pp-file"><span>${E(f.rel)}</span><small>${f.missing ? "missing" : f.link ? "link · " + size(f.size) : size(f.size || f.bytes)}${f.used ? "" : " · not used"}</small></div>`).join("")}</details>` : "";
    const away = p.canRestore ? `<div class="pp-row"><div><b>Full files are in Trash</b><small>${size(p.cleaned.bytes)}, until ${day(p.cleaned.at + S.list.trashDays * 864e5)}</small></div>${btn("take-back", "Take back", `data-id="${p.id}"`, "s")}</div>` : p.cleaned ? '<div class="pp-row"><div><b>Previews only</b><small>The full files are gone from the trash. For a new full-quality render add the footage again</small></div></div>' : "";
    const outs = S.moreOut ? p.outputs : p.outputs.slice(0, 6);
    const out = outs.map((f) => `<div class="pp-row"><div><b>${E(f.name)}</b><small>${when(f.mtime)} · ${size(f.bytes)}</small>${f.name === p.final ? '<span class="pp-tag ok">Final</span>' : ""}</div>${btn("play", "▶", `data-id="${p.id}" data-name="${E(f.name)}" aria-label="Play ${E(f.name)}"`, "s")}${f.name === p.final ? (p.cleaned ? "" : btn("unfinal", "Unmark", `data-id="${p.id}"`, "s")) : btn("final", "Mark final", `data-id="${p.id}" data-name="${E(f.name)}"`, "s")}</div>`).join("");
    let clean;
    if (running) clean = `<div class="pp-clean"><div><b>Cleaning input…</b><small>${p.job.done} of ${p.job.total} videos: making small previews first</small><div class="pp-bar"><i style="width:${Math.round(100 * p.job.done / p.job.total)}%"></i></div></div></div>`;
    else if (p.cleaned && !p.cleanable.files) clean = `<div class="pp-clean"><div><b>Input is cleaned</b><small>The final video, timeline and previews stay. The project can go to Archive.${p.job && p.job.kept && p.job.kept.length ? ` ${files(p.job.kept.length)} stayed as they were.` : ""}</small></div>${btn("archive", "Archive project", `data-id="${p.id}"`, "pri")}</div>`;
    else {
      const why = !p.final ? "Mark one output as final first. Then the input files can go." : !p.cleanable.files ? "The final video is ready. There is no footage to clean." : `The final video is ready. Cleaning takes out ${size(p.cleanable.bytes)} of footage.`;
      clean = `<div class="pp-clean"><div><b>Clean input</b><small>${p.job && p.job.state === "failed" ? E(p.job.error) + ". " : ""}${why}</small></div>${btn("clean", "Clean input", `data-id="${p.id}" ${cleanable(p) ? "" : "disabled"}`, "red")}</div>`;
    }
    put(`<div class="pp-two"><div class="pp-box in"><header><h2>Input</h2><span>${files(p.input.files)} · ${size(p.input.bytes)}</span></header>${away}
      ${line("film", "Footage", g.footage, "Drop videos and pictures here")}${line("mic", "Voice takes", g.voice, "recorded with REC")}${line("note", "Sounds and music", g.sound, "effects, tracks")}${line("type", "Fonts", g.fonts)}${line("file", "Other files", g.other)}
      <div class="pp-row"><div></div>${btn("add", "+ Add files", "", "s")}</div></div>
      <div class="pp-box out"><header><h2>Output</h2><span>${files(p.output.files)} · ${size(p.output.bytes)}</span></header>${out || '<div class="pp-row"><div><b>No renders yet</b><small>Export puts the finished video here</small></div></div>'}
      ${p.outputs.length > 6 ? `<div class="pp-row"><div></div>${btn("more-out", S.moreOut ? "Show fewer" : `Show all ${p.outputs.length}`, "", "s")}</div>` : ""}${p.outputs.length ? `<div class="pp-row"><div></div>${btn("download-all", "Download all", `data-id="${p.id}"`, "s")}</div>` : ""}</div></div>${clean}`);
  }
  const match = (p) => S.q.trim().toLowerCase().split(/\s+/).every((w) => !w || (p.name + " " + (p.tags || []).join(" ") + " " + (p.inbox || "")).toLowerCase().includes(w));
  const searchBox = (t) => `<input class="pp-search" type="search" placeholder="${t}" aria-label="${t}">`;
  function card(p, acts, line) { return `<div class="pp-card${p.active ? " cur" : ""}" data-card="${p.id}">${thumb(p)}<div><h3>${E(p.name)}</h3>${tag(p.status)}<p>${line}</p></div><div class="pp-acts">${acts}</div></div>`; }
  function keepSearch(fn) { const i = q(".pp-search"), f = i && document.activeElement === i, at = f ? i.selectionStart : 0; fn(); const n = q(".pp-search"); if (n) { if (n.value !== S.q) n.value = S.q; if (f && document.activeElement !== n) { n.focus(); n.setSelectionRange(at, at); } } }
  function viewAll(l) {
    keepSearch(() => {
      head("Open project", "Every project keeps its own files", searchBox("Search projects"));
      put(`<div class="pp-cards">${l.filter(match).map((p) => card(p, p.active ? '<span class="pp-dim">Open now</span>' : (cleanable(p) ? btn("clean", "Clean input", `data-id="${p.id}"`, "s") : "") + btn("archive", "Archive", `data-id="${p.id}"`, "s") + btn("open", "Open", `data-id="${p.id}"`, "s pri"),
        `Input ${size(p.input.bytes)} · Output ${size(p.output.bytes)} · ${day(p.modified || p.created)}`)).join("") || '<p class="pp-empty">Nothing found</p>'}</div>`);
    });
  }
  function viewArch(l) {
    keepSearch(() => {
      head("Archive", "Finished projects. Nothing here is deleted by itself", l.length ? searchBox("Search archive") : "");
      put(`<div class="pp-cards">${l.filter(match).map((p) => card(p, (kit.archActs?.(p) || "") + (p.final && !p.stored ? btn("play", "▶ Final", `data-id="${p.id}" data-name="${E(p.final)}"`, "s") : "") + (cleanable(p) ? btn("clean", "Clean input", `data-id="${p.id}"`, "s") : "") + (p.stored ? "" : btn("unarchive", "Restore", `data-id="${p.id}"`, "s")) + btn("delete", "Delete", `data-id="${p.id}"`, "s"),
        p.stored ? `${size(p.stored.bytes)} moved ${day(p.stored.at)}` : `Input ${size(p.input.bytes)} · Output ${size(p.output.bytes)}`)).join("") || `<p class="pp-empty">${l.length ? "Nothing found" : "The archive is empty. Archive a finished project from its page"}</p>`}</div>`);
    });
  }
  function viewHist() {
    const p = S.one; if (!p) { head("History", "Loading…"); put(""); return; }
    head("History", `${E(p.name)} · ${S.versions.length} saved version${S.versions.length === 1 ? "" : "s"}`, btn("save-version", "Save version now"));
    const ev = [...S.versions.map((v) => ({ t: +new Date(v.created), html: `<div><b>v${v.v} · ${E(v.name)}</b><small>${v.clips} clips · ${pjFmtDur(v.duration)}${v.kind === "auto" ? " · automatic" : ""}${v.note ? " · " + E(v.note) : ""}</small></div>${btn("restore", "Restore", `data-v="${v.v}"`, "s")}` })),
      ...p.outputs.map((f) => ({ t: f.mtime, html: `<div><b>Rendered ${E(f.name)}</b><small>Output · ${size(f.bytes)}</small></div>${btn("play", "▶", `data-id="${p.id}" data-name="${E(f.name)}" aria-label="Play ${E(f.name)}"`, "s")}` })),
      ...(p.cleaned ? [{ t: p.cleaned.at, html: `<div><b>Input cleaned</b><small>${files(p.cleaned.files)} · ${size(p.cleaned.bytes)}</small></div><span></span>` }] : []),
      ...(p.created ? [{ t: +new Date(p.created), html: `<div><b>Project created</b><small>${p.inbox ? "from inbox / " + E(p.inbox) : ""}</small></div><span></span>` }] : [])].sort((a, b) => b.t - a.t);
    let d = ""; put(ev.map((e) => { const n = day(e.t), h = n !== d ? `<div class="pp-day">${n}</div>` : ""; d = n; return h + `<div class="pp-ev"><time>${new Date(e.t).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}</time>${e.html}</div>`; }).join(""));
  }
  function viewDisk() {
    const L = S.list, all = L.projects, can = all.filter(cleanable).reduce((n, p) => n + p.cleanable.bytes, 0), used = all.reduce((n, p) => n + p.input.bytes + p.output.bytes, 0);
    head("Storage", "What takes space on the server");
    put(`${kit.diskTop ? kit.diskTop() : ""}<div class="pp-sum"><div><b>${L.disk ? size(L.disk.free) : "?"}</b><small>free of ${L.disk ? size(L.disk.total) : "?"}</small></div><div><b>${size(used)}</b><small>in projects</small></div><div><b class="g">${size(can)}</b><small>can be cleaned now</small></div></div>
      <table class="pp-table"><tr><th>Project</th><th>Input</th><th>Output</th><th></th></tr>${[...all].sort((a, b) => (b.input.bytes + b.output.bytes) - (a.input.bytes + a.output.bytes)).map((p) => `<tr><td>${E(p.name)}${p.archived ? ' <span class="pp-dim">archive</span>' : ""}</td><td>${size(p.input.bytes)}</td><td>${size(p.output.bytes)}</td><td>${cleanable(p) ? btn("clean", "Clean input", `data-id="${p.id}"`, "s") : tag(p.status)}</td></tr>`).join("")}
      <tr><td>Trash, emptied after ${L.trashDays} days${L.trash.deleted ? `<br><span class="pp-dim">with ${L.trash.deleted} deleted project${L.trash.deleted === 1 ? "" : "s"}</span>` : ""}</td><td>${size(L.trash.bytes)}</td><td></td><td>${L.trash.bytes || L.trash.deleted ? btn("empty", "Empty", "", "s") : ""}</td></tr></table>`);
  }

  /* ── loading ── */
  async function load() {
    const n = ++S.seq, L = await api("/api/containers"); if (!L || n !== S.seq) return;
    S.list = L;
    if (S.view === "this" || S.view === "hist") {
      const [o, v] = await Promise.all([api("/api/containers?id=" + U(L.active)), S.view === "hist" ? api("/api/versions?project=" + U(L.active)) : null]);
      if (n !== S.seq) return;
      S.one = o; if (v) S.versions = v.versions || [];
    }
    for (const f of kit.loaders) await f(S.view);
    if (n !== S.seq) return;
    render(); watch();
  }
  /** While input is being cleaned, look again every second; when it ends in the open project, load its files anew. */
  function watch() {
    clearTimeout(S.timer);
    const run = (S.list?.projects || []).filter((p) => p.job && p.job.state === "running").map((p) => p.id);
    if (S.was && S.was.length && !run.length) {
      const done = S.was.map(of).filter(Boolean); S.was = [];
      for (const p of done) toast(p.job && p.job.state === "failed" ? `Nothing was cleaned: ${p.job.error}` : `“${p.name}”: input cleaned, the files wait in Trash for ${S.list.trashDays} days`);
      if (done.some((p) => p.active && p.job && p.job.state !== "failed")) return reloadHere();
    }
    S.was = run;
    if (run.length) S.timer = setTimeout(load, 1000);
  }
  async function reloadHere() { if (!(await flushSave())) return; try { sessionStorage.setItem("fc.pp", S.open ? S.view : ""); } catch { } location.reload(); }
  function show(v) { S.view = v; S.q = ""; body.scrollTop = 0; render(); load(); }
  async function open(v = "this") {
    if (!state.connected) return;
    S.view = v; S.q = ""; root.hidden = false; void root.offsetWidth; root.classList.add("open"); document.body.classList.add("pp-on"); S.open = true;
    q(".pp-drawer").focus({ preventScroll: true });
    render(); await flushSave(); await pjSnapThumb(); await load();
  }
  function close() {
    if (!S.open) return; shut(); kit.closed?.();
    S.open = false; root.classList.remove("open"); document.body.classList.remove("pp-on");
    setTimeout(() => { if (!S.open) root.hidden = true; }, 260);
    el("btnProjectsDash")?.focus({ preventScroll: true });
  }

  /* ── dialogs ── */
  function ask(html) { S.back = document.activeElement; modal.innerHTML = `<div class="pp-dlg" role="dialog" aria-modal="true" tabindex="-1">${html}</div>`; modal.hidden = false; (modal.querySelector("[autofocus]") || modal.firstChild).focus(); }
  function shut() { if (modal.hidden) return; for (const v of modal.querySelectorAll("video")) { v.pause(); v.removeAttribute("src"); v.load(); } modal.hidden = true; modal.innerHTML = ""; if (S.back && S.back.isConnected) S.back.focus(); }
  function confirmClean(p) {
    ask(`<h2>Clean input of “${E(p.name)}”?</h2><p>Takes out <b>${size(p.cleanable.bytes)}</b> (${files(p.cleanable.files)}). For ${S.list.trashDays} days you can take the files back; the disk space is free when the trash is emptied.</p>
      <div class="pp-list del"><h4>Goes away</h4><ul><li>Full-size footage in this project</li></ul></div>
      <div class="pp-list keep"><h4>Stays</h4><ul><li>The final video and all other outputs</li><li>Your voice takes, sounds and music</li><li>The timeline, texts and versions</li><li>Small previews, so the project still opens and plays</li><li>Your originals in Seafile and in inbox: never touched</li></ul></div>
      <p>After this a new full-quality render needs the footage back.</p>
      ${btn("play-final", "▶ Watch the final video", `data-id="${p.id}" data-name="${E(p.final)}"`, "s")}
      <label class="pp-chk"><input type="checkbox" data-seen><span>I watched the final video, it is good</span></label>
      <div class="pp-foot">${btn("shut", "Keep files")}${btn("do-clean", "Clean input", `data-id="${p.id}" disabled`, "red")}</div>`);
  }
  function play(id, name) { ask(`<h2>${E(name)}</h2><video class="pp-video" controls autoplay playsinline src="${fileUrl(id, name)}"></video><div class="pp-foot"><a class="pp-btn" href="${fileUrl(id, name, true)}" download>Download</a>${btn("shut", "Close")}</div>`); }
  async function askNew() {
    const [L, t] = await Promise.all([api("/api/containers"), api("/api/projects")]); if (!L) return; S.list = L;
    const box = L.inbox || [], pick = (v, b, s, on) => `<label class="pp-pick"><input type="radio" name="ppfrom" value="${E(v)}" ${on ? "checked" : ""}><span><b>${b}</b><small>${s}</small></span></label>`;
    const first = box.find((b) => !b.project);
    ask(`<h2>New project</h2><p>Gets its own Input and Output</p><label class="pp-f"><span>Name</span><input data-name autofocus maxlength="120" placeholder="${E(first ? first.name : "Untitled Project")}" spellcheck="false"></label>
      <label class="pp-f"><span>Format</span><select data-tpl>${(t?.templates || []).map((x) => `<option value="${E(x.id)}" ${x.id === "vertical-1080" ? "selected" : ""}>${E(x.name)}${x.builtin ? "" : " (template)"}</option>`).join("")}</select></label>
      <div class="pp-picks">${box.map((b) => pick(b.name, "From inbox: " + E(b.name), `${files(b.files)} · ${size(b.bytes)}${b.project ? " · already in “" + E(b.project) + "”" : " · waiting for a project"}`, b === first)).join("")}${pick("", "Empty project", "Drop files in later", !first)}</div>
      <div class="pp-foot">${btn("shut", "Cancel")}${btn("create", "Create", "", "pri")}</div>`);
  }
  function askEmpty() { const t = S.list.trash; ask(`<h2>Empty the trash?</h2><p>${size(t.bytes)}${t.deleted ? ` and ${t.deleted} deleted project${t.deleted === 1 ? "" : "s"}` : ""} will be deleted for good. This can't be undone.</p><div class="pp-foot">${btn("shut", "Keep")}${btn("do-empty", "Delete for good", "", "red")}</div>`); }

  /* ── actions ── */
  /** Anything that puts another project on screen: save this one first, then load the new one here. */
  async function swap(fn, done) {
    if (exportBusy()) { toast("Wait for the export to finish before switching projects"); return; }
    if (!(await flushSaveBeforeSwitch())) return;
    await pjSnapThumb();
    pj.selfSwitch = true;
    try { const o = await fn(); if (!o) return; if (await syncFromServer(true)) toast(done(o)); else toast("The project is open, but this tab couldn't load it yet. It reloads when the server answers."); return o; } finally { pj.selfSwitch = false; }
  }
  const twice = (b, label) => { if (b.dataset.armed) return true; const was = b.textContent; b.dataset.armed = "1"; b.textContent = label; b.classList.add("armed"); setTimeout(() => { if (b.isConnected) { delete b.dataset.armed; b.textContent = was; b.classList.remove("armed"); } }, 3500); return false; };
  const ACT = {
    close, shut, new: askNew, view: (b) => show(b.dataset.to), empty: askEmpty,
    more: () => { close(); openProjects(true); },
    add: () => { els.fileInput.click(); },
    "more-out": () => { S.moreOut = !S.moreOut; render(); },
    play: (b) => play(b.dataset.id, b.dataset.name),
    "play-final": (b) => window.open(fileUrl(b.dataset.id, b.dataset.name), "_blank", "noopener"),
    "download-all": async (b) => { for (const f of S.one.outputs) { const a = document.createElement("a"); a.href = fileUrl(b.dataset.id, f.name, true); a.download = ""; document.body.append(a); a.click(); a.remove(); await new Promise((r) => setTimeout(r, 700)); } },
    final: async (b) => { if (await post("final", { id: b.dataset.id, name: b.dataset.name })) await load(); },
    unfinal: async (b) => { if (await post("final", { id: b.dataset.id, name: null })) await load(); },
    clean: (b) => { const p = of(b.dataset.id); if (p) confirmClean(p); },
    "do-clean": async (b) => {
      const id = b.dataset.id, here = id === S.list.active;
      if (here && exportBusy()) { toast("Wait for the export to finish first"); return; }
      if (here && !(await flushSave())) return;
      if (here) pause();
      if (await post("clean", { id, seen: true })) { shut(); await load(); }
    },
    "take-back": async (b) => { if (!(await flushSave())) return; const o = await post("take_back", { id: b.dataset.id }); if (o) { toast(`${files(o.restored)} are back`); if (b.dataset.id === S.list.active) await reloadHere(); else await load(); } },
    "do-empty": async () => { const o = await post("empty_trash", { confirm: true }); shut(); if (o) { toast(`Trash emptied: ${size(o.bytes)}`); await load(); } },
    open: async (b) => { const o = await swap(() => pjPost({ action: "open", id: b.dataset.id }), (o) => `Opened “${o.project?.name}”`); if (o) close(); },
    archive: async (b) => {
      const p = of(b.dataset.id); if (!p) return;
      if (p.active) { if (!twice(b, "Click again to archive")) return; const o = await swap(() => post("archive", { id: p.id }), () => `“${p.name}” is in the archive`); if (o) show("arch"); }
      else if (await post("archive", { id: p.id })) { toast(`“${p.name}” is in the archive`); await load(); }
    },
    unarchive: async (b) => { if (await pjPost({ action: "unarchive", id: b.dataset.id })) { toast("Back in Open project"); await load(); } },
    delete: async (b) => { if (!twice(b, "Click again to delete")) return; if (await pjPost({ action: "delete", id: b.dataset.id })) { toast(`Deleted. It waits in Trash for ${S.list.trashDays} days`); await load(); } },
    create: async (b) => {
      const from = modal.querySelector("[name=ppfrom]:checked")?.value || "", name = modal.querySelector("[data-name]").value.trim(), template = modal.querySelector("[data-tpl]").value;
      b.textContent = from ? "Copying files…" : "Creating…";
      const o = await swap(() => from ? post("from_inbox", { folder: from, name: name || from, template }) : pjPost({ action: "new", name: name || "Untitled Project", template, open: true }), () => `Created “${name || from || "Untitled Project"}”`);
      if (o) { shut(); show("this"); } else b.textContent = "Create";
    },
    "save-version": async () => { await saveVersionNow(); await load(); },
    restore: async (b) => {
      if (!twice(b, "Click again to restore")) return;
      if (exportBusy()) { toast("Wait for the export to finish before restoring"); return; }
      if (!(await flushSaveForVersion("nothing was restored"))) return;
      const o = await api("/api/versions", { action: "restore", project: S.list.active, version: +b.dataset.v }); if (!o) return;
      runtime.undo.length = 0; runtime.redo.length = 0; await syncFromServer(true);
      toast(`Restored v${o.restored.v}. What was there is kept as v${o.saved.v}`); await load();
    },
  };
  root.addEventListener("click", async (e) => {
    if (e.target === modal) { shut(); return; }
    const v = e.target.closest("[data-view]"); if (v) { show(v.dataset.view); return; }
    const b = e.target.closest("[data-act]"); if (!b || b.disabled) return;
    const calm = ["close", "shut", "play", "play-final", "view", "more-out", ...kit.calm].includes(b.dataset.act);
    if (S.busy && !calm) return;
    if (!calm) S.busy = true;
    try { await ACT[b.dataset.act]?.(b); } catch (x) { console.error(x); toast(x.message || "Something went wrong"); } finally { if (!calm) S.busy = false; }
  });
  root.addEventListener("dblclick", (e) => { const c = e.target.closest("[data-card]"), b = c && !e.target.closest("button") && c.querySelector('[data-act="open"]'); if (b) b.click(); });
  root.addEventListener("input", (e) => { if (e.target.classList.contains("pp-search")) { S.q = e.target.value; render(); } });
  root.addEventListener("change", (e) => { if ("seen" in e.target.dataset) modal.querySelector('[data-act="do-clean"]').disabled = !e.target.checked; });
  root.addEventListener("toggle", (e) => { if (e.target.dataset?.group) S["d_" + e.target.dataset.group] = e.target.open; }, true);
  // files dropped on the panel go to this project's input
  root.addEventListener("dragover", (e) => { if ([...(e.dataTransfer?.types || [])].includes("Files")) { e.preventDefault(); e.stopPropagation(); } });
  root.addEventListener("drop", async (e) => { if (!e.dataTransfer?.files?.length) return; e.preventDefault(); e.stopPropagation(); const l = [...e.dataTransfer.files]; await importFiles(l); await load(); });
  els.fileInput.addEventListener("change", () => { if (S.open) setTimeout(load, 1500); });
  window.addEventListener("keydown", (e) => {
    if (!S.open) return;
    e.stopPropagation();                                   // the editor's shortcuts stay out of it
    if (e.key === "Escape") { e.preventDefault(); if (!modal.hidden) shut(); else if (S.q) { S.q = ""; render(); } else close(); }
    else if ((e.ctrlKey || e.metaKey) && /^[oO]$/.test(e.key)) { e.preventDefault(); close(); }
    else if ((e.ctrlKey || e.metaKey) && /^[sS]$/.test(e.key)) { e.preventDefault(); if (!e.repeat) saveVersionNow().then(load); }
    else if (e.key === "Enter" && !modal.hidden && e.target.matches?.("input[data-name]")) { e.preventDefault(); modal.querySelector('[data-act="create"]')?.click(); }
    else if (kit.key?.(e)) e.preventDefault();
    else if (e.key === "Tab") {                            // the focus stays inside
      const box = modal.hidden ? q(".pp-drawer") : modal, l = [...box.querySelectorAll("button,input,select,textarea,summary,a[href],video")].filter((x) => !x.disabled && x.offsetParent);
      if (!l.length) return; const a = document.activeElement, i = l.indexOf(a);
      if (e.shiftKey ? i <= 0 : i === l.length - 1 || i < 0) { e.preventDefault(); l[e.shiftKey ? l.length - 1 : 0].focus(); }
    }
  }, true);

  kit.shut = shut; kit.twice = twice; kit.toast = toast; kit.load = load; kit.changed = () => self.FableCutProjects.changed(); kit.ACT = ACT;
  self.FableCutPanelKit = kit;
  self.FableCutProjects = {
    open, close, isOpen: () => S.open, get on() { return S.on; },
    changed() { if (S.open && !S.busy) { clearTimeout(S.later); S.later = setTimeout(load, 300); } },
    /** A line for the export dialog when the full footage isn't there any more. */
    async warnExport() { if (!S.on) return; const L = await fetch("/api/containers").then((r) => r.json()).catch(() => null), p = L && L.enabled && L.projects.find((x) => x.active); if (p && p.cleaned) toast("The input of this project was cleaned: this render will have preview quality. " + (p.canRestore ? "Take the files back first: Projects → This project." : "Add the footage again first.")); },
  };
  fetch("/api/containers", { cache: "no-store" }).then((r) => r.ok ? r.json() : null).then((L) => {
    S.on = !!(L && L.enabled); if (!S.on) return;
    let v = null; try { v = sessionStorage.getItem("fc.pp"); sessionStorage.removeItem("fc.pp"); } catch { }
    if (v) { const t0 = Date.now(), go = () => state.connected ? open(v) : Date.now() - t0 < 8000 && setTimeout(go, 200); go(); }
  }).catch(() => { });
})();
