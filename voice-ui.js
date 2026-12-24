/* FableCut voice-ui — the prompter: record a voice-over right in the editor.

   A round REC button floats over everything. A click opens the prompter window and goes (count-in, the timeline
   plays, the microphone records); pressing and pulling moves the button, and it stays where it is left. The tab
   at its side, “Prompter”, opens the window to look at the level and the settings first. Stop with the button,
   Space, or by reaching the end; Esc throws the recording away. The take is uploaded to media/ as a WAV
   and put on the timeline of the chosen sequence, with no dialogs. Earlier takes stay in the media bin and in the
   window's list, to hear and to put back.

   The prompter can be one sequence (what you read and hear) and the voice go to another (the edit). Only the
   microphone is recorded, never the editor's own sound.

   Where the voice lands: the playhead follows performance.now() (app.js loop), and every block of samples is
   stamped with the audio clock (voice-worklet.js); comparing both clocks while it records gives the exact spot in
   the file for each timeline second. What the devices add (speakers and microphone) is estimated from what the
   browser reports, and “Sync” corrects the rest by hand.

   Loaded after app.js and uses its functions; the maths is in voice-rec.js. */
(function () {
  "use strict";
  if (new URLSearchParams(location.search).has("exportJob")) return;   // a page opened only to render
  const V = self.FableCutVoice;
  const PRE = 1, TAIL = 0.7;                 // seconds kept before the start / after the stop
  const LS = "fc.voice.";
  const load = (k, d) => { try { const v = JSON.parse(localStorage.getItem(LS + k)); return v == null ? d : v; } catch { return d; } };
  const store = (k, v) => { try { localStorage.setItem(LS + k, JSON.stringify(v)); } catch { } };
  const opt = { device: "", gain: 0, count: 3, from: "start", guide: 100, offset: 0, side: "right", echo: false, noise: false, agc: false, ...load("opt", {}) };
  const saveOpt = () => store("opt", opt);
  const perProject = () => load("p." + (runtime.projectId || "local"), {});
  const setPerProject = (o) => store("p." + (runtime.projectId || "local"), { ...perProject(), ...o });
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const isVoiceClip = (c) => { const m = c.mediaId && project.media.find((x) => x.id === c.mediaId); return !!(m && m.voice); };

  /* ── sequences ── */
  const rows = () => SeqLib.list(seqRoot());
  const seqName = (id) => (rows().find((r) => r.id === id) || {}).name || id;
  function route() {
    const list = rows(), p = perProject(), has = (id) => list.some((r) => r.id === id);
    const prompter = has(p.prompter) ? p.prompter : V.guessPrompter(list) || SeqLib.activeId(seqRoot());
    const other = list.find((r) => r.id !== prompter && r.clips) || list.find((r) => r.id !== prompter);
    const target = has(p.target) ? p.target : other && V.guessPrompter(list) === prompter ? other.id : prompter;
    return { prompter, target, track: p.track || "auto" };
  }
  /** The live timeline of a sequence: the open one is the project itself, the others wait in project.sequences. */
  function timelineOf(id) {
    if (id === SeqLib.activeId(project)) return { open: true, get clips() { return project.clips; }, set clips(v) { project.clips = v; }, tracks: () => audioTrackIds() };
    const s = SeqLib.find(project, id);
    if (!s.clips) s.clips = [];
    return { open: false, get clips() { return s.clips; }, set clips(v) { s.clips = v; }, entry: s,
      tracks: () => (s.tracks || [{ id: "A1", kind: "audio" }]).filter((t) => t.kind === "audio").map((t) => t.id) };
  }

  /* ── the microphone ── */
  const mic = { ctx: null, stream: null, node: null, gain: null, blocks: [], keep: false, level: { peak: 0, rms: 0 }, hold: 0, clipAt: 0, error: null, want: 0 };
  const insecure = () => !window.isSecureContext || !navigator.mediaDevices || !navigator.mediaDevices.getUserMedia;
  function micProblem(e) {
    const n = e && e.name;
    if (n === "NotAllowedError" || n === "SecurityError") return "The browser blocked the microphone. Click the icon at the left end of the address bar → Microphone → Allow, then press Try again.";
    if (n === "NotFoundError" || n === "OverconstrainedError") return "No microphone found. Plug one in, then press Try again.";
    if (n === "NotReadableError") return "The microphone is in use by another program, or Windows blocks it (Settings → Privacy → Microphone). Free it, then press Try again.";
    return "The microphone didn't start: " + (e && e.message || e);
  }
  async function openMic() {
    const turn = ++mic.want;
    stopMic();
    if (insecure()) { mic.error = "insecure"; return false; }
    let stream;
    const audio = { channelCount: { ideal: 1 }, echoCancellation: opt.echo, noiseSuppression: opt.noise, autoGainControl: opt.agc };
    try {
      try { stream = await navigator.mediaDevices.getUserMedia({ audio: opt.device ? { ...audio, deviceId: { exact: opt.device } } : audio }); }
      catch (e) { if (!opt.device || e.name === "NotAllowedError") throw e; opt.device = ""; stream = await navigator.mediaDevices.getUserMedia({ audio }); }   // the chosen one is unplugged
      if (turn !== mic.want) { stream.getTracks().forEach((t) => t.stop()); return false; }
      const ctx = new AudioContext({ sampleRate: 48000, latencyHint: "interactive" });
      await ctx.audioWorklet.addModule("voice-worklet.js");
      if (ctx.state !== "running") await Promise.race([ctx.resume(), wait(1500)]);
      if (turn !== mic.want) { stream.getTracks().forEach((t) => t.stop()); ctx.close(); return false; }
      const src = ctx.createMediaStreamSource(stream), gain = ctx.createGain(), node = new AudioWorkletNode(ctx, "fablecut-voice-tap", { numberOfInputs: 1, numberOfOutputs: 1 });
      gain.gain.value = Math.pow(10, opt.gain / 20);
      const mute = ctx.createGain(); mute.gain.value = 0;      // the tap must reach the output to be pulled; nothing is heard
      src.connect(gain).connect(node).connect(mute).connect(ctx.destination);
      node.port.onmessage = (e) => onBlock(e.data);
      Object.assign(mic, { ctx, stream, node, gain, src, blocks: [], error: null });
      const t = stream.getAudioTracks()[0];
      t.onended = () => { if (mic.stream === stream) { mic.error = "The microphone was unplugged. Plug it in, then press Try again."; if (rec) finish("the microphone was unplugged"); stopMic(true); paint(); } };
      if (!opt.device) opt.deviceNow = t.getSettings().deviceId || "";
      return true;
    } catch (e) { if (stream) stream.getTracks().forEach((t) => t.stop()); if (turn === mic.want) { stopMic(true); mic.error = micProblem(e); } return false; }
  }
  function stopMic(keepError) {
    if (mic.stream) mic.stream.getTracks().forEach((t) => { t.onended = null; t.stop(); });
    if (mic.ctx) mic.ctx.close().catch(() => { });
    mic.stream = mic.ctx = mic.node = null; mic.level = { peak: 0, rms: 0 };
    if (!keepError) mic.error = null;
  }
  function onBlock(b) {
    const l = V.levels(b.data);
    mic.level = { peak: Math.max(l.peak, mic.level.peak * 0.82), rms: Math.max(l.rms, mic.level.rms * 0.82) };
    if (l.peak >= 0.985) mic.clipAt = performance.now();
    mic.blocks.push(b);
    if (!mic.keep) { const rate = mic.ctx ? mic.ctx.sampleRate : 48000; while (mic.blocks.length && b.frame - mic.blocks[0].frame > (PRE + 1) * rate) mic.blocks.shift(); }
    if (rec) { rec.peak = Math.max(rec.peak, l.peak); if (l.peak >= 0.985) rec.clips++; }
  }

  /* ── recording ── */
  let rec = null;          // { phase: "count" | "play" | "tail" | "save", … }
  let busy = false, message = null, unsaved = null, cameFrom = null;
  const say = (text, kind = "") => { message = text ? { text, kind } : null; paint(); };

  function guideLevel(on) {
    const au = runtime.audio;
    if (!au) return;
    au.master.gain.value = on ? opt.guide / 100 : 1;
    // a retake on the same timeline: the earlier take is not heard while the new one is spoken
    if (rec && rec.sameTrack && au.trackBus[rec.sameTrack]) au.trackBus[rec.sameTrack].gain.value = on ? 0 : 1;
  }
  async function start() {
    if (rec || busy) return;
    if (exportBusy()) { say("Wait for the export to finish first.", "bad"); return; }
    if (unsaved) { say("The last take isn't saved yet — press “Save again” first.", "bad"); return; }
    busy = true; paint();
    try {
      if (!mic.stream && !(await openMic())) return;
      if (state.compCtx) exitComp(state.compCtx.path.length);
      const r = route();
      if (SeqLib.activeId(project) !== r.prompter) {
        if (cameFrom == null) cameFrom = SeqLib.activeId(project);
        if (!openSequence(r.prompter)) { say("Couldn't open the prompter sequence — finish what you were dragging and try again.", "bad"); return; }
      }
      if (isSourceMode()) setMonitorMode("program");
      pause(); setPreviewRate(1);
      const end = projDur();
      let t0 = opt.from === "playhead" ? state.time : opt.from === "in" ? project.inPoint || 0 : 0;
      if (t0 > end - 0.1) t0 = 0;
      if (!(end > 0.1)) { say(`“${seqName(r.prompter)}” is empty: there is nothing to play while you speak.`, "bad"); return; }
      const lim = state.workAreaPlay; state.workAreaPlay = false;
      const tl = timelineOf(r.target), track = r.track !== "auto" ? r.track : V.pickTrack(tl.tracks(), tl.clips, isVoiceClip, t0, end);
      runtime.voiceRec = true;                       // outside edits wait (app.js syncFromServer)
      rec = { phase: "count", ...r, track, t0, end, lim, whole: t0 < 0.01, sameTrack: r.target === r.prompter ? track : null, gen: runtime.projectGen,
        marks: [], clock: [], peak: 0, clips: 0, left: opt.count, last: t0 };
      message = null;
      ensureAudio(); runtime.audio.ctx.resume(); guideLevel(true);
      setTime(t0);
      paint();
    } finally { busy = false; paint(); }
    const me = rec;
    const at = performance.now();
    while (rec === me && performance.now() - at < opt.count * 1000) { me.left = Math.ceil(opt.count - (performance.now() - at) / 1000); drawNow(); await wait(40); }
    // pictures and sounds at the start are loaded before the clock runs (a second or two on a slow link)
    for (let i = 0; rec === me && i < 60; i++) {
      const slow = [...runtime.clipEls].some(([id, el]) => { const c = getClip(id); return c && el.readyState != null && el.readyState < 2 && !el.error && c.start <= t0At(me) + 0.05 && clipEnd(c) > t0At(me); });
      if (!slow) break;
      await wait(50);
    }
    if (rec !== me) return;
    mic.keep = true; me.phase = "play"; me.began = performance.now();
    play();
    paint();
    me.timer = setInterval(() => watch(me), 30);
  }
  const t0At = (r) => r.t0;
  function watch(me) {
    if (rec !== me || me.phase !== "play") return;
    if (mic.ctx) me.clock.push(performance.now() - mic.ctx.currentTime * 1000);
    if (!state.playing || state.time < me.last - 0.25) { finish(); return; }     // the end, or someone paused it
    if (lastTs != null && state.time > me.t0 + 0.05) me.marks.push(lastTs - state.time * 1000);
    me.last = state.time;
  }
  function calm(me) {
    clearInterval(me.timer);
    if (state.playing) pause();
    guideLevel(false);
    state.workAreaPlay = me.lim;
  }
  function release() { rec = null; mic.keep = false; mic.blocks = []; runtime.voiceRec = false; if (runtime.pendingSync) syncFromServer(); }
  function cancel() {
    const me = rec;
    if (!me || me.phase === "tail" || me.phase === "save") return;
    calm(me); release(); setTime(me.t0);
    say("Recording thrown away.");
  }
  async function finish(why) {
    const me = rec;
    if (!me) return;
    if (me.phase === "count") return cancel();
    if (me.phase !== "play") return;
    me.phase = "tail";
    const stopAt = Math.max(me.last, Math.min(state.time, me.end));
    const out = runtime.audio ? (runtime.audio.ctx.outputLatency || runtime.audio.ctx.baseLatency || 0) : 0;
    calm(me); paint();
    if (!why) await wait(TAIL * 1000);
    me.phase = "save"; paint();
    try {
      const dur = stopAt - me.t0;
      if (dur < 0.3 || !me.marks.length || !me.clock.length) { release(); say("Too short — nothing was kept."); return; }
      const ctx = mic.ctx, rate = ctx ? ctx.sampleRate : 48000;
      // timeline 0 on performance.now()'s clock, and the audio clock's zero on it (its lowest reading is the least stale)
      const zero = V.median(me.marks), clock = [...me.clock].sort((a, b) => a - b)[Math.floor(me.clock.length * 0.1)];
      const drift = Math.max(...me.marks) - Math.min(...me.marks);
      const spoken = (zero + me.t0 * 1000 - clock) / 1000;                        // audio-clock second of the first timeline second
      const s = mic.stream ? mic.stream.getAudioTracks()[0].getSettings() : {};
      const lat = Math.min(0.4, (s.latency || 0.01) + (ctx ? ctx.baseLatency || 0 : 0) + (opt.guide > 0 ? out : 0));
      const firstBlock = mic.blocks.length ? mic.blocks[0].frame / rate : spoken;
      const pre = Math.min(PRE, Math.max(0, spoken - firstBlock));
      const { samples, gaps } = V.assemble(mic.blocks, rate, spoken - pre, spoken + dur + TAIL);
      const take = { take: V.nextTake(project.media, me.target), seq: me.target, track: me.track, start: +me.t0.toFixed(4), pre: +pre.toFixed(4), lat: +lat.toFixed(4), dur: +dur.toFixed(4), whole: me.whole };
      const n = String(take.take).padStart(2, "0");
      unsaved = { blob: new Blob([V.wav24(samples, rate)], { type: "audio/wav" }), take, gen: me.gen, name: `voice_${String(me.target).replace(/[^\w-]+/g, "") || "main"}_take${n}.wav`,
        notes: [gaps ? `${gaps} gap(s) in the sound: the computer was too busy` : "", drift > 120 ? "playback stuttered: check that the voice is in time" : "",
          me.clips > 2 ? "too loud: the sound is clipped, lower Input gain or move back" : me.peak < 0.03 ? "very quiet: is this the right microphone?" : "", why || ""].filter(Boolean) };
      release();
      await saveTake();
    } catch (e) { console.warn("[FableCut] voice:", e); if (rec === me) release(); say("The take couldn't be saved: " + (e.message || e), "bad"); }
    finally { setTime(me.t0); paint(); }
  }
  /** Upload the take that waits, then put it on the timeline and save the project. Kept in memory until that is done. */
  async function saveTake() {
    const u = unsaved;
    if (!u) return;
    busy = true; say("Saving the take…");
    try {
      if (!u.src) {
        const res = await fetch("/api/upload?name=" + encodeURIComponent(u.name), { method: "POST", body: u.blob }).catch(() => null);
        if (!res || !res.ok) throw new Error(res ? (await res.json().catch(() => ({}))).error || "the server answered " + res.status : "the editor server doesn't answer");
        u.src = (await res.json()).src;
      }
      if (u.gen !== runtime.projectGen) { unsaved = null; say(`Another project was opened: the take is in media/ (${decodeURIComponent(u.src.split("/").pop())}).`, "bad"); return; }
      let m = project.media.find((x) => x.src === u.src);
      if (!m) {
        m = { id: "m_" + uid(), name: `Voice ${seqName(u.take.seq)} · take ${u.take.take}`, kind: "audio", src: u.src, voice: u.take, folderId: voiceFolder() };
        await loadMediaMetadata(m);
        project.media.push(m);
        ensureWave(m); renderBin();
      }
      const at = putTake(m);
      if (!(await saved())) throw new Error("the project wasn't saved");
      unsaved = null;
      refreshMediaInfo([m]);
      say(`✓ Take ${u.take.take} is in “${seqName(u.take.seq)}” on ${at}.` + (u.notes.length ? " Note: " + u.notes.join("; ") + "." : ""), u.notes.length ? "warn" : "good");
    } catch (e) { say("Not saved: " + (e.message || e) + ". The recording is still here — press “Save again”.", "bad"); }
    finally { busy = false; paint(); }
  }
  async function saved() {
    for (let i = 0; i < 3; i++) { clearTimeout(runtime.saveTimer); runtime.saveTimer = null; runtime.saving = saveNow(); if (await runtime.saving) return true; await wait(600); }
    return false;
  }
  function voiceFolder() {
    let f = (project.folders || []).find((x) => x.id === "f_voice");
    if (!f) { f = { id: "f_voice", name: "Voice takes", parentId: null, open: false }; (project.folders = project.folders || []).push(f); }
    return f.id;
  }
  /** Put a take on its sequence (one undo step). Returns the track. */
  function putTake(m) {
    const t = m.voice, tl = timelineOf(t.seq), pos = V.clipFor(t, opt.offset, m.duration || Infinity);
    let track = t.track;
    const taken = (id) => tl.clips.some((c) => c.track === id && !isVoiceClip(c) && c.start < pos.start + pos.duration && c.start + c.duration > pos.start);
    if (!tl.tracks().includes(track) || taken(track)) track = V.pickTrack(tl.tracks(), tl.clips, isVoiceClip, pos.start, pos.start + pos.duration);
    pushUndo(JSON.stringify({ clips: project.clips, markers: project.markers || [], comps: project.comps || [], media: project.media, seqClips: otherSequenceClips() }));
    if (!tl.tracks().includes(track)) {
      if (tl.open) ensureAudioTrackCount(+track.slice(1));
      else tl.entry.tracks = [...(tl.entry.tracks || [{ id: "V1", kind: "video" }, { id: "A1", kind: "audio" }]), { id: track, kind: "audio" }];
    }
    const clip = { id: "c_" + uid(), mediaId: m.id, kind: "audio", track, start: pos.start, in: pos.in, duration: pos.duration, name: `Voice take ${t.take}`, props: { ...DEFAULT_PROPS } };
    const before = new Set(tl.clips.map((c) => c.id));
    tl.clips = V.overlay(tl.clips, clip, isVoiceClip, t.whole, () => "c_" + uid());
    if (tl.open) { for (const id of before) if (!project.clips.some((c) => c.id === id)) releaseClipEl(id); state.dirtyTimeline = true; }
    scheduleSave();
    return track;
  }
  const clipOfTake = (m) => timelineOf(m.voice.seq).clips.filter((c) => c.mediaId === m.id);
  /** “Sync” moved: the takes on the timeline follow. */
  function resync() {
    const list = V.takesOf(project.media, route().target).filter((m) => clipOfTake(m).length);
    if (!list.length) return;
    pushUndo(JSON.stringify({ clips: project.clips, markers: project.markers || [], comps: project.comps || [], media: project.media, seqClips: otherSequenceClips() }));
    for (const m of list) for (const c of clipOfTake(m)) {
      const want = m.voice.pre + m.voice.lat - opt.offset / 1000 + (c.start - m.voice.start);
      c.in = Math.max(0, Math.round(want * 1e4) / 1e4);
    }
    state.dirtyTimeline = true; scheduleSave();
  }

  /* ── hearing a take on its own ── */
  let player = null;
  function hear(m) {
    const same = player && player.id === m.id;
    if (player) { player.el.pause(); player = null; }
    if (!same) {
      const el = new Audio(m.src); el.currentTime = Math.max(0, m.voice.pre + m.voice.lat - 0.1);
      el.onended = el.onpause = () => { if (player && player.el === el) { player = null; paint(); } };
      player = { id: m.id, el }; el.play().catch(() => { player = null; paint(); });
    }
    paint();
  }

  /* ── the pill and the window ── */
  const h = (html) => { const t = document.createElement("template"); t.innerHTML = html.trim(); return t.content.firstElementChild; };
  const pill = h(`<div class="vo-pill" role="group" aria-label="Voice recording">
    <button type="button" class="vo-open" title="Prompter: microphone level, settings and takes"><span>Prompter</span></button>
    <button type="button" class="vo-go" title="Click: record. Press and pull: move the button"><i></i><b>REC</b></button></div>`);
  const shield = h(`<div class="vo-shield" hidden></div>`);      // while recording, a stray click can't move the playhead
  const win = h(`<div class="vo-win" hidden role="dialog" aria-label="Prompter">
    <div class="vo-head"><span class="vo-title">Prompter</span>
      <button type="button" class="btn tiny" data-a="full" title="Full screen">⛶</button><button type="button" class="btn tiny" data-a="close" title="Close">✕</button></div>
    <div class="vo-view"><canvas></canvas><div class="vo-count" hidden></div><div class="vo-live" hidden><i></i><span></span></div></div>
    <div class="vo-bar"><div class="vo-meter" title="Microphone level"><i></i><u></u></div><span class="vo-db">–</span></div>
    <div class="vo-main"><button type="button" class="vo-rec"><i></i><b>REC</b></button><button type="button" class="btn" data-a="cancel" hidden title="Esc">Throw away</button>
      <div class="vo-where"></div></div>
    <div class="vo-msg" hidden><span></span></div>
    <div class="vo-help" hidden></div>
    <div class="vo-scroll">
      <div class="vo-sect">Takes</div><div class="vo-takes"></div>
      <details class="vo-set"><summary>Settings</summary>
        <label>Microphone<select data-o="device"></select></label>
        <label>Prompter<select data-p="prompter" title="The sequence you read and hear while recording"></select></label>
        <label>Voice goes to<select data-p="target" title="The sequence the recording is put on"></select></label>
        <label>Track<select data-p="track"></select></label>
        <label>Start from<select data-o="from"><option value="start">The beginning</option><option value="playhead">The playhead (say one phrase again)</option><option value="in">The IN point</option></select></label>
        <label>Count-in<span class="vo-num"><input type="range" data-o="count" min="0" max="10" step="1"><input type="number" data-o="count" min="0" max="10" step="1"> s</span></label>
        <label title="The editor's sound in your headphones while you record. It is never in the recording, but without headphones the microphone hears it">Guide volume<span class="vo-num"><input type="range" data-o="guide" min="0" max="100" step="5"><input type="number" data-o="guide" min="0" max="100" step="5"> %</span></label>
        <label>Input gain<span class="vo-num"><input type="range" data-o="gain" min="-12" max="24" step="1"><input type="number" data-o="gain" min="-12" max="24" step="1"> dB</span></label>
        <label title="Moves the voice on the timeline: + later, − earlier. The takes already there follow">Sync<span class="vo-num"><input type="range" data-o="offset" min="-500" max="500" step="10"><input type="number" data-o="offset" min="-2000" max="2000" step="10"> ms</span></label>
        <label>Prompter tab<select data-o="side" title="Which side of the REC button the Prompter tab is on"><option value="right">On the right</option><option value="left">On the left</option></select></label>
        <div class="vo-checks"><label><input type="checkbox" data-o="noise"> Noise suppression</label><label><input type="checkbox" data-o="echo"> Echo cancellation</label><label><input type="checkbox" data-o="agc"> Auto level</label></div>
      </details></div>
    <div class="vo-grip"></div></div>`);
  document.body.append(shield, win, pill);
  const q = (s) => win.querySelector(s), cv = q("canvas"), cx = cv.getContext("2d");
  const live = () => !!rec && (rec.phase === "play" || rec.phase === "tail");

  /** How far left and right an element may go: the button keeps room for its Prompter tab. */
  function reach(el, w) {
    const tab = el === pill ? 124 : 0, left = opt.side === "left";
    return [4 + (left ? tab : 0), innerWidth - w - 4 - (left ? 0 : tab)];
  }
  const within = (v, [lo, hi]) => Math.max(lo, Math.min(hi, v));
  function place(el, key, def) {
    const p = load(key, null) || def();
    if (p.w) { el.style.width = Math.min(p.w, innerWidth - 16) + "px"; el.style.height = Math.min(p.h, innerHeight - 16) + "px"; }
    const r = el.getBoundingClientRect();
    el.style.left = within(p.x, reach(el, r.width)) + "px";
    el.style.top = Math.max(4, Math.min(innerHeight - r.height - 4, p.y)) + "px";
  }
  function dragging(handle, el, key, resize) {
    let moved = false;
    handle.addEventListener("pointerdown", (e) => {
      if (e.button || (!resize && el === win && e.target.closest("button"))) return;
      const r = el.getBoundingClientRect(), x = e.clientX, y = e.clientY;
      moved = false;
      const move = (ev) => {
        if (ev.pointerType === "mouse" && !ev.buttons) { up(); return; }      // let go outside the browser window
        const dx = ev.clientX - x, dy = ev.clientY - y;
        if (!moved && Math.hypot(dx, dy) < 5) return;
        moved = true; el.classList.add("moving");
        if (resize) { el.style.width = Math.max(300, r.width + dx) + "px"; el.style.height = Math.max(380, r.height + dy) + "px"; }
        else { el.style.left = within(r.left + dx, reach(el, r.width)) + "px"; el.style.top = Math.max(4, Math.min(innerHeight - r.height - 4, r.top + dy)) + "px"; }
      };
      const up = () => { removeEventListener("pointermove", move, true); removeEventListener("pointerup", up, true); removeEventListener("pointercancel", up, true); el.classList.remove("moving");
        if (moved) { const n = el.getBoundingClientRect(); store(key, el === win ? { x: n.left, y: n.top, w: n.width, h: n.height } : { x: n.left, y: n.top }); } };
      addEventListener("pointermove", move, true); addEventListener("pointerup", up, true); addEventListener("pointercancel", up, true);
    });
    handle.addEventListener("click", (e) => { if (moved) { e.stopPropagation(); e.preventDefault(); moved = false; } }, true);   // a drag isn't a click
  }
  const placePill = () => { pill.classList.toggle("flip", opt.side === "left"); place(pill, "rec", () => ({ x: innerWidth, y: innerHeight - 128 })); };
  const placeWin = () => place(win, "win", () => { const hh = Math.min(innerHeight - 40, 860), w = Math.max(340, Math.min(460, innerWidth * 0.3)); return { x: Math.max(8, (innerWidth - w) / 2), y: 20, w, h: hh }; });

  async function open(go) {
    if (win.hidden) { win.hidden = false; placeWin(); requestAnimationFrame(frame); }
    paint();
    if (!mic.stream) { await openMic(); await fillDevices(); paint(); }
    if (go && mic.stream) start();
  }
  function close() {
    if (rec) { if (rec.phase === "count" || rec.phase === "play") cancel(); else return; }
    if (unsaved && !confirm("The last take isn't saved. Close and lose it?")) return;
    unsaved = null; message = null;
    if (document.fullscreenElement === win) document.exitFullscreen();
    if (player) { player.el.pause(); player = null; }
    win.hidden = true; mic.want++; stopMic();
    if (cameFrom != null && cameFrom !== SeqLib.activeId(seqRoot()) && SeqLib.find(seqRoot(), cameFrom)) openSequence(cameFrom);
    cameFrom = null; paint();
  }
  async function fillDevices() {
    const sel = q('[data-o="device"]');
    let list = [];
    try { list = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === "audioinput"); } catch { }
    sel.innerHTML = `<option value="">Default microphone</option>` + list.filter((d) => d.deviceId && d.deviceId !== "default" && d.deviceId !== "communications").map((d, i) => `<option value="${escapeHtml(d.deviceId)}">${escapeHtml(d.label || "Microphone " + (i + 1))}</option>`).join("");
    sel.value = opt.device; if (sel.selectedIndex < 0) sel.value = "";
  }
  const fmt = (t) => { t = Math.max(0, t); return `${Math.floor(t / 60)}:${(t % 60).toFixed(1).padStart(4, "0")}`; };

  let painted = "";
  function paint() {
    const on = !!rec, r = route(), stopName = rec && rec.phase === "count" ? "Cancel" : rec && rec.phase === "play" ? "STOP" : rec ? "Saving…" : busy ? "…" : "REC";
    pill.classList.toggle("on", on); pill.querySelector("b").textContent = on ? stopName : "REC";
    shield.hidden = !on;
    if (win.hidden) return;
    win.classList.toggle("on", on);
    const b = q(".vo-rec"); b.querySelector("b").textContent = stopName; b.disabled = (busy && !on) || (on && (rec.phase === "tail" || rec.phase === "save")) || !!mic.error;
    q('[data-a="cancel"]').hidden = !(rec && rec.phase === "play");
    const same = r.prompter === r.target;
    q(".vo-where").innerHTML = same ? `Voice → <b>${escapeHtml(seqName(r.target))}</b>` : `Reading <b>${escapeHtml(seqName(r.prompter))}</b><br>Voice → <b>${escapeHtml(seqName(r.target))}</b>`;
    const msg = q(".vo-msg"); msg.hidden = !message;
    if (message) { msg.className = "vo-msg " + message.kind; msg.innerHTML = `<span>${escapeHtml(message.text)}</span>${unsaved && !busy ? `<button type="button" class="btn tiny" data-a="again">Save again</button> <button type="button" class="btn tiny" data-a="download">Download it</button>` : ""}`; }
    const help = q(".vo-help"); help.hidden = !mic.error;
    if (mic.error === "insecure") help.innerHTML = `<b>Chrome gives this address no microphone</b> because it isn't https. Once, do this:
      <ol><li>Open <code>chrome://flags/#unsafely-treat-insecure-origin-as-secure</code> <button type="button" class="btn tiny" data-copy="chrome://flags/#unsafely-treat-insecure-origin-as-secure">Copy</button></li>
      <li>In the box, after a comma, add <code>${escapeHtml(location.origin)}</code> <button type="button" class="btn tiny" data-copy="${escapeHtml(location.origin)}">Copy</button></li>
      <li>Choose <b>Enabled</b>, press <b>Relaunch</b>, and come back here.</li></ol>`;
    else if (mic.error) help.innerHTML = `${escapeHtml(mic.error)} <button type="button" class="btn tiny" data-a="retry">Try again</button>`;
    const takes = V.takesOf(project.media, r.target).reverse();
    const key = JSON.stringify([takes.map((m) => [m.id, clipOfTake(m).length, m.duration]), player && player.id, on || busy, r.target]);
    if (key !== painted) {
      painted = key;
      q(".vo-takes").innerHTML = takes.length ? takes.map((m) => { const used = clipOfTake(m).length > 0;
        return `<div class="vo-take${used ? " used" : ""}"><button type="button" class="btn tiny" data-hear="${escapeHtml(m.id)}" ${on ? "disabled" : ""}>${player && player.id === m.id ? "■" : "▶"}</button>
          <span>Take ${m.voice.take} <em>${fmt(m.voice.dur)}${m.voice.whole ? "" : " from " + fmt(m.voice.start)}</em></span>
          ${used ? `<b>on the timeline</b>` : `<button type="button" class="btn tiny" data-use="${escapeHtml(m.id)}" ${on || busy ? "disabled" : ""}>Use this take</button>`}</div>`; }).join("")
        : `<div class="vo-none">No takes yet. Every take is kept; the newest goes on the timeline.</div>`;
    }
    if (document.activeElement && document.activeElement.closest(".vo-set select")) return;      // an open list isn't rebuilt under the pointer
    const list = rows(), fill = (k, html, v) => { const s = q(`[data-p="${k}"]`); if (s._h !== html) { s.innerHTML = html; s._h = html; } s.value = v; s.disabled = on; };
    const names = list.map((s) => `<option value="${escapeHtml(s.id)}">${escapeHtml(s.name)}</option>`).join("");
    fill("prompter", names, r.prompter); fill("target", names, r.target);
    fill("track", `<option value="auto">Automatic</option>` + timelineOf2(r.target).map((id) => `<option>${escapeHtml(id)}</option>`).join(""), r.track);
    for (const e of win.querySelectorAll("[data-o]")) { if (e === document.activeElement && e.type === "number") continue; if (e.type === "checkbox") e.checked = !!opt[e.dataset.o]; else if (e.dataset.o !== "device") e.value = opt[e.dataset.o]; e.disabled = on; }
  }
  const timelineOf2 = (id) => { try { return state.compCtx ? [] : timelineOf(id).tracks(); } catch { return []; } };

  /** The prompter picture, the count and the level. */
  function drawNow() {
    const box = q(".vo-view").getBoundingClientRect(), dpr = Math.min(2, devicePixelRatio || 1), W = Math.round(box.width * dpr), H = Math.round(box.height * dpr);
    if (cv.width !== W || cv.height !== H) { cv.width = W; cv.height = H; }
    const src = els.preview;
    cx.fillStyle = "#000"; cx.fillRect(0, 0, W, H);
    if (src && src.width && src.height) { const k = Math.min(W / src.width, H / src.height), w = src.width * k, hh = src.height * k; cx.drawImage(src, (W - w) / 2, (H - hh) / 2, w, hh); }
    const cnt = q(".vo-count"), counting = rec && rec.phase === "count";
    cnt.hidden = !counting; if (counting) cnt.textContent = rec.left > 0 ? rec.left : "…";
    const lv = q(".vo-live"); lv.hidden = !live(); if (live()) lv.lastChild.textContent = `${fmt(state.time)} / ${fmt(rec.end)}`;
    const db = V.toDb(mic.level.peak), pct = Math.max(0, Math.min(100, (db + 60) / 60 * 100)), bar = q(".vo-meter");
    bar.firstChild.style.width = pct + "%";
    bar.classList.toggle("hot", performance.now() - mic.clipAt < 1200);
    mic.hold = Math.max(pct, mic.hold - 0.6); bar.lastChild.style.left = mic.hold + "%";
    q(".vo-db").textContent = !mic.stream ? "no mic" : performance.now() - mic.clipAt < 1200 ? "too loud" : db < -90 ? "silent" : Math.round(db) + " dB";
  }
  function frame() { if (win.hidden) return; drawNow(); requestAnimationFrame(frame); }

  /* ── events ── */
  const press = () => { if (!rec) start(); else if (rec.phase === "count") cancel(); else finish(); };
  pill.querySelector(".vo-go").addEventListener("click", () => { if (rec) press(); else open(true); });
  pill.querySelector(".vo-open").addEventListener("click", () => { if (win.hidden) open(false); else if (!rec) close(); });
  q(".vo-rec").addEventListener("click", press);
  win.addEventListener("click", async (e) => {
    const t = e.target.closest("button"); if (!t) return;
    const a = t.dataset.a, m = (id) => project.media.find((x) => x.id === id);
    if (a === "close") close();
    else if (a === "cancel") cancel();
    else if (a === "full") { if (document.fullscreenElement) document.exitFullscreen(); else win.requestFullscreen().catch(() => { }); }
    else if (a === "retry") { await openMic(); await fillDevices(); paint(); }
    else if (a === "again") saveTake();
    else if (a === "download" && unsaved) { const l = document.createElement("a"); l.href = URL.createObjectURL(unsaved.blob); l.download = unsaved.name; l.click(); setTimeout(() => URL.revokeObjectURL(l.href), 5000); }
    else if (t.dataset.hear) { const x = m(t.dataset.hear); if (x) hear(x); }
    else if (t.dataset.use) { const x = m(t.dataset.use); if (x && !state.compCtx) { const at = putTake(x); say((await saved()) ? `✓ Take ${x.voice.take} is on ${at} again.` : "The project wasn't saved — check the connection.", "good"); } }
    else if (t.dataset.copy) {
      const text = t.dataset.copy;
      try { await navigator.clipboard.writeText(text); } catch { const x = document.createElement("textarea"); x.value = text; win.append(x); x.select(); document.execCommand("copy"); x.remove(); }
      t.textContent = "Copied"; setTimeout(() => { t.textContent = "Copy"; }, 1500);
    }
  });
  win.addEventListener("input", (e) => {
    const k = e.target.dataset.o; if (!k || e.target.type === "checkbox" || e.target.tagName === "SELECT") return;
    const v = +e.target.value; if (!Number.isFinite(v) || e.target.value === "") return;
    opt[k] = Math.max(+e.target.min, Math.min(e.target.type === "number" ? +e.target.max : Infinity, v));
    for (const o of win.querySelectorAll(`[data-o="${k}"]`)) if (o !== e.target) o.value = opt[k];
    if (k === "gain" && mic.gain) mic.gain.gain.value = Math.pow(10, opt.gain / 20);
    saveOpt();
  });
  win.addEventListener("change", async (e) => {
    const k = e.target.dataset.o, p = e.target.dataset.p;
    if (p) { setPerProject({ [p]: e.target.value, ...(p === "target" ? { track: "auto" } : {}) }); e.target.blur(); paint(); return; }
    if (!k) return;
    if (e.target.type === "checkbox") opt[k] = e.target.checked; else if (e.target.tagName === "SELECT") opt[k] = e.target.value;
    saveOpt();
    if (k === "offset") resync();
    if (k === "side") placePill();
    if (["device", "echo", "noise", "agc"].includes(k)) { e.target.blur(); await openMic(); }
    paint();
  });
  // while it records, keys do nothing else than stop it (Space, Enter, R) or throw it away (Esc)
  addEventListener("keydown", (e) => {
    if (win.hidden) return;
    const typing = /^(INPUT|SELECT|TEXTAREA)$/.test(e.target.tagName || "") || e.target.isContentEditable;
    if (rec) { if (e.ctrlKey || e.metaKey || e.altKey) { if (/^[zys]$/i.test(e.key)) { e.preventDefault(); e.stopImmediatePropagation(); } return; }
      e.preventDefault(); e.stopImmediatePropagation(); if (e.repeat) return;
      if (e.key === "Escape") cancel(); else if (e.code === "Space" || e.key === "Enter" || e.code === "KeyR") press(); return; }
    if (typing || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.code === "KeyR" && !e.repeat) { e.preventDefault(); e.stopImmediatePropagation(); press(); }
    else if (e.key === "Escape" && !document.fullscreenElement) { e.stopImmediatePropagation(); close(); }
  }, true);
  for (const type of ["wheel", "pointerdown", "dblclick", "contextmenu"]) win.addEventListener(type, (e) => e.stopPropagation());
  addEventListener("beforeunload", (e) => { if (rec || unsaved || busy) { e.preventDefault(); e.returnValue = ""; } });
  addEventListener("resize", () => { placePill(); if (!win.hidden && !document.fullscreenElement) placeWin(); });
  if (navigator.mediaDevices && navigator.mediaDevices.addEventListener) navigator.mediaDevices.addEventListener("devicechange", () => { if (!win.hidden && !rec) fillDevices(); });
  dragging(pill, pill, "rec"); dragging(q(".vo-head"), win, "win"); dragging(q(".vo-grip"), win, "win", true);
  setInterval(() => { if (!win.hidden && !rec) paint(); }, 1000);        // takes added or removed elsewhere (undo, an agent)
  placePill();
  self.FableCutPrompter = { open, close, start, stop: finish, cancel, get state() { return { phase: rec ? rec.phase : null, open: !win.hidden, mic: mic.stream ? "on" : mic.error || "off", level: V.toDb(mic.level.peak), message: message && message.text, unsaved: !!unsaved, route: route() }; } };
})();
