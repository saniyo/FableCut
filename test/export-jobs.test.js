/* Agent-requested exports: POST /api/export/request hands a job to an editor
   tab over SSE; the tab claims it, reports progress and the finished file;
   fablecut_export waits for that and returns the path. The test plays the
   editor tab itself (an SSE reader that claims and reports), so the protocol
   is covered without a browser — the headless launch path needs Chrome and is
   exercised by hand. */
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { makeDataDir, seedProject, startServer, startMcp } = require("./helpers");
const { ROOT } = require("./helpers");

let HAS_FFMPEG = false;
try { HAS_FFMPEG = spawnSync("ffmpeg", ["-version"], { stdio: "ignore" }).status === 0; } catch {}
const skip = HAS_FFMPEG ? false : "export requests need ffmpeg on PATH";

/* An open editor tab, as far as the server can tell: an SSE subscriber. */
function fakeTab(t, base) {
  const tickets = [];
  const waiters = [];
  let buf = "";
  const req = http.get(base + "/api/events?v=" + require("../build-id").compute(ROOT), (res) => {
    res.setEncoding("utf8");
    res.on("data", (chunk) => {
      buf += chunk;
      let i;
      while ((i = buf.indexOf("\n\n")) >= 0) {
        const block = buf.slice(0, i);
        buf = buf.slice(i + 2);
        const ev = /^event: (.*)$/m.exec(block)?.[1];
        const data = /^data: (.*)$/m.exec(block)?.[1];
        if (ev !== "export") continue;
        const ticket = JSON.parse(data);
        const w = waiters.shift();
        if (w) w(ticket); else tickets.push(ticket);
      }
    });
  });
  req.on("error", () => {});
  t.after(() => req.destroy());
  return {
    next: () => tickets.length ? Promise.resolve(tickets.shift()) : new Promise((r) => waiters.push(r)),
    connected: async () => {
      // the server counts it once the stream is open
      for (let i = 0; i < 100 && !req.socket?.readyState; i++) await new Promise((r) => setTimeout(r, 20));
      await new Promise((r) => setTimeout(r, 100));
    },
  };
}
const post = (base, p, body) => fetch(base + p, { method: "POST", body: body && JSON.stringify(body) })
  .then(async (r) => ({ status: r.status, body: await r.json() }));

const boot = async (t, project = seedProject({ revision: 7 })) => {
  const dir = makeDataDir(t, project);
  const srv = await startServer(t, dir, { FABLECUT_NO_FS_WATCH: "1", FABLECUT_CHROME: path.join(dir, "no-such-browser") });
  return { dir, ...srv };
};

test("where:tab with no editor open is refused, and so is a bad range", { skip }, async (t) => {
  const { base } = await boot(t);
  const r = await post(base, "/api/export/request", { where: "tab" });
  assert.equal(r.status, 409);
  assert.match(r.body.error, /no editor tab is open/);
  assert.equal((await post(base, "/api/export/request", { range: "half" })).status, 400);
  assert.equal((await post(base, "/api/export/request", { profile: "no-such-profile" })).status, 400);
});

test("with no tab and no browser, auto explains how to get one", { skip }, async (t) => {
  const { base } = await boot(t);
  const r = await post(base, "/api/export/request", {});
  assert.equal(r.status, 409);
  assert.match(r.body.error, /FABLECUT_CHROME/);
});

