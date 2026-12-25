/* FableCut storages — where footage comes from and where finished projects are kept (TSG).

   A storage is a folder on this computer or a remote one, with a role:

     footage   the planner looks for new videos there. It is only read.
     archive   an archived project's Input and Output move there when the user asks.
     backup    a second copy of every project, every night and on request. Nothing is deleted there.

   Remote ones go through rclone (https://rclone.org), which must be installed: Windows shares and NAS (smb),
   SFTP, Nextcloud and other WebDAV, Google Drive, S3. Footage storages are mounted read-only under
   storages/mounts/<id>; projects are copied with rclone and compared before anything local moves.

   storages/storages.json holds the list without any secret. Passwords are written, obscured by rclone, only to
   storages/rclone.conf (mode 600); the API never gives them back.

   SFTP: the user confirms the server's key once (storages/keys/<id> keeps it). A server that shows another key
   is refused before the password is sent.

   Folders that are always there come from FABLECUT_FOOTAGE="Name=/path" (several joined with |). Local folders
   added in the editor must lie under FABLECUT_STORAGE_ROOTS (default: the home folder, /mnt, /media). */
"use strict";
const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");
const { spawn, spawnSync } = require("child_process");
const { walk } = require("./containers");

const KINDS = {
  local: { name: "Local folder" },
  smb: { name: "Shared folder", type: "smb" },
  sftp: { name: "SFTP", type: "sftp" },
  webdav: { name: "Nextcloud / WebDAV", type: "webdav" },
  drive: { name: "Google Drive", type: "drive" },
  s3: { name: "S3", type: "s3" },
};
const ROLES = ["footage", "archive", "backup"];
const FOLDER = "FableCut projects";                 // what the editor makes on an archive or backup storage
const LEFT_OUT = ["trash", "cache"];                // made again, or on its way out
const err = (code, msg) => Object.assign(new Error(msg), { code });
const readJSON = (f, d) => { try { return JSON.parse(fs.readFileSync(f, "utf8")); } catch { return d; } };
function writeFile(f, text, mode = 0o644) { fs.mkdirSync(path.dirname(f), { recursive: true }); const t = `${f}.${crypto.randomUUID()}.tmp`; fs.writeFileSync(t, text, { mode }); fs.renameSync(t, f); }
const inside = (f, root) => f === root || f.startsWith(root.endsWith(path.sep) ? root : root + path.sep);
const plain = (v, what) => { const s = String(v ?? "").trim(); if (/[\r\n\0]/.test(s)) throw err(400, `${what} can't hold a line break`); return s; };

/** What the user typed → rclone's settings and the path inside the storage. */
function remoteOf(kind, { address, user, token }) {
  const a = plain(address, "the address"), u = plain(user, "the user");
  if (kind === "smb") {
    const [host, share, ...rest] = a.replace(/^smb:/i, "").split(/[\\/]+/).filter(Boolean);
    if (!host || !share) throw err(400, "the address looks like \\\\computer\\folder");
    return { conf: { type: "smb", host, ...(u.includes("\\") ? { domain: u.split("\\")[0], user: u.split("\\")[1] } : { user: u }) }, dir: [share, ...rest].join("/") };
  }
  if (kind === "sftp") {
    const m = /^(?:sftp:\/\/)?(?:([^@/\s]+)@)?([^:/\s]+)(?::(\d+))?(\/.*)?$/.exec(a);
    if (!m || m[2].startsWith("-")) throw err(400, "the address looks like server/folder");
    return { conf: { type: "sftp", host: m[2], user: u || m[1] || "", ...(m[3] ? { port: m[3] } : {}) }, dir: m[4] || "" };
  }
  if (kind === "webdav") {
    let url; try { url = new URL(/^https?:/i.test(a) ? a : "https://" + a); } catch { throw err(400, "the address looks like https://cloud.example.com"); }
    if (url.username || url.password) throw err(400, "type the user and the password in their own fields");
    const nc = url.pathname === "/" && !!u;            // a bare Nextcloud address: its WebDAV lives here
    return { conf: { type: "webdav", url: nc ? `${url.origin}/remote.php/dav/files/${encodeURIComponent(u)}` : url.href, vendor: /remote\.php/.test(url.pathname) || nc ? "nextcloud" : "other", user: u }, dir: "" };
  }
  if (kind === "s3") {
    let url; try { url = new URL(/^https?:/i.test(a) ? a : "https://" + a); } catch { throw err(400, "the address looks like https://s3.example.com/bucket"); }
    const dir = decodeURIComponent(url.pathname).replace(/^\/+|\/+$/g, "");
    if (!dir) throw err(400, "add the bucket: https://s3.example.com/bucket");
    return { conf: { type: "s3", provider: /amazonaws\.com$/i.test(url.hostname) ? "AWS" : "Other", access_key_id: u, endpoint: url.origin }, dir };
  }
  if (kind === "drive") {
    const t = plain(String(token ?? "").replace(/\s*\r?\n\s*/g, ""), "the token");
    try { if (!JSON.parse(t).access_token) throw 0; } catch { throw err(400, "paste the whole line that rclone authorize printed, from { to }"); }
    return { conf: { type: "drive", scope: "drive", token: t }, dir: a.replace(/^\/+|\/+$/g, "") };
  }
  throw err(400, "unknown kind of storage");
}

