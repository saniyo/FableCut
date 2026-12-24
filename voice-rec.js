/* FableCut voice-rec — the logic of recording a voice-over in the browser (voice-ui.js is the window).
   Zero dependencies; a plain script (global `FableCutVoice`) and required by the tests.

   A take is one recording: a WAV in media/ whose media entry carries
     voice: { take, seq, track, start, pre, lat, dur, whole }
       take   number, per target sequence        seq / track  where it belongs
       start  timeline second the recording began at
       pre    seconds in the file before that moment (room to move the voice earlier or later)
       lat    the delay measured or estimated for this setup, seconds
       dur    timeline seconds recorded          whole  recorded from the start: replaces the earlier take
   so any take can be put back on the timeline later, exactly where it was spoken.

     wav24(chunks, rate)                → ArrayBuffer (mono 24-bit WAV)
     assemble(blocks, rate, from, to)   → { samples, gaps }   blocks: [{ frame, data }] stamped by the audio clock
     clipFor(take, offsetMs, fileDur)   → { start, in, duration }
     overlay(clips, clip, isVoice, whole) → the clips with `clip` in, earlier voice clips replaced or trimmed
     pickTrack(trackIds, clips, isVoice, from, to) → "A1" … (a new id when every track is taken there)
     levels(data) · toDb(x) · median(list) · nextTake(media, seq) · guessPrompter(rows) */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.FableCutVoice = api;
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";
  const EPS = 1e-4, MIN_PIECE = 0.05;
  const r4 = (v) => Math.round(v * 1e4) / 1e4;

  function wav24(samples, rate) {
    const n = samples.length, buf = new ArrayBuffer(44 + n * 3), v = new DataView(buf);
    const str = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
    str(0, "RIFF"); v.setUint32(4, 36 + n * 3, true); str(8, "WAVEfmt "); v.setUint32(16, 16, true);
    v.setUint16(20, 1, true); v.setUint16(22, 1, true); v.setUint32(24, rate, true); v.setUint32(28, rate * 3, true);
    v.setUint16(32, 3, true); v.setUint16(34, 24, true); str(36, "data"); v.setUint32(40, n * 3, true);
    for (let i = 0, o = 44; i < n; i++, o += 3) {
      const x = Math.max(-1, Math.min(1, samples[i] || 0)), s = Math.max(-8388608, Math.min(8388607, Math.round(x * 8388607)));
      v.setUint8(o, s & 255); v.setUint8(o + 1, (s >> 8) & 255); v.setUint8(o + 2, (s >> 16) & 255);
    }
    return buf;
  }
  /** The recording between two moments of the audio clock (seconds); a block that never came is silence. */
  function assemble(blocks, rate, from, to) {
    const f0 = Math.round(from * rate), n = Math.max(0, Math.round(to * rate) - f0), samples = new Float32Array(n);
    let next = null, gaps = 0;
    for (const b of blocks) {
      if (next != null && b.frame > next + 1 && b.frame > f0 && next < f0 + n) gaps++;
      next = b.frame + b.data.length;
      const at = b.frame - f0, a = Math.max(0, -at), e = Math.min(b.data.length, n - at);
      if (e > a) samples.set(b.data.subarray(a, e), at + a);
    }
    return { samples, gaps };
  }
  /** Where a take's clip sits: `offsetMs` > 0 moves the voice later on the timeline. */
  function clipFor(take, offsetMs = 0, fileDur = Infinity) {
    let start = take.start, inn = take.pre + take.lat - offsetMs / 1000, dur = take.dur;
    if (inn < 0) { start -= inn; dur += inn; inn = 0; }
    dur = Math.min(dur, fileDur - inn);
    return { start: r4(start), in: r4(inn), duration: r4(Math.max(0, dur)) };
  }
  /** Put `clip` on its track. Only voice clips give way: a take from the start replaces them, a shorter one
   *  (recorded from the playhead) cuts out just its own span, so one phrase can be said again. */
  function overlay(clips, clip, isVoice, whole, newId = () => "c_" + Math.random().toString(36).slice(2, 9)) {
    const a = clip.start, b = clip.start + clip.duration, out = [];
    for (const c of clips) {
      if (c.track !== clip.track || !isVoice(c)) { out.push(c); continue; }
      const s = c.start, e = c.start + c.duration;
      if (whole) continue;
      if (e <= a + EPS || s >= b - EPS) { out.push(c); continue; }
      const speed = (c.props && +c.props.speed) || 1;
      if (a - s >= MIN_PIECE) out.push({ ...c, duration: r4(a - s) });
      if (e - b >= MIN_PIECE) out.push({ ...c, id: a - s >= MIN_PIECE ? newId() : c.id, start: r4(b), in: r4((c.in || 0) + (b - s) * speed), duration: r4(e - b) });
    }
    out.push(clip);
    return out;
  }
  /** The audio track for a voice between from and to: one that already has takes, else one that is free there. */
  function pickTrack(trackIds, clips, isVoice, from = 0, to = Infinity) {
    const free = (id) => !clips.some((c) => c.track === id && !isVoice(c) && c.start < to - EPS && c.start + c.duration > from + EPS);
    const ids = trackIds.filter((id) => /^A\d+$/.test(id)).sort((x, y) => x.slice(1) - y.slice(1));
    return ids.find((id) => free(id) && clips.some((c) => c.track === id && isVoice(c)))
      || ids.find((id) => !clips.some((c) => c.track === id)) || ids.find(free)
      || "A" + (ids.reduce((m, id) => Math.max(m, +id.slice(1)), 0) + 1);
  }
  function levels(data) {
    let peak = 0, sum = 0;
    for (let i = 0; i < data.length; i++) { const x = Math.abs(data[i]); if (x > peak) peak = x; sum += x * x; }
    return { peak, rms: Math.sqrt(sum / Math.max(1, data.length)) };
  }
  const toDb = (x) => (x > 1e-6 ? 20 * Math.log10(x) : -120);
  function median(list) {
    if (!list.length) return 0;
    const s = [...list].sort((a, b) => a - b), m = s.length >> 1;
    return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
  }
  const takesOf = (media, seq) => (media || []).filter((m) => m.voice && m.voice.seq === seq).sort((a, b) => a.voice.take - b.voice.take);
  const nextTake = (media, seq) => takesOf(media, seq).reduce((n, m) => Math.max(n, m.voice.take || 0), 0) + 1;
  /** Which sequence is the prompter: named like one, else null. rows: [{id, name}] */
  function guessPrompter(rows) {
    const r = rows.find((s) => /суфл|suf+l|prompt|телепромпт/i.test(`${s.name || ""} ${s.id}`));
    return r ? r.id : null;
  }
  return { wav24, assemble, clipFor, overlay, pickTrack, levels, toDb, median, takesOf, nextTake, guessPrompter };
});
