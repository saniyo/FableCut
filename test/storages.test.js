/* Storages (storages.js): local folders and remote ones through rclone (a stand-in script here). */
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createProjects } = require("../projects");
const { createContainers } = require("../containers");
const { createStorages, remoteOf, FOLDER } = require("../storages");
const { makeDataDir, seedProject } = require("./helpers");

const opt = { skip: process.platform === "win32" && "links and scripts need a POSIX system" };
const put = (f, s) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, s); };

/** rclone with every remote being a folder under $here/remote/<section>. */
const RCLONE = `#!/usr/bin/env node
const fs = require("fs"), path = require("path"), here = __dirname, a = process.argv.slice(2);
fs.appendFileSync(path.join(here, "calls.txt"), JSON.stringify(a) + "\\n");
if (a[0] === "version") { console.log("rclone v1.60.1"); process.exit(0); }
const [cmd, ...r] = a.slice(2), conf = fs.existsSync(a[1]) ? fs.readFileSync(a[1], "utf8") : "", bad = (m) => { console.error("2026/01/01 00:00:00 ERROR : " + m); process.exit(1); };
const loc = (x) => { const m = /^(s[a-f0-9]{8}):(.*)$/.exec(x); if (!m) return x; if (!conf.includes("[" + m[1] + "]")) bad("no such remote"); return path.join(here, "remote", m[2]); };
const files = (d, b = "") => fs.existsSync(d) ? fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => e.isDirectory() ? files(path.join(d, e.name), b + e.name + "/") : [b + e.name]) : [];
if (cmd === "obscure") { fs.readFileSync(0); console.log("OBSCURED"); }
else if (cmd === "lsf") { if (/user = wrong/.test(conf)) bad("couldn't log in"); }
else if (cmd === "rcat") { const f = loc(r[0]); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, fs.readFileSync(0)); }
else if (cmd === "deletefile") fs.unlinkSync(loc(r[0]));
else if (cmd === "copy") { const [x, y] = [loc(r[0]), loc(r[1])]; for (const f of files(x)) { if (/^(cache|trash)\\//.test(f)) continue; fs.mkdirSync(path.dirname(path.join(y, f)), { recursive: true }); fs.copyFileSync(path.join(x, f), path.join(y, f)); if (fs.existsSync(path.join(here, "spoil"))) fs.appendFileSync(path.join(y, f), "x"); } }
else if (cmd === "check") { const [x, y] = [loc(r[0]), loc(r[1])]; for (const f of files(x)) if (!/^(cache|trash)\\//.test(f) && (!fs.existsSync(path.join(y, f)) || !fs.readFileSync(path.join(x, f)).equals(fs.readFileSync(path.join(y, f))))) bad(f + ": sizes differ"); }
`;
function setup(t, { withRclone = false } = {}) {
  const dir = makeDataDir(t, seedProject()), away = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "fc-away-"))); t.after(() => fs.rmSync(away, { recursive: true, force: true }));
  for (const d of ["media", "exports", "analysis", "library/fonts"]) fs.mkdirSync(path.join(dir, d), { recursive: true });
  put(path.join(dir, "media/a.mp4"), "FOOTAGE"); put(path.join(dir, "exports/v1.mp4"), "FINAL");
  const projects = createProjects({ dataDir: dir, projectFile: path.join(dir, "project.json"), libraryDir: path.join(dir, "library") });
  const containers = createContainers({ projects, dataDir: dir, projectFile: path.join(dir, "project.json"), libraryDir: path.join(dir, "library") }); containers.enable();
  const rclone = path.join(away, "rclone"); if (withRclone) fs.writeFileSync(rclone, RCLONE, { mode: 0o755 });
  const keyscan = path.join(away, "keyscan"); fs.writeFileSync(keyscan, `#!/bin/sh\necho "$@" >> "${away}/scan.txt"\ncat "${away}/hostkeys" 2>/dev/null\n`, { mode: 0o755 });
  const S = createStorages({ dataDir: dir, containers, projects, rclone, keyscan, roots: away }), id = projects.activeId();
  const archive = () => { projects.create({ name: "Next" }); projects.archive(id); };
  const done = async () => { await S.job.promise; return S.job; };
  return { dir, away, projects, containers, S, id, archive, done, home: (...x) => path.join(dir, "projects", id, ...x) };
}

test("addresses become rclone settings, and never carry a password", () => {
  assert.deepEqual(remoteOf("smb", { address: "\\\\my-pc\\Video\\old", user: "HOME\\me" }), { conf: { type: "smb", host: "my-pc", domain: "HOME", user: "me" }, dir: "Video/old" });
  assert.deepEqual(remoteOf("sftp", { address: "sftp://me@nas:2222/data" }), { conf: { type: "sftp", host: "nas", user: "me", port: "2222" }, dir: "/data" });
  assert.equal(remoteOf("webdav", { address: "https://cloud.example.com", user: "me" }).conf.url, "https://cloud.example.com/remote.php/dav/files/me");
  assert.deepEqual(remoteOf("s3", { address: "https://s3.example.com/box/dir", user: "KEY" }).dir, "box/dir");
  assert.throws(() => remoteOf("webdav", { address: "https://me:pw@cloud.example.com" }), /own fields/);
  assert.throws(() => remoteOf("smb", { address: "\\\\pc\\x", user: "a\npass = b" }), /line break/);
  assert.throws(() => remoteOf("drive", { token: "nonsense" }), /whole line/);
});

