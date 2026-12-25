/* Containers (containers.js): every project keeps its own input / output files; “Clean input”
   with its trash; deleting and archiving; the REST API the projects panel uses. */
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { createProjects } = require("../projects");
const { createHistory } = require("../history");
const { createContainers } = require("../containers");
const { makeDataDir, readProject, startServer } = require("./helpers");

let FF = true; try { execFileSync("ffmpeg", ["-version"], { stdio: "ignore" }); } catch { FF = false; }
const LINKS = process.platform !== "win32";          // a plain Windows account can't make links
const opt = { skip: !LINKS && "links need a POSIX system" }, optFF = { skip: (!LINKS && "links") || (!FF && "ffmpeg not installed") };
const media = (id, name, over = {}) => ({ id, name, kind: /\.wav$/.test(name) ? "audio" : "video", src: "/media/" + encodeURIComponent(name), duration: 2, ...over });
const clip = (id, mediaId, over = {}) => ({ id, mediaId, kind: "video", track: "V1", start: 0, in: 0, duration: 1, ...over });
const doc = (name, m, c) => ({ name, width: 1080, height: 1920, fps: 30, revision: 3, media: m, clips: c });
const put = (f, s) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, s); };
const clipFile = (f, size = "1280x720") => { fs.mkdirSync(path.dirname(f), { recursive: true }); execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", `testsrc2=s=${size}:r=30:d=2,noise=alls=30:allf=t`, "-f", "lavfi", "-i", "sine=d=2", "-c:v", "libx264", "-crf", "10", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", f]); };
const widthOf = (f) => +execFileSync("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width", "-of", "csv=p=0", f]).toString().trim();

function setup(t, project, { before, busy, inbox, days } = {}) {
  const dir = makeDataDir(t, project);
  for (const d of ["media", "exports", "analysis/proxies", "library/fonts"]) fs.mkdirSync(path.join(dir, d), { recursive: true });
  const P = createProjects({ dataDir: dir, projectFile: path.join(dir, "project.json"), libraryDir: path.join(dir, "library") });
  before?.(dir, P);
  const C = createContainers({ projects: P, dataDir: dir, projectFile: path.join(dir, "project.json"), libraryDir: path.join(dir, "library"), inboxDir: inbox || null, busy: busy || (() => null), trashDays: days });
  C.enable();
  return { dir, P, C, id: P.activeId(), at: (...x) => path.join(dir, ...x) };
}

test("the shared folders become the open project's; the others get their own files", opt, (t) => {
  let other;
  const { P, C, id, at } = setup(t, doc("One", [media("a", "a.mp4")], [clip("c", "a")]), { before: (dir, P) => {
    put(path.join(dir, "media/a.mp4"), "AAAA"); put(path.join(dir, "media/b.mp4"), "BB"); put(path.join(dir, "exports/one.mp4"), "OUT");
    P.activeId(); other = P.importDoc(doc("Two", [media("b", "b.mp4")], [clip("c", "b")])).id;
  } });
  assert.equal(fs.lstatSync(at("media")).isSymbolicLink(), true);
  assert.equal(fs.readFileSync(at("media/a.mp4"), "utf8"), "AAAA");
  assert.equal(fs.readFileSync(at("exports/one.mp4"), "utf8"), "OUT");
  assert.deepEqual(fs.readdirSync(at("projects", other, "input")), ["b.mp4"], "only the files it uses");
  P.open(other);
  assert.deepEqual(fs.readdirSync(at("media")), ["b.mp4"], "media/ is the opened project's");
  assert.deepEqual(fs.readdirSync(at("exports")), [], "its own outputs");
  fs.writeFileSync(at("exports/two.mp4"), "OUT2");
  P.open(id);
  assert.deepEqual(fs.readdirSync(at("exports")), ["one.mp4"]);
  assert.equal(fs.readFileSync(at("projects", other, "output/two.mp4"), "utf8"), "OUT2");
  assert.equal(C.enabled(), true);
  C.enable();                                                          // a second start changes nothing
  assert.equal(fs.readFileSync(at("media/a.mp4"), "utf8"), "AAAA");
});

test("the same file name in two projects is two files, and a copy has its own", opt, (t) => {
  const { P, id, at } = setup(t, doc("One", [media("a", "a.mp4")], [clip("c", "a")]), { before: (d) => put(path.join(d, "media/a.mp4"), "first") });
  const two = P.create({ name: "Two" }).id;
  fs.writeFileSync(at("media/a.mp4"), "second");
  P.open(id);
  assert.equal(fs.readFileSync(at("media/a.mp4"), "utf8"), "first");
  const copy = P.duplicate(id).id;
  fs.rmSync(at("projects", id, "input/a.mp4"));
  assert.equal(fs.readFileSync(at("projects", copy, "input/a.mp4"), "utf8"), "first", "losing one leaves the other");
  assert.equal(fs.readFileSync(at("projects", two, "input/a.mp4"), "utf8"), "second");
});

