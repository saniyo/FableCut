/* Voices & takes: what a line is, whether the edit keeps phrases whole, putting a shot right, and the server's side with a
   stand-in for speech.py (the models themselves are exercised by hand). */
"use strict";
const test = require("node:test"), assert = require("node:assert/strict"), fs = require("node:fs"), os = require("node:os"), path = require("node:path");
const L = require("../speech-lines"), { createSpeech } = require("../speech"), { createTranscripts } = require("../transcripts");

const line = (start, end, text, more = {}) => { const w = text.split(" "), d = (end - start) / w.length; return { start, end, voice: 0, text, words: w.map((x, k) => [x, start + k * d, start + (k + 1) * d, 0.9]), ...more }; };
const doc = (...lines) => ({ lines });
const shot = (o) => ({ id: "a", src: "f", track: "V1", start: 0, in: 0, duration: 3, speed: 1, volume: 1, ...o });

test("lines are sorted into talk, take marks and what isn't for the video", () => {
  for (const [t, k] of [["Дубль, коробка відкрита.", "mark"], ["Кадр, коробка.", "mark"], ["Take 3", "mark"], ["Добрий кадр!", "mark"], ["Ще раз.", "mark"], ["Дякую за перегляд!", "out"], ["Немає інших помилок, бла-бла-бла", "out"], ["Блок читається", "talk"], ["Кадрова політика", "talk"], ["Take the module out", "mark"]]) assert.equal(L.kind(t).kind, k, t);
  const d = doc(line(1, 2, "Дубль один"), line(3, 4, "Блок читатся", { alt: "Блок читається" })); d.edits = { "1.00": { kind: "talk" }, "3.00": { text: "Блок читається" } };
  const l = L.lines(d); assert.deepEqual(l.map((x) => [x.kind, x.text, x.unsure]), [["talk", "Дубль один", false], ["talk", "Блок читається", false]]);
  assert.equal(L.lines(doc(line(3, 4, "Блок читатся", { alt: "Блок читається" })))[0].unsure, true);
});
test("what is said about a take at its end counts for the whole take", () => {
  const l = (d) => L.lines(d).map((x) => [x.kind, x.take || ""]);
  const d = doc(line(0, 1, "Мітка коробка"), line(2, 4, "Приїхала коробка"), line(5, 6, "Брак"), line(7, 8, "Мітка коробка"), line(9, 11, "Приїхала коробка"), line(12, 13, "Добрий дубль"), line(14, 15, "Блок читається"));
  assert.deepEqual(l(d), [["mark", ""], ["out", "bad"], ["mark", ""], ["mark", ""], ["talk", "good"], ["mark", ""], ["talk", ""]]);
  d.edits = { "2.00": { kind: "talk" } }; assert.deepEqual(l(d)[1], ["talk", "bad"], "your word stands");
});
test("the same words said again are found, short phrases are not", () => {
  const f = (src, ...l) => ({ src, lines: L.lines(doc(...l)) });
  const r = L.repeats([f("a", line(0, 3, "Блок має внутрішню помилку зараз"), line(4, 5, "Блок читається")), f("b", line(0, 3, "Блок має внутрішні помилки зараз"), line(4, 5, "Блок читається"))]);
  assert.equal(r.length, 1); assert.deepEqual(r[0].map((x) => x.file), ["a", "b"]);
});
test("a phrase cut by the edit is found, with the window that would hold it", () => {
  const of = () => L.lines(doc(line(1, 5, "Ця машина мала дві аварії")));
  assert.deepEqual(L.check([shot({ in: 0.8, duration: 4.5 })], of), []);
  const [i] = L.check([shot({ in: 2, duration: 2 })], of); assert.equal(i.type, "cut"); assert.equal(i.word, true); assert.deepEqual([i.head, i.tail, i.from, i.to], [1, 1, 0.88, 5.18]);
  assert.deepEqual(L.check([shot({ in: 0.8, duration: 2 }), shot({ id: "b", start: 2, in: 2.8, duration: 2.5 })], of), [], "a shot split in two plays on");
  assert.equal(L.check([shot({ in: 0.8, duration: 2 }), shot({ id: "b", start: 2, in: 3.3, duration: 2 })], of).length, 2, "a jump inside the phrase");
  assert.equal(L.check([shot({ in: 2, duration: 2, volume: 0.1 })], of)[0].type, "under");
});
test("a take mark in the edit is cut off at an edge, else only silenced", () => {
  const of = () => L.lines(doc(line(0.3, 2, "Дубль коробка відкрита"), line(3, 5, "Тут тринадцять блоків")));
  const [i] = L.check([shot({ in: 0, duration: 5.3 })], of); assert.equal(i.type, "mark"); assert.ok(i.from > 2 && i.from < 3 && i.to === 5.3);
  assert.equal(L.check([shot({ in: 0.2, duration: 2 })], of)[0].from, null);
});
test("another window for a shot moves its copy, the titles on it and everything after", () => {
  const c = (id, track, start, inn, duration, mediaId = "m") => ({ id, track, start, in: inn, duration, mediaId, props: {} });
  const l = [c("a", "V1", 0, 0, 2, "x"), c("b", "V1", 2, 5, 3), c("bb", "V2", 2, 5, 3), c("t", "V3", 2, 0, 3, null), c("d", "V1", 5, 1, 2, "y")];
  const r = L.refit(l, "b", "b", 4, 9); assert.equal(r.by, 2);
  assert.deepEqual(r.clips.get("b"), { start: 2, in: 4, duration: 5 }); assert.deepEqual(r.clips.get("bb"), r.clips.get("b")); assert.deepEqual(r.clips.get("d"), { start: 7, in: 1, duration: 2 });
  assert.deepEqual(r.clips.get("t"), { start: 3, in: 0, duration: 4 }); assert.equal(r.clips.has("a"), false);
  assert.equal(L.refit(l, "b", "b", 6, 6.1), null);
});

