/* FableCut x3-local — the final frames of 360 clips rendered on this computer from the Insta360 X3's own
   two lens files, for an export run in this tab.

   The editor shows a 360 clip from its proxy, an equirect panorama of 1920×960 (sphere.js). A final
   render wants the camera's full 2880×2880 lens frames: here they are read from this computer's cache
   (x3-cache), decoded by two WebCodecs decoders and rendered through the clip's view on the GPU
   (x3-lens) — render.py's picture, frame for frame, without the server.

   A clip shows the recording's frame k = ⌊media time · fps⌋ at timeline time t (the frame a player
   shows; the proxy's frames are the recording's) — media time through the clip's speed and speed
   ramps (the editor's mediaTimeAt). A faster clip skips frames (they are still decoded in order, so
   the brightness match runs on as in render.py), a slower one shows a frame again. Before a clip's
   first frame 15 frames warm the brightness match up, as render.py does before each part it renders.
   A clip inside a composition renders at the composition's size.

     sourceFrame(clip, t, fps, frames, mediaTime?) → k    unsupported(clip) → why not, or ""
     lensPlan(movie, windows, warm) → { ranges, windows: [{ first, last, k0, k1 }] }
     open({ store?, items: [{ clip, media, first, last, width?, height? }], width, height, rigOf, mediaTime? }) → Session
       session.need → { bytes, missing, recordings }       what this render needs, and what the cache lacks of it
       session.attach(store)                               a cache opened later (within a click)
       session.fetch({ onProgress, signal })  ·  session.cacheWhole({ onProgress, signal })
       session.covers(clipId) · await session.prepareAt(t, [{ id, clip, view }]) · session.shot(clipId)
       session.stats · session.close() */