test("a project doesn't switch while something is being rendered", opt, (t) => {
  let why = null;
  const { P, id, at } = setup(t, doc("One", [], []), { busy: () => why });
  const two = P.create({ name: "Two", open: false }).id;
  why = "a video is being rendered";
  assert.throws(() => P.open(two), /being rendered/);
  assert.equal(P.activeId(), id);
  assert.equal(readProject(at()).name, "One");
  assert.match(fs.readlinkSync(at("media")), new RegExp(id));
  why = null; P.open(two);
  assert.match(fs.readlinkSync(at("media")), new RegExp(two));
});

test("a project without containers behaves as before", (t) => {
  const dir = makeDataDir(t), P = createProjects({ dataDir: dir, projectFile: path.join(dir, "project.json"), libraryDir: path.join(dir, "library") });
  const C = createContainers({ projects: P, dataDir: dir, projectFile: path.join(dir, "project.json"), libraryDir: path.join(dir, "library") });
  fs.mkdirSync(path.join(dir, "media"));
  const first = P.activeId(), two = P.create({ name: "Two" }).id;
  assert.equal(fs.lstatSync(path.join(dir, "media")).isSymbolicLink(), false);
  assert.equal(C.list().enabled, false);
  P.archive(first); P.remove(first);
  assert.equal(fs.existsSync(path.join(dir, "projects", first)), false);
  assert.equal(P.activeId(), two);
});

const cleanSetup = (t, over) => setup(t, doc("Reel", [media("a", "a.mp4"), media("v", "take.wav", { voice: { cues: [] } }), media("s", "seafile.mp4"), media("t", "tiny.mp4")], [clip("c", "a"), clip("c2", "v", { kind: "audio", track: "A1" }), clip("c3", "s")]), {
  before: (d) => {
    clipFile(path.join(d, "media/a.mp4")); clipFile(path.join(d, "media/unused.mp4")); execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "color=s=320x180:r=30:d=1", "-c:v", "libx264", "-crf", "40", path.join(d, "media/tiny.mp4")]); put(path.join(d, "media/take.wav"), "VOICE"); put(path.join(d, "media/music.mp3"), "MUSIC"); put(path.join(d, "media/x3/ski.mp4"), "360");
    clipFile(path.join(d, "seafile/orig.mp4")); fs.symlinkSync(path.join(d, "seafile/orig.mp4"), path.join(d, "media/seafile.mp4"));
    put(path.join(d, "exports/final.mp4"), "FINAL"); put(path.join(d, "analysis/proxies/a-1-540p.mp4"), "PROXY");
  }, ...over });

