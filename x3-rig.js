/* FableCut x3-rig — what a computer needs to render a 360 clip from the Insta360 X3's
   own lens files: the files themselves (byte ranges) and the rig (calibration and the
   camera's orientation on every frame), served by the editor's server.

   A 360 media entry names its recording's sidecar (`spherical.sidecar`); the sidecar
   names the raw lens files, the calibration and the orientation on the server's disk.
   Nothing here takes a path from a request, and nothing a client can write is trusted:
   · the sidecar must be a file the station's ingest360.py put in media/x3/
     (/media/x3/<name>.x3.json — no editor request writes into media/x3/, media-files.js);
   · every file it names must lie inside one of the allowed roots (FABLECUT_X3_ROOTS)
     after symlinks are resolved;
   · a lens file is an Insta360 lens recording by name (VID_<date>_<time>_00_<n>.insv for
     lens a, …_10_… for b), the calibration a .json, the orientation an .npz.

     sidecarFile(src, mediaDir)        → the sidecar's path, or throws (403 / 404)
     rawFile(sidecarFile, lens, roots) → the lens file's path ("a" = _00_, "b" = _10_), or throws (code 403 / 404)
     rig(sidecarFile, roots)           → { frames, fps, calib, orient: { R, heading }, raw: { a, b } (size, mtime) }
     readNpz(buffer)                   → { name: { shape, data: Float64Array } } (numpy .npz: stored or deflated, '<f8')
   Zero dependencies (zlib for deflated npz members). */
"use strict";
const fs = require("fs");
const path = require("path");
const zlib = require("zlib");

function fail(code, msg) { const e = new Error(msg); e.code = code; return e; }

/** The allowed roots, resolved (a root that doesn't exist is dropped). */
function normRoots(roots) {
  return (roots || []).map((r) => { try { return fs.realpathSync(r); } catch { return null; } }).filter(Boolean);
}
/** file resolved and inside a root, else throws 403. */
function inside(file, roots) {
  let real;
  try { real = fs.realpathSync(file); } catch { throw fail(404, "not found: " + path.basename(String(file))); }
  const ok = normRoots(roots).some((r) => real === r || real.startsWith(r + path.sep));
  if (!ok) throw fail(403, `${path.basename(real)} is outside the folders this server may read for 360 renders (FABLECUT_X3_ROOTS)`);
  return real;
}
function readSidecar(sidecarFile) {
  let s;
  try { s = JSON.parse(fs.readFileSync(sidecarFile, "utf8")); } catch { throw fail(404, "the recording's sidecar can't be read"); }
  if (!s || s.format !== "fablecut-x3" || !s.raw) throw fail(400, "not an Insta360 X3 sidecar (format fablecut-x3)");
  return s;
}
/** The sidecar a 360 media entry names: only a file directly in media/x3/ named <name>.x3.json — the station
 *  writes there, no editor request does (an uploaded or moved file can't become a sidecar). */
function sidecarFile(src, mediaDir) {
  let s;
  try { s = decodeURIComponent(String(src || "")); } catch { throw fail(400, "the sidecar's path is malformed"); }
  const m = /^\/media\/x3\/([^/\\]+\.x3\.json)$/.exec(s);
  if (!m || m[1].startsWith(".")) throw fail(403, "a recording's sidecar is /media/x3/<name>.x3.json — the station's ingest360.py writes it there");
  let real, dir;
  try { dir = fs.realpathSync(path.join(mediaDir, "x3")); real = fs.realpathSync(path.join(dir, m[1])); }
  catch { throw fail(404, "the recording's sidecar is missing"); }
  if (path.dirname(real) !== dir || !fs.statSync(real).isFile()) throw fail(403, "a recording's sidecar is a file in media/x3/");
  return real;
}
const LENS_NAME = { a: /^[A-Za-z]+(?:_[A-Za-z]+)*_\d{8}_\d{6}_00_\d+\.insv$/, b: /^[A-Za-z]+(?:_[A-Za-z]+)*_\d{8}_\d{6}_10_\d+\.insv$/ };
function rawFile(sidecarFile, lens, roots) {
  if (lens !== "a" && lens !== "b") throw fail(400, "lens is a or b");
  const s = readSidecar(sidecarFile), f = s.raw[lens];
  if (typeof f !== "string" || !f) throw fail(404, `the sidecar names no lens ${lens} file`);
  const real = inside(f, roots);
  // the file itself (after links), by the camera's own naming: VID_<date>_<time>_00_<n>.insv is lens a, _10_ lens b
  if (!LENS_NAME[lens].test(path.basename(real))) throw fail(403, `lens ${lens} is an Insta360 recording named like VID_20260907_194749_${lens === "a" ? "00" : "10"}_008.insv`);
  return real;
}
/** The calibration (.json) or orientation (.npz) a sidecar names, inside the roots. */
function rigFile(f, ext, roots) {
  const real = inside(f, roots);
  if (path.extname(real).toLowerCase() !== ext) throw fail(403, `the recording's ${ext === ".json" ? "calibration is a .json" : "orientation is an .npz"} file`);
  return real;
}

