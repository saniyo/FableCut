/* FableCut 360 — clips of spherical footage seen through a virtual camera.

   A 360 file is an equirectangular panorama (the station's ingest360.py makes one
   per Insta360 X3 recording: horizon levelled, centre = the camera's smoothed
   heading). Its media entry carries `spherical: {projection: "equirect", sidecar}`;
   a video clip of it shows the view of a camera inside the sphere, set by the
   clip's props (all keyframable except the projection):

     viewYaw    degrees, > 0 turns right; keys turn the short way round (350 → 10 is 20°)
     viewPitch  degrees −90…90, > 0 looks up
     viewRoll   degrees −180…180, > 0 turns the picture clockwise (like rotation)
     viewFov    the frame's horizontal angle, degrees (flat 20…150, planet 60…330)
     viewProjection  "flat" (an ordinary camera) | "planet" (stereographic little planet:
                     look straight down, viewPitch −90, with a wide viewFov)

   These are the same numbers as the station's render.py --views (views.json), so the
   preview (sphere.js, WebGL) and the final bake from the raw lenses frame alike.
   Zero dependencies; a plain script in the editor (global `FableCutView360`) and
   required by the MCP server and the tests. */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.FableCutView360 = api;
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  const DEFAULTS = { viewYaw: 0, viewPitch: 0, viewRoll: 0, viewFov: 90, viewProjection: "flat" };
  const KEYS = ["viewYaw", "viewPitch", "viewRoll", "viewFov"];
  const PROJECTIONS = ["flat", "planet"];
  const FOV = { flat: [20, 150], planet: [60, 330] };
  const PITCH = [-90, 90], ROLL = [-180, 180];

  const isNum = (v) => typeof v === "number" && Number.isFinite(v);
  /** An angle in (−180, 180]. */
  function wrap180(a) {
    const r = ((a + 180) % 360 + 360) % 360 - 180;
    return r === -180 ? 180 : r;
  }
  /** Yaw between two keys the short way round the circle (u = eased 0…1). */
  function lerpYaw(a, b, u) {
    return wrap180(a + wrap180(b - a) * u);
  }
  /** Interpolate one channel: viewYaw the short way round, every other channel straight. */
  function lerpChannel(key, a, b, u) {
    return key === "viewYaw" ? lerpYaw(a, b, u) : a + (b - a) * u;
  }

  function isSpherical(media) {
    return !!(media && media.spherical && media.spherical.projection === "equirect");
  }
  /** A media entry's `spherical` as stored: {projection:"equirect", sidecar?: "/media/…"} or null (clears). */
  function normalizeSpherical(s) {
    if (s == null || s === false) return null;
    if (typeof s !== "object" || Array.isArray(s)) throw new Error("spherical is {projection:\"equirect\", sidecar?} or null");
    const projection = s.projection == null ? "equirect" : s.projection;
    if (projection !== "equirect") throw new Error(`spherical.projection "${projection}" isn't supported (equirect)`);
    const out = { projection };
    if (s.sidecar != null) {
      if (typeof s.sidecar !== "string" || !/^\/media\/x3\/[^/]+\.x3\.json$/.test(s.sidecar)) throw new Error("spherical.sidecar is /media/x3/<name>.x3.json (the station's ingest360.py writes it there)");
      out.sidecar = s.sidecar;
    }
    return out;
  }

  /** Check a clip's view props and keys; throws a readable message. On a video clip of an ordinary file they do nothing. */
  function checkView(c) {
    const p = c.props || {}, kf = c.keyframes || {};
    const used = KEYS.some((k) => p[k] != null || (Array.isArray(kf[k]) && kf[k].length)) || p.viewProjection != null;
    if (!used) return;
    const proj = p.viewProjection == null ? "flat" : p.viewProjection;
    if (!PROJECTIONS.includes(proj)) throw new Error(`props.viewProjection is ${PROJECTIONS.join(" | ")}`);
    const range = { viewPitch: PITCH, viewRoll: ROLL, viewFov: FOV[proj] };
    const check = (k, v, where) => {
      if (!isNum(v)) throw new Error(`${where} must be a number (degrees)`);
      const r = range[k];
      if (r && (v < r[0] - 1e-9 || v > r[1] + 1e-9)) throw new Error(`${where} is ${r[0]}…${r[1]}${k === "viewFov" ? ` for the ${proj} projection` : ""}`);
    };
    for (const k of KEYS) {
      if (p[k] != null) check(k, p[k], `props.${k}`);
      if (Array.isArray(kf[k])) kf[k].forEach((x, i) => check(k, x && x.v, `keyframes.${k}[${i}].v`));
    }
    // every clip carries the defaults (the editor fills them in); only a real view on another kind is wrong
    if (c.kind !== "video") {
      const set = KEYS.filter((k) => (p[k] != null && p[k] !== DEFAULTS[k]) || (Array.isArray(kf[k]) && kf[k].length));
      if (proj !== "flat") set.push("viewProjection");
      if (set.length) throw new Error(`${set.join(", ")}: view props go on video clips of a 360 file (media with spherical)`);
    }
  }

  /** The camera of evaluated props (defaults filled, ranges clamped). */
  function viewOf(p) {
    const proj = PROJECTIONS.includes(p && p.viewProjection) ? p.viewProjection : "flat";
    const num = (k) => (p && isNum(+p[k]) && p[k] !== "" && p[k] != null ? +p[k] : DEFAULTS[k]);
    const f = FOV[proj];
    return {
      yaw: wrap180(num("viewYaw")),
      pitch: Math.min(PITCH[1], Math.max(PITCH[0], num("viewPitch"))),
      roll: Math.min(ROLL[1], Math.max(ROLL[0], num("viewRoll"))),
      fov: Math.min(f[1], Math.max(f[0], num("viewFov"))),
      projection: proj,
    };
  }

  // the editor's eases (app.js EASE); the ease sits on the key a segment arrives at
  const EASE = {
    linear: (u) => u,
    "ease-in": (u) => u * u,
    "ease-out": (u) => 1 - (1 - u) * (1 - u),
    "ease-in-out": (u) => (u < 0.5 ? 2 * u * u : 1 - Math.pow(-2 * u + 2, 2) / 2),
  };
  /** One view channel of a clip at clip-local seconds — evalProps' interpolation, for code without the editor
   *  (the bake on the server). Keys hold before the first and after the last. */
  function channelAt(c, key, local) {
    const kfs = c.keyframes && c.keyframes[key];
    const base = c.props && c.props[key] != null ? +c.props[key] : DEFAULTS[key];
    if (!Array.isArray(kfs) || !kfs.length) return base;
    if (local <= kfs[0].t) return kfs[0].v;
    if (local >= kfs[kfs.length - 1].t) return kfs[kfs.length - 1].v;
    for (let i = 0; i < kfs.length - 1; i++) {
      const a = kfs[i], b = kfs[i + 1];
      if (local >= a.t && local <= b.t) {
        const u = (local - a.t) / Math.max(1e-6, b.t - a.t);
        return lerpChannel(key, a.v, b.v, (EASE[b.ease || "ease-in-out"] || EASE.linear)(u));
      }
    }
    return base;
  }
  /** The clip's camera at clip-local seconds (no transitions: they never touch the view). */
  function viewAt(c, local) {
    const p = { viewProjection: c.props && c.props.viewProjection };
    for (const k of KEYS) p[k] = channelAt(c, k, local);
    return viewOf(p);
  }

  /** 3×3 rotation (row-major) taking a direction in the view's frame (x right, y down, z forward)
   *  to the panorama's frame — render.py's rot_view: Ry(yaw) · Rx(−pitch) · Rz(−roll). */
  function viewMatrix(yaw, pitch, roll) {
    const d = Math.PI / 180, y = yaw * d, p = -pitch * d, r = -roll * d;
    const cy = Math.cos(y), sy = Math.sin(y), cp = Math.cos(p), sp = Math.sin(p), cr = Math.cos(r), sr = Math.sin(r);
    const Ry = [cy, 0, sy, 0, 1, 0, -sy, 0, cy];
    const Rx = [1, 0, 0, 0, cp, sp, 0, -sp, cp];
    const Rz = [cr, -sr, 0, sr, cr, 0, 0, 0, 1];
    const mul = (A, B) => {
      const o = new Array(9);
      for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) o[i * 3 + j] = A[i * 3] * B[j] + A[i * 3 + 1] * B[3 + j] + A[i * 3 + 2] * B[6 + j];
      return o;
    };
    return mul(mul(Ry, Rx), Rz);
  }

  /** Direction (in the view's frame) of output pixel (px, py) — continuous coords, pixel i's centre is i + 0.5. */
  function rayOf(view, px, py, w, h) {
    const X = px / w * 2 - 1, Y = (py / h * 2 - 1) * h / w;
    if (view.projection === "planet") {
      const rho = Math.hypot(X, Y), th = 2 * Math.atan(rho * Math.tan(view.fov * Math.PI / 720));
      const s = rho > 1e-12 ? Math.sin(th) / rho : 0;
      return [X * s, Y * s, Math.cos(th)];
    }
    const t = Math.tan(view.fov * Math.PI / 360), n = Math.hypot(X * t, Y * t, 1);
    return [X * t / n, Y * t / n, 1 / n];
  }
  /** Where pixel (px, py) of the view samples the panorama: [u, v] in 0…1 (u = longitude, v = down). */
  function sampleOf(view, px, py, w, h) {
    const d = rayOf(view, px, py, w, h), M = viewMatrix(view.yaw, view.pitch, view.roll);
    const x = M[0] * d[0] + M[1] * d[1] + M[2] * d[2], y = M[3] * d[0] + M[4] * d[1] + M[5] * d[2], z = M[6] * d[0] + M[7] * d[1] + M[8] * d[2];
    const lon = Math.atan2(x, z), lat = Math.asin(Math.max(-1, Math.min(1, -y)));
    return [lon / (2 * Math.PI) + 0.5, 0.5 - lat / Math.PI];
  }

  /** Panorama point (u, v: 0…1, v down) → the direction it shows, in the panorama's frame. */
  function directionOf(u, v) {
    const lon = (u - 0.5) * 2 * Math.PI, lat = (0.5 - v) * Math.PI;
    return [Math.cos(lat) * Math.sin(lon), -Math.sin(lat), Math.cos(lat) * Math.cos(lon)];
  }
  /** Direction → panorama point [u, v]. */
  function panoOf(d) {
    const n = Math.hypot(d[0], d[1], d[2]) || 1;
    return [Math.atan2(d[0], d[2]) / (2 * Math.PI) + 0.5, 0.5 - Math.asin(Math.max(-1, Math.min(1, -d[1] / n))) / Math.PI];
  }
  /** The yaw and pitch that put panorama point (u, v) in the middle of the frame. */
  function lookAt(u, v) {
    return { viewYaw: +wrap180((u - 0.5) * 360).toFixed(2), viewPitch: +Math.max(PITCH[0], Math.min(PITCH[1], (0.5 - v) * 180)).toFixed(2) };
  }
  /** Panorama points along the frame's border (w × h), for drawing it on a map of the whole sphere. */
  function frameOutline(view, w, h, steps = 24) {
    const pts = [];
    const edge = (x0, y0, x1, y1) => {
      for (let i = 0; i < steps; i++) {
        const k = i / steps;
        pts.push(sampleOf(view, x0 + (x1 - x0) * k, y0 + (y1 - y0) * k, w, h));
      }
    };
    edge(0, 0, w, 0); edge(w, 0, w, h); edge(w, h, 0, h); edge(0, h, 0, 0);
    return pts;
  }
  /** Named views (the editor's buttons; later the agent's presets): a camera to set on a clip. */
  const PRESETS = {
    forward: { label: "Forward", set: { viewYaw: 0, viewPitch: 0, viewRoll: 0, viewFov: 90, viewProjection: "flat" } },
    back: { label: "Back", set: { viewYaw: 180, viewPitch: 0, viewRoll: 0, viewFov: 90, viewProjection: "flat" } },
    down: { label: "Down", set: { viewPitch: -60, viewRoll: 0, viewFov: 100, viewProjection: "flat" } },
    planet: { label: "Little planet", set: { viewPitch: -90, viewRoll: 0, viewFov: 260, viewProjection: "planet" } },
  };

  return { DEFAULTS, KEYS, PROJECTIONS, FOV, PITCH, ROLL, PRESETS, wrap180, lerpYaw, lerpChannel, isSpherical, normalizeSpherical, checkView, viewOf, channelAt, viewAt,
    viewMatrix, rayOf, sampleOf, directionOf, panoOf, lookAt, frameOutline };
});
