/* The planner (planner.js): what footage is free, the agent's answers, drafts as projects, the REST API.
   The agent here is a small script that answers like the Claude Code command line. */
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { createProjects } = require("../projects");
const { createContainers } = require("../containers");
const { createStorages } = require("../storages");
const { createPlanner } = require("../planner");
const { makeDataDir, startServer } = require("./helpers");

let FF = true; try { execFileSync("ffmpeg", ["-version"], { stdio: "ignore" }); } catch { FF = false; }
const opt = { skip: (process.platform === "win32" && "scripts and links need a POSIX system") || (!FF && "ffmpeg not installed") };
const put = (f, s) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, s); };
const film = (f, color, sec = 3) => { fs.mkdirSync(path.dirname(f), { recursive: true }); execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", `color=${color}:s=270x480:r=30:d=${sec}`, "-f", "lavfi", "-i", `sine=d=${sec}`, "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", f]); };

/** Answers by what the schema asks for; keeps what it was asked. */
const AGENT = `#!/usr/bin/env node
const fs = require("fs"), path = require("path"), d = __dirname, a = process.argv.slice(2);
if (a[0] === "auth") { const ok = !fs.existsSync(path.join(d, "out")); console.log(JSON.stringify({ loggedIn: ok })); process.exit(ok ? 0 : 1); }
const ask = fs.readFileSync(0, "utf8"), ids = [...new Set(ask.match(/\\b[a-f0-9]{16}\\b/g) || [])], keys = Object.keys(JSON.parse(a[a.indexOf("--json-schema") + 1]).properties);
const kind = keys.includes("ideas") ? "ideas" : keys.includes("segments") ? "draft" : "look";
fs.appendFileSync(path.join(d, "log.jsonl"), JSON.stringify({ kind, a, ask, files: fs.readdirSync(process.cwd()), cwd: process.cwd() }) + "\\n");
const f = path.join(d, kind + ".js"), o = fs.existsSync(f) ? require(f)(ids, ask) : null;
console.log(JSON.stringify(o ? { is_error: false, structured_output: o } : { is_error: true, result: "nothing to say" }));
`;
const LOOK = `module.exports = (ids) => ({ clips: ids.map((id) => ({ id, topic: "RCM repair", desc: "A module on the desk", use: "ok", why: "", private: "", quality: "good", roles: ["process"] })) });`;
const IDEAS = `module.exports = (ids, ask) => ({ ideas: [{ title: "Dead module, fixed", why: "It's a clear story", source_title: "", source_url: "javascript:alert(1)", rule: (/\\[(r[a-f0-9]{8})\\]\\. Answer/.exec(ask) || [])[1] || "", question: "Which module?", have: ["Hook"], missing: [], clips: [...ids.map((id) => ({ id, role: "hook" })), { id: "ffffffffffffffff", role: "made up" }], variants: [{ name: "Fast", plan: "Quick cuts", seconds: 20 }, { name: "Calm", plan: "Slow", seconds: 30 }] }], filled: [] });`;
const DRAFT = `module.exports = (ids) => ({ segments: [{ clip: ids[0], from: 0.5, to: 1.5, speed: 1, zoom: 2, x: 0, y: 0.5, blur: [{ x: 0.4, y: 0.4, w: 0.2, h: 0.1 }] }, { clip: ids[1], from: 0, to: 99, speed: 2, zoom: 1, x: 0.5, y: 0.5, blur: [] }, { clip: "ffffffffffffffff", from: 0, to: 1, speed: 1, zoom: 1, x: 0, y: 0, blur: [] }], texts: [{ from: 0, to: 1.4, text: "Dead module\\nfixed\\nthird line", yellow: false, big: true }, { from: 1, to: 2.4, text: "It works", yellow: true, big: false }], check: ["Is the number right?"] });`;

async function setup(t, { answers = { look: LOOK, ideas: IDEAS, draft: DRAFT }, footage, project } = {}) {
  const dir = makeDataDir(t, project), agentDir = fs.mkdtempSync(path.join(os.tmpdir(), "fc-agent-")), src = fs.mkdtempSync(path.join(os.tmpdir(), "fc-foot-"));
  t.after(() => { fs.rmSync(agentDir, { recursive: true, force: true }); fs.rmSync(src, { recursive: true, force: true }); });
  for (const d of ["media", "exports", "analysis", "library/fonts"]) fs.mkdirSync(path.join(dir, d), { recursive: true });
  const agent = path.join(agentDir, "agent"); fs.writeFileSync(agent, AGENT, { mode: 0o755 }); for (const [k, v] of Object.entries(answers)) fs.writeFileSync(path.join(agentDir, k + ".js"), v);
  if (footage) footage(src); else { film(path.join(src, "one.mp4"), "red"); film(path.join(src, "sub/two.mp4"), "blue"); fs.copyFileSync(path.join(src, "one.mp4"), path.join(src, "one copy.mp4")); put(path.join(src, "notes.txt"), "x"); }
  const projects = createProjects({ dataDir: dir, projectFile: path.join(dir, "project.json"), libraryDir: path.join(dir, "library") });
  const containers = createContainers({ projects, dataDir: dir, projectFile: path.join(dir, "project.json"), libraryDir: path.join(dir, "library") }); containers.enable();
  const storages = createStorages({ dataDir: dir, containers, projects, fixed: "Phone=" + src, rclone: "/nonexistent/rclone" });
  const planner = createPlanner({ dataDir: dir, projects, containers, storages, agent, settle: 0, font: "Big Font" });
  const asked = () => { try { return fs.readFileSync(path.join(agentDir, "log.jsonl"), "utf8").trim().split("\n").map(JSON.parse); } catch { return []; } };
  return { dir, src, agentDir, agent, projects, containers, storages, planner, asked };
}

test("free footage: copies count once, used files are left out, renamed ones stay the same", opt, async (t) => {
  const { dir, src, projects, planner, containers } = await setup(t);
  await planner.scan(); await planner.takeFrames();
  let v = await planner.view();
  assert.deepEqual([v.count.files, v.count.clips, v.count.copies], [3, 2, 1]);
  assert.equal(v.groups[0].key, "new");
  const one = v.groups[0].clips.find((c) => c.name === "one.mp4");
  assert.equal(Math.round(one.sec), 3);
  assert.ok(fs.statSync(planner.file(one.id, "thumb")).size > 0);
  await planner.warm(); assert.ok(fs.existsSync(path.join(dir, "planner/clips", one.id, "preview.mp4")), "made ahead"); const light = await planner.file(one.id, "video"); assert.match(light, /preview\.mp4$/); assert.ok(fs.statSync(light).size > 0);
  assert.throws(() => planner.file("../../../etc/passwd", "video"), /no such clip/);
  fs.renameSync(path.join(src, "sub/two.mp4"), path.join(src, "sub/renamed.mp4"));
  fs.copyFileSync(path.join(src, "one.mp4"), path.join(dir, "projects", projects.activeId(), "input", "another name.mp4"));
  await planner.scan(); v = await planner.view();
  assert.deepEqual(v.groups.flatMap((g) => g.clips.map((c) => c.name)), ["renamed.mp4"], "used by content; renamed stays one clip");
  assert.ok(v.groups[0].clips[0].thumb, "its pictures are kept");
  containers.setMeta(projects.activeId(), { sources: ["Renamed.mp4"] }); await planner.scan();
  assert.equal((await planner.view()).count.clips, 0, "a project can name the footage it was cut from");
  assert.equal(fs.existsSync(path.join(src, "one.mp4")), true, "footage is only read");
});

test("the agent sorts, proposes and drafts; what it makes up is left out", opt, async (t) => {
  const { dir, planner, asked, projects, containers } = await setup(t), before = projects.activeId();
  await planner.act({ action: "rule", text: "Ремонт без зайвих слів, обов'язково результат" });
  await planner.idle();
  const v = await planner.view(), [i] = v.ideas;
  assert.equal(v.ideas.length, 1);
  assert.equal(i.rule, v.rules[0].id, "it answers the request");
  assert.equal(v.rules[0].pending, false); assert.equal(v.rules[0].found, true);
  assert.equal(i.clips.length, 2, "an unknown clip is dropped");
  assert.equal(i.source, null, "only web links are kept");
  assert.match(asked().find((x) => x.kind === "ideas").ask, /обов'язково/);
  for (const x of asked()) {
    assert.ok(x.a.includes("--restricted") && x.a.includes("--strict-mcp-config"));
    assert.ok(!/Bash|Write|Edit/.test(x.a[x.a.indexOf("--tools") + 1]));
    assert.equal(fs.realpathSync(x.cwd), fs.realpathSync(path.join(dir, "planner/run")));
    assert.ok(x.files.every((f) => /^[a-f0-9]{16}\.jpg$/.test(f)), "only pictures are there");
  }
  await planner.act({ action: "make", id: i.id, variant: 1, answer: "RCM" }); await planner.idle();
  const made = (await planner.view()).ideas.find((x) => x.id === i.id);
  assert.equal(made.status, "made", made.error);
  assert.match(asked().pop().ask, /The owner answered: RCM/);
  const doc = JSON.parse(fs.readFileSync(path.join(dir, "projects", made.project, "project.json"), "utf8")), on = (k) => doc.clips.filter((c) => c.track === k);
  assert.equal(on("V1").length, 2); assert.equal(on("V2").length, 1, "one blur copy");
  assert.deepEqual([on("V1")[0].props.scale, on("V1")[0].props.x], [2, 540], "zoomed, never past the picture's edge");
  assert.equal(on("V1")[1].duration, 1.5, "cut to the clip's own length, at double speed");
  assert.equal(on("V2")[0].props.masks[0].x, 0.5);
  assert.equal(on("V3")[0].props.text, "Dead module\nfixed", "two lines at most");
  assert.ok(on("V3")[1].start >= on("V3")[0].start + on("V3")[0].duration, "one plate at a time");
  assert.equal(fs.readdirSync(path.join(dir, "projects", made.project, "input")).length, 2, "its own copies of the clips");
  assert.equal(projects.activeId(), before, "the open project stays open");
  const p = containers.list().projects.find((x) => x.id === made.project);
  assert.equal(p.stage, "review"); assert.match(p.notes, /Is the number right\?/); assert.equal(p.final, null);
  assert.equal((await planner.view()).count.clips, 0, "its footage isn't free any more");
});

test("of a long clip a draft brings the used part, and its times fit", opt, async (t) => {
  const { dir, planner } = await setup(t, { footage: (src) => film(path.join(src, "long.mp4"), "green", 60), answers: { look: LOOK, ideas: IDEAS, draft: `module.exports = ([clip]) => ({ segments: [{ clip, from: 20, to: 23, speed: 1, zoom: 1, x: 0.5, y: 0.5, blur: [] }], texts: [], check: [] });` } });
  await planner.act({ action: "again" }); await planner.idle(); const [i] = (await planner.view()).ideas;
  await planner.act({ action: "make", id: i.id }); await planner.idle(); const made = (await planner.view()).ideas[0]; assert.equal(made.status, "made", made.error);
  const doc = JSON.parse(fs.readFileSync(path.join(dir, "projects", made.project, "project.json"), "utf8"));
  assert.deepEqual([doc.media[0].name, doc.media[0].duration, doc.clips[0].in, doc.clips[0].duration], ["long_15-28s.mp4", 13, 5, 3]);
  const sec = +execFileSync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", path.join(dir, "projects", made.project, "input", "long_15-28s.mp4")]).toString(); assert.ok(Math.abs(sec - 13) < 0.2, sec);
  await planner.scan(); assert.equal((await planner.view()).count.clips, 0, "the clip counts as used though its copy has another name");
});

test("rules win over the agent: hidden clips are never described, your choice stays", opt, async (t) => {
  const { planner } = await setup(t, { answers: { look: LOOK.replace('use: "ok"', 'use: "hidden"').replace('private: ""', 'private: "a name"') } });
  await planner.scan(); await planner.takeFrames(); await planner.look();
  let c = (await planner.view()).groups.find((g) => g.key === "hidden").clips[0];
  assert.deepEqual([c.desc, c.topic, c.why, c.private], ["", "", "", ""]);
  await planner.act({ action: "use", clips: [c.id], use: "ok" }); await planner.idle();
  c = (await planner.view()).groups.flatMap((g) => g.clips).find((x) => x.id === c.id);
  assert.deepEqual([c.use, c.topic], ["ok", "RCM repair"], "you said yes: it is looked at again and stays");
  await planner.act({ action: "use", clips: [c.id], use: "held" });
  assert.equal(await planner.look(), 0);
});

test("what a first sorting held or hid, the agent can't let go", opt, async (t) => {
  const { planner } = await setup(t); await planner.scan(); await planner.takeFrames();
  const [a, b] = Object.values(planner.state.clips); Object.assign(a, { by: "glance", use: "held", why: "a secret" }); Object.assign(b, { by: "glance", use: "hidden" });
  await planner.look();
  assert.deepEqual([a.by, a.use, a.why, a.topic], ["agent", "held", "a secret", "RCM repair"]); assert.deepEqual([b.by, b.use], ["glance", "hidden"], "it isn't even shown to the agent");
});

test("signed out: requests wait, nothing is asked, and it goes on after signing in", opt, async (t) => {
  const { planner, agentDir, asked } = await setup(t); fs.writeFileSync(path.join(agentDir, "out"), "");
  await planner.act({ action: "rule", text: "A repair" }); await planner.idle();
  let v = await planner.view();
  assert.equal(v.agent.ok, false); assert.equal(v.rules[0].pending, true); assert.equal(asked().length, 0); assert.equal(v.agent.queue.look, 2);
  fs.unlinkSync(path.join(agentDir, "out")); await planner.act({ action: "again" }); await planner.idle();
  v = await planner.view(); assert.equal(v.agent.ok, true); assert.equal(v.ideas.length, 1);
});

test("an agent that fails is not asked again at once, and a failed draft can be taken back", opt, async (t) => {
  const { planner, asked } = await setup(t, { answers: { look: LOOK, ideas: IDEAS } });
  await planner.act({ action: "again" }); await planner.idle(); const [i] = (await planner.view()).ideas;
  await planner.act({ action: "make", id: i.id }); await planner.idle();
  let v = await planner.view(); assert.equal(v.ideas[0].status, "failed"); assert.match(v.ideas[0].error, /nothing to say/); assert.ok(v.agent.paused);
  await planner.act({ action: "back", id: i.id }); const n = asked().length; await planner.turn(); assert.equal(asked().length, n);
  await planner.act({ action: "no", id: i.id, reason: "Boring" }); assert.equal((await planner.view()).ideas.length, 0);
  await assert.rejects(planner.act({ action: "constructor" }), /unknown action/);
});

test("the REST API: list, act, pictures, speech", opt, async (t) => {
  const { dir, src, agent } = await setup(t), hear = path.join(dir, "hear.sh"); fs.writeFileSync(hear, '#!/bin/sh\ntest -s "$1" && echo "зроби ролик"\n', { mode: 0o755 });
  const s = await startServer(t, dir, { FABLECUT_CONTAINERS: "1", FABLECUT_PLANNER: "1", FABLECUT_FOOTAGE: "Phone=" + src, FABLECUT_AGENT: agent, FABLECUT_HEAR: hear }), get = (u) => fetch(s.base + u), post = (u, b) => fetch(s.base + u, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(b) });
  assert.equal((await (await get("/api/planner")).json()).enabled, true);
  assert.equal((await post("/api/planner", { action: "nope" })).status, 400);
  assert.equal((await post("/api/planner", { action: "make", id: "x" })).status, 404);
  assert.equal((await get("/api/planner/file?id=0000000000000000")).status, 404);
  const wav = path.join(dir, "say.wav"); execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "sine=d=1", wav]);
  assert.deepEqual(await (await fetch(s.base + "/api/planner/hear", { method: "POST", body: fs.readFileSync(wav) })).json(), { text: "зроби ролик" });
  assert.equal((await fetch(s.base + "/api/planner/hear", { method: "POST", body: "not sound" })).status, 400);
  assert.equal((await (await get("/api/storages")).json()).storages[0].name, "Phone");
});

test("without FABLECUT_PLANNER there is no planner", opt, async (t) => {
  const s = await startServer(t, makeDataDir(t), { FABLECUT_CONTAINERS: "1" });
  assert.deepEqual(await (await fetch(s.base + "/api/planner")).json(), { enabled: false });
});