test("the server hears files, keeps voices and corrections, and makes the transcript", async (t) => {
  const D = fs.mkdtempSync(path.join(os.tmpdir(), "fc-speech-")); t.after(() => fs.rmSync(D, { recursive: true, force: true }));
  for (const f of ["a.mp4", "b.mp4"]) fs.writeFileSync(path.join(D, f), f);
  fs.writeFileSync(path.join(D, "hear.js"), `const l=process.argv.slice(2).filter(x=>x.endsWith(".mp4"));console.log(JSON.stringify({voices:true,all:[{id:0,voice:l.length>1?[1,0]:[0.95,0.31]}]}));
    for(const f of l)console.log(JSON.stringify({file:f,seconds:9,talk:[[1,3]],lines:[{start:1,end:3,voice:0,text:"Блок читатся зараз",words:[["Блок",1,1.5,0.9],["читатся",1.5,2,0.3],["зараз",2,3,0.9]]}]}))`);
  const resolveSrc = (s) => { const f = path.join(D, path.basename(s)); return fs.existsSync(f) ? f : null; }, ev = [], tr = createTranscripts({ dir: path.join(D, "tr"), resolveSrc });
  const sp = createSpeech({ dir: path.join(D, "speech"), resolveSrc, transcripts: tr, cmd: `${process.execPath}|${path.join(D, "hear.js")}`, broadcast: (e, d) => ev.push([e, d]) });
  assert.throws(() => sp.act({ action: "start", srcs: ["/media/a.mp4"], model: "huge" }), /model/); assert.throws(() => sp.act({ action: "start", srcs: ["/media/a.mp4"], language: "--x" }), /language/);
  assert.equal(sp.act({ action: "start", srcs: ["/media/a.mp4", "/media/b.mp4", "/media/none.mp4"] }).started, 2); assert.throws(() => sp.act({ action: "start", srcs: ["/media/a.mp4"], again: true }), /already/);
  await sp.idle(); assert.equal(sp.act({ action: "start", srcs: ["/media/a.mp4"] }).started, 0);
  assert.equal(tr.get("/media/a.mp4").words[1][0], "читатся");
  sp.act({ action: "voice", id: 0, name: " Me " }); sp.act({ action: "line", src: "/media/a.mp4", key: "1.00", text: "Блок читається зараз" }); assert.equal(tr.get("/media/a.mp4").words[1][0], "читається"); assert.equal(tr.get("/media/a.mp4").words[1][1], 1.5);
  sp.act({ action: "start", srcs: ["/media/a.mp4"], again: true }); await sp.idle();                // a new run: the same voice, the same correction
  const v = sp.act({ action: "view", srcs: ["/media/a.mp4", "/media/none.mp4"] }); assert.deepEqual(v.voices, [{ id: 0, name: "Me" }]); assert.equal(v.files["/media/none.mp4"], null); assert.equal(L.lines(v.files["/media/a.mp4"])[0].text, "Блок читається зараз");
  assert.equal(tr.get("/media/a.mp4").words[1][0], "читається", "the transcript keeps the correction"); assert.ok(ev.some(([e]) => e === "speech")); assert.equal(JSON.stringify(v).includes("0.95"), false, "voice prints stay on the server");
  assert.throws(() => createSpeech({ dir: D, resolveSrc, transcripts: tr, cmd: "" }).act({ action: "start", srcs: ["/media/a.mp4"] }), /isn't set up/);
});
test("the page and the package carry the modules", () => {
  const html = fs.readFileSync(path.join(__dirname, "../index.html"), "utf8"); assert.ok(html.indexOf('app.js"') < html.indexOf("speech-lines.js") && html.indexOf("speech-lines.js") < html.indexOf("speech-ui.js"));
  assert.ok(require("../package.json").files.includes("speech.py"));
});
