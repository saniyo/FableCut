/* FableCut speech-lines — what was said, sorted for the edit: talk, take marks, repeats; and is every phrase on the
   timeline whole? Plain functions, no dependencies: the browser (global `FableCutLines`), the server and the tests share them.

   A line is one phrase of one voice: {start, end, voice, text, words: [[text, start, end, sure 0..1], …], alt?} in seconds of
   the file. `alt` is a second hearing that disagrees. The owner's corrections ({kind, text}) are kept apart (doc.edits, by the
   line's start), so hearing a file again doesn't lose them. */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api; else root.FableCutLines = api;
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";
  const KINDS = { talk: "Talk", mark: "Take mark", out: "Not for the video" };
  const r3 = (x) => Math.round(x * 1000) / 1000;
  const norm = (s) => String(s).toLowerCase().replace(/[’ʼ`]/g, "'").replace(/[^\p{L}\p{N}' ]+/gu, " ").replace(/\s+/g, " ").trim();
  const MARK = /^(ну |так |ok |okay )?(дубл\p{L}*|кадр|мітка|мітку|сцена|дубль|take|scene|shot|slate|marker)( |$)/u;
  const DONE = /^(ще раз|давай ще раз|заново|стоп|знято|є знято|one more time|once more|cut|stop recording)$/u;
  const FILL = /(^| )(бла бла|bla bla|blah blah)( |$)/u;
  // what speech models write when nobody speaks
  const GHOST = /^(дякую за (перегляд|увагу)|дякуємо за перегляд|субтитр|продовження слідує|thanks for watching|thank you for watching|subtitles by)/u;

  // said at the end of a take, about the take
  const GOOD = /^(це |так |є )?(добрий|добре|хороший|гарний|чистий|good) (дубл\p{L}*|кадр|take|shot)$/u, BAD = /^(це |так |є )?(брак|поганий (дубл\p{L}*|кадр)|bad take|no good)$/u;

  /** talk, mark (a spoken take mark), or out (filler, or words a model invents in silence), and why. */
  function kind(text) {
    const t = norm(text);
    if (!t || GHOST.test(t)) return { kind: "out", why: "probably not said at all" };
    if (GOOD.test(t)) return { kind: "mark", says: "good" }; if (BAD.test(t)) return { kind: "mark", says: "bad" };
    if (MARK.test(t) || DONE.test(t)) return { kind: "mark" };
    if (FILL.test(t)) return { kind: "out", why: "filler words" };
    return { kind: "talk" };
  }
  /** How much two phrases say the same, 0..1 (shared words over all words, near spellings count). */
  function alike(a, b) {
    const A = norm(a).split(" ").filter(Boolean), B = norm(b).split(" ").filter(Boolean); if (!A.length || !B.length) return 0;
    const same = (x, y) => x === y || (Math.min(x.length, y.length) > 3 && x.slice(0, 4) === y.slice(0, 4)), left = [...B]; let n = 0;
    for (const x of A) { const k = left.findIndex((y) => same(x, y)); if (k >= 0) { left.splice(k, 1); n++; } }
    return (2 * n) / (A.length + B.length);
  }
  const key = (l) => l.start.toFixed(2);
  /** The lines of one file with the owner's corrections on them, each with kind, why, unsure, take (good or bad, when it was said). */
  function lines(doc) {
    const out = sorted(doc); let from = 0;
    out.forEach((l, n) => {                                       // a take runs from its mark to the next one, or to what was said about it
      if (l.kind !== "mark") return; const said = !l.set && kind(l.text).says;
      if (said) for (const x of out.slice(from, n)) if (x.kind === "talk") { x.take = said; if (said === "bad" && !x.set) { x.kind = "out"; x.why = "you called this take bad"; } }
      from = n + 1;
    });
    return out;
  }
  function sorted(doc) {
    return (doc?.lines || []).map((l, n) => {
      const e = doc.edits?.[key(l)] || {}, text = e.text || l.text, k = e.kind ? { kind: e.kind } : kind(text);
      const weak = l.words.filter((w) => w[3] < 0.5).length;
      return { ...l, n, key: key(l), text, heard: l.text, kind: k.kind, why: k.why || "", set: !!e.kind, edited: !!e.text, unsure: !e.text && (!!l.alt || weak * 3 >= l.words.length) };
    });
  }
  /** Lines said more than once: [{file, line}, …] groups, in the order given. Only phrases of four words and more. */
  function repeats(files) {
    const all = files.flatMap((f) => f.lines.filter((l) => l.kind === "talk" && norm(l.text).split(" ").length >= 4).map((line) => ({ file: f.src, line }))), out = [];
    for (const x of all) { const g = out.find((g) => alike(g[0].line.text, x.line.text) >= 0.7); if (g) g.push(x); else out.push([x]); }
    return out.filter((g) => g.length > 1);
  }

  /** Pieces of one file that play on without a jump count as one: [{src, from, to, start, parts}] */
  function joined(shots) {
    const out = [];
    for (const s of [...shots].sort((a, b) => a.start - b.start)) {
      const to = s.in + s.duration * s.speed, p = out.find((x) => x.src === s.src && x.track === s.track && Math.abs(x.at - s.start) < 0.05 && Math.abs(x.to - s.in) < 0.1 && x.speed === s.speed && (x.volume > 0.3) === (s.volume > 0.3));
      if (p) { p.to = to; p.at = s.start + s.duration; p.parts.push(s); } else out.push({ src: s.src, track: s.track, from: s.in, to, at: s.start + s.duration, speed: s.speed, volume: s.volume, parts: [s] });
    }
    return out;
  }
  /** What is wrong with the speech in the edit. shots: [{id, src, track, start, in, duration, speed, volume}] that sound;
   *  of(src) → lines() of that file. Returns [{type: mark|out|cut|under, at, shot, line, head, tail, word, from, to}], by time;
   *  from/to is the part of the file that would make it right (null when only silence helps). */
  function check(shots, of, { slack = 0.12, lead = 0.12, tail = 0.18 } = {}) {
    const out = [];
    for (const s of joined(shots)) {
      const all = of(s.src) || [], heard = all.filter((l) => Math.min(l.end, s.to) - Math.max(l.start, s.from) > 0.08); if (!heard.length) continue;
      const time = (t) => { const p = s.parts.find((p) => t < p.in + p.duration * p.speed) || s.parts[s.parts.length - 1]; return { at: r3(Math.max(p.start, p.start + (t - p.in) / p.speed)), shot: p.id }; };
      const loud = s.volume > 0.3, good = heard.filter((l) => l.kind === "talk");
      for (const l of heard) {
        const base = { line: l, src: s.src, ...time(Math.max(l.start, s.from)), first: s.parts[0].id, last: s.parts[s.parts.length - 1].id };
        if (l.kind !== "talk") {
          let from = null, to = null;                                  // cut it off when it is at an edge and something is left
          const before = Math.max(s.from, ...all.filter((x) => x.end <= l.start).map((x) => x.end)), after = Math.min(s.to, ...all.filter((x) => x.start >= l.end).map((x) => x.start));
          if (l.start - s.from < s.to - l.end) { if (s.to - l.end > 0.8) [from, to] = [Math.max(l.end + 0.05, Math.min(after - lead, l.end + tail)), s.to]; }
          else if (l.start - s.from > 0.8) [from, to] = [s.from, Math.min(l.start - 0.05, Math.max(before + tail, l.start - lead))];
          out.push({ type: l.kind, ...base, from: from && r3(from), to: to && r3(to) }); continue;
        }
        if (!loud) { out.push({ type: "under", ...base, from: null, to: null }); continue; }
        const head = Math.max(0, s.from - l.start), end = Math.max(0, l.end - s.to); if (head <= slack && end <= slack) continue;
        const inside = (t) => l.words.some((w) => t > w[1] + 0.04 && t < w[2] - 0.04);
        const from = head > slack ? Math.max(0, l.start - lead) : s.from, to = end > slack ? l.end + tail : s.to;
        out.push({ type: "cut", ...base, head: r3(head), tail: r3(end), word: (head > slack && inside(s.from)) || (end > slack && inside(s.to)), only: good.length === 1, from: r3(from), to: r3(to) });
      }
    }
    return out.sort((a, b) => a.at - b.at);
  }
  /** Give a run of shots (first … last, one file, no jumps) another window of the file, and move what follows. Pure:
   *  returns {clips: Map id → {start, in, duration}, by, from, to}; copies on other tracks (blur) follow their shot. */
  function refit(clips, first, last, from, to, len = Infinity) {
    const A = clips.find((c) => c.id === first), B = clips.find((c) => c.id === last); if (!A || !B) return null;
    const sp = +(A.props?.speed) || 1, r4 = (x) => Math.round(x * 1e4) / 1e4, t0 = A.start, t1 = B.start + B.duration;
    from = Math.max(0, from); to = Math.min(len, to); const head = (A.in - from) / sp, tail = (to - (B.in + B.duration * sp)) / sp, ch = new Map();
    const twin = (x, c) => c.mediaId === x.mediaId && Math.abs(c.start - x.start) < 0.02 && Math.abs(c.duration - x.duration) < 0.02;
    if (A.duration + head + (A === B ? tail : 0) < 0.2 || B.duration + tail + (A === B ? head : 0) < 0.2) return null;
    for (const c of clips) {
      const isA = c === A || twin(A, c), isB = c === B || twin(B, c); let { start, duration } = c, inn = c.in || 0;
      if (isA) { inn -= head * sp; duration += head; if (isB) duration += tail; }
      else if (isB) { start += head; duration += tail; }
      else if (start >= t1 - 0.02) start += head + tail;
      else if (start >= t0 - 0.001) { start = Math.max(t0, start + head); if (c.start + c.duration >= t1 - 0.02 && c.start + c.duration <= t1 + 0.02) duration = Math.max(0.1, t1 + head + tail - start); }
      else continue;
      if (Math.abs(start - c.start) > 1e-4 || Math.abs(inn - (c.in || 0)) > 1e-4 || Math.abs(duration - c.duration) > 1e-4) ch.set(c.id, { start: r4(start), in: r4(inn), duration: r4(duration) });
    }
    return { clips: ch, by: r4(head + tail), at: t1, head: r4(head), t0 };
  }
  return { KINDS, kind, alike, norm, lines, repeats, joined, check, refit, key };
});
