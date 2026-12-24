/* Voice takes (voice-rec.js): the WAV, where a take lands, retakes, tracks — and the save keeps a take's place. */
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { ROOT } = require("./helpers");
const V = require("../voice-rec");

const take = (o = {}) => ({ take: 1, seq: "main", track: "A1", start: 0, pre: 1, lat: 0.05, dur: 10, whole: true, ...o });
const clip = (id, start, duration, o = {}) => ({ id, mediaId: "v", track: "A1", start, in: 1, duration, props: {}, ...o });
const isVoice = (c) => c.mediaId === "v";

test("wav24: a mono 24-bit WAV, clamped at full scale", () => {
  const b = V.wav24(new Float32Array([0, 1, -1, 2, 0.5]), 48000), v = new DataView(b), s24 = (o) => (v.getUint8(o) | v.getUint8(o + 1) << 8 | v.getInt8(o + 2) << 16);
  assert.equal(b.byteLength, 44 + 15);
  assert.equal(v.getUint32(24, true), 48000); assert.equal(v.getUint16(22, true), 1); assert.equal(v.getUint16(34, true), 24); assert.equal(v.getUint32(40, true), 15);
  assert.deepEqual([44, 47, 50, 53, 56].map(s24), [0, 8388607, -8388607, 8388607, 4194304]);
});

test("assemble: blocks by their clock, a lost block is silence and counted", () => {
  const blk = (frame, v) => ({ frame, data: new Float32Array(100).fill(v) });
  const r = V.assemble([blk(1000, 1), blk(1100, 2), blk(1300, 4)], 1000, 1.05, 1.35);
  assert.equal(r.samples.length, 300); assert.equal(r.gaps, 1);
  assert.deepEqual([0, 49, 50, 149, 150, 249, 250, 299].map((i) => r.samples[i]), [1, 1, 2, 2, 0, 0, 4, 4]);
  assert.equal(V.assemble([blk(1000, 1)], 1000, 0.9, 1.05).samples[99], 0);   // before the first block
});

test("clipFor: the voice sits where it was spoken; Sync moves it; never before the file", () => {
  assert.deepEqual(V.clipFor(take()), { start: 0, in: 1.05, duration: 10 });
  assert.deepEqual(V.clipFor(take(), 100), { start: 0, in: 0.95, duration: 10 });            // + = later
  assert.deepEqual(V.clipFor(take({ start: 5 }), 1500), { start: 5.45, in: 0, duration: 9.55 });
  assert.deepEqual(V.clipFor(take(), 0, 8), { start: 0, in: 1.05, duration: 6.95 });
});

test("overlay: a take from the start replaces the earlier one, other sounds stay", () => {
  const music = { id: "m", mediaId: "x", track: "A1", start: 2, duration: 3 }, other = clip("o", 0, 9, { track: "A2" });
  const out = V.overlay([clip("old", 0, 10), music, other], clip("new", 0, 4), isVoice, true);
  assert.deepEqual(out.map((c) => c.id), ["m", "o", "new"]);
});

test("overlay: one phrase said again cuts only its own span", () => {
  const out = V.overlay([clip("old", 0, 10)], clip("new", 4, 2), isVoice, false, () => "rest");
  assert.deepEqual(out.map((c) => [c.id, c.start, c.in, c.duration]), [["old", 0, 1, 4], ["rest", 6, 7, 4], ["new", 4, 1, 2]]);
  assert.deepEqual(V.overlay([clip("old", 0, 3)], clip("new", 4, 2), isVoice, false).map((c) => c.id), ["old", "new"]);
});

test("pickTrack: the takes' own track, an empty one, one free there, else a new one", () => {
  const music = (track, s = 0, d = 30) => ({ id: track, mediaId: "x", track, start: s, duration: d });
  assert.equal(V.pickTrack(["V1", "A1", "A2"], [music("A2")], isVoice, 0, 25), "A1");
  assert.equal(V.pickTrack(["A1", "A2"], [music("A1"), clip("v", 0, 5, { track: "A2" })], isVoice, 0, 25), "A2");
  assert.equal(V.pickTrack(["A1", "A2"], [music("A1"), music("A2", 0, 3)], isVoice, 5, 9), "A2");
  assert.equal(V.pickTrack(["A1"], [music("A1")], isVoice, 0, 25), "A2");
});

test("takes are numbered per sequence; the prompter is found by its name", () => {
  const media = [{ voice: take() }, { voice: take({ take: 4 }) }, { voice: take({ take: 9, seq: "en" }) }, {}];
  assert.equal(V.nextTake(media, "main"), 5); assert.equal(V.nextTake(media, "new"), 1);
  assert.equal(V.guessPrompter([{ id: "main", name: "UA" }, { id: "s", name: "СУФЛЕР: говори" }]), "s");
  assert.equal(V.guessPrompter([{ id: "main", name: "UA" }]), null);
});

test("the editor saves a take's place, holds outside edits while recording, and loads the recorder", () => {
  const app = fs.readFileSync(path.join(ROOT, "app.js"), "utf8"), html = fs.readFileSync(path.join(ROOT, "index.html"), "utf8");
  assert.match(app, /if \(m\.voice\) mo\.voice = \{ \.\.\.m\.voice \}/);
  assert.match(app, /state\.exporting \|\| runtime\.voiceRec\) \{ runtime\.pendingSync = true/);
  assert.ok(html.indexOf("voice-rec.js") < html.indexOf("app.js\"") && html.indexOf("app.js\"") < html.indexOf("voice-ui.js"));
  const files = require("../build-id").clientFiles(ROOT);
  for (const f of ["voice-rec.js", "voice-ui.js", "voice-worklet.js"]) assert.ok(files.includes(f), f);
});
