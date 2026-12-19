/* FableCut x3-lens — a 360 clip's frame rendered straight from the Insta360 X3's two
   fisheye lens frames on the GPU (WebGL2): the station's render.py, in a shader, so a
   final render can run on this computer's graphics card.

   The model is the station's x3.py / render.py, number for number:
   · a lens: radius r(θ) = R·t·(a1 + t·(a2 + t·(a3 + t·a4))), t = θ / 90°, R and the centre
     scaled from the 5952 px sensor to the 2880 px frame, R also by the fitted `scale`;
     a point beyond θmax (100.5°) or off the picture has no sample;
   · lens B looks back: a direction d is Rb·d in its frame, Rb = rodrigues(rel) · diag(−1, 1, −1);
   · the camera on frame k: a direction in the view's frame goes to the camera's by
     orient.R[k]ᵀ · Ry(heading[k] − heading[0]) · view (the "follow" frame, yaw 0 = the
     smoothed heading), the view being view360.js's matrix of the clip's yaw / pitch / roll;
   · the seam: lens A's weight w = clamp(0.5 + (90° − θA) / (2 · 3°), 0, 1), 0 where A has
     no sample (margin < 3 px), 1 where B has none; colour = w·A + (1 − w)·B;
   · each lens sampled bicubically (Keys, a = −0.75 — OpenCV's INTER_CUBIC), clamped at the
     picture's edge (BORDER_REPLICATE);
   · brightness: A ÷ √g and B × √g per channel, g = the lenses' mean ratio on a ring of the
     overlap (clamped 0.8…1.25, an exponential average with α = 0.08 over the frames, as
     render.py's Gain). It is measured on the GPU and read back asynchronously (a pixel-pack
     buffer and a fence), a frame or two late — never a stall in the frame loop.

     lensParams(params53, scale) · rigMatrices(calib) · cameraMatrix(rig, k, view) · projectLens(lens, d)
     createLensRenderer({ rig, width, height, canvas? }) → { measure(frameA, frameB), draw(k, view, {settle?}), gain, resetGain(), canvas, dispose() }
       measure() uploads frame k's two lens frames (VideoFrame, canvas, image…) and measures their brightness;
       draw() then renders them through view {yaw, pitch, roll, fov, projection}.
   Pure parts run in Node (tests); the renderer needs a browser with WebGL2. */
