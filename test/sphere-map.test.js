/* fablecut_360 (TSG): an agent sees the whole sphere of a 360 clip with the frame it shows drawn on it
   (GET /api/x3/sphere — the editor's server, ffmpeg and sphere-map.js, no browser), and aims it. */
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const SphereMap = require("../sphere-map");
const View360 = require("../view360");
const { makeDataDir, seedProject, startServer, startMcp, readProject } = require("./helpers");

let HAS_FFMPEG = false;
try { HAS_FFMPEG = spawnSync("ffmpeg", ["-version"], { stdio: "ignore" }).status === 0; } catch { }
const skip = HAS_FFMPEG ? false : "the sphere picture needs ffmpeg on PATH";

test("the overlay puts the frame's centre where yaw / pitch say, and the top dot shows the roll", () => {
  const W = 720, H = 360, at = (rgb, x, y) => Array.from(rgb.subarray((Math.round(y) * W + Math.round(x)) * 3, (Math.round(y) * W + Math.round(x)) * 3 + 3));
  const rgb = Buffer.alloc(W * H * 3);
  SphereMap.drawOverlay(rgb, W, H, View360.viewOf({ viewYaw: 90, viewPitch: 30 }), 1080, 1920);
  assert.deepEqual(at(rgb, SphereMap.xOfYaw(90, W), SphereMap.yOfPitch(30, H)), [255, 209, 102], "yellow centre at yaw 90, pitch 30");
  assert.equal(SphereMap.xOfYaw(0, W), W / 2); assert.equal(SphereMap.yOfPitch(-90, H), H);
  // the top of the picture is above the centre with no roll, beside it with roll 90 (cyan dot)
  const cyanAt = (roll) => {
    const b = Buffer.alloc(W * H * 3);
    const v = View360.viewOf({ viewYaw: 0, viewPitch: 0, viewRoll: roll, viewFov: 60 });
    SphereMap.drawOverlay(b, W, H, v, 1080, 1080);
    const [u, w] = View360.sampleOf(v, 540, 0, 1080, 1080);
    return { x: u * W, y: w * H, px: at(b, u * W, w * H) };
  };
  const up = cyanAt(0), side = cyanAt(90);
  assert.deepEqual(up.px, [80, 220, 255]);
  assert.ok(up.y < H / 2 - 20 && Math.abs(up.x - W / 2) < 2, "no roll: the top is straight up");
  // roll 90 turns the picture clockwise: what was at the frame's left is now at its top, so its top looks left
  assert.ok(Math.abs(side.y - H / 2) < 2 && side.x < W / 2 - 20, "roll 90: the top of the picture looks left");
});

test("GET /api/x3/sphere and fablecut_360: the sphere with the frame drawn; aiming keys or sets the view", { skip }, async (t) => {
  const project = seedProject({ width: 1080, height: 1920, media: [
    { id: "m360", name: "pano.mp4", kind: "video", src: "/media/pano.mp4", duration: 2, width: 720, height: 360, spherical: { projection: "equirect" } },
    { id: "m_a", name: "a.mp4", kind: "video", src: "/media/a.mp4", duration: 2 }],
    clips: [{ id: "c360", kind: "video", track: "V1", mediaId: "m360", start: 1, in: 0.5, duration: 1.5, props: { viewYaw: 90, viewPitch: 30, viewFov: 80 } },
      { id: "c_a", kind: "video", track: "V2", mediaId: "m_a", start: 0, in: 0, duration: 2 }] });
  const dir = makeDataDir(t, project);
  fs.mkdirSync(path.join(dir, "media"), { recursive: true });
  const mk = spawnSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "color=c=0x202020:s=720x360:d=2:r=30", "-pix_fmt", "yuv420p", path.join(dir, "media", "pano.mp4")]);
  assert.equal(mk.status, 0, String(mk.stderr));
  const { base, port } = await startServer(t, dir, { FABLECUT_NO_FS_WATCH: "1" });
  const r = await fetch(base + "/api/x3/sphere?clip=c360&time=1.5&width=720").then((x) => x.json());
  assert.deepEqual(r.size, [720, 360]); assert.equal(r.mediaTime, 1); assert.equal(r.view.yaw, 90); assert.equal(r.view.pitch, 30);
  // the JPEG has the yellow centre where yaw 90 / pitch 30 lie on the panorama
  const jpg = path.join(dir, "s.jpg");
  fs.writeFileSync(jpg, Buffer.from(r.image, "base64"));
  const raw = spawnSync("ffmpeg", ["-v", "error", "-i", jpg, "-f", "rawvideo", "-pix_fmt", "rgb24", "-"]).stdout;
  const i = (Math.round(SphereMap.yOfPitch(30, 360)) * 720 + Math.round(SphereMap.xOfYaw(90, 720))) * 3;
  const px = [raw[i], raw[i + 1], raw[i + 2]];
  assert.ok(px[0] > 220 && px[1] > 180 && px[2] < 150, "yellow at the frame's centre: " + px);
  assert.equal((await fetch(base + "/api/x3/sphere?clip=c_a")).status, 400, "not a 360 clip");
  assert.equal((await fetch(base + "/api/x3/sphere?clip=nope")).status, 404);
  // the agent's tool: text first, then the picture; aiming patches the project
  const mcp = startMcp(t, dir, { FABLECUT_PORT: String(port), FABLECUT_NO_AUTOSTART: "1" });
  await mcp.request("initialize", { protocolVersion: "2025-11-25" });
  let res = await mcp.callTool("fablecut_360", { clip: "c360", time: 1.2 });
  assert.equal(res.isError, false, res.text);
  assert.match(res.text, /yaw \+90\.0° · pitch \+30\.0° · roll 0\.0° · fov 80\.0° · flat/);
  assert.ok(res.content.some((b) => b.type === "image" && b.mimeType === "image/jpeg"));
  res = await mcp.callTool("fablecut_360", { clip: "c360", time: 2, set: { yaw: -45 }, key: true });
  assert.equal(res.isError, false, res.text);
  assert.deepEqual(readProject(dir).clips[0].keyframes.viewYaw, [{ t: 1, v: -45 }]);
  res = await mcp.callTool("fablecut_360", { clip: "c360", time: 1, lookAt: { x: 0.5, y: 0.5 } });   // keyed yaw keys, pitch is plain
  const c = readProject(dir).clips[0];
  assert.deepEqual(c.keyframes.viewYaw, [{ t: 0, v: 0 }, { t: 1, v: -45 }]); assert.equal(c.props.viewPitch, 0);
  res = await mcp.callTool("fablecut_360", { clip: "c360", set: { zoom: 2 } });
  assert.match(res.text, /set takes yaw, pitch, roll, fov, projection/);
});