test("clean input: needs a final output and a confirmation, keeps what has no other copy", optFF, async (t) => {
  const { C, id, at } = cleanSetup(t);
  const full = fs.readFileSync(at("media/a.mp4")), orig = fs.readFileSync(at("seafile/orig.mp4"));
  assert.throws(() => C.clean(id, { seen: true }), /mark one output as final/);
  assert.throws(() => C.markFinal(id, "nope.mp4"), /no such output/);
  C.markFinal(id, "final.mp4");
  assert.equal(C.brief(id).status, "final");
  assert.throws(() => C.clean(id, {}), /was watched/);
  assert.equal(C.clean(id, { seen: true }).files, 4);
  assert.throws(() => C.takeBack(id), /wasn't cleaned|to finish/);
  const j = C.jobs.get(id); await j.promise;
  assert.deepEqual([j.state, j.kept], ["done", []]);
  assert.equal(widthOf(at("media/a.mp4")), 960, "a small preview under the same name (540 px high)");
  assert.ok(fs.statSync(at("media/a.mp4")).size < full.length / 2);
  assert.equal(fs.lstatSync(at("media/seafile.mp4")).isSymbolicLink(), false, "a link gives way to a preview");
  assert.deepEqual(fs.readFileSync(at("seafile/orig.mp4")), orig, "what the link pointed at is untouched");
  assert.equal(fs.existsSync(at("media/unused.mp4")), false, "a file no clip or bin entry names goes");
  for (const [f, s] of [["media/take.wav", "VOICE"], ["media/music.mp3", "MUSIC"], ["media/x3/ski.mp4", "360"], ["exports/final.mp4", "FINAL"]]) assert.equal(fs.readFileSync(at(f), "utf8"), s, f + " stays");
  const b = C.brief(id);
  assert.equal(b.status, "cleaned"); assert.equal(b.canRestore, true); assert.equal(b.cleaned.files, 3);
  assert.equal(b.cleanable.files, 0, "a file that was small already stays, and isn't offered again");
  assert.throws(() => C.markFinal(id, null), /stays marked/);
  assert.throws(() => C.clean(id, { seen: true }), /already cleaned/);
  // new footage after a cleaning can be cleaned too; the previews are left as they are
  const small = fs.readFileSync(at("media/a.mp4")); clipFile(at("media/late.mp4")); assert.deepEqual(C.cleanable(id).map((f) => f.rel), ["late.mp4"]);
  await new Promise((r) => setTimeout(r, 1100)); C.clean(id, { seen: true }); await C.jobs.get(id).promise;
  assert.deepEqual(fs.readFileSync(at("media/a.mp4")), small); assert.equal(C.brief(id).cleaned.files, 4);
  assert.equal(C.takeBack(id).restored, 4);
  assert.deepEqual(fs.readFileSync(at("media/a.mp4")), full, "the full file is back");
  assert.equal(fs.lstatSync(at("media/seafile.mp4")).isSymbolicLink(), true, "and the link is a link again");
  assert.ok(fs.existsSync(at("media/unused.mp4")));
  assert.equal(C.brief(id).status, "final"); assert.equal(C.brief(id).trash, 0);
});

test("clean input: a file that can't be previewed stays where it was", optFF, async (t) => {
  const { C, id, at } = setup(t, doc("Reel", [media("a", "bad.mp4"), media("b", "ok.mp4")], []), { before: (d) => { put(path.join(d, "media/bad.mp4"), "not a video"); clipFile(path.join(d, "media/ok.mp4")); put(path.join(d, "exports/f.mp4"), "F"); } });
  C.markFinal(id, "f.mp4"); C.clean(id, { seen: true });
  const j = C.jobs.get(id); await j.promise;
  assert.equal(j.state, "done"); assert.deepEqual(j.kept.map((k) => k.rel), ["bad.mp4"]);
  assert.equal(fs.readFileSync(at("media/bad.mp4"), "utf8"), "not a video");
  assert.equal(C.brief(id).cleaned.files, 1);
});

test("the trash: 14 days, then gone; emptied only by its own folders", optFF, async (t) => {
  const { P, C, id, at } = cleanSetup(t);
  C.markFinal(id, "final.mp4"); C.clean(id, { seen: true }); await C.jobs.get(id).promise;
  assert.equal(C.purge().bytes, 0, "nothing is old enough");
  assert.equal(C.brief(id).canRestore, true);
  const r = C.purge({ now: Date.now() + 15 * 86400000 });
  assert.ok(r.bytes > 100000);
  assert.equal(C.brief(id).canRestore, false); assert.equal(C.brief(id).status, "cleaned");
  assert.throws(() => C.takeBack(id), /no longer in the trash/);
  assert.ok(fs.existsSync(at("seafile/orig.mp4")) && fs.existsSync(at("media/take.wav")) && fs.existsSync(at("exports/final.mp4")));
  // a deleted project waits in the trash too
  P.create({ name: "Next" }); P.archive(id); P.remove(id);
  assert.equal(fs.existsSync(at("projects", id)), false);
  assert.equal(C.list().trash.deleted, 1);
  put(at("projects/.trash/keep-me/x"), "1");
  assert.ok(C.purge({ all: true }).bytes > 0);
  assert.equal(C.list().trash.deleted, 0);
  assert.ok(fs.existsSync(at("projects/.trash/keep-me/x")), "only folders the trash made");
  assert.ok(fs.existsSync(at("seafile/orig.mp4")), "still untouched");
});

test("archiving the open project opens the last one; a new project from an inbox folder", opt, async (t) => {
  const inbox = fs.mkdtempSync(path.join(os.tmpdir(), "fc-inbox-")); t.after(() => fs.rmSync(inbox, { recursive: true, force: true }));
  put(path.join(inbox, "2026_rcm/1.mp4"), "111"); put(path.join(inbox, "real.mov"), "22"); fs.symlinkSync(path.join(inbox, "real.mov"), path.join(inbox, "2026_rcm/2 b.mov"));
  put(path.join(inbox, "2026_rcm/notes.txt"), "text"); put(path.join(inbox, "2026_rcm/3.insv"), "raw"); fs.mkdirSync(path.join(inbox, "empty"));
  const { P, C, id, at } = setup(t, doc("One", [], []), { inbox });
  assert.deepEqual(C.list().inbox.map((x) => [x.name, x.files, x.project]), [["2026_rcm", 2, null]]);
  const r = await C.fromInbox({ folder: "2026_rcm", name: "RCM" });
  assert.equal(P.activeId(), r.id);
  assert.deepEqual(readProject(at()).media.map((m) => [m.name, m.kind, m.src]), [["1.mp4", "video", "/media/1.mp4"], ["2 b.mov", "video", "/media/2%20b.mov"]]);
  assert.equal(fs.lstatSync(at("media/2 b.mov")).isSymbolicLink(), false, "a copy of its own, not a link");
  assert.equal(fs.readFileSync(path.join(inbox, "2026_rcm/1.mp4"), "utf8"), "111");
  assert.equal(C.list().inbox[0].project, "RCM");
  for (const bad of ["../x", "a/b", ".hid", "", "none"]) await assert.rejects(C.fromInbox({ folder: bad }), /no such inbox/);
  assert.equal(C.archive(r.id).active, id);
  assert.equal(C.archive(id).active !== id, true, "the last one: an empty project takes its place");
  assert.equal(P.list({ archived: "only" }).projects.length, 2);
});

test("bringing in the projects of another data folder leaves that folder as it was", opt, (t) => {
  const old = makeDataDir(t, doc("Old reel", [media("a", "a.mp4")], [clip("c", "a")]));
  put(path.join(old, "media/a.mp4"), "AAAA"); put(path.join(old, "media/extra.mp4"), "EX"); put(path.join(old, "exports/o.mp4"), "OUT"); put(path.join(old, "library/fonts/My Font.ttf"), "FONT");
  const OP = createProjects({ dataDir: old, projectFile: path.join(old, "project.json"), libraryDir: path.join(old, "library") }), oid = OP.activeId();
  const second = OP.importDoc(doc("Second", [media("e", "extra.mp4")], [clip("c", "e")])).id; OP.create({ name: "Empty", open: false });
  createHistory({ projects: OP }).save(oid, { name: "mine" });
  const files = (d) => fs.readdirSync(d, { recursive: true }).sort().map((f) => { const s = fs.lstatSync(path.join(d, f)); return f + (s.isFile() ? ":" + s.size + ":" + s.mtimeMs : ""); });
  const before = files(old);
  const { P, C, at } = setup(t, doc("Here", [], []));
  const r = C.importCopy(old, { inbox: { [oid]: "box" } });
  assert.deepEqual(files(old), before);
  assert.deepEqual(r.map((x) => x.skipped || x.name).sort(), ["Old reel", "Second", "empty"]);
  P.open(oid);
  assert.deepEqual(fs.readdirSync(at("media")).sort(), ["a.mp4", "extra.mp4"]);
  assert.equal(createHistory({ projects: P }).list(oid).versions[0].name, "mine");
  assert.deepEqual(fs.readdirSync(at("projects", second, "input")), ["extra.mp4"]);
  assert.equal(fs.readFileSync(at("library/fonts/My Font.ttf"), "utf8"), "FONT");
  assert.equal(C.importCopy(old).every((x) => x.skipped), true, "a second time brings nothing");
});

test("REST: list, detail, final, files; nothing outside a project's folders", optFF, async (t) => {
  const dir = makeDataDir(t, doc("Reel", [media("a", "a.mp4")], [clip("c", "a")]));
  clipFile(path.join(dir, "media/a.mp4")); put(path.join(dir, "exports/f 1.mp4"), "FINAL");
  const { base } = await startServer(t, dir, { FABLECUT_CONTAINERS: "1", FABLECUT_NO_FS_WATCH: "1" });
  const post = (b) => fetch(base + "/api/containers", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(b) });
  const l = await (await fetch(base + "/api/containers")).json(), id = l.active;
  assert.equal(l.enabled, true); assert.equal(l.projects[0].output.files, 1); assert.ok(l.disk.free > 0);
  const d = await (await fetch(base + "/api/containers?id=" + id)).json();
  assert.deepEqual([d.groups.footage[0].rel, d.groups.footage[0].used, d.outputs[0].name], ["a.mp4", true, "f 1.mp4"]);
  assert.equal((await post({ action: "clean", id, seen: true })).status, 409);
  assert.equal((await post({ action: "final", id, name: "f 1.mp4" })).status, 200);
  const file = (q) => fetch(base + "/api/containers/file?id=" + id + "&" + q);
  assert.equal(await (await file("part=output&name=f%201.mp4")).text(), "FINAL");
  assert.match((await file("part=output&name=f%201.mp4&download=1")).headers.get("content-disposition"), /attachment/);
  for (const q of ["part=output&name=..%2Fproject.json", "part=output&name=..%2F..%2F..%2Fproject.json", "part=history&name=v001.json", "part=output&name="]) assert.ok((await file(q)).status >= 400, q);
  for (const b of [{ action: "clean", id: "../x", seen: true }, { action: "empty_trash" }, { action: "nope" }, { action: "final", id: "p_none1234", name: "x" }]) assert.ok((await post(b)).status >= 400, JSON.stringify(b));
  // media/ follows a switch through the API
  const two = await (await fetch(base + "/api/projects", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "new", name: "Two" }) })).json();
  assert.equal((await fetch(base + "/media/a.mp4")).status, 404);
  assert.equal((await post({ action: "archive", id: two.id })).status, 200);
  assert.equal((await fetch(base + "/media/a.mp4")).status, 200);
});