test("a tab claims the job once, reports progress, and fablecut_export returns the file", { skip }, async (t) => {
  const { dir, base, port } = await boot(t);
  const tab = fakeTab(t, base);
  await tab.connected();
  const mcp = startMcp(t, dir, { FABLECUT_PORT: String(port) });
  await mcp.request("initialize", { protocolVersion: "2025-11-25" });

  const pending = mcp.callTool("fablecut_export", { range: "entire" });
  const ticket = await tab.next();
  assert.equal(ticket.range, "entire");
  assert.equal(ticket.revision, 7, "the job carries the revision the tab must have loaded");

  assert.equal((await post(base, "/api/export/job/claim?id=" + ticket.id)).status, 200);
  assert.equal((await post(base, "/api/export/job/claim?id=" + ticket.id)).status, 409, "a second tab cannot take it");
  const progress = await post(base, "/api/export/job/report?id=" + ticket.id, { progress: 0.5 });
  assert.deepEqual(progress.body, { cancel: false });
  const job = await fetch(base + "/api/export/job?id=" + ticket.id).then((r) => r.json());
  assert.equal(job.status, "running");
  assert.equal(job.progress, 0.5);

  fs.mkdirSync(path.join(dir, "exports"), { recursive: true });
  fs.writeFileSync(path.join(dir, "exports", "Test Project.mp4"), Buffer.alloc(2048));
  await post(base, "/api/export/job/report?id=" + ticket.id, { status: "done", src: "/exports/Test%20Project.mp4" });

  const { text, isError } = await pending;
  assert.equal(isError, false, text);
  assert.match(text, /done → .*Test Project\.mp4/);
  assert.ok(text.includes(path.join(dir, "exports")), "the path is on disk, under the data dir");
});

test("one export at a time; a cancel reaches the running tab", { skip }, async (t) => {
  const { dir, base, port } = await boot(t);
  const tab = fakeTab(t, base);
  await tab.connected();
  const first = await post(base, "/api/export/request", { where: "tab" });
  assert.equal(first.status, 200);
  const ticket = await tab.next();
  await post(base, "/api/export/job/claim?id=" + ticket.id);
  const second = await post(base, "/api/export/request", {});
  assert.equal(second.status, 409);
  assert.match(second.body.error, /still running/);

  const mcp = startMcp(t, dir, { FABLECUT_PORT: String(port) });
  await mcp.request("initialize", { protocolVersion: "2025-11-25" });
  const status = await mcp.callTool("fablecut_export", { job: ticket.id });
  assert.match(status.text, /running/, "a status check answers without waiting");
  const cancelled = await mcp.callTool("fablecut_export", { cancel: ticket.id });
  assert.match(cancelled.text, /cancelled/);
  const reply = await post(base, "/api/export/job/report?id=" + ticket.id, { progress: 0.6 });
  assert.deepEqual(reply.body, { cancel: true }, "the tab learns on its next report and stops");
  assert.equal((await post(base, "/api/export/request", { where: "tab" })).status, 200, "and the slot is free again");
});

test("an export request's name reaches the tab's ticket; only the name — the profile stays", { skip }, async (t) => {
  const dir = makeDataDir(t, seedProject());
  const { base } = await startServer(t, dir, { FABLECUT_NO_FS_WATCH: "1" });
  const post = (body) => fetch(base + "/api/export/request", { method: "POST", body: JSON.stringify({ where: "tab", ...body }) }).then(async (r) => ({ status: r.status, body: await r.json() }));
  // no tab is open: where:"tab" is refused before a job exists, so ask with auto and read the ticket
  const r = await post({ where: "auto", profile: "hq", name: "salon promo" });
  if (r.status === 409 && /FABLECUT_CHROME/.test(r.body.error || "")) { t.skip("no browser to run the job: " + r.body.error); return; }
  assert.equal(r.status, 200, r.body.error);
  const ticket = await fetch(base + "/api/export/job/ticket?id=" + r.body.id).then((x) => x.json());
  assert.equal(ticket.name, "salon promo");
  assert.equal(ticket.profile, "hq");
  assert.equal(ticket.delivery, null, "no delivery invented for the name");
  assert.ok("project" in ticket, "the ticket names the project it was asked for (the tab refuses another)");
  await fetch(base + "/api/export/job/cancel?id=" + r.body.id, { method: "POST" });
});

test("an export request refuses a name that isn't text, and a name with outputs (before any browser is looked for)", async (t) => {
  const dir = makeDataDir(t, seedProject());
  const { base } = await startServer(t, dir, { FABLECUT_NO_FS_WATCH: "1" });
  const post = (body) => fetch(base + "/api/export/request", { method: "POST", body: JSON.stringify(body) }).then(async (r) => ({ status: r.status, body: await r.json() }));
  assert.equal((await post({ where: "auto", outputs: [{ preset: "master" }], name: "x" })).status, 400);
  assert.equal((await post({ where: "auto", name: 7 })).status, 400);
});