function createStorages({ dataDir, containers, projects, rclone = process.env.FABLECUT_RCLONE || "rclone", keyscan = process.env.FABLECUT_KEYSCAN || "ssh-keyscan", fixed = process.env.FABLECUT_FOOTAGE || "", roots = process.env.FABLECUT_STORAGE_ROOTS || "", changed = () => { }, log = () => { } }) {
  const HOME = path.join(dataDir, "storages"), LIST = path.join(HOME, "storages.json"), CONF = path.join(HOME, "rclone.conf"), MOUNTS = path.join(HOME, "mounts"), KEYS = path.join(HOME, "keys");
  const ROOTS = roots ? roots.split(path.delimiter).filter(Boolean).map((r) => path.resolve(r)) : [os.homedir(), "/mnt", "/media"];
  const always = fixed.split("|").map((s) => s.trim()).filter(Boolean).map((s, i) => { const k = s.indexOf("="); const dir = k < 0 ? s : s.slice(k + 1); return { id: "fixed" + (i || ""), name: k < 0 ? path.basename(dir) : s.slice(0, k), kind: "local", role: "footage", dir: path.resolve(dir), fixed: true }; });
  const mine = () => readJSON(LIST, []), all = () => [...always, ...mine()];
  const save = (l) => writeFile(LIST, JSON.stringify(l, null, 2));
  const get = (id) => { const s = all().find((x) => x.id === id); if (!s) throw err(404, "no such storage"); return s; };
  let has = null;
  const hasRclone = () => { if (!has) has = (() => { try { const r = spawnSync(rclone, ["version"], { encoding: "utf8", timeout: 8000 }); return r.status === 0 ? (/v[\d.]+/.exec(r.stdout) || ["yes"])[0] : null; } catch { return null; } })(); return has; };

  const tidy = (e) => /knownhosts: key|key is unknown/i.test(e) ? "this server shows a different key than the one you confirmed, so nothing was sent to it. If the server was set up again, disconnect it here and add it again" : /\b401\b|unauthorized|unable to authenticate|logon.?failure|bad username or/i.test(e) ? "the user or the password is wrong" : (e.split("\n").map((l) => l.replace(/^\d{4}\/\S+ \S+ /, "").replace(/^(ERROR|NOTICE|CRITICAL|Failed to)\s*:?\s*/i, "").trim()).filter(Boolean).pop() || "no answer").slice(0, 240);
  function run(args, { input = null, conf = CONF, timeout = 0, said = false } = {}) {
    return new Promise((ok, no) => {
      const p = spawn(rclone, ["--config", conf, ...args], { stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
      let o = "", e = ""; const t = timeout && setTimeout(() => { p.kill("SIGKILL"); no(new Error("the storage did not answer in time")); }, timeout);
      p.stdout.on("data", (d) => o += d); p.stderr.on("data", (d) => e = (e + d).slice(-4000)); p.stdin.on("error", () => { }); p.stdin.end(input ?? undefined);
      p.on("error", (x) => { clearTimeout(t); no(x.code === "ENOENT" ? err(409, "rclone isn't installed on this server") : x); });
      p.on("exit", (c) => { clearTimeout(t); c === 0 ? ok(said ? o + e : o) : no(new Error(tidy(e))); });
    });
  }
  const at = (s, sub = "") => `${s.id}:${[s.dir, sub].filter(Boolean).join("/")}`;
  const section = (id, conf) => `[${id}]\n${Object.entries(conf).filter(([, v]) => v !== "" && v != null).map(([k, v]) => `${k} = ${v}`).join("\n")}\n`;

  /** The local folder of a typed path, checked. */
  function localDir(a) {
    let d = plain(a, "the folder"); if (d === "~" || d.startsWith("~/")) d = path.join(os.homedir(), d.slice(1));
    if (!path.isAbsolute(d)) throw err(400, "type the whole path of the folder, from /");
    let st; try { d = fs.realpathSync(d); st = fs.statSync(d); } catch { throw err(404, "there is no such folder on this server"); }
    if (!st.isDirectory()) throw err(400, "that is a file, not a folder");
    const data = fs.realpathSync(dataDir);
    if (inside(d, data) || inside(data, d)) throw err(400, "that is the editor's own folder");
    if (!ROOTS.some((r) => { try { return inside(d, fs.realpathSync(r)); } catch { return false; } }) || d.split(path.sep).some((x) => x.startsWith("."))) throw err(403, `only folders under ${ROOTS.join(", ")} can be connected, and no hidden ones`);
    return d;
  }
  const QUICK = ["--contimeout", "10s", "--timeout", "20s", "--retries", "1", "--low-level-retries", "2"];
  function writable(dir, id) { const t = path.join(dir, `.fablecut-${id}`); try { fs.writeFileSync(t, ""); fs.unlinkSync(t); } catch { throw err(403, "the editor may not write to that folder"); } }
  async function writableThere(to, id, conf = CONF) { const f = `${to}/fablecut-test-${id}.txt`; await run(["rcat", f, ...QUICK], { conf, input: "ok", timeout: 40000 }); await run(["deletefile", f, ...QUICK], { conf, timeout: 40000 }); }
  /** The keys an SSH server shows: what known_hosts holds, and their fingerprints for the user to compare. */
  function hostKeys(host, port = "22") {
    return new Promise((ok, no) => {
      const p = spawn(keyscan, ["-T", "8", "-p", port, "-t", "ed25519,ecdsa,rsa", "--", host], { stdio: ["ignore", "pipe", "ignore"], windowsHide: true }); let o = "";
      const t = setTimeout(() => p.kill("SIGKILL"), 30000); p.stdout.on("data", (d) => o += d);
      p.on("error", (e) => { clearTimeout(t); no(e.code === "ENOENT" ? err(409, "ssh-keyscan (OpenSSH) isn't installed on this server") : e); });
      p.on("close", () => {
        clearTimeout(t); const keys = o.split(/\r?\n/).map((l) => /^[^#\s]\S* (\S+) ([A-Za-z0-9+/=]+)$/.exec(l.trim())).filter(Boolean).sort((a, b) => a[1] < b[1] ? -1 : 1);
        if (!keys.length) return no(err(502, "the server did not answer: check that it is on, its address, and that SSH runs there"));
        const text = keys.map((k) => `${port === "22" ? host : `[${host}]:${port}`} ${k[1]} ${k[2]}`).join("\n") + "\n";
        ok({ text, ask: { id: crypto.createHash("sha256").update(text).digest("hex"), host, keys: keys.map((k) => ({ type: k[1].replace(/^ssh-/, "").replace(/^ecdsa-.*/, "ecdsa").toUpperCase(), print: "SHA256:" + crypto.createHash("sha256").update(Buffer.from(k[2], "base64")).digest("base64").replace(/=+$/, "") })) } });
      });
    });
  }
  /** Try a storage that isn't saved yet. → what is needed to save it, or {confirm} while the user hasn't said yes to an SSH server's key */
  async function probe(a) {
    if (!KINDS[a.kind]) throw err(400, "unknown kind of storage");
    if (!ROLES.includes(a.role)) throw err(400, "role is footage, archive or backup");
    const id = "s" + crypto.randomBytes(4).toString("hex");
    if (a.kind === "local") {
      const dir = localDir(a.address);
      if (a.role !== "footage") writable(dir, id);
      return { id, dir, conf: null };
    }
    if (!hasRclone()) throw err(409, "remote storages need rclone, and it isn't installed on this server");
    const { conf, dir } = remoteOf(a.kind, a), pass = String(a.password ?? "");
    if (/[\r\n]/.test(pass)) throw err(400, "the password can't hold a line break");
    let known = null, fine = false;
    if (a.kind === "sftp") {
      const k = await hostKeys(conf.host, conf.port); if (a.hostkey !== k.ask.id) return { confirm: k.ask };
      conf.known_hosts_file = path.join(KEYS, id); known = k.text;
    }
    if (pass) conf[a.kind === "s3" ? "secret_access_key" : "pass"] = a.kind === "s3" ? pass : (await run(["obscure", "-"], { input: pass, timeout: 10000 })).trim();
    const text = section(id, conf), tmp = path.join(HOME, `${id}.probe.conf`);
    writeFile(tmp, text, 0o600); if (known) writeFile(conf.known_hosts_file, known, 0o600);
    const to = at({ id, dir });
    try {
      await run(["lsf", to, "--max-depth", "1", ...QUICK], { conf: tmp, timeout: 40000 });
      if (a.role !== "footage") await writableThere(to, id, tmp);
      fine = true;
      return { id, dir, conf: a.kind === "drive" ? fs.readFileSync(tmp, "utf8") : text };   // drive: rclone may have renewed the token
    } finally { fs.rmSync(tmp, { force: true }); if (!fine) forget(id); }
  }
  function forget(id) { try { fs.rmSync(path.join(KEYS, id), { force: true }); fs.rmdirSync(KEYS); } catch { } }      // the folder goes with the last key
  async function add(a) {
    const r = await probe(a); if (r.confirm) return r;
    if (a.kind === "local" && all().some((s) => s.kind === "local" && s.dir === r.dir && s.role === a.role)) throw err(409, "this folder is already connected");
    const s = { id: r.id, name: plain(a.name, "the name").slice(0, 60) || (a.kind === "local" ? path.basename(r.dir) : KINDS[a.kind].name), kind: a.kind, role: a.role, dir: r.dir, address: a.kind === "drive" ? "" : plain(a.address, "the address"), added: Date.now() };
    if (r.conf) { let old = ""; try { old = fs.readFileSync(CONF, "utf8"); } catch { } writeFile(CONF, old + "\n" + r.conf, 0o600); }
    save([...mine(), s]); if (s.role === "footage") mount(s); changed(s);
    return view(s);
  }
  const kept = (id) => projects.list({ archived: "all" }).projects.filter((p) => (containers.meta(p.id).stored || {}).storage === id);
  function remove(id) {
    const s = get(id); if (s.fixed) throw err(409, "this one is set by the server and stays");
    const held = kept(id);
    if (held.length) throw err(409, `${held.length} project${held.length === 1 ? " is" : "s are"} kept there: bring ${held.length === 1 ? "it" : "them"} back first`);
    if (job && job.state === "running" && job.storage === id) throw err(409, "wait: files are being copied there");
    unmount(id); save(mine().filter((x) => x.id !== id));
    try { writeFile(CONF, fs.readFileSync(CONF, "utf8").split(/^(?=\[)/m).filter((b) => !b.startsWith(`[${id}]`)).join("").replace(/\n{3,}/g, "\n\n"), 0o600); } catch { }
    forget(id); changed(s); return { id, removed: true };          // the files over there are left alone
  }

  /* ── footage: a remote folder read like a local one ── */
  const mounts = new Map();        // id → { proc, tries, error }
  const mounted = (id) => { try { return fs.readFileSync("/proc/mounts", "utf8").split("\n").some((l) => l.split(" ")[1] === path.join(MOUNTS, id).replace(/ /g, "\\040")); } catch { return false; } };
  function mount(s) {
    if (s.kind === "local" || s.role !== "footage" || !hasRclone() || mounts.get(s.id)?.proc) return;
    const dir = path.join(MOUNTS, s.id), m = mounts.get(s.id) || { tries: 0 };
    if (mounted(s.id)) spawnSync("fusermount3", ["-uz", dir]);       // left by a server that was killed
    fs.mkdirSync(dir, { recursive: true });
    const p = spawn(rclone, ["--config", CONF, "mount", at(s), dir, "--read-only", "--vfs-cache-mode", "full", "--vfs-cache-max-size", "5G", "--cache-dir", path.join(HOME, "cache"), "--dir-cache-time", "2m"], { stdio: ["ignore", "ignore", "pipe"] });
    let e = ""; m.proc = p; m.error = null; mounts.set(s.id, m); p.stderr.on("data", (d) => e = (e + d).slice(-2000));
    p.on("error", (x) => { m.proc = null; m.error = x.message; });
    p.on("exit", () => { if (mounts.get(s.id) !== m) return; m.proc = null; m.error = e ? tidy(e) : "the connection ended"; m.tries++; setTimeout(() => { if (mounts.get(s.id) === m) mount(s); }, Math.min(600000, 15000 * m.tries)).unref(); });
  }
  function unmount(id) { const m = mounts.get(id); mounts.delete(id); if (m?.proc) m.proc.kill(); if (mounted(id)) spawnSync("fusermount3", ["-uz", path.join(MOUNTS, id)]); }
  function start() { for (const s of mine()) mount(s); }
  function stop() { for (const id of [...mounts.keys()]) unmount(id); if (copying) copying.kill(); }
  /** Folders to look for videos in: [{id, name, dir}] (a remote one only while it is connected). */
  const footage = () => all().filter((s) => s.role === "footage").map((s) => ({ id: s.id, name: s.name, dir: s.kind === "local" ? s.dir : path.join(MOUNTS, s.id), ok: s.kind === "local" ? fs.existsSync(s.dir) : mounted(s.id) }));

  /* ── projects there and back ── */
  let job = null, copying = null;
  const safe = (s) => String(s).replace(/[\\/:*?"<>|\u0000-\u001f]+/g, " ").replace(/[. ]+$/, "").trim().slice(0, 80) || "project";
  const files = (dir) => walk(dir).filter((f) => !f.missing);
  async function copyLocal(from, to, step, skip = []) {
    for (const f of files(from)) {
      if (skip.includes(f.rel.split("/")[0])) continue;
      const a = path.join(from, f.rel), b = path.join(to, f.rel), st = fs.statSync(a); let old = null; try { old = fs.statSync(b); } catch { }
      if (!old || old.size !== st.size || Math.abs(old.mtimeMs - st.mtimeMs) > 2000) {
        await fs.promises.mkdir(path.dirname(b), { recursive: true }); await fs.promises.copyFile(a, b + ".part"); await fs.promises.utimes(b + ".part", st.atime, st.mtime); await fs.promises.rename(b + ".part", b);
      }
      step?.(st.size);
    }
  }
  const digest = (f) => new Promise((ok, no) => { const h = crypto.createHash("sha1"); fs.createReadStream(f).on("data", (d) => h.update(d)).on("end", () => ok(h.digest("hex"))).on("error", no); });
  /** Every file of `from` is in `to`, byte for byte. */
  async function sameLocal(from, to, skip = []) { for (const f of files(from)) { if (skip.includes(f.rel.split("/")[0])) continue; const b = path.join(to, f.rel); if (!fs.existsSync(b) || await digest(path.join(from, f.rel)) !== await digest(b)) throw new Error(`${f.rel} did not arrive whole`); } }
  const FILTER = LEFT_OUT.flatMap((d) => ["--exclude", `/${d}/**`]).concat("--exclude", "*.tmp");
  function copyRemote(args, step) {
    return new Promise((ok, no) => {
      const p = copying = spawn(rclone, ["--config", CONF, "copy", ...args, "--copy-links", "--transfers", "2", "--stats", "2s", "--stats-one-line", "--stats-log-level", "NOTICE"], { stdio: ["ignore", "ignore", "pipe"] });
      let e = ""; p.stderr.on("data", (d) => { e = (e + d).slice(-4000); const m = [...String(d).matchAll(/(\d+)%/g)].pop(); if (m) step?.(+m[1] / 100); });
      p.on("error", no); p.on("exit", (c) => { copying = null; c === 0 ? ok() : no(new Error(tidy(e))); });
    });
  }
  async function put(s, from, sub, part) {
    if (s.kind === "local") { const to = path.join(s.dir, FOLDER, sub), total = files(from).reduce((n, f) => n + f.size, 0) || 1; const st = fs.statfsSync(s.dir); if (st.bavail * st.bsize < total + 5e8 && !fs.existsSync(to)) throw err(507, "there is not enough room on that storage"); let n = 0; await copyLocal(from, to, (b) => part((n += b) / total), LEFT_OUT); return; }
    await copyRemote([from, at(s, `${FOLDER}/${sub}`), ...FILTER], part);
  }
  async function check(s, from, sub) {
    if (s.kind === "local") return sameLocal(from, path.join(s.dir, FOLDER, sub), LEFT_OUT);
    await sameRemote(s, from, at(s, `${FOLDER}/${sub}`), FILTER);
  }
  /** Compared by contents. A storage without checksums (a Windows share, some WebDAV servers) is read back. */
  async function sameRemote(s, a, b, more = []) {
    let sums = []; try { sums = JSON.parse(await run(["backend", "features", at(s)], { timeout: 40000 })).Hashes || []; } catch { }
    const l = ["check", a, b, "--one-way", "--copy-links", ...more];
    if (sums.some((h) => ["md5", "sha1", "sha256"].includes(h)) && !/could not be checked/.test(await run(l, { said: true }))) return;
    await run([...l, "--download"]);
  }
  function begin(kind, storage, id, fn) {
    if (job && job.state === "running") throw err(409, "wait: other files are being copied");
    const j = job = { kind, storage, id, state: "running", part: 0, error: null, at: Date.now() };
    j.promise = fn(j).then(() => { j.state = "done"; j.part = 1; }, (e) => { j.state = "failed"; j.error = e.message; log(`storage: ${kind} failed: ${e.message}`); }).finally(() => changed(get(storage)));
    return { started: true, id };
  }
  /** An archived project's Input and Output go to an archive storage. They are compared there first; then the local
   *  ones wait in the trash like any deleted files. The timeline, versions and picture stay here. */
  function moveOut(id, storage) {
    projects.mustExist(id); const s = get(storage), p = projects.list({ archived: "all" }).projects.find((x) => x.id === id), m = containers.meta(id);
    if (s.role !== "archive") throw err(409, "that storage isn't an archive");
    if (p.active || !p.archived) throw err(409, "archive the project first");
    if (m.stored) throw err(409, "the project is already there");
    if (containers.jobs.get(id)?.state === "running") throw err(409, "wait for the cleaning to finish");
    const home = path.join(projects.DIR, id), sub = `${safe(p.name)} [${id}]`;
    return begin("move", storage, id, async (j) => {
      await put(s, home, sub, (x) => { j.part = x * 0.8; });
      await check(s, home, sub);
      if (projects.activeId() === id) throw new Error("the project was opened meanwhile, so its files stayed here");
      const dir = containers.setAside(id, ["input", "output"]);
      containers.setMeta(id, { stored: { storage, dir: sub, at: Date.now(), bytes: dir.bytes, files: dir.files } });
    });
  }
  function bringBack(id) {
    projects.mustExist(id); const m = containers.meta(id).stored; if (!m) throw err(409, "the files of this project are here");
    const s = get(m.storage), home = path.join(projects.DIR, id), tmp = path.join(home, ".back");
    return begin("back", s.id, id, async (j) => {
      const st = fs.statfsSync(dataDir); if (st.bavail * st.bsize < m.bytes + 2e9) throw err(507, "there is not enough room on this server");
      fs.rmSync(tmp, { recursive: true, force: true });
      for (const [i, d] of ["input", "output"].entries()) {
        const step = (x) => { j.part = (i + Math.min(1, x)) / 2; };
        if (s.kind === "local") { const from = path.join(s.dir, FOLDER, m.dir, d); if (fs.existsSync(from)) { await copyLocal(from, path.join(tmp, d)); await sameLocal(from, path.join(tmp, d)); } step(1); }
        else if (m.files.some((f) => f.startsWith(d + "/"))) { const from = at(s, `${FOLDER}/${m.dir}/${d}`); await copyRemote([from, path.join(tmp, d)], step); await sameRemote(s, from, path.join(tmp, d)); }
      }
      const lost = m.files.filter((f) => !fs.existsSync(path.join(tmp, f))); if (lost.length) { fs.rmSync(tmp, { recursive: true, force: true }); throw new Error(`${lost.length} file${lost.length === 1 ? " is" : "s are"} missing on ${s.name}: ${lost[0]}`); }
      for (const d of ["input", "output"]) { const to = path.join(home, d); fs.mkdirSync(path.join(tmp, d), { recursive: true }); fs.rmSync(to, { recursive: true, force: true }); fs.renameSync(path.join(tmp, d), to); }
      fs.rmSync(tmp, { recursive: true, force: true }); containers.setMeta(id, { stored: null });
    });
  }
  function backup(storage) {
    const s = get(storage); if (s.role !== "backup") throw err(409, "that storage isn't a backup");
    return begin("backup", storage, null, async (j) => {
      const act = projects.activeId(), l = projects.list({ archived: "all" }).projects.filter((p) => !containers.meta(p.id).stored);
      for (const [i, p] of l.entries()) {
        const home = path.join(projects.DIR, p.id); if (!fs.existsSync(home)) continue;
        if (p.id === act) writeFile(path.join(home, "project.json"), JSON.stringify(projects.readDoc(act), null, 2));   // the open one is kept elsewhere
        await put(s, home, p.id, (x) => { j.part = (i + Math.min(1, x)) / l.length; });
      }
      save(mine().map((x) => x.id === storage ? { ...x, copied: Date.now() } : x));
    });
  }
  /** Once a day, at night, each backup storage gets what changed. */
  function nightly(now = new Date()) { if (now.getHours() !== 4 || (job && job.state === "running")) return; const s = mine().find((x) => x.role === "backup" && now - (x.copied || 0) > 20 * 3600000); if (s) try { backup(s.id); } catch { } }

  function view(s) {
    const m = mounts.get(s.id); let free = null;
    if (s.kind === "local") try { const f = fs.statfsSync(s.dir); free = { free: f.bavail * f.bsize, total: f.blocks * f.bsize }; } catch { }
    const ok = s.kind === "local" ? fs.existsSync(s.dir) : s.role !== "footage" ? !!hasRclone() : mounted(s.id);
    return { id: s.id, name: s.name, kind: s.kind, kindName: KINDS[s.kind].name, role: s.role, fixed: !!s.fixed, address: s.kind === "local" ? s.dir : s.address || "", ok, error: ok ? null : m?.error || (s.kind === "local" ? "the folder isn't there now" : hasRclone() ? "connecting" : "rclone isn't installed"), free, copied: s.copied || null };
  }
  function list() { const j = job && { kind: job.kind, storage: job.storage, id: job.id, state: job.state, part: +job.part.toFixed(3), error: job.error, at: job.at }; return { rclone: hasRclone(), kinds: Object.entries(KINDS).map(([id, k]) => ({ id, name: k.name })), storages: all().map(view), job: j }; }
  /** Another name or another use; the password stays as it is. */
  async function change({ id, name, role }) {
    const s = get(id); if (s.fixed) throw err(409, "this one is set by the server");
    const n = name === undefined ? s.name : plain(name, "the name").slice(0, 60); if (!n) throw err(400, "type a name");
    if (role !== undefined && role !== s.role) {
      if (!ROLES.includes(role)) throw err(400, "role is footage, archive or backup");
      const free = () => { if (job && job.state === "running" && job.storage === id) throw err(409, "wait: files are being copied there"); if (kept(id).length) throw err(409, "projects are kept there: bring them back first"); };
      free(); if (role !== "footage") s.kind === "local" ? writable(s.dir, id) : await writableThere(at(s), id); free();
      if (s.kind === "local" && all().some((x) => x.id !== id && x.kind === "local" && x.dir === s.dir && x.role === role)) throw err(409, "this folder is already connected");
      if (s.role === "footage") unmount(id); else if (role === "footage") mount({ ...s, role });
    }
    save(mine().map((x) => x.id === id ? { ...x, name: n, role: role ?? x.role } : x)); if (role && role !== s.role) changed(s); return view(get(id));
  }
  async function act(a = {}) {
    switch (a.action) {
      case "test": { const r = await probe(a); if (r.confirm) return r; forget(r.id); return { ok: true }; }
      case "add": return add(a);
      case "rename": case "change": return change(a);
      case "remove": return remove(a.id);
      case "move": return moveOut(a.project, a.id);
      case "bring_back": return bringBack(a.project);
      case "backup": return backup(a.id);
      default: throw err(400, `unknown action ${JSON.stringify(a.action)} (test|add|change|remove|move|bring_back|backup)`);
    }
  }
  return { list, act, add, remove, footage, start, stop, nightly, get job() { return job; }, LIST, CONF };
}
module.exports = { createStorages, remoteOf, KINDS, ROLES, FOLDER };