test("a local folder: only allowed places, an archive there and back", opt, async (t) => {
  const { away, S, id, archive, done, home, containers, projects, dir } = setup(t);
  fs.mkdirSync(path.join(away, "arch")); fs.mkdirSync(path.join(away, ".ssh"));
  for (const [address, why] of [["/etc", /can be connected/], [path.join(away, ".ssh"), /hidden/], [dir, /own folder/], ["arch", /whole path/], [path.join(away, "no"), /no such folder/]]) await assert.rejects(S.act({ action: "add", kind: "local", role: "archive", address }), why);
  const s = await S.act({ action: "add", kind: "local", role: "archive", address: path.join(away, "arch"), name: "Big disk" });
  await assert.rejects(S.act({ action: "move", project: id, id: s.id }), /archive the project first/);
  archive(); await S.act({ action: "move", project: id, id: s.id });
  assert.equal((await done()).state, "done", S.job.error);
  assert.deepEqual(fs.readdirSync(home("input")), []); assert.deepEqual(fs.readdirSync(home("output")), []);
  const p = containers.list().projects.find((x) => x.id === id); assert.equal(p.stored.storage, s.id);
  assert.equal(containers.list().trash.deleted, 0, "it isn't a deleted project");
  assert.ok(containers.list().trash.bytes >= 12, "the local files wait in the trash");
  assert.throws(() => projects.open(id), /bring them back/);
  await assert.rejects(S.act({ action: "remove", id: s.id }), /kept there/);
  await S.act({ action: "bring_back", project: id }); assert.equal((await done()).state, "done", S.job.error);
  assert.equal(fs.readFileSync(home("input/a.mp4"), "utf8"), "FOOTAGE"); assert.equal(fs.readFileSync(home("output/v1.mp4"), "utf8"), "FINAL");
  assert.equal(containers.meta(id).stored ?? null, null);
  projects.open(id); assert.equal(fs.readFileSync(path.join(dir, "media/a.mp4"), "utf8"), "FOOTAGE");
  await S.act({ action: "remove", id: s.id }); assert.ok(fs.existsSync(path.join(away, "arch", FOLDER)), "what is there stays there");
});

test("a file missing over there: nothing here is touched", opt, async (t) => {
  const { away, S, id, archive, done, containers } = setup(t); fs.mkdirSync(path.join(away, "arch"));
  const s = await S.act({ action: "add", kind: "local", role: "archive", address: path.join(away, "arch") }); archive();
  await S.act({ action: "move", project: id, id: s.id }); await done();
  const m = containers.meta(id).stored; fs.unlinkSync(path.join(away, "arch", FOLDER, m.dir, "input/a.mp4"));
  await S.act({ action: "bring_back", project: id }); const j = await done();
  assert.equal(j.state, "failed"); assert.match(j.error, /a\.mp4/); assert.ok(containers.meta(id).stored, "still marked as being there");
});

