/* FableCut planner-panel — “Future projects” in the projects panel, and the storages under Storage.

   The server side is planner.js and storages.js. Ideas: what the agent proposes, and the microphone for what the
   user wants. Footage: videos no project uses, by topic. Production line: every video from idea to posted.
   My rules: wishes, limits, the house style, and what the agent may do by itself.
   It plugs into projects-panel.js through FableCutPanelKit (views, loaders, actions). */
(function () {
  "use strict";
  const K = self.FableCutPanelKit; if (!K) return;
  const { S, E, U, btn, api, size, day, files, ask, shut, toast, twice, ico, ACT } = K;
  const N = { on: false, d: null, st: null, tab: "ideas", sp: { mode: "idle", text: "", voice: false, kind: "want" }, ans: {}, rec: null, add: null, later: 0 };
  const post = (action, o = {}) => api("/api/planner", { action, ...o }, true), store = (action, o = {}) => api("/api/storages", { action, ...o }, true);
  const dur = (s) => s >= 3600 ? `${Math.floor(s / 3600)} h ${Math.round(s % 3600 / 60)} min` : `${Math.floor(Math.round(s) / 60)}:${String(Math.round(s) % 60).padStart(2, "0")}`;
  const many = (n, a) => `${n} ${a}${n === 1 ? "" : "s"}`;
  const img = (c) => c.thumb ? `<img src="/api/planner/file?id=${U(c.id)}&what=thumb" alt="" loading="lazy">` : '<span class="pp-noshot"></span>';
  /** A picture that plays its clip. */
  const shot = (c, act, data, more = 0) => `<button type="button" class="pp-th" data-act="${act}" ${data} aria-label="Play ${E(c.role || c.desc || c.name)}">${img(c)}<i>▶</i>${more ? `<em>+${more}</em>` : ""}</button>`;
  const strip = (l, n, from) => { const x = l.map((c, k) => [c, k]).filter(([c]) => c.thumb).slice(0, n); return `<div class="pp-strip">${x.map(([c, k], j) => shot(c, "nwatch", `${from} data-n="${k}"`, j === x.length - 1 ? l.length - x.length : 0)).join("")}</div>`; };
  const dates = (a, b) => { const x = day(a), y = day(b); return x === y ? x : `${x} to ${y}`; };
  const KINDS = { want: "What I want", never: "Never use", style: "How to edit" };

  /** Put the view in place; what is being typed keeps its text and the cursor. */
  function put(html) {
    const f = document.activeElement, key = f && K.body.contains(f) && f.dataset.key, a = key ? [f.selectionStart, f.selectionEnd] : null;
    K.put(html);
    if (key && document.activeElement?.dataset?.key !== key) { const n = K.body.querySelector(`[data-key="${CSS.escape(key)}"]`); if (n) { n.focus({ preventScroll: true }); try { n.setSelectionRange(...a); } catch { } } }
  }

  /* ── Future projects ── */
  const tabs = (d) => `<div class="pp-tabs" role="tablist">${[["ideas", "Ideas", d.ideas.filter((i) => i.status === "new").length], ["foot", "Footage", d.count.clips], ["line", "Production line", ""], ["rules", "My rules", ""]].map(([k, t, n]) => `<button type="button" role="tab" class="pp-tab" aria-selected="${N.tab === k}" data-act="ntab" data-tab="${k}">${t}${n === "" ? "" : `<b>${n}</b>`}</button>`).join("")}</div>`;
  function view() {
    const d = N.d; if (!d) { K.head("Future projects", "Loading…"); put(""); return; }
    const c = d.count, sub = `${files(c.files)} outside projects${c.copies ? `: ${c.clips} different, ${c.copies} exact cop${c.copies === 1 ? "y" : "ies"}` : ""}${d.last.scan ? " · looked through " + K.when(d.last.scan) : ""}`;
    K.head("Future projects", sub, btn("nagain", d.scanning || d.agent.now ? "Looking…" : "Look again", d.scanning || d.agent.now ? "disabled" : ""));
    put(tabs(d) + note(d) + ({ ideas, foot, line, rules })[N.tab](d));
  }
  /** What the agent is doing, or why it isn't. */
  function note(d) {
    const a = d.agent, q = a.queue, gone = d.sources.filter((s) => !s.ok);
    const out = [];
    if (a.missing) out.push('<div class="pp-warn">The agent needs Claude Code on this server, and it isn\'t installed.</div>');
    else if (a.ok === false) out.push(`<div class="pp-warn"><b>The agent is signed out.</b> Sign in once in the server's terminal: <code>claude auth login</code>. ${q.look ? `${many(q.look, "clip")} wait for it.` : "Your requests wait for it."}</div>`);
    else if (a.now) out.push(`<div class="pp-info"><i></i>${{ look: "Looking at " + E(a.now.about) + (q.look > 12 ? ` of ${q.look}` : ""), ideas: "Thinking about " + E(a.now.about), draft: `Making the draft “${E(a.now.about)}”` }[a.now.kind]}…</div>`);
    else if (d.last.error) out.push(`<div class="pp-warn">The agent stopped: ${E(d.last.error.why)}. ${a.paused ? `It tries again after ${new Date(a.paused).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}, or press Look again.` : ""}</div>`);
    if (q.frames && !a.missing) out.push(`<div class="pp-info"><i></i>Taking pictures of ${many(q.frames, "new clip")}…</div>`);
    if (!d.sources.length) out.push(`<div class="pp-warn">No storage gives footage yet. ${btn("view", "Add one", 'data-to="disk"', "s")}</div>`);
    for (const s of gone) out.push(`<div class="pp-warn">“${E(s.name)}” isn't connected now.</div>`);
    return out.join("");
  }
  function speak(d) {
    const s = N.sp, text = s.mode === "text", mic = `<button type="button" class="pp-mic${s.mode === "rec" ? " rec" : ""}" data-act="nmic" aria-label="${s.mode === "rec" ? "Stop" : "Speak"}" ${d.hear && s.mode !== "wait" ? "" : "disabled"}>${ico(s.mode === "rec" ? "stop" : "mic")}</button>`;
    const t = { idle: ["Say what video you want", d.hear ? "Speak Ukrainian or English. This server writes it down itself" : "Type it: speech isn't set up on this server"], rec: ["Listening…", "Press again when done"], wait: ["Writing it down…", "A few seconds"], text: [s.voice ? "Is this right?" : "What video do you want?", "Correct the text if needed, then press Add"] }[s.mode];
    return `<div class="pp-speak">${mic}<div><b>${t[0]}</b><small>${t[1]}</small>${text ? `<textarea data-key="speak" rows="3" maxlength="1200" aria-label="Your request">${E(s.text)}</textarea><select data-key="kind" aria-label="Kind">${Object.entries(KINDS).map(([k, v]) => `<option value="${k}" ${s.kind === k ? "selected" : ""}>${v}</option>`).join("")}</select>` : ""}</div>${text ? `<span class="pp-col">${btn("nadd", "Add", "", "pri")}${btn("ncancel", "Cancel")}</span>` : btn("ntype", "Type", s.mode === "idle" ? "" : "disabled")}</div>`;
  }
  function ideaCard(i) {
    const busy = i.status === "making", lost = i.clips.filter((c) => c.gone).length, sec = i.clips.reduce((n, c) => n + (c.sec || 0), 0), shots = i.clips.map((c) => c.shot).filter(Boolean), id = `data-id="${i.id}"`;
    return `<article class="pp-idea${busy ? " taken" : ""}"><div class="pp-ih">${strip(i.clips.filter((c) => !c.gone), 3, id)}<div><h3>${E(i.title)}</h3><p>${many(i.clips.length, "clip")} · ${dur(sec)} of footage${shots.length ? " · " + dates(Math.min(...shots), Math.max(...shots)) : ""}</p><p class="why">${E(i.why)}${i.source ? ` Source: <a href="${E(i.source.url)}" target="_blank" rel="noopener noreferrer">${E(i.source.title)}</a>` : ""}</p>
      <div class="pp-shots">${i.have.map((x) => `<span>${E(x)}</span>`).join("")}${i.missing.map((x) => `<span class="no">Missing: ${E(x)}</span>`).join("")}</div></div></div>
      ${i.status === "failed" ? `<div class="pp-warn">The draft didn't work out: ${E(i.error || "")}</div>` : ""}${lost ? `<div class="pp-warn">${many(lost, "clip")} of it ${lost === 1 ? "is" : "are"} used elsewhere or gone now.</div>` : ""}
      ${i.question && !busy ? `<label class="pp-warn pp-q"><span>Needs your answer: ${E(i.question)}</span><input data-key="ans-${i.id}" data-ans="${i.id}" maxlength="600" value="${E(N.ans[i.id] ?? i.answer)}" placeholder="Type the answer, or leave it empty"></label>` : ""}
      <div class="pp-vars">${i.variants.map((v, k) => `<button type="button" class="pp-var${k === i.pick ? " on" : ""}" data-act="npick" ${id} data-n="${k}" aria-pressed="${k === i.pick}" ${busy ? "disabled" : ""}><b>${E(v.name)}</b><small>${E(v.plan)} · ${v.sec} s</small></button>`).join("")}</div>
      <div class="pp-if">${busy ? `<span class="pp-tag ok">On the line: “${E(i.variants[i.pick].name)}”</span><span class="sp"></span>${btn("ntab", "Show", 'data-tab="line"', "s")}` : `${btn("nmake", i.status === "failed" ? "Try again" : "Make this video", id, "pri")}${btn("nlater", "Later", id)}${btn("nno", "Not this", id)}<span class="sp"></span>${btn("nclips", "Clips", id)}`}</div></article>`;
  }
  function ideas(d) {
    const l = d.ideas.filter((i) => ["new", "making", "failed"].includes(i.status)), later = d.ideas.filter((i) => i.status === "later");
    const wish = d.rules.filter((r) => r.kind === "want" && (r.pending || (r.tried && !r.found && Date.now() - r.tried < 7 * 864e5))).map((r) => `<article class="pp-idea"><h3>Your request</h3><p>${E(r.text)}</p><div class="pp-shots"><span class="no">${r.pending ? (d.agent.ok ? "Looking for clips…" : "Waits for the agent") : "No footage fits yet. It is tried again when new clips come"}</span></div></article>`).join("");
    return speak(d) + wish + (l.map(ideaCard).join("") || (wish ? "" : `<p class="pp-empty">${d.agent.ok ? "No ideas are waiting. Say what you want, or press Look again" : "Ideas appear here once the agent has looked at the footage"}</p>`)) +
      (later.length ? `<details class="pp-later"${N.later ? " open" : ""} data-later><summary>Later (${later.length})</summary>${later.map((i) => `<div class="pp-rule"><div><b>${E(i.title)}</b><small>${E(i.why)}</small></div>${btn("nback", "Bring back", `data-id="${i.id}"`, "s")}</div>`).join("")}</details>` : "");
  }
  const GROUP = { held: ["Held back", "may show what your rules keep secret", "Review", '<span class="pp-tag warn">Held</span>'], hidden: ["Not for the channel", "private or off topic. Never used and never described", "Check", '<span class="pp-tag cl">Hidden</span>'], unsure: ["Not sure", "the agent asks you", "Sort", ""], new: ["New", "waiting for the agent to look", "Show", ""] };
  function foot(d) {
    const film = d.ideas.filter((i) => i.status === "new" && i.missing.length), order = (g) => g.use === "ok" ? 0 : ["new", "unsure", "held", "hidden"].indexOf(g.use) + 1;
    return (film.length ? `<div class="pp-info col"><b>To film</b>${film.flatMap((i) => i.missing.map((m) => `<small>${E(m)} <span class="pp-dim">for “${E(i.title)}”</span></small>`)).join("")}</div>` : "") +
      ([...d.groups].sort((a, b) => order(a) - order(b) || b.clips.length - a.clips.length).map((g) => {
        const x = GROUP[g.use], n = g.clips.length;
        return `<div class="pp-grp">${x && g.use !== "new" ? '<div class="pp-lock">✕</div>' : strip(g.clips, 2, `data-key2="${E(g.key)}"`)}<div><b>${E(x ? x[0] : g.topic)}</b><small>${many(n, "clip")} · ${x ? x[1] : `${dur(g.sec)} · ${dates(g.from, g.to)}${g.blur ? ` · ${g.blur} need${g.blur === 1 ? "s" : ""} a blur` : ""}`}</small></div><div class="pp-acts">${x ? x[3] : g.ideas ? '<span class="pp-tag ok">In an idea</span>' : '<span class="pp-tag ed">Free</span>'}${btn("ngroup", x ? x[2] : "Show", `data-key2="${E(g.key)}"`, "s")}</div></div>`;
      }).join("") || '<p class="pp-empty">Every video is used in a project already</p>');
  }
  const stage = (p) => p.posted ? 4 : p.status === "final" || p.status === "cleaned" ? 3 : (p.stage || (p.output.files ? "review" : "draft")) === "review" ? 2 : 1;
  function line(d) {
    const cols = [[], [], [], [], []], job = (b, s, acts, you) => `<div class="pp-job${you ? " you" : ""}"><b>${E(b)}</b><small>${s}</small>${acts ? `<div class="pp-acts">${acts}</div>` : ""}</div>`;
    for (const i of d.ideas) {
      const id = `data-id="${i.id}"`;
      if (i.status === "new") cols[0].push(job(i.title, i.question && !i.answer ? "1 question for you" : i.missing.length ? many(i.missing.length, "shot") + " missing" : many(i.variants.length, "option"), btn("ntab", i.question && !i.answer ? "Answer" : "Choose", 'data-tab="ideas"', "s"), !i.missing.length || i.question));
      if (i.status === "making") cols[1].push(job(i.title, `${E(i.variants[i.pick].name)} · ${d.agent.now?.kind === "draft" && d.agent.now.about === i.title ? "making the draft" : d.agent.ok ? "in the queue" : "waits for the agent"}`, d.agent.now?.about === i.title ? "" : btn("nback", "Take back", id, "s")));
      if (i.status === "failed") cols[1].push(job(i.title, "Didn't work out: " + E(i.error || ""), btn("nmake", "Try again", id, "s") + btn("nback", "Take back", id, "s"), true));
    }
    for (const p of S.list.projects) {
      const k = stage(p), id = `data-id="${p.id}"`; if (p.archived && k !== 4) continue;
      const open = p.active ? '<span class="pp-dim">Open now</span>' : p.archived ? "" : btn("open", "Open", id, "s"), notes = p.notes ? btn("nnotes", "Notes", id, "s") : "";
      cols[k].push(job(p.name, [`${pjFmtDur(p.duration)}`, p.output.files && k < 3 ? many(p.output.files, "render") : "", k === 4 ? "posted " + day(p.posted) : "", p.archived ? "archived" : ""].filter(Boolean).join(" · "),
        [open, notes, k === 1 ? btn("nstage", "To review", id + ' data-to="review"', "s") : "", k === 2 ? btn("nstage", "Back to draft", id + ' data-to="draft"', "s") : "", k === 3 && p.final && !p.stored ? btn("play", "▶", `${id} data-name="${E(p.final)}" aria-label="Play the final"`, "s") : "", k === 3 ? btn("nposted", "I posted it", id, "s") : "", k === 4 && !p.archived ? btn("archive", "Archive", id, "s") : "", k === 4 ? btn("nposted", "Undo", id + ' data-off="1"', "s") : ""].join(""), k === 2));
    }
    return `<div class="pp-line">${[["1. Idea", "The agent proposes, you choose"], ["2. Draft", "Being edited"], ["3. Your review", "Watch, correct, export"], ["4. Final", "Marked final, ready to post"], ["5. Posted", "Then archive it"]].map(([a, b], k) => `<div class="pp-lane"><h4>${a}</h4><small>${b}</small>${cols[k].join("")}</div>`).join("")}</div>`;
  }
  const sw = (k, on, t, s) => `<div class="pp-rule"><div><b>${t}</b><small>${s}</small></div><button type="button" class="pp-sw" role="switch" aria-checked="${!!on}" aria-label="${t}" data-act="nset" data-k="${k}"></button></div>`;
  const pick = (k, v, l) => `<select data-set="${k}" aria-label="${k}">${l.map(([a, b]) => `<option value="${a}" ${String(v) === String(a) ? "selected" : ""}>${b}</option>`).join("")}</select>`;
  function rules(d) {
    const part = (k) => { const l = d.rules.filter((r) => r.kind === k); return `<h2 class="pp-sec">${KINDS[k]}</h2>${l.map((r) => `<div class="pp-rule"><div><b>${E(r.text)}</b><small>${r.voice ? "Said" : "Written"} ${day(r.at)}</small></div>${btn("nrule", "Edit", `data-id="${r.id}"`, "s")}</div>`).join("") || '<p class="pp-empty">Nothing yet</p>'}`; };
    const M = [["haiku", "Haiku, lightest"], ["sonnet", "Sonnet"], ["opus", "Opus, strongest"]];
    return speak(d) + part("want") + part("never") + part("style") + `<h2 class="pp-sec">The agent may do by itself</h2>${sw("look", d.auto.look, "Look through new files", "Soon after they are uploaded. Exact copies are skipped")}${sw("ideas", d.auto.ideas, "Propose ideas", "Once a day, when there is new footage. With three ways to make each")}${sw("news", d.auto.news, "Look for reasons in the news", "Searches the web in general words, and links the source")}${sw("draft", d.auto.draft, "Make a draft without asking", "Off: it waits for “Make this video”")}
      <div class="pp-rule"><div><b>Ideas a day</b><small>It also stops while nine ideas wait for you</small></div>${pick("perDay", d.perDay, [1, 2, 3, 4, 5, 6].map((n) => [n, n]))}</div>
      <div class="pp-rule"><div><b>Model for looking at clips</b><small>Uses the limits of your Claude plan</small></div>${pick("lookModel", d.lookModel, M)}</div><div class="pp-rule"><div><b>Model for ideas and drafts</b><small>Runs less often, needs better judgement</small></div>${pick("thinkModel", d.thinkModel, M)}</div>
      <div class="pp-rule"><div><b>Always yours</b><small>Mark final, publish, clean input, delete</small></div><span class="pp-tag ok">Locked</span></div>`;
  }

  /* ── the microphone ── */
  async function mic() {
    const s = N.sp; if (N.rec) { N.rec.stop(); return; }
    if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) { toast("The browser gives the microphone only to a secure address. REC in the editor explains how to allow it"); return; }
    let stream; try { stream = await navigator.mediaDevices.getUserMedia({ audio: true }); } catch { toast("The microphone isn't available. Allow it in the browser's address bar"); return; }
    const parts = [], rec = N.rec = new MediaRecorder(stream), end = setTimeout(() => rec.state === "recording" && rec.stop(), 120000), before = s.mode === "text" ? s.text : "";
    rec.ondataavailable = (e) => { if (e.data.size) parts.push(e.data); };
    rec.onstop = async () => {
      clearTimeout(end); stream.getTracks().forEach((t) => t.stop()); N.rec = null;
      if (N.drop) { N.drop = false; s.mode = "idle"; return; }
      s.mode = "wait"; draw();
      try { const r = await fetch("/api/planner/hear", { method: "POST", body: new Blob(parts, { type: rec.mimeType }) }), o = await r.json().catch(() => ({})); if (!r.ok) toast(o.error || "It could not be written down"); else if (!o.text) toast("No speech was heard. Check the microphone"); else { s.text = (before ? before + " " : "") + o.text; s.voice = true; } } catch { toast("The editor server did not answer"); }
      s.mode = s.text ? "text" : "idle"; draw();
    };
    rec.start(); s.mode = "rec"; draw();
  }
  function draw() { if (S.open && S.view === "next") view(); }

  /* ── dialogs ── */
  function clipsDialog(title, sub, l, foot, checked) {
    ask(`<h2>${title}</h2><p>${sub}</p><div class="pp-clips">${l.map((c) => `<label class="pp-clip"><input type="checkbox" value="${c.id}" ${checked ? "checked" : ""}>${shot(c, "nplay", `data-id="${c.id}"`)}<span><b>${E(c.role || c.desc || c.name)}</b><small>${c.sec ? dur(c.sec) + " · " : ""}${day(c.shot)}${c.role && c.desc ? "<br>" + E(c.desc) : ""}${c.why ? "<br>" + E(c.why) : ""}${c.private ? "<br>To blur: " + E(c.private) : ""}</small></span></label>`).join("")}</div><div class="pp-stage" hidden><video controls playsinline></video><span>Preparing the clip…</span></div><div class="pp-foot">${foot}</div>`);
    K.modal.firstChild.classList.add("wide");
  }
  /** Put a clip on a stage. The first time the server may need a few seconds to make its light copy. */
  function screen(box, c, next) {
    const v = box.querySelector("video"), src = `/api/planner/file?id=${U(c.id)}&what=`;
    box.hidden = false; box.className = "pp-stage wait" + (c.wide ? " wide" : ""); box.lastChild.textContent = "Preparing the clip…";
    v.onloadeddata = () => box.classList.remove("wait"); v.onended = next || null;
    v.onerror = () => { if (v.getAttribute("src")) { box.classList.add("wait"); box.lastChild.textContent = "This clip could not be shown"; } };
    v.poster = src + "thumb"; v.src = src + "video"; v.play().catch(() => { });
  }
  /** Watch clips one after another. */
  function watch(title, l, n) {
    ask(`<div class="pp-watch"><div class="pp-stage"><video controls playsinline></video><span></span></div><div class="pp-about"><h2>${title}</h2><p data-num aria-live="polite"></p><p data-about></p><div class="pp-reel">${l.map((c, k) => shot(c, "nstep", `data-to="${k}"`)).join("")}</div><div class="pp-foot">${btn("nstep", "Previous", 'data-by="-1"')}${btn("nstep", "Next", 'data-by="1"')}${btn("shut", "Close")}</div></div></div>`);
    K.modal.firstChild.classList.add("watch"); N.reel = { l, n: 0 }; step(n);
  }
  function step(n) {
    const { l } = N.reel, c = l[n], m = K.modal; if (!c || !m.querySelector(".pp-watch")) return; N.reel.n = n;
    m.querySelector("[data-num]").textContent = [`Clip ${n + 1} of ${l.length}`, c.sec ? dur(c.sec) : "", day(c.shot)].filter(Boolean).join(" · ");
    m.querySelector("[data-about]").textContent = [c.role, c.desc, c.private ? "To blur: " + c.private : ""].filter(Boolean).join(". ");
    m.querySelectorAll(".pp-reel button").forEach((b, k) => { b.setAttribute("aria-current", k === n); if (k === n) b.scrollIntoView({ block: "nearest", inline: "nearest" }); });
    for (const [by, off] of [[-1, n === 0], [1, n === l.length - 1]]) m.querySelector(`[data-by="${by}"]`).disabled = off;
    screen(m.querySelector(".pp-stage"), c, () => step(N.reel.n + 1));
  }
  const chosen = () => [...K.modal.querySelectorAll(".pp-clip input:checked")].map((x) => x.value);
  function ruleDialog(r) { ask(`<h2>Rule</h2><label class="pp-f"><span>Text</span><textarea data-rule rows="5" maxlength="1200" autofocus>${E(r.text)}</textarea></label><label class="pp-f"><span>Kind</span><select data-rkind>${Object.entries(KINDS).map(([k, v]) => `<option value="${k}" ${r.kind === k ? "selected" : ""}>${v}</option>`).join("")}</select></label><div class="pp-foot">${btn("nunrule", "Remove", `data-id="${r.id}"`)}${btn("shut", "Cancel")}${btn("nsaverule", "Save", `data-id="${r.id}"`, "pri")}</div>`); }

  /* ── storages ── */
  const ROLE = { footage: ["New footage", "ok"], archive: ["Archive", "ed"], backup: ["Backup", "ed"] };
  const jobText = (j) => `${{ move: "Moving a project", back: "Bringing a project back", backup: "Copying projects" }[j.kind]} · ${Math.round(j.part * 100)}%`;
  function disk() {
    const o = N.st; if (!o) return "";
    const j = o.job, L = S.list;
    return `<div class="pp-sech"><h2 class="pp-sec">Connected</h2>${btn("sadd", "+ Add storage", "", "pri s")}</div>
      <div class="pp-st">${ico("disk")}<div><b>Server disk</b><small>Local · open projects${L.disk ? ` · ${size(L.disk.free)} free of ${size(L.disk.total)}` : ""}</small></div><div class="pp-acts"><span class="pp-tag ed">Projects</span></div></div>
      ${o.storages.map((s) => `<div class="pp-st">${ico(s.kind === "local" ? "grid" : "disk")}<div><b>${E(s.name)}</b><small>${E(s.kindName)}${s.role === "footage" ? " · read only" : ""}${s.free ? ` · ${size(s.free.free)} free` : ""}${s.copied ? " · copied " + K.when(s.copied) : ""}</small>${s.ok ? "" : s.error === "connecting" ? "<small>Connecting…</small>" : `<small class="bad">${E(s.error)}</small>`}${j && j.storage === s.id && j.state === "running" ? `<small>${jobText(j)}</small><div class="pp-bar"><i style="width:${Math.round(j.part * 100)}%"></i></div>` : j && j.storage === s.id && j.state === "failed" ? `<small class="bad">Didn't work: ${E(j.error)}</small>` : ""}</div><div class="pp-acts"><span class="pp-tag ${ROLE[s.role][1]}">${ROLE[s.role][0]}</span>${s.role === "backup" ? btn("sbackup", "Back up now", `data-id="${s.id}" ${j && j.state === "running" ? "disabled" : ""}`, "s") : ""}${s.fixed ? "" : btn("sset", "Settings", `data-id="${s.id}"`, "s")}</div></div>`).join("")}<h2 class="pp-sec">Space on the server</h2>`;
  }
  const FORM = {
    smb: ["Shared folder", "Windows PC or NAS", ["\\\\my-pc\\Video", "User", "Password"]], sftp: ["SFTP", "Linux server", ["server.example/folder", "User", "Password"]], webdav: ["Nextcloud", "or any WebDAV", ["https://cloud.example.com", "User", "App password"]],
    drive: ["Google Drive", "sign in yourself", null], s3: ["S3", "cloud bucket", ["https://s3.example.com/bucket", "Access key", "Secret key"]], local: ["Local folder", "or a USB disk", ["/mnt/disk/Video"]],
  };
  const uses = (now) => [["archive", "Archive: finished projects move there"], ["footage", "New footage: the agent looks there, read only"], ["backup", "Backup: a second copy, every night"]].map(([k, t]) => `<option value="${k}" ${now === k ? "selected" : ""}>${t}</option>`).join("");
  function addDialog() {
    const a = N.add, f = FORM[a.kind], away = a.kind !== "local" && !N.st.rclone;
    ask(`<h2>Add storage</h2><p>The server connects to it. Nothing is deleted there</p><div class="pp-kinds">${Object.entries(FORM).map(([k, v]) => `<button type="button" class="${k === a.kind ? "on" : ""}" data-act="skind" data-kind="${k}" aria-pressed="${k === a.kind}">${v[0]}<small>${v[1]}</small></button>`).join("")}</div>
      ${away ? '<div class="pp-warn">Remote storages need the rclone program on this server, and it isn\'t installed yet.</div>' : ""}
      ${f[2] ? `<label class="pp-f"><span>${a.kind === "local" ? "Folder on this server" : "Address"}</span><input data-s="address" value="${E(a.address)}" placeholder="${E(f[2][0])}" spellcheck="false" autocomplete="off"></label>` : `<p>On a computer with a browser and rclone run <code>rclone authorize "drive"</code>, sign in to Google there, and paste the line it prints.</p><label class="pp-f"><span>The line, from { to }</span><textarea data-s="token" rows="3" spellcheck="false" autocomplete="off"></textarea></label><label class="pp-f"><span>Folder in Drive, or empty for all</span><input data-s="address" value="${E(a.address)}" spellcheck="false"></label>`}
      ${f[2]?.[1] ? `<div class="pp-two"><label class="pp-f"><span>${f[2][1]}</span><input data-s="user" value="${E(a.user)}" autocomplete="off" spellcheck="false"></label><label class="pp-f"><span>${f[2][2]}, kept only on the server</span><input data-s="password" type="password" autocomplete="new-password"></label></div>` : ""}
      <div class="pp-two"><label class="pp-f"><span>Use it for</span><select data-s="role">${uses(a.role)}</select></label><label class="pp-f"><span>Name</span><input data-s="name" value="${E(a.name)}" maxlength="60" placeholder="${E(f[0])}"></label></div>
      <div class="pp-foot"><span class="pp-dim" data-said></span>${btn("shut", "Cancel")}${btn("stest", "Test", away ? "disabled" : "")}${btn("sconnect", "Connect", away ? "disabled" : "", "pri")}</div>`);
  }
  /** An SSH server the editor meets for the first time: the user compares its key, then the same button goes on. */
  function askKey(o, act) {
    if (!o?.confirm) return false; const m = K.modal, c = o.confirm; m.querySelector(".pp-key")?.remove();
    m.querySelector(".pp-foot").insertAdjacentHTML("beforebegin", `<div class="pp-warn pp-key" role="alert"><b>Is this your server?</b> ${E(c.host)} shows ${c.keys.length > 1 ? "these keys. Every line" : "this key. It"} must match what the server itself prints. Your password hasn't been sent yet.${c.keys.map((k) => `<code>${E(k.type)} ${E(k.print)}</code>`).join("")}<div class="pp-foot">${btn("skey", "Yes, it matches", `data-key="${E(c.id)}" data-then="${act}"`, "pri s")}</div></div>`);
    m.querySelector(".pp-key").scrollIntoView({ block: "nearest" }); return true;
  }
  const form = () => { for (const x of K.modal.querySelectorAll("[data-s]")) N.add[x.dataset.s] = x.value; return { ...N.add }; };
  /** Buttons of an archived project: to an archive storage and back. */
  function archActs(p) {
    const o = N.st; if (!o) return null; const j = o.job, id = `data-id="${p.id}"`;
    if (j && j.id === p.id && j.state === "running") return `<span class="pp-dim">${jobText(j)}</span>`;
    if (p.stored) { const s = o.storages.find((x) => x.id === p.stored.storage); return `<span class="pp-tag ed">On ${E(s ? s.name : "another storage")}</span>${btn("sback", "Bring back", id, "s")}`; }
    return o.storages.some((s) => s.role === "archive") ? btn("smove", "Move to storage", id, "s") : null;
  }

  Object.assign(ACT, {
    ntab: (b) => { N.tab = b.dataset.tab; K.body.scrollTop = 0; view(); },
    nagain: async () => { if (await post("again")) await K.load(); },
    nmic: mic,
    ntype: () => { Object.assign(N.sp, { mode: "text", voice: false }); draw(); K.body.querySelector('[data-key="speak"]')?.focus(); },
    ncancel: () => { N.sp = { mode: "idle", text: "", voice: false, kind: "want" }; draw(); },
    nadd: async () => { const s = N.sp; if (!s.text.trim()) { toast("Say or type something first"); return; } if (await post("rule", { text: s.text, voice: s.voice, kind: s.kind })) { toast(s.kind === "want" ? "Added. The agent looks for footage for it" : "Added to My rules"); ACT.ncancel(); await K.load(); } },
    npick: async (b) => { const i = N.d.ideas.find((x) => x.id === b.dataset.id); i.pick = +b.dataset.n; view(); await post("pick", { id: i.id, variant: i.pick }); },
    nmake: async (b) => { const id = b.dataset.id; if (await post("make", { id, ...(id in N.ans ? { answer: N.ans[id] } : {}) })) { delete N.ans[id]; toast(N.d.agent.ok ? "On the line. The draft appears in Your review" : "On the line. It waits until the agent is signed in"); await K.load(); } },
    nlater: async (b) => { if (await post("later", { id: b.dataset.id })) await K.load(); },
    nback: async (b) => { if (await post("back", { id: b.dataset.id })) await K.load(); },
    nno: (b) => { ask(`<h2>Why not?</h2><p>The agent learns from it</p><div class="pp-reasons">${["Boring", "Bad footage", "Not for the channel", "Already done"].map((x) => btn("nwhy", x, `data-id="${b.dataset.id}" data-why="${x}"`)).join("")}</div><label class="pp-f"><span>Or in your words</span><input data-whytext maxlength="120"></label><div class="pp-foot">${btn("shut", "Keep it")}${btn("nwhy", "Remove", `data-id="${b.dataset.id}" data-why=""`, "red")}</div>`); },
    nwhy: async (b) => { const reason = b.dataset.why || K.modal.querySelector("[data-whytext]").value; if (await post("no", { id: b.dataset.id, reason })) { shut(); await K.load(); } },
    nclips: (b) => { const i = N.d.ideas.find((x) => x.id === b.dataset.id); clipsDialog(E(i.title), "The agent picked these. Take out what you don't like", i.clips.filter((c) => !c.gone), btn("shut", "Cancel") + btn("nkeep", "Save", `data-id="${i.id}"`, "pri"), true); },
    nkeep: async (b) => { if (await post("clips", { id: b.dataset.id, keep: chosen() })) { shut(); await K.load(); } },
    ngroup: (b) => { const g = N.d.groups.find((x) => x.key === b.dataset.key2); if (!g) return; const x = GROUP[g.use]; clipsDialog(E(x ? x[0] : g.topic), "Tick clips, then choose where they belong", g.clips, btn("shut", "Close") + [["hidden", "Hide"], ["held", "Hold back"], ["ok", "Use"]].filter(([k]) => k !== g.use).map(([k, t]) => btn("nuse", t, `data-use="${k}"`, k === "ok" ? "pri" : "")).join("")); },
    nuse: async (b) => { const clips = chosen(); if (!clips.length) { toast("Tick some clips first"); return; } if (await post("use", { clips, use: b.dataset.use })) { shut(); await K.load(); } },
    nplay: (b) => { const id = b.dataset.id, c = [...N.d.groups.flatMap((g) => g.clips), ...N.d.ideas.flatMap((i) => i.clips)].find((x) => x.id === id) || { id }, box = K.modal.querySelector(".pp-stage"); screen(box, c); box.scrollIntoView({ block: "nearest" }); },
    nwatch: (b) => { const i = N.d.ideas.find((x) => x.id === b.dataset.id), g = !i && N.d.groups.find((x) => x.key === b.dataset.key2); if (i) watch(E(i.title), i.clips.filter((c) => !c.gone), +b.dataset.n); else if (g) watch(E(GROUP[g.use]?.[0] || g.topic), g.clips, +b.dataset.n); },
    nstep: (b) => step(b.dataset.to ? +b.dataset.to : N.reel.n + +b.dataset.by),
    nnotes: (b) => { const p = K.of(b.dataset.id); ask(`<h2>${E(p.name)}</h2><p class="pp-notes">${E(p.notes)}</p><div class="pp-foot">${btn("shut", "Close")}</div>`); },
    nstage: async (b) => { if (await post("stage", { id: b.dataset.id, stage: b.dataset.to })) await K.load(); },
    nposted: async (b) => { if (await post("posted", { id: b.dataset.id, on: !b.dataset.off })) await K.load(); },
    nset: async (b) => { if (await post("set", { [b.dataset.k]: b.getAttribute("aria-checked") !== "true" })) await K.load(); },
    nrule: (b) => ruleDialog(N.d.rules.find((r) => r.id === b.dataset.id)),
    nsaverule: async (b) => { if (await post("rule", { id: b.dataset.id, text: K.modal.querySelector("[data-rule]").value, kind: K.modal.querySelector("[data-rkind]").value })) { shut(); await K.load(); } },
    nunrule: async (b) => { if (!twice(b, "Click again to remove")) return; if (await post("unrule", { id: b.dataset.id })) { shut(); await K.load(); } },
    sadd: () => { N.add = { kind: N.st.rclone ? "smb" : "local", address: "", user: "", password: "", token: "", name: "", role: "archive" }; addDialog(); },
    skind: (b) => { form(); Object.assign(N.add, { kind: b.dataset.kind, address: "", password: "", token: "" }); addDialog(); },
    stest: async (b) => { const say = K.modal.querySelector("[data-said]"); say.textContent = "Testing…"; b.disabled = true; const o = await store("test", form()); if (say.isConnected) { say.textContent = askKey(o, "stest") || !o ? "" : "It works"; b.disabled = false; } },
    skey: (b) => { N.add.hostkey = b.dataset.key; const t = K.modal.querySelector(`[data-act="${b.dataset.then}"]`); b.closest(".pp-key").remove(); setTimeout(() => t.click()); },
    sconnect: async (b) => { b.textContent = "Connecting…"; b.disabled = true; const o = await store("add", form()); if (o && !o.confirm) { N.add = null; shut(); toast(`“${o.name}” is connected`); await K.load(); } else if (b.isConnected) { askKey(o, "sconnect"); b.textContent = "Connect"; b.disabled = false; } },
    sset: (b) => { const s = N.st.storages.find((x) => x.id === b.dataset.id); ask(`<h2>${E(s.name)}</h2><p>${E(s.kindName)}${s.address ? " · " + E(s.address) : ""}</p><label class="pp-f"><span>Name</span><input data-sname value="${E(s.name)}" maxlength="60"></label><label class="pp-f"><span>Use it for</span><select data-srole>${uses(s.role)}</select></label><p>Disconnecting leaves every file there as it is.</p><div class="pp-foot">${btn("sremove", "Disconnect", `data-id="${s.id}"`)}${btn("shut", "Cancel")}${btn("srename", "Save", `data-id="${s.id}"`, "pri")}</div>`); },
    srename: async (b) => { if (await store("change", { id: b.dataset.id, name: K.modal.querySelector("[data-sname]").value, role: K.modal.querySelector("[data-srole]").value })) { shut(); await K.load(); } },
    sremove: async (b) => { if (!twice(b, "Click again to disconnect")) return; if (await store("remove", { id: b.dataset.id })) { shut(); await K.load(); } },
    sbackup: async (b) => { if (await store("backup", { id: b.dataset.id })) await K.load(); },
    smove: (b) => { const p = K.of(b.dataset.id), l = N.st.storages.filter((s) => s.role === "archive"); ask(`<h2>Move “${E(p.name)}” to storage?</h2><p>Its Input and Output (${size(p.input.bytes + p.output.bytes)}) are copied and compared there first. Then the files here wait in Trash for ${S.list.trashDays} days. The project stays in this list, and Bring back returns it.</p><div class="pp-picks">${l.map((s, k) => `<label class="pp-pick"><input type="radio" name="ppto" value="${s.id}" ${k ? "" : "checked"}><span><b>${E(s.name)}</b><small>${E(s.kindName)}${s.free ? ` · ${size(s.free.free)} free` : ""}</small></span></label>`).join("")}</div><div class="pp-foot">${btn("shut", "Cancel")}${btn("sdomove", "Move", `data-id="${p.id}"`, "pri")}</div>`); },
    sdomove: async (b) => { const id = K.modal.querySelector("[name=ppto]:checked").value; if (await store("move", { project: b.dataset.id, id })) { shut(); await K.load(); } },
    sback: async (b) => { if (await store("bring_back", { project: b.dataset.id })) await K.load(); },
  });
  K.calm.push("nwatch", "nstep", "ntab", "ntype", "ncancel", "nplay", "nnotes", "nno", "nclips", "ngroup", "nrule", "nmic", "sadd", "skey", "skind", "sset", "smove");
  K.root.addEventListener("input", (e) => { const t = e.target; if (t.dataset.key === "speak") N.sp.text = t.value; else if (t.dataset.ans) N.ans[t.dataset.ans] = t.value; });
  K.root.addEventListener("change", async (e) => { const t = e.target; if (t.dataset.key === "kind") N.sp.kind = t.value; else if (t.dataset.set) { if (await post("set", { [t.dataset.set]: t.value })) await K.load(); } else if (t.dataset.ans && await post("answer", { id: t.dataset.ans, text: t.value })) { delete N.ans[t.dataset.ans]; K.changed(); } });
  K.root.addEventListener("toggle", (e) => { if ("later" in (e.target.dataset || {})) N.later = e.target.open; }, true);

  K.key = (e) => { const by = { ArrowLeft: -1, ArrowRight: 1 }[e.key]; if (!by || !K.modal.querySelector(".pp-watch") || e.target.tagName === "VIDEO") return false; step(N.reel.n + by); return true; };
  K.views.next = view; K.wide.push("next"); K.diskTop = disk; K.archActs = archActs;
  K.closed = () => { if (N.rec) { N.drop = true; N.rec.stop(); } };
  let poll = 0;
  /** The panel loads the project list; these add what their view needs. */
  K.loaders.push(async (v) => {
    clearTimeout(poll);
    if (N.on) { const d = await api("/api/planner", null, true); if (d) N.d = d.enabled ? d : null; }
    if (v === "disk" || v === "arch") {
      const o = await api("/api/storages", null, true), was = N.st?.job; if (o) N.st = o;
      if (o?.job?.state === "running") poll = setTimeout(() => S.open && K.load(), 1500);
      else if (o?.storages.some((s) => !s.ok)) poll = setTimeout(() => S.open && K.load(), o.storages.some((s) => s.error === "connecting") ? 1500 : 15000);
      if (was?.state === "running" && o?.job && o.job.state !== "running") toast(o.job.state === "failed" ? `It didn't work: ${o.job.error}` : { move: "The project is on the storage now", back: "The files are back", backup: "The backup is up to date" }[o.job.kind]);
    }
  });
  fetch("/api/planner", { cache: "no-store" }).then((r) => r.ok ? r.json() : null).then((d) => { if (d && d.enabled) { N.on = true; N.d = d; const b = K.root.querySelector('[data-view="next"]'); b.hidden = false; badge(); } }).catch(() => { });
  function badge() { const n = (N.d?.ideas || []).filter((i) => i.status === "new").length; K.root.querySelector('[data-view="next"] em').textContent = n || ""; }
  K.badges.push(badge);
})();
