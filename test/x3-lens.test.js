/* x3-lens.js: the Insta360 X3 lens model a local 360 render samples the two fisheye frames with.
   It must give the station's x3.py / render.py the same numbers, or the GPU render and the server's
   bake would frame a shot differently. The expected numbers below come from x3.py itself, run on the
   same made-up calibration. (The shader is checked against render.py stills in the browser.) */
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const Lens = require("../x3-lens");
const View360 = require("../view360");

const CALIB = {
  params53: "2_2950_2980_2970_0_0_0_0_0_0_1.02_-0.03_0.01_-0.002_0_2940_8917_2985_0_0_0_0_0_0_1.01_-0.02_0.005_-0.001_0",
  scale: 0.935, rel: [0.004, -0.006, 0.002],
};
const mv = (M, d) => [0, 1, 2].map((i) => M[i * 3] * d[0] + M[i * 3 + 1] * d[1] + M[i * 3 + 2] * d[2]);
const near = (got, want, eps, what) => got.forEach((v, i) => assert.ok(Math.abs(v - want[i]) < eps, `${what}[${i}]: ${v} vs ${want[i]}`));

test("lens projection and lens B's rotation match x3.py", () => {
  const m = Lens.rigMatrices(CALIB);
  const want = [   // x3.py: rig.a.project(d), rig.b.project(d @ rig.Rb.T) → u, v, margin
    [[0.3, -0.2, 0.9], [1714.890928, 1255.126478, 1156.606883], [-483.176441, 160.186714, -1]],
    [[0.8, 0.1, 0.05], [2712.313097, 1595.893976, 166.686903], [66.938084, 1612.968104, 66.938084]],
    [[-0.5, 0.4, -0.7], [-135.514451, 2699.056722, -1], [1919.571393, 1834.420628, 851.853354]],
    [[0, 0, -1], [1441.935484, 1437.096774, -1], [1429.549846, 1440.929045, 1429.549846]],
  ];
  for (const [d, a, b] of want) {
    near(Lens.projectLens(m.a, d), a, 1e-4, `A ${d}`);
    near(Lens.projectLens(m.b, mv(m.Rb, d)), b, 1e-4, `B ${d}`);
  }
  assert.ok(Math.abs(m.a.rMax - 1484.6584994344946) < 1e-6);
  assert.ok(Math.abs(m.b.rMax - 1474.1663658711582) < 1e-6);
});

test("the camera matrix is orientationᵀ · heading · view, as render.py's follow mode", () => {
  const I = [1, 0, 0, 0, 1, 0, 0, 0, 1];
  const still = { calib: CALIB, orient: { n: 2, R: [...I, ...I], heading: [0.5, 0.5] } };
  near(Lens.cameraMatrix(still, 1, { yaw: 30, pitch: 10, roll: -5 }), View360.viewMatrix(30, 10, -5), 1e-12, "no turn");
  // the camera turned 20° right of where it started: yaw 0 of the view follows it
  const h = 20 * Math.PI / 180, turned = { calib: CALIB, orient: { n: 2, R: [...I, ...I], heading: [0, h] } };
  near(Lens.cameraMatrix(turned, 1, { yaw: 0, pitch: 0, roll: 0 }), View360.viewMatrix(20, 0, 0), 1e-12, "follow");
  // frames past the orientation's end hold its last one
  near(Lens.cameraMatrix(turned, 99, { yaw: 0, pitch: 0, roll: 0 }), View360.viewMatrix(20, 0, 0), 1e-12, "held");
  // and the orientation is applied transposed (world → camera)
  const Rz90 = [0, -1, 0, 1, 0, 0, 0, 0, 1], o = { calib: CALIB, orient: { n: 1, R: Rz90, heading: [0] } };
  near(mv(Lens.cameraMatrix(o, 0, { yaw: 0, pitch: 0, roll: 0 }), [1, 0, 0]), [0, -1, 0], 1e-12, "Rᵀ");
});

test("brightness is compared on the lenses' overlap, where both see the point well", () => {
  const m = Lens.rigMatrices(CALIB), pts = Lens.gainPoints(m, 500);
  assert.equal(pts.length, 500);
  for (const [ua, va, ub, vb] of pts) {
    for (const v of [ua, va, ub, vb]) assert.ok(Number.isInteger(v) && v >= 8 && v < 2880 - 8);
  }
});