(function (root, factory) {
  const api = factory(root.FableCutView360 || (typeof require === "function" ? require("./view360") : null));
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.FableCutX3Lens = api;
})(typeof self !== "undefined" ? self : this, function (View360) {
  "use strict";
  const SENSOR = 5952, SIZE = 2880, THETA_MAX = 100.5 * Math.PI / 180, BAND = 3 * Math.PI / 180;

  /** The two lenses from the file's own calibration string (x3.py Rig.from_params). */
  function lensParams(params53, scale = 1, size = SIZE) {
    const p = String(params53).split("_").map(Number), n = p[0], per = (p.length - 1) / n, k = size / SENSOR, out = [];
    for (let i = 0; i < n; i++) {
      const q = p.slice(1 + per * i, 1 + per * (i + 1));
      const L = { R: q[0] * k * scale, cx: (q[1] - i * SENSOR) * k, cy: q[2] * k, poly: q.slice(9, 13), size };
      L.rMax = radius(L, THETA_MAX);
      out.push(L);
    }
    return out;
  }
  function radius(L, theta) { const t = theta / (Math.PI / 2), a = L.poly; return L.R * t * (a[0] + t * (a[1] + t * (a[2] + t * a[3]))); }
  /** A direction in the lens's frame → [u, v, margin] (x3.py Lens.project). */
  function projectLens(L, d) {
    const n = Math.hypot(d[0], d[1], d[2]), z = Math.max(-1, Math.min(1, d[2] / n)), th = Math.acos(z), r = radius(L, th), rho = Math.hypot(d[0], d[1]) + 1e-12;
    const u = L.cx + r * d[0] / rho, v = L.cy + r * d[1] / rho, s = L.size;
    const margin = th > THETA_MAX ? -1 : Math.min(u, v, s - 1 - u, s - 1 - v, L.rMax - r);
    return [u, v, margin];
  }
  const mul3 = (A, B) => { const o = new Array(9); for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) o[i * 3 + j] = A[i * 3] * B[j] + A[i * 3 + 1] * B[3 + j] + A[i * 3 + 2] * B[6 + j]; return o; };
  const tr3 = (A) => [A[0], A[3], A[6], A[1], A[4], A[7], A[2], A[5], A[8]];
  function rodrigues(rv) {
    const th = Math.hypot(rv[0], rv[1], rv[2]);
    if (th < 1e-12) return [1, 0, 0, 0, 1, 0, 0, 0, 1];
    const k = rv.map((v) => v / th), K = [0, -k[2], k[1], k[2], 0, -k[0], -k[1], k[0], 0], KK = mul3(K, K), s = Math.sin(th), c1 = 1 - Math.cos(th);
    return [0, 1, 2, 3, 4, 5, 6, 7, 8].map((i) => (i % 4 === 0 ? 1 : 0) + s * K[i] + c1 * KK[i]);
  }
  /** Lens B's rotation (a direction in A's frame → B's) and both lenses. */
  function rigMatrices(calib) {
    const lenses = lensParams(calib.params53, calib.scale);
    return { a: lenses[0], b: lenses[1], Rb: mul3(rodrigues(calib.rel || [0, 0, 0]), [-1, 0, 0, 0, 1, 0, 0, 0, -1]) };
  }
  /** View frame → camera frame on frame k (render.py cam_from_view, "follow" mode). view: {yaw, pitch, roll}. */
  function cameraMatrix(rig, k, view) {
    const o = rig.orient, n = o.n, i = Math.max(0, Math.min(n - 1, k)), R = o.R.slice(i * 9, i * 9 + 9);
    const h = (o.heading[i] - o.heading[0]), c = Math.cos(h), s = Math.sin(h), follow = [c, 0, s, 0, 1, 0, -s, 0, c];
    return mul3(mul3(tr3(R), follow), View360.viewMatrix(view.yaw, view.pitch, view.roll));
  }
  /** Points on the lenses' overlap ring (θA 88…92°) both lenses see well — where brightness is compared. */
  function gainPoints(m, n = 2048) {
    const out = [];
    for (let i = 0; out.length < n && i < n * 4; i++) {
      const th = (88 + 4 * ((i * 0.618034) % 1)) * Math.PI / 180, ph = i * 2.399963;   // golden-angle spiral round the ring
      const d = [Math.sin(th) * Math.cos(ph), Math.sin(th) * Math.sin(ph), Math.cos(th)];
      const pa = projectLens(m.a, d), db = [m.Rb[0] * d[0] + m.Rb[1] * d[1] + m.Rb[2] * d[2], m.Rb[3] * d[0] + m.Rb[4] * d[1] + m.Rb[5] * d[2], m.Rb[6] * d[0] + m.Rb[7] * d[1] + m.Rb[8] * d[2]], pb = projectLens(m.b, db);
      if (pa[2] > 8 && pb[2] > 8) out.push([Math.floor(pa[0]), Math.floor(pa[1]), Math.floor(pb[0]), Math.floor(pb[1])]);
    }
    return out;
  }

  const VS = `#version 300 es
in vec2 p; void main() { gl_Position = vec4(p, 0.0, 1.0); }`;
  const FS = `#version 300 es
precision highp float;
uniform sampler2D texA, texB;
uniform mat3 M;           // view frame → camera frame (this frame's orientation and the clip's view)
uniform mat3 Rb;          // camera (lens A) frame → lens B frame
uniform vec2 size;        // output px
uniform float k;          // flat: tan(fov/2) · planet: tan(fov/4)
uniform float planet;
uniform vec4 lensA, lensB;        // R, cx, cy, rMax
uniform vec4 polyA, polyB;
uniform vec3 gA, gB;      // brightness: A ÷ √g, B × √g
out vec4 outColor;
const float HALF_PI = 1.5707963267948966, THETA_MAX = ${THETA_MAX.toFixed(10)}, BAND = ${BAND.toFixed(10)}, S = ${SIZE.toFixed(1)};
vec3 project(vec4 L, vec4 a, vec3 d) {     // → u, v, margin (x3.py Lens.project)
  float z = clamp(d.z / length(d), -1.0, 1.0), th = acos(z), t = th / HALF_PI;
  float r = L.x * t * (a.x + t * (a.y + t * (a.z + t * a.w)));
  float rho = length(d.xy) + 1e-12;
  vec2 uv = L.yz + r * d.xy / rho;
  float m = min(min(min(uv.x, uv.y), min(S - 1.0 - uv.x, S - 1.0 - uv.y)), L.w - r);
  return vec3(uv, th > THETA_MAX ? -1.0 : m);
}
float cubic(float x) {                     // Keys, a = -0.75 (OpenCV INTER_CUBIC)
  x = abs(x);
  return x <= 1.0 ? ((1.25 * x - 2.25) * x) * x + 1.0 : x < 2.0 ? ((-0.75 * x + 3.75) * x - 6.0) * x + 3.0 : 0.0;
}
vec3 bicubic(sampler2D t, vec2 uv) {      // uv in pixels, pixel centres on integers (cv2.remap)
  vec2 f = floor(uv), fr = uv - f;
  vec3 c = vec3(0.0);
  for (int j = -1; j <= 2; j++) {
    float wy = cubic(float(j) - fr.y);
    for (int i = -1; i <= 2; i++) {
      ivec2 q = ivec2(clamp(f + vec2(float(i), float(j)), vec2(0.0), vec2(S - 1.0)));
      c += wy * cubic(float(i) - fr.x) * texelFetch(t, q, 0).rgb;
    }
  }
  return c;
}
void main() {
  float X = gl_FragCoord.x / size.x * 2.0 - 1.0;
  float Y = ((size.y - gl_FragCoord.y) / size.y * 2.0 - 1.0) * size.y / size.x;   // y down
  vec3 d;
  if (planet > 0.5) { float rho = length(vec2(X, Y)), th = 2.0 * atan(rho * k), s = rho > 1e-7 ? sin(th) / rho : 0.0; d = vec3(X * s, Y * s, cos(th)); }
  else d = normalize(vec3(X * k, Y * k, 1.0));
  d = M * d;
  vec3 pa = project(lensA, polyA, d), pb = project(lensB, polyB, Rb * d);
  float w = clamp(0.5 + asin(clamp(d.z / length(d), -1.0, 1.0)) / (2.0 * BAND), 0.0, 1.0);
  if (pa.z < 3.0) w = 0.0;
  if (pb.z < 3.0) w = 1.0;
  vec3 a = w > 0.003 ? clamp(bicubic(texA, pa.xy) / gA, 0.0, 1.0) : vec3(0.0);
  vec3 b = w < 0.997 ? clamp(bicubic(texB, pb.xy) * gB, 0.0, 1.0) : vec3(0.0);
  outColor = vec4(w * a + (1.0 - w) * b, 1.0);
}`;
  // the brightness ring: point i of lens A at row 0, of lens B at row 1
  const GVS = VS, GFS = `#version 300 es
precision highp float;
uniform sampler2D texA, texB;
uniform sampler2D pts;     // RGBA32F: ua, va, ub, vb per point
out vec4 outColor;
void main() {
  ivec2 at = ivec2(gl_FragCoord.xy);
  vec4 q = texelFetch(pts, ivec2(at.x, 0), 0);
  outColor = at.y == 0 ? texelFetch(texA, ivec2(q.xy), 0) : texelFetch(texB, ivec2(q.zw), 0);
}`;

  function createLensRenderer({ rig, width, height, canvas } = {}) {
    const cv = canvas || document.createElement("canvas");
    cv.width = width; cv.height = height;
    const gl = cv.getContext("webgl2", { alpha: false, antialias: false, depth: false, preserveDrawingBuffer: true, powerPreference: "high-performance" });
    if (!gl) throw new Error("rendering 360 from the lenses needs WebGL2");
    const m = rigMatrices(rig.calib);
    const sh = (type, src) => { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s)); return s; };
    const prog = (vs, fs) => { const p = gl.createProgram(); gl.attachShader(p, sh(gl.VERTEX_SHADER, vs)); gl.attachShader(p, sh(gl.FRAGMENT_SHADER, fs)); gl.linkProgram(p); if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p)); return p; };
    const P = prog(VS, FS), G = prog(GVS, GFS);
    const quad = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, quad);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    const vao = gl.createVertexArray(); gl.bindVertexArray(vao);
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.bindAttribLocation(P, 0, "p"); gl.bindAttribLocation(G, 0, "p"); gl.linkProgram(P); gl.linkProgram(G);
    const tex = () => { const t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, t); for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.NEAREST], [gl.TEXTURE_MAG_FILTER, gl.NEAREST], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, v); return t; };
    const tA = tex(), tB = tex();
    const U = (p, n) => gl.getUniformLocation(p, n);
    gl.useProgram(P);
    gl.uniform1i(U(P, "texA"), 0); gl.uniform1i(U(P, "texB"), 1);
    gl.uniformMatrix3fv(U(P, "Rb"), false, new Float32Array(tr3(m.Rb)));
    gl.uniform4f(U(P, "lensA"), m.a.R, m.a.cx, m.a.cy, m.a.rMax); gl.uniform4f(U(P, "lensB"), m.b.R, m.b.cx, m.b.cy, m.b.rMax);
    gl.uniform4f(U(P, "polyA"), ...m.a.poly); gl.uniform4f(U(P, "polyB"), ...m.b.poly);
    // brightness ring
    const gp = gainPoints(m), N = gp.length;
    const tP = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, tP);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, N, 1, 0, gl.RGBA, gl.FLOAT, new Float32Array(gp.flat()));
    const fbT = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, fbT); gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, N, 2);
    const fb = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, fb); gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, fbT, 0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.useProgram(G); gl.uniform1i(U(G, "texA"), 0); gl.uniform1i(U(G, "texB"), 1); gl.uniform1i(U(G, "pts"), 2);
    const pbo = [0, 1, 2, 3].map(() => gl.createBuffer());
    for (const b of pbo) { gl.bindBuffer(gl.PIXEL_PACK_BUFFER, b); gl.bufferData(gl.PIXEL_PACK_BUFFER, N * 2 * 4, gl.STREAM_READ); }
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
    const pending = [];   // [{ buf, sync }]
    let gain = null, slot = 0;
    const alpha = 0.08;
    const upload = (a, b) => {
      gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, tA); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, a);
      gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, tB); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, b);
    };
    /** Take in a finished brightness measurement, if one is ready (never waits). */
    const collect = (wait = false) => {
      while (pending.length) {
        // WebGL can't block on a fence (its longest wait is usually 0): when we must have the numbers,
        // getBufferSubData below waits for the GPU itself
        const p = pending[0], st = gl.clientWaitSync(p.sync, 0, 0);
        if ((st === gl.TIMEOUT_EXPIRED || st === gl.WAIT_FAILED) && !wait) return;
        pending.shift(); gl.deleteSync(p.sync);
        const px = new Uint8Array(N * 2 * 4);
        gl.bindBuffer(gl.PIXEL_PACK_BUFFER, p.buf); gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, px); gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
        const s = [0, 0, 0, 0, 0, 0];
        for (let i = 0; i < N; i++) for (let c = 0; c < 3; c++) { s[c] += px[i * 4 + c]; s[3 + c] += px[(N + i) * 4 + c]; }
        // render.py Gain: (mean A + 1) / (mean B + 1) per channel, kept in 0.8…1.25, then an exponential average
        const g = [0, 1, 2].map((c) => Math.max(0.8, Math.min(1.25, (s[c] / N + 1) / (s[3 + c] / N + 1))));
        gain = gain ? gain.map((v, c) => (1 - alpha) * v + alpha * g[c]) : g;
      }
    };
    /** Measure this frame pair's brightness (uploads them; read back later). */
    function measure(a, b) {
      upload(a, b);
      gl.useProgram(G); gl.bindFramebuffer(gl.FRAMEBUFFER, fb); gl.viewport(0, 0, N, 2);
      gl.activeTexture(gl.TEXTURE2); gl.bindTexture(gl.TEXTURE_2D, tP);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      const buf = pbo[slot = (slot + 1) % pbo.length];
      if (pending.some((p) => p.buf === buf)) collect(true);
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, buf); gl.readPixels(0, 0, N, 2, gl.RGBA, gl.UNSIGNED_BYTE, 0); gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
      pending.push({ buf, sync: gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0) });
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      collect(false);
    }
    /** Draw frame k's pair through view {yaw, pitch, roll, fov, projection} (measure() first uploads them). */
    function draw(k, view, { settle = false } = {}) {
      if (settle) collect(true);   // a still: the brightness of this very frame
      const M = cameraMatrix(rig, k, view), planet = view.projection === "planet";
      gl.useProgram(P); gl.viewport(0, 0, cv.width, cv.height);
      gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, tA); gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, tB);
      gl.uniformMatrix3fv(U(P, "M"), false, new Float32Array(tr3(M)));
      gl.uniform2f(U(P, "size"), cv.width, cv.height);
      gl.uniform1f(U(P, "k"), Math.tan(view.fov * Math.PI / (planet ? 720 : 360)));
      gl.uniform1f(U(P, "planet"), planet ? 1 : 0);
      const g = (gain || [1, 1, 1]).map(Math.sqrt);
      gl.uniform3f(U(P, "gA"), g[0], g[1], g[2]); gl.uniform3f(U(P, "gB"), g[0], g[1], g[2]);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      return cv;
    }
    function dispose() {
      for (const p of pending) gl.deleteSync(p.sync);
      pending.length = 0;
      const lose = gl.getExtension("WEBGL_lose_context");
      if (lose) lose.loseContext();
    }
    /** Start the brightness average over (a new stretch of the recording: render.py starts each part afresh). */
    function resetGain() { collect(true); gain = null; }
    return { draw, measure, dispose, resetGain, canvas: cv, get gain() { return gain; }, points: N, gl };
  }

  return { SIZE, SENSOR, THETA_MAX, lensParams, projectLens, rigMatrices, cameraMatrix, gainPoints, rodrigues, createLensRenderer };
});
