/* 360 clips (view360.js): the virtual camera's props — defaults, keyframes that turn
   the short way round, validation through fablecut_patch_project, the media flag —
   and the view geometry the WebGL preview and the station's render.py share. */
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { ROOT } = require("./helpers");
const View360 = require("../view360");
const ProjectOps = require("../project-ops");

const SRC = fs.readFileSync(path.join(ROOT, "app.js"), "utf8");
const lift = (re) => { const m = re.exec(SRC); assert.ok(m, `not found: ${re}`); return new Function(`return (${m[1]});`)(); };
const slice = (a, b) => { const i = SRC.indexOf(a), j = SRC.indexOf(b, i); assert.ok(i >= 0 && j > i, `slice ${a}`); return SRC.slice(i, j); };
const DEFAULT_PROPS = lift(/const DEFAULT_PROPS = (\{[\s\S]*?\n\});/);
const ANIMATABLE = lift(/const ANIMATABLE = (\[[\s\S]*?\]);/);
const EASE = lift(/const EASE = (\{[\s\S]*?\n\});/);
const near = (a, b, eps = 1e-6, msg) => assert.ok(Math.abs(a - b) <= eps, `${msg || ""} ${a} ≉ ${b}`);

// the editor's own evaluators, run in Node
const kfChannel = new Function("EASE", "View360", slice("function kfChannel(", "const kfTimeEps") + "\nreturn kfChannel;")(EASE, View360);
const evalProps = new Function("EASE", "View360", "els", "clamp", "applyMotionPath", "applyFilterPreset", "applyTransition", "audioFadeGain",
  slice("function evalProps(", "/* Audio fade shapes") + "\nreturn evalProps;")(
  EASE, View360, { preview: { width: 1080, height: 1920 } }, (v, a, b) => Math.min(b, Math.max(a, v)), () => {}, () => {}, () => {}, () => null);

test("view props: defaults on every clip, the four angles keyframable, projection not", () => {
  for (const [k, v] of Object.entries(View360.DEFAULTS)) assert.equal(DEFAULT_PROPS[k], v, k);
  for (const k of View360.KEYS) assert.ok(ANIMATABLE.includes(k), k);
  assert.ok(!ANIMATABLE.includes("viewProjection"));
});

test("viewYaw keys turn the short way round, through ±180", () => {
  near(View360.lerpYaw(170, -170, 0.5), 180);
  near(View360.lerpYaw(350, 10, 0.5), 0);
  near(View360.lerpYaw(10, 350, 0.25), 5);
  near(View360.lerpYaw(0, 90, 0.5), 45);
  near(View360.lerpYaw(-90, 90, 0.5), 0);        // exactly half way round: no jump either way
  const c = { start: 10, duration: 4, props: { ...DEFAULT_PROPS }, keyframes: {
    viewYaw: [{ t: 0, v: 170 }, { t: 2, v: -170, ease: "linear" }],
    viewPitch: [{ t: 0, v: -10 }, { t: 2, v: 30, ease: "linear" }] } };
  near(kfChannel(c, "viewYaw", 1, 0), 180, 1e-9, "kfChannel");
  near(kfChannel(c, "viewYaw", 0.5, 0), 175, 1e-9, "kfChannel");
  const p = evalProps(c, 11);
  near(p.viewYaw, 180, 1e-9, "evalProps yaw");
  near(p.viewPitch, 10, 1e-9, "evalProps pitch stays straight");
  near(evalProps(c, 11.5).viewYaw, -175, 1e-9);
});

test("ordinary clips: other channels interpolate exactly as before", () => {
  const c = { start: 0, duration: 4, props: { ...DEFAULT_PROPS }, keyframes: { rotation: [{ t: 0, v: 170 }, { t: 2, v: -170, ease: "linear" }] } };
  near(evalProps(c, 1).rotation, 0);
  near(kfChannel(c, "rotation", 1, 0), 0);
  assert.deepEqual(View360.viewOf(evalProps({ start: 0, duration: 1, props: { ...DEFAULT_PROPS } }, 0.5)),
    { yaw: 0, pitch: 0, roll: 0, fov: 90, projection: "flat" });
});

