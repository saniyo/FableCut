/* FableCut sphere — the preview of a 360 clip: an equirect panorama frame (a <video>,
   a VideoFrame during export, a canvas or an image) re-projected into the clip's
   virtual camera on the GPU, at the size the compositor asks for.

     FableCutSphere.render(source, view, outW, outH, key?) → canvas | null
       view = View360.viewOf(props): {yaw, pitch, roll, fov, projection}
       key  = something that changes when the source frame changes (the video's
              currentTime, a VideoFrame's timestamp); the same key and view as the
              last call return the last picture without drawing again.
       null = no WebGL here (the caller says so on the clip).
     FableCutSphere.supported() → true when WebGL works
     FableCutSphere.renderCPU(rgba, sw, sh, view, outW, outH) → Uint8ClampedArray
       the same projection on the CPU (nearest sample) — for tests and checks.

   The geometry is view360.js's (rayOf / viewMatrix / sampleOf), which is the
   station's render.py: a pixel's ray in the view, turned by the view matrix,
   read from the panorama at its longitude / latitude. One WebGL context for the
   whole editor, off screen. */
(function (root, factory) {
  const api = factory(root.FableCutView360 || (typeof require === "function" ? require("./view360") : null));
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.FableCutSphere = api;
})(typeof self !== "undefined" ? self : this, function (View360) {
  "use strict";

  const VS = `attribute vec2 p; void main() { gl_Position = vec4(p, 0.0, 1.0); }`;
  const FS = `precision highp float;
uniform sampler2D tex;
uniform mat3 M;          // view frame → panorama frame
uniform vec2 size;       // output px
uniform float k;         // flat: tan(fov/2) · planet: tan(fov/4)
uniform float planet;    // 1 = stereographic
void main() {
  float X = gl_FragCoord.x / size.x * 2.0 - 1.0;
  float Y = ((size.y - gl_FragCoord.y) / size.y * 2.0 - 1.0) * size.y / size.x;   // y down, like the canvas
  vec3 d;
  if (planet > 0.5) {
    float rho = length(vec2(X, Y));
    float th = 2.0 * atan(rho * k);
    float s = rho > 1e-7 ? sin(th) / rho : 0.0;
    d = vec3(X * s, Y * s, cos(th));
  } else {
    d = normalize(vec3(X * k, Y * k, 1.0));
  }
  vec3 w = M * d;
  float lon = atan(w.x, w.z);
  float lat = asin(clamp(-w.y, -1.0, 1.0));
  vec2 uv = vec2(lon / 6.283185307179586 + 0.5, 0.5 - lat / 3.141592653589793);
  gl_FragColor = texture2D(tex, uv);
}`;

  let gl = null, cv = null, prog = null, loc = null, tex = null, failed = false, isGL2 = false;
  let last = null;

  function init() {
    if (gl || failed) return !!gl;
    try {
      cv = document.createElement("canvas");
      const opts = { alpha: false, antialias: false, depth: false, stencil: false, preserveDrawingBuffer: true, premultipliedAlpha: false,
        powerPreference: "high-performance" };   // the discrete GPU where the browser lets a page ask for it
      gl = cv.getContext("webgl2", opts);
      isGL2 = !!gl;
      if (!gl) gl = cv.getContext("webgl", opts) || cv.getContext("experimental-webgl", opts);
      if (!gl) throw new Error("no WebGL");
      const sh = (type, src) => {
        const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s);
        if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
        return s;
      };
      prog = gl.createProgram();
      gl.attachShader(prog, sh(gl.VERTEX_SHADER, VS)); gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, FS));
      gl.linkProgram(prog);
      if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog));
      gl.useProgram(prog);
      const buf = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, buf);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
      const pa = gl.getAttribLocation(prog, "p");
      gl.enableVertexAttribArray(pa); gl.vertexAttribPointer(pa, 2, gl.FLOAT, false, 0, 0);
      loc = { M: gl.getUniformLocation(prog, "M"), size: gl.getUniformLocation(prog, "size"), k: gl.getUniformLocation(prog, "k"),
        planet: gl.getUniformLocation(prog, "planet"), tex: gl.getUniformLocation(prog, "tex") };
      tex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, tex);
      // longitude wraps round (WebGL2 repeats any size; WebGL1 only clamps a non-power-of-two texture)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, isGL2 ? gl.REPEAT : gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.uniform1i(loc.tex, 0);
      cv.addEventListener && cv.addEventListener("webglcontextlost", (e) => { e.preventDefault(); gl = null; last = null; }, false);
      return true;
    } catch (e) {
      failed = true; gl = null;
      if (typeof console !== "undefined") console.warn("FableCut 360 preview: WebGL unavailable —", e.message);
      return false;
    }
  }

  function supported() { return init(); }

  function render(source, view, outW, outH, key) {
    if (!source || !init()) return null;
    outW = Math.max(1, Math.round(outW)); outH = Math.max(1, Math.round(outH));
    const sig = [key, view.yaw, view.pitch, view.roll, view.fov, view.projection, outW, outH].join("|");
    if (last && last.source === source && last.sig === sig && key != null) return cv;
    if (cv.width !== outW) cv.width = outW;
    if (cv.height !== outH) cv.height = outH;
    gl.viewport(0, 0, outW, outH);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    try { gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source); }
    catch (e) { return null; }   // a frame not ready yet (or gone): the caller keeps the raw picture
    const R = View360.viewMatrix(view.yaw, view.pitch, view.roll);
    gl.uniformMatrix3fv(loc.M, false, new Float32Array([R[0], R[3], R[6], R[1], R[4], R[7], R[2], R[5], R[8]]));   // column-major
    gl.uniform2f(loc.size, outW, outH);
    const planet = view.projection === "planet";
    gl.uniform1f(loc.k, Math.tan(view.fov * Math.PI / (planet ? 720 : 360)));
    gl.uniform1f(loc.planet, planet ? 1 : 0);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    last = { source, sig };
    return cv;
  }

  /** The same picture on the CPU: rgba of the panorama (sw × sh) → rgba of the view (outW × outH), nearest sample. */
  function renderCPU(rgba, sw, sh, view, outW, outH) {
    const out = new Uint8ClampedArray(outW * outH * 4);
    for (let y = 0; y < outH; y++) for (let x = 0; x < outW; x++) {
      const [u, v] = View360.sampleOf(view, x + 0.5, y + 0.5, outW, outH);
      const sx = ((Math.floor(u * sw) % sw) + sw) % sw, sy = Math.min(sh - 1, Math.max(0, Math.floor(v * sh)));
      const i = (sy * sw + sx) * 4, o = (y * outW + x) * 4;
      out[o] = rgba[i]; out[o + 1] = rgba[i + 1]; out[o + 2] = rgba[i + 2]; out[o + 3] = 255;
    }
    return out;
  }

  return { render, renderCPU, supported };
});