test("local360 renders in the open tab only: refused headless or with no tab; it reaches the tab's ticket", { skip }, async (t) => {
  const { base } = await boot(t);
  const post = (body) => fetch(base + "/api/export/request", { method: "POST", body: JSON.stringify(body) }).then(async (r) => ({ status: r.status, body: await r.json() }));
  assert.equal((await post({ where: "headless", local360: true })).status, 409, "the headless browser here has no user GPU and no cache");
  assert.equal((await post({ where: "auto", local360: true })).status, 409, "no tab is open: nothing to render it");
  assert.equal((await post({ where: "tab", local360: "yes" })).status, 400);
  const tab = fakeTab(t, base);
  await tab.connected();
  const r = await post({ where: "tab", engine: "webcodecs", local360: true });
  assert.equal(r.status, 200, r.body.error);
  const ticket = await tab.next();
  assert.equal(ticket.local360, true); assert.equal(ticket.engine, "webcodecs");
  await fetch(base + "/api/export/job/cancel?id=" + r.body.id, { method: "POST" });
  const plain = await post({ where: "tab" });
  assert.equal(plain.status, 200, plain.body.error);
  assert.equal((await tab.next()).local360, false, "without it the server renders the 360 clips");
  await fetch(base + "/api/export/job/cancel?id=" + plain.body.id, { method: "POST" });
});

test("a tab of an older build takes no job and is told to reload; the request says why", { skip }, async (t) => {
  const { base } = await boot(t);
  const build = await fetch(base + "/api/build").then((r) => r.json());
  assert.equal(build.build, require("../build-id").compute(ROOT));
  assert.ok(build.files.includes("app.js") && build.files.includes("index.html"));
  // a tab served before an update: its build is not the server's
  const events = [];
  const old = http.get(base + "/api/events?v=0ld0ld0ld0ld", (res) => { res.setEncoding("utf8"); res.on("data", (c) => events.push(c)); });
  old.on("error", () => {});
  t.after(() => old.destroy());
  await new Promise((r) => setTimeout(r, 300));
  assert.ok(events.join("").includes(`event: build\ndata: ${build.build}`), "it hears the server's build and shows the reload banner");
  const r = await post(base, "/api/export/request", { where: "tab" });
  assert.equal(r.status, 409); assert.match(r.body.error, /out of date.*reload/);
  assert.equal((await post(base, "/api/export/request", { where: "tab", local360: true })).status, 409);
  const p = await fetch(base + "/api/presence").then((x) => x.json());
  assert.deepEqual(p.sse, { build: build.build, current: 0, stale: 1 });
  // a current tab takes it — and the old one never hears of it
  const tab = fakeTab(t, base);
  await tab.connected();
  const ok = await post(base, "/api/export/request", { where: "tab" });
  assert.equal(ok.status, 200, ok.body.error);
  assert.equal((await tab.next()).id, ok.body.id);
  await new Promise((r) => setTimeout(r, 200));
  assert.ok(!events.join("").includes("event: export"), "the old tab got no job");
  await fetch(base + "/api/export/job/cancel?id=" + ok.body.id, { method: "POST" });
});

test("index.html is served with its build: a meta tag and ?v= on every script and stylesheet", async (t) => {
  const { base } = await boot(t);
  const { build } = await fetch(base + "/api/build").then((r) => r.json());
  const res = await fetch(base + "/");
  assert.equal(res.headers.get("cache-control"), "no-store");
  const html = await res.text();
  assert.ok(html.includes(`<meta name="fablecut-build" content="${build}">`));
  assert.ok(html.includes(`<script src="app.js?v=${build}">`));
  assert.ok(html.includes(`style.css?v=${build}"`));
  assert.ok(!/<script src="[\w.-]+\.js">/.test(html), "no script left unversioned");
  const head = await fetch(base + "/", { method: "HEAD" });
  assert.equal(head.headers.get("cache-control"), "no-store", "HEAD says what GET does");
  assert.equal(+head.headers.get("content-length"), Buffer.byteLength(html));
});