const doc360 = () => ({
  revision: 0, fps: 30, width: 1080, height: 1920,
  media: [{ id: "m360", kind: "video", src: "/media/x3/rec.mp4", duration: 34, width: 1920, height: 960 },
    { id: "mflat", kind: "video", src: "/media/a.mp4", duration: 10 }, { id: "mau", kind: "audio", src: "/media/a.wav", duration: 10 }],
  clips: [
    { id: "v", kind: "video", track: "V1", mediaId: "m360", start: 0, in: 0, duration: 10, props: { ...DEFAULT_PROPS } },
    { id: "t", kind: "text", track: "V2", mediaId: null, start: 0, in: 0, duration: 10, props: { ...DEFAULT_PROPS } },
  ],
});

test("fablecut_patch_project: spherical media and view props with keys", () => {
  const d = doc360();
  ProjectOps.applyPatch(d, [
    { op: "updateMedia", id: "m360", set: { spherical: { projection: "equirect", sidecar: "/media/x3/rec.x3.json" } } },
    { op: "updateClip", id: "v", set: { props: { viewYaw: 48, viewPitch: 12, viewFov: 78 },
      keyframes: { viewYaw: [{ t: 0, v: 48 }, { t: 5, v: -132 }] } } },
  ], {});
  assert.deepEqual(d.media[0].spherical, { projection: "equirect", sidecar: "/media/x3/rec.x3.json" });
  assert.equal(d.clips[0].props.viewFov, 78);
  const cv = ProjectOps.compactView(d);
  assert.match(cv, /m360 video .* 360\(equirect\)/);
  assert.match(cv, /"viewYaw":48/);
  assert.doesNotMatch(cv.split("\n").find((l) => l.startsWith("  t ")), /view/);   // defaults stay out of the view
  ProjectOps.applyPatch(d, [{ op: "updateMedia", id: "m360", set: { spherical: null } }], {});
  assert.equal(d.media[0].spherical, undefined);
  ProjectOps.applyPatch(d, [{ op: "updateClip", id: "v", set: { props: { viewProjection: "planet", viewPitch: -90, viewFov: 260 } } }], {});
  assert.equal(d.clips[0].props.viewFov, 260);
});

