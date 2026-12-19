/* FableCut x3-cache — the Insta360 X3 lens files a 360 render on this computer needs,
   fetched from the editor's server (GET /api/x3/raw) and kept on this computer's disk.

   Only what the timeline uses is fetched: for each 360 clip, from the sync sample at or
   before its first frame (less a few warm-up frames) to its last frame, per lens, plus
   the movie box. The file is kept as 4 MB pieces on a fixed grid (c<i>.bin) with an
   index.json beside them, in a folder per recording file named after its name, size and
   modification time — another file under the same name is another folder. A piece is
   written whole or not at all, so an interrupted fetch resumes where it stopped, and
   nothing has to be rewritten to fill a hole. (A single sparse file would need the whole
   file copied on every write through the File System Access API.)

   Where: a folder the user picks once (File System Access — e.g. on a roomy drive; the
   handle is kept in IndexedDB and asked for again within a click), or the browser's own
   storage (OPFS) only when it has room to spare. Both are directory handles, so one
   store serves both.

     piecesFor(ranges, size, piece) · mergeRanges(list, gap) · clipByteRanges(movie, first, last, warm)
     openStore({ pick, need, ask }) → Store   (pick: show the folder picker if there is no folder yet; need: bytes)
     pickFolder() → Store   (a new folder, kept for next time)   folderState() → null | { name, permission }
     store.plan(file, ranges) → { pieces, missing, bytes }   store.fetch(file, url, missing, { onProgress, signal })
     store.read(file, start, end) → Uint8Array   store.readPiece(file, i)   store.usage() · store.clear() · store.where */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.FableCutX3Cache = api;
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";
  const PIECE = 4 * 1024 * 1024;

  /** Byte ranges [[start, end), …] sorted and merged; ranges closer than `gap` join. */
  function mergeRanges(list, gap = 0) {
    const s = list.filter((r) => r[1] > r[0]).map((r) => [r[0], r[1]]).sort((a, b) => a[0] - b[0]);
    const out = [];
    for (const r of s) {
      const last = out[out.length - 1];
      if (last && r[0] <= last[1] + gap) last[1] = Math.max(last[1], r[1]);
      else out.push(r);
    }
    return out;
  }
  /** The pieces (indices on the PIECE grid of a file of `size` bytes) that cover the ranges. */
  function piecesFor(ranges, size, piece = PIECE) {
    const set = new Set();
    for (const [s, e] of mergeRanges(ranges)) {
      const a = Math.max(0, Math.floor(s / piece)), b = Math.min(Math.ceil(size / piece) - 1, Math.floor((Math.min(e, size) - 1) / piece));
      for (let i = a; i <= b; i++) set.add(i);
    }
    return [...set].sort((x, y) => x - y);
  }
  /** What frames first…last (presentation order) of a movie (mp4-demux parseMovie) need decoded:
   *  decode-order samples k0…k1 from the sync sample at or before first − warm, and their bytes. */
  function clipByteRanges(movie, first, last, warm = 0) {
    const S = movie.samples, order = S.map((_, i) => i).sort((a, b) => S[a].pts - S[b].pts);
    const f = Math.max(0, Math.min(order.length - 1, first - warm)), l = Math.max(f, Math.min(order.length - 1, last));
    const want = order.slice(f, l + 1);
    let k0 = Math.min(...want);
    while (k0 > 0 && !S[k0].key) k0--;
    const k1 = Math.max(...want);
    return { k0, k1, ranges: mergeRanges(S.slice(k0, k1 + 1).map((s) => [s.offset, s.offset + s.size]), 256 * 1024) };
  }

  /* ── where the pieces live ── */
  const DB = "fablecut-x3-cache", STORE = "handles";
  function idb(mode, fn) {
    return new Promise((resolve, reject) => {
      const rq = indexedDB.open(DB, 1);
      rq.onupgradeneeded = () => rq.result.createObjectStore(STORE);
      rq.onerror = () => reject(rq.error);
      rq.onsuccess = () => {
        const tx = rq.result.transaction(STORE, mode), st = tx.objectStore(STORE), r = fn(st);
        tx.oncomplete = () => resolve(r && r.result); tx.onerror = () => reject(tx.error);
      };
    });
  }
  async function savedFolder() { try { return await idb("readonly", (st) => st.get("folder")); } catch { return null; } }
  async function saveFolder(h) { try { await idb("readwrite", (st) => st.put(h, "folder")); } catch { } }
  async function forgetFolder() { try { await idb("readwrite", (st) => st.delete("folder")); } catch { } }

  /** The cache folder: the one the user picked (asked again for permission if needed — call within a click), a new
   *  pick (pick:true), or the browser's own storage when it has three times `need` to spare. Throws a readable error.
   *  ask:false never asks: a folder that needs the user's permission throws (code "permission") instead. */
  async function openStore({ pick = false, need = 0, preferBrowser = false, ask = true, fallback = true } = {}) {
    if (!preferBrowser && typeof self.showDirectoryPicker === "function") {
      let h = await savedFolder();
      if (h) {
        let p = await h.queryPermission({ mode: "readwrite" });
        if (p !== "granted" && !ask) throw Object.assign(new Error(`this computer's cache folder “${h.name}” asks for access when you render`), { code: "permission", folder: h.name });
        if (p !== "granted") p = await h.requestPermission({ mode: "readwrite" }).catch(() => "denied");
        // fallback:false — a refused folder is an answer, not a reason to use the browser's storage instead
        if (p !== "granted" && !fallback) throw Object.assign(new Error(`access to the cache folder “${h.name}” was refused`), { code: "permission", folder: h.name });
        if (p !== "granted") h = null;
      }
      if (!h && pick) return pickFolder();
      if (h) return new Store(h, "folder", h.name);
    }
    if (navigator.storage && navigator.storage.getDirectory) {
      const est = navigator.storage.estimate ? await navigator.storage.estimate() : null;
      const free = est ? est.quota - est.usage : 0;
      if (need && free < need * 3)
        throw new Error(`the browser's own storage has ${Math.round(free / 1e6)} MB free, not enough for ${Math.round(need / 1e6)} MB with room to spare — pick a cache folder on a roomier drive`);
      return new Store(await (await navigator.storage.getDirectory()).getDirectoryHandle("fablecut-x3", { create: true }), "browser", "browser storage");
    }
    throw new Error("this browser can't keep files: no File System Access and no origin private file system");
  }

  /** The cache folder chosen before, and whether it may be used without asking: null | { name, permission }. */
  async function folderState() {
    if (typeof self.showDirectoryPicker !== "function") return null;
    const h = await savedFolder();
    if (!h) return null;
    let permission = "prompt";
    try { permission = await h.queryPermission({ mode: "readwrite" }); } catch { }
    return { name: h.name, permission };
  }
  /** Ask the user for a (new) cache folder and keep it. */
  async function pickFolder() {
    const h = await self.showDirectoryPicker({ id: "fablecut-x3-cache", mode: "readwrite", startIn: "documents" });
    await saveFolder(h);
    return new Store(h, "folder", h.name);
  }

  const keyOf = (file) => `${String(file.name).replace(/[^\w.-]+/g, "_")}-${file.size}-${file.mtime}`;
  class Store {
    constructor(dir, kind, where) { this.dir = dir; this.kind = kind; this.where = where; this.idx = new Map(); }
    async folder(file) { return this.dir.getDirectoryHandle(keyOf(file), { create: true }); }
    async index(file) {
      const k = keyOf(file);
      if (this.idx.has(k)) return this.idx.get(k);
      let ix = { name: file.name, size: file.size, mtime: file.mtime, piece: PIECE, have: [], moov: null };
      try { const f = await (await (await this.folder(file)).getFileHandle("index.json")).getFile(); ix = { ...ix, ...JSON.parse(await f.text()) }; } catch { }
      if (ix.size !== file.size || ix.piece !== PIECE) ix.have = [];
      ix.haveSet = new Set(ix.have);
      this.idx.set(k, ix);
      return ix;
    }
    async saveIndex(file, ix) {
      ix.have = [...ix.haveSet].sort((a, b) => a - b);
      const w = await (await (await this.folder(file)).getFileHandle("index.json", { create: true })).createWritable();
      const { haveSet, ...plain } = ix;
      await w.write(JSON.stringify(plain)); await w.close();
    }
    /** Pieces the ranges need, those not here yet, and how many bytes those are. */
    async plan(file, ranges) {
      const ix = await this.index(file), pieces = piecesFor(ranges, file.size), missing = pieces.filter((i) => !ix.haveSet.has(i));
      const bytes = missing.reduce((s, i) => s + Math.min(PIECE, file.size - i * PIECE), 0);
      return { pieces, missing, bytes };
    }
    /** The movie box, kept beside the pieces: fetched once (a few hundred kB), never with the 4 MB grid. */
    async moov(file, url, findMoov) {
      const ix = await this.index(file), dir = await this.folder(file);
      if (ix.moov) { try { return new Uint8Array(await (await (await dir.getFileHandle("moov.bin")).getFile()).arrayBuffer()); } catch { } }
      const read = async (s, e) => new Uint8Array(await (await fetchOk(url, s, e)).arrayBuffer());
      const box = await findMoov(read, file.size);
      if (!box) throw new Error(`no movie box in ${file.name}`);
      const w = await (await dir.getFileHandle("moov.bin", { create: true })).createWritable();
      await w.write(box); await w.close();
      ix.moov = { bytes: box.length }; await this.saveIndex(file, ix);
      return box;
    }
    /** Fetch the missing pieces (a few at a time), each written whole; onProgress({done, total, bytesPerSecond, eta}).
     *  force: fetch them even if the index has them (a piece found damaged on disk). */
    async fetch(file, url, missing, { onProgress, signal, parallel = 3, force = false } = {}) {
      const ix = await this.index(file), dir = await this.folder(file), todo = missing.filter((i) => force || !ix.haveSet.has(i));
      if (force && this.lru) for (const i of todo) this.lru.delete(keyOf(file) + "/" + i);
      const total = todo.reduce((s, i) => s + Math.min(PIECE, file.size - i * PIECE), 0);
      let done = 0, next = 0, sinceSave = 0;
      const t0 = performance.now();
      const one = async () => {
        while (next < todo.length) {
          if (signal && signal.aborted) throw new DOMException("cancelled", "AbortError");
          const i = todo[next++], s = i * PIECE, e = Math.min(file.size, s + PIECE);
          const data = new Uint8Array(await (await fetchOk(url, s, e, signal)).arrayBuffer());
          if (data.length !== e - s) throw new Error(`the server sent ${data.length} bytes for a ${e - s}-byte piece of ${file.name}`);
          const w = await (await dir.getFileHandle(`c${i}.bin`, { create: true })).createWritable();
          await w.write(data); await w.close();
          ix.haveSet.add(i); done += data.length;
          if (++sinceSave >= 4) { sinceSave = 0; await this.saveIndex(file, ix); }
          const secs = (performance.now() - t0) / 1000, rate = done / Math.max(0.001, secs);
          if (onProgress) onProgress({ done, total, bytesPerSecond: rate, eta: (total - done) / Math.max(1, rate) });
        }
      };
      try { await Promise.all(Array.from({ length: Math.min(parallel, todo.length) }, one)); }
      finally { await this.saveIndex(file, ix); }
      return { fetched: done };
    }
    /** Bytes start…end of a cached file (every piece they touch must be here). */
    async read(file, start, end) {
      const ix = await this.index(file), dir = await this.folder(file), out = new Uint8Array(end - start);
      for (let i = Math.floor(start / PIECE); i * PIECE < end; i++) {
        if (!ix.haveSet.has(i)) throw new Error(`${file.name}: bytes ${i * PIECE}… aren't cached`);
        const f = await (await dir.getFileHandle(`c${i}.bin`)).getFile();
        const a = Math.max(start, i * PIECE), b = Math.min(end, (i + 1) * PIECE);
        out.set(new Uint8Array(await f.slice(a - i * PIECE, b - i * PIECE).arrayBuffer()), a - start);
      }
      return out;
    }
    /** One whole cached piece (i) — the last few read are kept in memory, as a decoder reads on through them. */
    async readPiece(file, i) {
      const key = keyOf(file) + "/" + i, lru = this.lru || (this.lru = new Map());
      if (lru.has(key)) { const d = lru.get(key); lru.delete(key); lru.set(key, d); return d; }
      const ix = await this.index(file);
      if (!ix.haveSet.has(i)) throw new Error(`${file.name}: bytes ${i * PIECE}… aren't cached`);
      const d = new Uint8Array(await (await (await (await this.folder(file)).getFileHandle(`c${i}.bin`)).getFile()).arrayBuffer());
      // a piece is always whole: one of another length was damaged on disk (fetch it again: fetch(…, {force:true}))
      const want = Math.min(PIECE, file.size - i * PIECE);
      if (d.length !== want) throw Object.assign(new Error(`${file.name}: cached piece ${i} is ${d.length} bytes, not ${want} — damaged on disk`), { code: "damaged", piece: i });
      lru.set(key, d);
      while (lru.size > 6) lru.delete(lru.keys().next().value);
      return d;
    }
    /** Bytes kept (what the indexes say), and per file. */
    async usage() {
      let bytes = 0; const files = [];
      for await (const [name, h] of this.dir.entries()) {
        if (h.kind !== "directory") continue;
        try {
          const ix = JSON.parse(await (await (await h.getFileHandle("index.json")).getFile()).text());
          const b = (ix.have || []).reduce((s, i) => s + Math.min(PIECE, ix.size - i * PIECE), 0) + ((ix.moov && ix.moov.bytes) || 0);
          bytes += b; files.push({ name: ix.name, size: ix.size, cached: b });
        } catch { }
      }
      return { bytes, files };
    }
    async clear() {
      const names = [];
      for await (const [name, h] of this.dir.entries()) if (h.kind === "directory" && /-\d+-\d+$/.test(name)) names.push(name);
      for (const n of names) await this.dir.removeEntry(n, { recursive: true });
      this.idx.clear(); if (this.lru) this.lru.clear();
      return names.length;
    }
  }
  async function fetchOk(url, s, e, signal) {
    const r = await fetch(url, { headers: { Range: `bytes=${s}-${e - 1}` }, signal });
    if (r.status !== 206 && !(r.status === 200 && s === 0)) throw new Error(`the server answered ${r.status} for bytes ${s}–${e} (${(await r.text().catch(() => "")).slice(0, 160)})`);
    return r;
  }

  return { PIECE, mergeRanges, piecesFor, clipByteRanges, openStore, pickFolder, folderState, forgetFolder, keyOf, Store };
});