(function (root, factory) {
  const req = (name, file) => root[name] || (typeof require === "function" ? require(file) : null);
  const api = factory(req("FableCutMp4", "./mp4-demux"), req("FableCutX3Cache", "./x3-cache"), req("FableCutX3Lens", "./x3-lens"));
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.FableCutX3Local = api;
})(typeof self !== "undefined" ? self : this, function (Mp4, Cache, Lens) {
  "use strict";
  const WARM = 15;

  const parseFps = (f) => { const [a, b] = String(f || "30000/1001").split("/").map(Number); return b ? a / b : a || 30000 / 1001; };
  /** The recording's frame a 360 clip shows at timeline time t. mediaTime(clip, t): the editor's (speed ramps);
   *  without it, in + (t − start) · speed. */
  function sourceFrame(clip, t, fps, frames = Infinity, mediaTime = null) {
    const speed = clip.props && Number.isFinite(+clip.props.speed) && +clip.props.speed > 0 ? +clip.props.speed : 1;
    const mt = mediaTime ? mediaTime(clip, t) : (+clip.in || 0) + (t - (+clip.start || 0)) * speed;
    return Math.max(0, Math.min(frames - 1, Math.floor((mt + 1e-6) * fps)));
  }
  /** Why a clip can't be rendered from its lenses, or "" (every 360 video clip can: any speed, in a composition too). */
  function unsupported(clip) { return clip && clip.kind && clip.kind !== "video" ? "it isn't a video clip" : ""; }
  /** What windows of frames (presentation order) need decoded from one lens file: the byte ranges, and per
   *  window the decode-order samples k0…k1 from the sync sample before its warm-up. */
  function lensPlan(movie, windows, warm = WARM) {
    const out = [], ranges = [];
    for (const [first, last] of windows) {
      const r = Cache.clipByteRanges(movie, first, last, warm);
      out.push({ first, last, k0: r.k0, k1: r.k1 });
      ranges.push(...r.ranges);
    }
    return { ranges: Cache.mergeRanges(ranges, 256 * 1024), windows: out };
  }
  const lensUrl = (mediaId, l) => `/api/x3/raw?media=${encodeURIComponent(mediaId)}&lens=${l}`;
  const rangeReader = (url) => async (s, e) => {
    const r = await fetch(url, { headers: { Range: `bytes=${s}-${e - 1}` } });
    if (r.status !== 206 && !(r.status === 200 && s === 0)) throw new Error(`the server answered ${r.status} for ${url}`);
    return new Uint8Array(await r.arrayBuffer());
  };

  /* ── one clip: two decoders, one renderer ── */
  class LensPair {
    constructor(rec, store, width, height, win = null) {
      this.rec = rec; this.store = store; this.win = win;   // the clip's own planned frames (windows of one recording can overlap)
      this.lens = Lens.createLensRenderer({ rig: rec.rig, width, height });
      this.next = -1; this.dec = null; this.stats = { pairs: 0, restarts: 0, repairs: 0 };
      this.touched = { a: new Set(), b: new Set() }; this.repaired = { a: new Set(), b: new Set() };
    }
    get canvas() { return this.lens.canvas; }
    async frame(k, view) {
      for (;;) {
        try {
          if (this.next < 0 || k < this.next - 1 || k > this.next + 90) this.restart(k);
          while (this.next <= k) {
            const pa = this.take("a", this.next), pb = this.take("b", this.next);
            let fa, fb;
            try { [fa, fb] = await Promise.all([pa, pb]); }
            catch (e) {   // the other lens's frame, if it still comes, is closed; its failure is this one's
              pa.then((f) => f.close(), () => { }); pb.then((f) => f.close(), () => { });
              throw e;
            }
            try { this.lens.measure(fa, fb); } finally { fa.close(); fb.close(); }
            this.next++; this.stats.pairs++;
          }
          break;
        } catch (e) {
          // a cached piece damaged on disk (the wrong length, or bytes the decoder can't decode): fetch the pieces this
          // stretch read again — each piece once — and decode it again; when every piece it read was fetched again
          // already, the failure is the render's error
          if (!e || !e.repairable || !(await this.repair())) throw e;
          this.stats.repairs++;
          this.next = -1;
        }
      }
      this.lens.draw(k, view);
      return this.lens.canvas;
    }
    /** Fetch again the pieces read since the last restart that haven't been fetched again yet (both lenses); false: none left. */
    async repair() {
      this.closeDecoders();
      let any = false;
      for (const l of ["a", "b"]) {
        const L = this.rec.lenses[l], pieces = [...this.touched[l]].filter((i) => !this.repaired[l].has(i));
        if (!pieces.length) continue;
        await this.store.fetch(L.file, L.url, pieces, { force: true });
        for (const i of pieces) this.repaired[l].add(i);
        any = true;
      }
      return any;
    }
    /** Start decoding again WARM frames before k (from the sync sample before them). */
    restart(k) {
      this.closeDecoders(); this.lens.resetGain(); this.stats.restarts++;
      this.touched = { a: new Set(), b: new Set() };
      // this clip's own window: another clip's that also holds k may end sooner (a clip at another speed, overlapping)
      const win = this.win && k >= this.win.first && k <= this.win.last ? this.win
        : this.rec.windows.filter((w) => k >= w.first && k <= w.last).sort((a, b) => b.last - a.last)[0];
      if (!win) throw new Error(`frame ${k} of ${this.rec.name} isn't in what was planned for this render`);
      const start = Math.max(0, k - WARM);   // k ≥ win.first, so this is inside the planned bytes
      this.dec = {};
      for (const l of ["a", "b"]) {
        const L = this.rec.lenses[l], w = L.plan.windows[this.rec.windows.indexOf(win)];
        const d = { l, L, out: new Map(), err: null, wake: null, flushed: false, pos: Mp4.syncBefore(L.mv.samples, L.order[Math.min(start, L.order.length - 1)]), lim: w.k1 };
        const poke = () => { const f = d.wake; d.wake = null; if (f) f(); };
        d.dec = new VideoDecoder({
          output: (f) => { const i = L.shown.get(f.timestamp); if (i == null || i < start || d.out.has(i)) f.close(); else d.out.set(i, f); poke(); },
          error: (e) => { d.err = e; poke(); },
        });
        d.dec.ondequeue = poke;
        const cfg = { codec: L.mv.codec, codedWidth: L.mv.width, codedHeight: L.mv.height };
        if (L.mv.description) cfg.description = L.mv.description;
        d.dec.configure(cfg);
        this.dec[l] = d;
      }
      this.next = start;
    }
    async bytes(L, s) {
      const P = Cache.PIECE, i0 = Math.floor(s.offset / P), i1 = Math.floor((s.offset + s.size - 1) / P);
      const read = async (i) => {
        this.touched[L.lens].add(i);
        try { return await this.store.readPiece(L.file, i); }
        catch (e) { throw Object.assign(e, { repairable: true }); }   // missing or damaged: fetching it again mends it
      };
      if (i0 === i1) { const p = await read(i0); return p.subarray(s.offset - i0 * P, s.offset - i0 * P + s.size); }
      const out = new Uint8Array(s.size);
      for (let i = i0; i <= i1; i++) {
        const p = await read(i), a = Math.max(s.offset, i * P), b = Math.min(s.offset + s.size, (i + 1) * P);
        out.set(p.subarray(a - i * P, b - i * P), a - s.offset);
      }
      return out;
    }
    /** Frame i (presentation order) of lens l, decoded — the caller closes it. */
    async take(l, i) {
      const d = this.dec[l], name = `lens ${l.toUpperCase()} of ${this.rec.name}`;
      for (;;) {
        if (d.err) throw Object.assign(new Error(`${name}: the decoder failed (${d.err.message || d.err})`), { repairable: true });
        const f = d.out.get(i);
        if (f) {
          d.out.delete(i);
          for (const [j, g] of d.out) if (j < i) { g.close(); d.out.delete(j); }
          return f;
        }
        if ([...d.out.keys()].some((j) => j > i)) throw new Error(`${name}: frame ${i} never came out of the decoder`);
        let fed = false;
        while (d.pos <= d.lim && d.dec.decodeQueueSize < 6 && d.out.size < 6) {
          const s = d.L.mv.samples[d.pos++];
          const data = await this.bytes(d.L, s);
          if (d.dec.state === "closed") throw new Error(`${name}: the decoder was closed`);
          d.dec.decode(new EncodedVideoChunk({ type: s.key ? "key" : "delta", timestamp: Math.round(s.pts * 1e6), duration: Math.round(s.dur * 1e6), data }));
          fed = true;
        }
        if (!fed && d.pos > d.lim && d.dec.decodeQueueSize === 0) {
          if (d.flushed) throw new Error(`${name}: frame ${i} is past what was planned for this render`);
          d.flushed = true;   // the window's end: what the decoder still holds comes out
          await d.dec.flush().catch((e) => { d.err = d.err || e; });
          continue;
        }
        await new Promise((res) => { d.wake = res; setTimeout(res, 50); });
      }
    }
    closeDecoders() {
      if (!this.dec) return;
      for (const d of Object.values(this.dec)) {
        for (const f of d.out.values()) f.close();
        d.out.clear();
        try { if (d.dec.state !== "closed") d.dec.close(); } catch { }
      }
      this.dec = null;
    }
    close() { this.closeDecoders(); this.lens.dispose(); }
  }

  /** Open a render: the recordings' rigs and movie boxes (fetched once into the cache), and what the cache needs. */
  async function open({ store, items, width, height, rigOf, mediaTime = null }) {
    const recs = new Map(), clips = new Map();
    for (const it of items) {
      let r = recs.get(it.media.id);
      if (!r) {
        const rig = await rigOf(it.media.id);
        r = { id: it.media.id, name: it.media.name || it.media.id, rig, fps: parseFps(rig.fps), frames: +rig.frames || Infinity, lenses: {}, windows: [] };
        for (const l of ["a", "b"]) {
          const file = rig.raw[l], url = lensUrl(r.id, l);
          const mv = Mp4.parseMovie(store ? await store.moov(file, url, Mp4.findMoov) : await Mp4.findMoov(rangeReader(url), file.size));
          if (!mv || !mv.samples.length) throw new Error(`no video in lens ${l.toUpperCase()} of ${r.name}`);
          const order = Mp4.presentationOrder(mv.samples);
          r.lenses[l] = { lens: l, file, url, mv, order, shown: new Map(order.map((k, i) => [Math.round(mv.samples[k].pts * 1e6), i])) };
        }
        recs.set(r.id, r);
      }
      const w = { first: it.first, last: it.last };
      r.windows.push(w);
      clips.set(it.clip.id, { rec: r, clip: it.clip, win: w, width: it.width || width, height: it.height || height });
    }
    const need = { bytes: 0, missing: 0, recordings: [] };
    for (const r of recs.values()) for (const l of ["a", "b"]) r.lenses[l].plan = lensPlan(r.lenses[l].mv, r.windows.map((w) => [w.first, w.last]));
    /** What the cache holds for this render (without a store: nothing yet). */
    async function measure() {
      need.bytes = 0; need.missing = 0; need.recordings = [];
      for (const r of recs.values()) {
        const info = { id: r.id, name: r.name, size: 0, bytes: 0, missing: 0 };
        for (const l of ["a", "b"]) {
          const L = r.lenses[l], pieces = Cache.piecesFor(L.plan.ranges, L.file.size);
          const all = pieces.reduce((s, i) => s + Math.min(Cache.PIECE, L.file.size - i * Cache.PIECE), 0);
          info.size += L.file.size; info.bytes += all; info.missing += store ? (await store.plan(L.file, L.plan.ranges)).bytes : all;
        }
        need.bytes += info.bytes; need.missing += info.missing; need.recordings.push(info);
      }
      return need;
    }
    await measure();
    const sources = new Map(), shots = new Map();
    const stats = { frames: 0, waitMs: 0, repairs: 0 };

    /** Fetch pieces into the cache, one file after another, with one progress for all of them. */
    async function fill(list, { onProgress, signal } = {}) {
      const total = list.reduce((s, x) => s + x.bytes, 0), t0 = performance.now();
      let before = 0;
      for (const x of list) {
        if (!x.missing.length) continue;
        await store.fetch(x.file, x.url, x.missing, {
          signal,
          onProgress: (p) => {
            if (!onProgress) return;
            const done = before + p.done, secs = (performance.now() - t0) / 1000, rate = done / Math.max(0.001, secs);
            onProgress({ done, total, bytesPerSecond: rate, eta: (total - done) / Math.max(1, rate), file: x.file.name });
          },
        });
        before += x.bytes;
      }
      return { fetched: before };
    }
    const lensesOf = () => [...recs.values()].flatMap((r) => ["a", "b"].map((l) => r.lenses[l]));
    const session = {
      need, recordings: [...recs.values()].map((r) => ({ id: r.id, name: r.name })),
      get store() { return store; },
      /** Use this cache (opened later, e.g. within a click): what it lacks is measured again. */
      async attach(s) { store = s; return measure(); },
      /** Fill the cache with what this render needs. */
      async fetch(opts) {
        const list = [];
        for (const L of lensesOf()) {
          const p = await store.plan(L.file, L.plan.ranges);
          list.push({ file: L.file, url: L.url, missing: p.missing, bytes: p.bytes });
        }
        const r = await fill(list, opts);
        await measure();
        return r;
      },
      /** Every piece of the recordings in use (to re-render them later with any view, without the server). */
      async cacheWhole(opts) {
        const list = [];
        for (const L of lensesOf()) {
          const p = await store.plan(L.file, [[0, L.file.size]]);
          list.push({ file: L.file, url: L.url, missing: p.missing, bytes: p.bytes });
        }
        return fill(list, opts);
      },
      covers: (id) => clips.has(id),
      shot: (id) => shots.get(id) || null,
      /** Render the 360 clips on screen at t: [{ id, clip, view }] (clips no longer on screen let their decoders go). */
      async prepareAt(t, list) {
        const on = new Set(list.map((x) => x.id));
        for (const [id, src] of sources) {
          if (on.has(id)) continue;
          const c = clips.get(id).clip;
          if (t >= (+c.start || 0) + (+c.duration || 0) || t < (+c.start || 0)) { src.close(); sources.delete(id); shots.delete(id); }
        }
        const w0 = performance.now();
        for (const { id, clip, view } of list) {
          const e = clips.get(id);
          if (!e) continue;
          let src = sources.get(id);
          if (!src) {
            if (!store) throw new Error("no cache to read the lens files from");
            src = new LensPair(e.rec, store, e.width, e.height, e.win); sources.set(id, src);
          }
          const k = sourceFrame(clip || e.clip, t, e.rec.fps, e.rec.frames, mediaTime);
          const before = src.stats.repairs;
          try { shots.set(id, await src.frame(k, view)); }
          finally { stats.repairs += src.stats.repairs - before; }
          stats.frames++;
        }
        stats.waitMs += performance.now() - w0;
      },
      get stats() { return { ...stats, sources: sources.size }; },
      close() { for (const s of sources.values()) s.close(); sources.clear(); shots.clear(); },
    };
    return session;
  }

  return { WARM, parseFps, sourceFrame, unsupported, lensPlan, open, LensPair };
});