test("fablecut_patch_project refuses views out of range or on the wrong clip", () => {
  const bad = [
    [{ op: "updateClip", id: "v", set: { props: { viewPitch: 120 } } }, /viewPitch is -90…90/],
    [{ op: "updateClip", id: "v", set: { props: { viewFov: 200 } } }, /viewFov is 20…150 for the flat/],
    [{ op: "updateClip", id: "v", set: { props: { viewFov: 10, viewProjection: "planet" } } }, /viewFov is 60…330 for the planet/],
    [{ op: "updateClip", id: "v", set: { props: { viewProjection: "fisheye" } } }, /viewProjection is flat \| planet/],
    [{ op: "updateClip", id: "v", set: { keyframes: { viewRoll: [{ t: 0, v: 0 }, { t: 1, v: 270 }] } } }, /keyframes\.viewRoll\[1\]\.v is -180…180/],
    [{ op: "updateClip", id: "v", set: { props: { viewYaw: "left" } } }, /viewYaw must be a number/],
    [{ op: "updateClip", id: "t", set: { props: { viewYaw: 30 } } }, /view props go on video clips/],
    [{ op: "updateMedia", id: "mau", set: { spherical: { projection: "equirect" } } }, /spherical goes on video media/],
    [{ op: "updateMedia", id: "m360", set: { spherical: { projection: "cubemap" } } }, /isn't supported/],
    [{ op: "updateMedia", id: "m360", set: { spherical: { sidecar: "../etc/passwd" } } }, /sidecar is \/media\/x3\//],
    [{ op: "updateMedia", id: "m360", set: { spherical: { sidecar: "/media/evil.x3.json" } } }, /sidecar is \/media\/x3\//],
  ];
  for (const [op, re] of bad) {
    const d = doc360();
    assert.throws(() => ProjectOps.applyPatch(d, [op], {}), re, JSON.stringify(op));
  }
  // a whole document goes through the same checks
  const d = doc360();
  d.clips[0].props.viewPitch = 95;
  assert.throws(() => ProjectOps.checkProject(d), /clip v: props\.viewPitch is -90…90/);
});

test("view props on an ordinary video clip are allowed and change nothing else", () => {
  const d = doc360();
  ProjectOps.applyPatch(d, [{ op: "addClip", clip: { id: "f", kind: "video", track: "V3", mediaId: "mflat", start: 0, in: 0, duration: 2, props: { ...DEFAULT_PROPS, x: 5 } } }], {});
  assert.equal(d.clips.find((c) => c.id === "f").props.x, 5);
});

test("view geometry matches render.py: centre, yaw right, pitch up, roll clockwise, planet edge", () => {
  const W = 1080, H = 1920;
  const at = (view, px, py) => View360.sampleOf({ yaw: 0, pitch: 0, roll: 0, fov: 90, projection: "flat", ...view }, px, py, W, H);
  const c = at({}, W / 2, H / 2);
  near(c[0], 0.5, 1e-12); near(c[1], 0.5, 1e-12);                       // straight ahead = the panorama's middle
  near(at({ yaw: 90 }, W / 2, H / 2)[0], 0.75, 1e-12);                    // right = further right in the panorama
  near(at({ pitch: 45 }, W / 2, H / 2)[1], 0.25, 1e-12);                  // up = higher
  near(at({}, W, H / 2)[0], 0.5 + 45 / 360, 1e-12);                       // the frame's edge is fov/2 off centre
  const r = at({ roll: 90 }, W, H / 2);                                   // roll 90: what was above now shows at the right
  near(r[0], 0.5, 1e-12); near(r[1], 0.25, 1e-12);
  const pl = at({ projection: "planet", pitch: -90, fov: 260 }, W, H / 2); // planet: the edge is fov/2 from straight down
  near(pl[1], 0.5 - (130 - 90) / 180, 1e-9);                             // 130° from the nadir = 40° above the horizon
  // render.py rot_view(30, 10, 5) (numpy, rounded): same matrix
  const M = View360.viewMatrix(30, 10, 5);
  const ref = [0.8552, 0.162, 0.4924, -0.0858, 0.9811, -0.1736, -0.5112, 0.1062, 0.8529];
  M.forEach((v, i) => near(v, ref[i], 1e-4, `m[${i}]`));
});

test("view360.viewAt (the bake's evaluator) gives the editor's evalProps values", () => {
  const c = { id: "c", start: 3, in: 1, duration: 6, props: { ...DEFAULT_PROPS, viewYaw: 40, viewFov: 85 }, keyframes: {
    viewYaw: [{ t: 0, v: 40 }, { t: 1.3, v: 40 }, { t: 1.8, v: -130 }, { t: 4, v: 170, ease: "linear" }],
    viewPitch: [{ t: 0, v: -12 }, { t: 1.8, v: -5, ease: "ease-out" }],
    viewFov: [{ t: 2, v: 85 }, { t: 6, v: 60, ease: "ease-in" }] } };
  for (let local = -0.5; local <= 6.5; local += 0.137) {
    const p = evalProps(c, c.start + local), v = View360.viewAt(c, local);
    near(v.yaw, View360.wrap180(p.viewYaw), 1e-9, `yaw at ${local}`);
    near(v.pitch, p.viewPitch, 1e-9, `pitch at ${local}`);
    near(v.fov, p.viewFov, 1e-9, `fov at ${local}`);
  }
});

test("the editor keeps a media entry's spherical when it saves the project", () => {
  const save = SRC.slice(SRC.indexOf("function projectJSONHere()"), SRC.indexOf("clips: clips.map(serializeClip)", SRC.indexOf("function projectJSONHere()")));
  assert.match(save, /View360\.isSpherical\(m\)\) mo\.spherical = \{ \.\.\.m\.spherical \}/);
});

test("sphere.js: the CPU projection samples the panorama where view360 says; no WebGL in Node is a null, not a throw", () => {
  const Sphere = require("../sphere");
  const sw = 360, sh = 180, rgba = new Uint8ClampedArray(sw * sh * 4);
  for (let y = 0; y < sh; y++) for (let x = 0; x < sw; x++) { const i = (y * sw + x) * 4; rgba[i] = x % 256; rgba[i + 1] = y; rgba[i + 2] = x >> 8; rgba[i + 3] = 255; }
  const view = { yaw: 90, pitch: 30, roll: 0, fov: 90, projection: "flat" };
  const out = Sphere.renderCPU(rgba, sw, sh, view, 9, 16);
  const px = (x, y) => { const o = (y * 9 + x) * 4; return [out[o] + 256 * out[o + 2], out[o + 1]]; };
  for (const [x, y] of [[4, 8], [0, 0], [8, 15], [2, 11]]) {
    const [u, v] = View360.sampleOf(view, x + 0.5, y + 0.5, 9, 16);
    assert.deepEqual(px(x, y), [((Math.floor(u * sw) % sw) + sw) % sw, Math.floor(v * sh)], `pixel ${x},${y}`);
  }
  assert.equal(px(4, 8)[0], 270);   // straight ahead at yaw 90 → longitude 90° → column 270 of 360
  const warn = console.warn; console.warn = () => {};
  try { assert.equal(Sphere.render({}, view, 10, 10, 1), null); assert.equal(Sphere.supported(), false); } finally { console.warn = warn; }
});

test("view360 map helpers: the frame's centre aims back to its own yaw / pitch; presets are valid views", () => {
  for (const view of [{ yaw: 30, pitch: -20 }, { yaw: -170, pitch: 60 }, { yaw: 179, pitch: 0 }]) {
    const v = { roll: 0, fov: 90, projection: "flat", ...view };
    const [u, w] = View360.sampleOf(v, 540, 960, 1080, 1920);
    const back = View360.lookAt(u, w);
    near(back.viewYaw, view.yaw, 0.01); near(back.viewPitch, view.pitch, 0.01);
    const d = View360.directionOf(u, w), pu = View360.panoOf(d);
    near(pu[0], u, 1e-9); near(pu[1], w, 1e-9);
  }
  const pts = View360.frameOutline({ yaw: 0, pitch: 0, roll: 0, fov: 90, projection: "flat" }, 1080, 1920, 8);
  assert.equal(pts.length, 32);
  assert.ok(pts.every(([u, w]) => u >= 0 && u <= 1 && w >= 0 && w <= 1));
  near(pts[0][0], 0.5 - 45 / 360, 1e-9);                       // the top-left corner sits fov/2 left of centre in longitude
  for (const [id, pr] of Object.entries(View360.PRESETS))
    assert.doesNotThrow(() => View360.checkView({ kind: "video", props: { ...View360.DEFAULTS, ...pr.set } }), id);
});

test("the monitor's 360 tool writes views like the Inspector: yaw wraps, pitch clamps, a projection switch keeps keyed angles in range", () => {
  const body = slice("function setView360(", "const view360Keyed");
  const state = {}; let gen = 0;
  const setView360 = new Function("View360", "clamp", "setAnimProp", "state", "bump", body.replace("inspPropGen++", "bump()") + "\nreturn setView360;")(
    View360, (v, a, b) => Math.min(b, Math.max(a, v)), (c, k, v) => { c.props[k] = v; return true; }, state, () => gen++);
  const c = { props: { ...DEFAULT_PROPS }, keyframes: { viewFov: [{ t: 0, v: 30 }, { t: 2, v: 140 }] } };
  setView360(c, { viewYaw: 200, viewPitch: 120, viewRoll: -190 });
  assert.equal(c.props.viewYaw, -160); assert.equal(c.props.viewPitch, 90); assert.equal(c.props.viewRoll, 170);
  setView360(c, View360.PRESETS.planet.set);
  assert.equal(c.props.viewProjection, "planet");
  assert.deepEqual(c.keyframes.viewFov.map((k) => k.v), [60, 140]);   // 30° is no planet: brought into 60…330
  assert.equal(c.props.viewFov, 260);
  setView360(c, { viewProjection: "flat" });
  assert.equal(c.props.viewFov, 150);                                 // 260° is no flat view: 20…150
  assert.ok(gen > 0);
  assert.doesNotThrow(() => View360.checkView({ kind: "video", ...c }));
});

test("the GPU line names the card from the WebGL renderer string", () => {
  const gpuName = new Function(slice("function gpuName(", "function gpuAdapterName") + "\nreturn gpuName;")();
  assert.equal(gpuName("ANGLE (NVIDIA, NVIDIA RTX A2000 Laptop GPU (0x000025B8) Direct3D11 vs_5_0 ps_5_0, D3D11)"), "NVIDIA RTX A2000 Laptop GPU");
  assert.equal(gpuName("ANGLE (Intel, Intel(R) UHD Graphics (0x00009A60) Direct3D11 vs_5_0 ps_5_0, D3D11)"), "Intel(R) UHD Graphics");
  assert.equal(gpuName("Apple M2"), "Apple M2");
  assert.equal(gpuName(null), "an unknown GPU");
});

test("setView360 aims a 360 clip: values, keys at a time, a point of the sphere, the projection's range", () => {
  const d = doc360();
  ProjectOps.applyPatch(d, [{ op: "updateMedia", id: "m360", set: { spherical: { projection: "equirect" } } }], {});
  const run = (op) => ProjectOps.applyPatch(d, [{ op: "setView360", id: "v", ...op }], {});
  const v = () => d.clips[0];
  // plain values for the whole clip; yaw wraps, the rest stay in range
  run({ set: { viewYaw: 400, viewPitch: 120, viewFov: 84 } });
  assert.equal(v().props.viewYaw, 40); assert.equal(v().props.viewPitch, 90); assert.equal(v().props.viewFov, 84);
  // key:true keys at `at` (clip time); a keyed channel then keys by default
  run({ set: { viewYaw: 10 }, at: 2, key: true });
  run({ set: { viewYaw: -170 }, at: 6 });
  assert.deepEqual(v().keyframes.viewYaw, [{ t: 2, v: 10 }, { t: 6, v: -170 }]);
  run({ set: { viewYaw: 20 }, at: 2 });   // the key at that time changes, no second key
  assert.deepEqual(v().keyframes.viewYaw.map((k) => k.v), [20, -170]);
  assert.throws(() => run({ set: { viewYaw: 5 }, key: false }), /viewYaw of v is keyed/);
  // a point of the sphere picture: x = yaw, y = pitch (0.75, 0.25 → yaw 90°, pitch 45°)
  assert.throws(() => run({ lookAt: { x: 0.75, y: 0.25 }, key: false }), /viewYaw of v is keyed/);
  run({ lookAt: { x: 0.75, y: 0.25 }, at: 4 });   // keyed yaw keys there; the unkeyed pitch is a plain value
  assert.equal(v().keyframes.viewYaw.find((k) => k.t === 4).v, 90);
  assert.equal(v().props.viewPitch, 45);
  // a little planet: only the yaw follows a point; the field of view moves into the planet's range
  run({ set: { viewProjection: "planet", viewPitch: -90 } });
  assert.equal(v().props.viewFov, 84);   // 84 is a planet fov too
  run({ set: { viewFov: 30 } });
  assert.equal(v().props.viewFov, 60);
  run({ set: { viewProjection: "flat" } });
  assert.equal(v().props.viewFov, 60);
  run({ set: { viewFov: 290 } });
  assert.equal(v().props.viewFov, 150);
  // refusals
  assert.throws(() => run({ set: { viewZoom: 2 } }), /set takes viewYaw/);
  assert.throws(() => run({ set: { viewYaw: 1 }, at: 99 }), /outside v/);
  assert.throws(() => run({ lookAt: { x: 2, y: 0 } }), /fractions 0…1/);
  assert.throws(() => ProjectOps.applyPatch(d, [{ op: "setView360", id: "t", set: { viewYaw: 1 } }], {}), /isn't a clip of a 360 file/);
  v().locked = true;
  assert.throws(() => run({ set: { viewYaw: 1 } }), /locked/);
});

test("360 presets: views set like the camera, moves key it from a time, both saved as files, only on 360 clips", () => {
  const Templates = require("../templates");
  // the built-in views are the editor's View buttons
  for (const [id, pr] of Object.entries(View360.PRESETS)) assert.deepEqual(Templates.findPreset("view-" + id).view, pr.set, id);
  assert.equal(Templates.normalizePreset({ name: "Mine", kind: "view", view: { viewYaw: 30.123456, viewProjection: "planet" } }, true).view.viewYaw, 30.1235);
  assert.throws(() => Templates.normalizePreset({ name: "Bad", view: { viewProjection: "fisheye" } }, true), /flat \| planet/);
  assert.throws(() => Templates.normalizePreset({ name: "Bad", view: { zoom: 2 } }, true), /a view sets/);
  const d = doc360();
  ProjectOps.applyPatch(d, [{ op: "updateMedia", id: "m360", set: { spherical: { projection: "equirect" } } }, { op: "updateClip", id: "v", set: { props: { viewYaw: 30 } } }], {});
  const saved = [];
  const run = (ops) => { const r = ProjectOps.applyPatch(d, ops, { savedItems: (kind) => kind === "presets" ? saved : [] }); for (const [k, x] of r.toSave) if (k === "presets") saved.push(x); return r; };
  const v = () => d.clips[0];
  // a view: plain values where unkeyed
  run([{ op: "applyPreset", id: "v", preset: "view-planet" }]);
  assert.equal(v().props.viewProjection, "planet"); assert.equal(v().props.viewPitch, -90); assert.equal(v().props.viewFov, 260);
  run([{ op: "applyPreset", id: "v", preset: "view-forward" }]);
  assert.equal(v().props.viewProjection, "flat"); assert.equal(v().props.viewFov, 90);
  // a whip from 2 s: yaw keys 30 → 120 → 210 over half a second (90° steps turn the right way)
  assert.equal(v().props.viewYaw, 0, "Forward looks ahead");
  run([{ op: "updateClip", id: "v", set: { props: { viewYaw: 30 } } }, { op: "applyPreset", id: "v", preset: "whip-180", at: 2 }]);
  assert.deepEqual(v().keyframes.viewYaw.map((k) => [k.t, k.v]), [[2, 30], [2.25, 120], [2.5, 210]]);
  assert.equal(View360.viewAt(v(), 2.5).yaw, -150);
  // a slow orbit over the whole clip; a saved camera move and a saved view come back by name
  run([{ op: "applyPreset", id: "v", preset: "slow-orbit" }]);
  assert.equal(v().keyframes.viewYaw.length, 5);
  run([{ op: "savePreset", id: "v", name: "My orbit", anchor: "whole" }, { op: "savePreset", id: "v", name: "Rider", view: true, at: 0 }]);
  assert.ok(saved.find((p) => p.id === "my-orbit").keys.viewYaw, "a camera move is a preset of the view channels");
  assert.deepEqual(saved.find((p) => p.id === "rider").view, { viewYaw: 30, viewPitch: 0, viewRoll: 0, viewFov: 90, viewProjection: "flat" });
  run([{ op: "updateClip", id: "v", set: { keyframes: { viewYaw: null } } }, { op: "applyPreset", id: "v", preset: "rider", at: 1, key: true }]);
  assert.deepEqual(v().keyframes.viewYaw, [{ t: 1, v: 30 }]);
  // not on an ordinary clip
  assert.throws(() => run([{ op: "applyPreset", id: "t", preset: "whip-180" }]), /moves a 360 camera/);
  assert.throws(() => run([{ op: "applyPreset", id: "t", preset: "view-back" }]), /isn't a clip of a 360 file/);
  assert.throws(() => run([{ op: "savePreset", id: "t", name: "X", view: true }]), /isn't a clip of a 360 file/);
});