/** numpy .npy → { shape, data } (little-endian float64 / float32 / int64, C order). */
function readNpy(b) {
  if (b[0] !== 0x93 || b.toString("latin1", 1, 6) !== "NUMPY") throw new Error("not an .npy");
  const major = b[6], hl = major >= 2 ? b.readUInt32LE(8) : b.readUInt16LE(8), h0 = major >= 2 ? 12 : 10;
  const header = b.toString("latin1", h0, h0 + hl);
  const descr = /'descr':\s*'([^']+)'/.exec(header)?.[1], fortran = /'fortran_order':\s*True/.test(header);
  const shape = (/'shape':\s*\(([^)]*)\)/.exec(header)?.[1] || "").split(",").map((x) => x.trim()).filter(Boolean).map(Number);
  if (fortran) throw new Error("fortran-order arrays aren't read");
  const n = shape.reduce((a, v) => a * v, 1), off = h0 + hl, out = new Float64Array(n);
  if (descr === "<f8") for (let i = 0; i < n; i++) out[i] = b.readDoubleLE(off + 8 * i);
  else if (descr === "<f4") for (let i = 0; i < n; i++) out[i] = b.readFloatLE(off + 4 * i);
  else if (descr === "<i8") for (let i = 0; i < n; i++) out[i] = Number(b.readBigInt64LE(off + 8 * i));
  else throw new Error("unsupported dtype " + descr);
  return { shape, data: out };
}
/** A zip's members through its central directory (numpy writes stored or deflated members). */
function readNpz(buf) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error("not a zip (.npz)");
  let n = buf.readUInt16LE(eocd + 10), p = buf.readUInt32LE(eocd + 16);
  const out = {};
  for (let k = 0; k < n; k++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error("bad zip directory");
    const method = buf.readUInt16LE(p + 10), csize = buf.readUInt32LE(p + 20), nl = buf.readUInt16LE(p + 28), el = buf.readUInt16LE(p + 30), cl = buf.readUInt16LE(p + 32);
    const lho = buf.readUInt32LE(p + 42), name = buf.toString("utf8", p + 46, p + 46 + nl);
    const lnl = buf.readUInt16LE(lho + 26), lel = buf.readUInt16LE(lho + 28), d0 = lho + 30 + lnl + lel;
    const raw = buf.subarray(d0, d0 + csize), data = method === 0 ? raw : method === 8 ? zlib.inflateRawSync(raw) : null;
    if (data && name.endsWith(".npy")) out[name.slice(0, -4)] = readNpy(Buffer.from(data));
    p += 46 + nl + el + cl;
  }
  return out;
}
const r6 = (v) => Math.round(v * 1e6) / 1e6;
function rig(sidecarFile, roots) {
  const s = readSidecar(sidecarFile);
  const calib = JSON.parse(fs.readFileSync(rigFile(s.calib, ".json", roots), "utf8"));
  const npz = readNpz(fs.readFileSync(rigFile(s.orient, ".npz", roots)));
  if (!npz.R || !npz.heading) throw fail(500, "orient.npz has no R / heading");
  const raw = {};
  for (const lens of ["a", "b"]) { const f = rawFile(sidecarFile, lens, roots), st = fs.statSync(f); raw[lens] = { size: st.size, mtime: Math.round(st.mtimeMs), name: path.basename(f) }; }
  return {
    format: "fablecut-x3-rig", version: 1, frames: s.frames, fps: s.fps, frame: s.frame,
    calib: { params53: calib.params53, rel: calib.rel, scale: calib.scale, frame_offset_b: calib.frame_offset_b || 0 },
    orient: { R: Array.from(npz.R.data, r6), heading: Array.from(npz.heading.data, r6), n: npz.R.shape[0] },
    raw,
  };
}

module.exports = { sidecarFile, rawFile, rigFile, rig, readNpz, readNpy, inside, readSidecar };
