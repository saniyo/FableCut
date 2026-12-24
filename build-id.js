/* FableCut build-id (TSG) — which build of the editor a tab runs.

   The build is a short hash of the files a tab loads — index.html, every script and stylesheet
   it names, and the workers it starts — by name, size and modification time. The server serves
   index.html with its build (a <meta name="fablecut-build"> and ?v=<build> on the scripts, so a
   cached older script can't slip in); the tab sends it back when it subscribes to the server's
   events. Agent jobs go only to tabs on the current build, and a tab on an older one is told to
   reload: a tab left open across an update would otherwise take jobs with code that no longer
   matches the server.

     clientFiles(root) → ["app.js", "index.html", …]      compute(root) → "3f9a01c2de41"
     memo(root, ttlMs) → () => build                        (stat'ing ~60 files at most every ttlMs) */
"use strict";
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const WORKERS = ["transcribe-worker.js", "ruler-worker.js", "fx-worklet.js", "meter-worklet.js", "voice-worklet.js"];

function clientFiles(root) {
  let html = "";
  try { html = fs.readFileSync(path.join(root, "index.html"), "utf8"); } catch { }
  const names = new Set(["index.html", ...WORKERS]);
  for (const m of html.matchAll(/(?:src|href)="([\w.-]+\.(?:js|css))(?:\?[^"]*)?"/g)) names.add(m[1]);
  return [...names].sort();
}
function compute(root) {
  const h = crypto.createHash("sha1");
  for (const n of clientFiles(root)) {
    try { const st = fs.statSync(path.join(root, n)); h.update(`${n}:${st.size}:${Math.round(st.mtimeMs)}\n`); }
    catch { h.update(`${n}:-\n`); }
  }
  return h.digest("hex").slice(0, 12);
}
function memo(root, ttlMs = 2000) {
  let at = 0, id = "";
  return () => {
    const now = Date.now();
    if (!id || now - at >= ttlMs) { id = compute(root); at = now; }
    return id;
  };
}
/** index.html as served: the build in a meta tag, and on every script and stylesheet it loads. */
function stampHtml(html, build) {
  return html
    .replace(/(<script\s+src=")([\w.-]+\.js)(")/g, `$1$2?v=${build}$3`)
    .replace(/(<link\b[^>]*\bhref=")([\w.-]+\.css)(")/g, `$1$2?v=${build}$3`)
    .replace(/<\/head>/i, `<meta name="fablecut-build" content="${build}">\n</head>`);
}

module.exports = { clientFiles, compute, memo, stampHtml, WORKERS };