test("a remote one: tested first, its password only in the private file, copies compared", opt, async (t) => {
  const { dir, away, S, id, archive, done, home } = setup(t, { withRclone: true }), a = { kind: "smb", role: "archive", address: "\\\\pc\\Video", user: "me", password: "s3cret!" };
  await assert.rejects(S.act({ action: "add", ...a, user: "wrong" }), /couldn't log in/);
  assert.deepEqual(S.list().storages, []); assert.equal(fs.existsSync(S.CONF), false);
  const s = await S.act({ action: "add", ...a });
  assert.equal(fs.statSync(S.CONF).mode & 0o777, 0o600); assert.match(fs.readFileSync(S.CONF, "utf8"), /pass = OBSCURED/);
  for (const f of [S.LIST, S.CONF, path.join(away, "calls.txt")]) assert.ok(!fs.readFileSync(f, "utf8").includes("s3cret!"), f);
  assert.ok(!/OBSCURED|s3cret/.test(JSON.stringify(S.list()))); assert.deepEqual(fs.readdirSync(path.join(dir, "storages")).sort(), ["rclone.conf", "storages.json"]);
  archive(); fs.writeFileSync(path.join(away, "spoil"), "");
  await S.act({ action: "move", project: id, id: s.id }); assert.equal((await done()).state, "failed");
  assert.equal(fs.readFileSync(home("input/a.mp4"), "utf8"), "FOOTAGE", "a bad copy: the files stay here");
  fs.unlinkSync(path.join(away, "spoil"));
  await S.act({ action: "move", project: id, id: s.id }); assert.equal((await done()).state, "done", S.job.error);
  await S.act({ action: "bring_back", project: id }); assert.equal((await done()).state, "done", S.job.error);
  assert.equal(fs.readFileSync(home("input/a.mp4"), "utf8"), "FOOTAGE");
  assert.match(fs.readFileSync(path.join(away, "calls.txt"), "utf8"), /"check".*"--download"/, "without checksums the files are read back and compared");
  await S.act({ action: "remove", id: s.id }); assert.ok(!fs.readFileSync(S.CONF, "utf8").includes(s.id));
});

test("another use without typing the password again", opt, async (t) => {
  const { away, S, id, archive, done } = setup(t, { withRclone: true });
  const s = await S.act({ action: "add", kind: "smb", role: "backup", address: "\\\\pc\\Video", user: "me", password: "x" });
  const c = await S.act({ action: "change", id: s.id, role: "archive", name: "Home" }); assert.deepEqual([c.role, c.name], ["archive", "Home"]);
  assert.equal((await S.act({ action: "rename", id: s.id, name: "Home 2" })).role, "archive", "the name alone keeps the use");
  await assert.rejects(S.act({ action: "change", id: s.id, role: "nonsense" }), /role is/);
  archive(); await S.act({ action: "move", project: id, id: s.id }); assert.equal((await done()).state, "done", S.job.error);
  await assert.rejects(S.act({ action: "change", id: s.id, role: "backup" }), /bring them back/); assert.equal(S.list().storages[0].role, "archive");
  fs.mkdirSync(path.join(away, "ro")); const l = await S.act({ action: "add", kind: "local", role: "footage", address: path.join(away, "ro") });
  if (process.getuid() !== 0) { fs.chmodSync(path.join(away, "ro"), 0o555); await assert.rejects(S.act({ action: "change", id: l.id, role: "backup" }), /may not write/); fs.chmodSync(path.join(away, "ro"), 0o755); }
  assert.equal((await S.act({ action: "change", id: l.id, role: "backup" })).role, "backup");
});

test("SFTP: the server's key is confirmed once, and only then is the password used", opt, async (t) => {
  const { dir, away, S } = setup(t, { withRclone: true }), a = { kind: "sftp", role: "archive", address: "nas:2222/x", user: "me", password: "s3cret!" }, K = path.join(dir, "storages/keys");
  const calls = () => fs.existsSync(path.join(away, "calls.txt")) ? fs.readFileSync(path.join(away, "calls.txt"), "utf8") : "";
  await assert.rejects(S.act({ action: "add", ...a }), /did not answer/);
  put(path.join(away, "hostkeys"), "# nas:2222 SSH-2.0\n[nas]:2222 ssh-ed25519 AAAA\n");
  const q = (await S.act({ action: "add", ...a })).confirm;
  assert.deepEqual(q.keys, [{ type: "ED25519", print: "SHA256:" + require("node:crypto").createHash("sha256").update(Buffer.alloc(3)).digest("base64").replace(/=+$/, "") }]);
  assert.ok(!/lsf|obscure/.test(calls()), "nothing is sent before the yes"); assert.deepEqual(S.list().storages, []); assert.ok(!fs.existsSync(K));
  put(path.join(away, "hostkeys"), "[nas]:2222 ssh-ed25519 AAAB\n");
  const q2 = (await S.act({ action: "add", ...a, hostkey: q.id })).confirm; assert.notEqual(q2.id, q.id, "another key: asked again"); assert.ok(!/lsf/.test(calls()));
  assert.deepEqual(await S.act({ action: "test", ...a, hostkey: q2.id }), { ok: true }); assert.ok(!fs.existsSync(K), "a test leaves nothing");
  await assert.rejects(S.act({ action: "add", ...a, user: "wrong", hostkey: q2.id }), /log in/); assert.ok(!fs.existsSync(K));
  const s = await S.act({ action: "add", ...a, hostkey: q2.id }), f = path.join(K, s.id);
  assert.equal(fs.readFileSync(f, "utf8"), "[nas]:2222 ssh-ed25519 AAAB\n"); assert.ok(fs.readFileSync(S.CONF, "utf8").includes("known_hosts_file = " + f));
  await S.act({ action: "remove", id: s.id }); assert.ok(!fs.existsSync(K));
  assert.throws(() => remoteOf("sftp", { address: "-oProxyCommand=x/y" }), /looks like/);
});

test("without rclone remote ones say so; a backup copies every project", opt, async (t) => {
  const { away, S, id, done } = setup(t); fs.mkdirSync(path.join(away, "copy"));
  await assert.rejects(S.act({ action: "test", kind: "sftp", role: "archive", address: "nas/x" }), /rclone/);
  const s = await S.act({ action: "add", kind: "local", role: "backup", address: path.join(away, "copy") });
  await S.act({ action: "backup", id: s.id }); assert.equal((await done()).state, "done", S.job.error);
  const to = path.join(away, "copy", FOLDER, id); assert.equal(fs.readFileSync(path.join(to, "input/a.mp4"), "utf8"), "FOOTAGE");
  assert.equal(JSON.parse(fs.readFileSync(path.join(to, "project.json"), "utf8")).name, "Test Project"); assert.ok(S.list().storages[0].copied);
});
