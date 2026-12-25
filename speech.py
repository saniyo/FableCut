"""Who says what and when in footage, on this computer: the first step of every project.

  python speech.py --voices DIR [--model large-v3] [--lang uk] [--threads 12] [--hint "words to expect"] file...

One JSON line per file on stdout:
  first {"voices": true, "all": [{"id": 0, "voice": [256 numbers]}]}, numbered over all the files of the run, the one who talks most first,
  then {"file", "seconds", "talk": [[from, to], …], "lines": [{"start", "end", "voice": 0, "text", "alt"?, "words": [["Блок", 1.2, 1.5, 0.93], …]}]}
The last number of a word is how sure the model is. With --hint every phrase is heard twice, without and with the expected words, because a hint
also makes the model write words that nobody said: when the two disagree the surer one is the text (the hinted one by a small margin) and the other is `alt`.

DIR holds pyannote-segmentation-3.0.onnx (where a voice speaks and where it changes) and
wespeaker_en_voxceleb_resnet34_LM.onnx (what a voice sounds like). Needs faster-whisper with the model already in its cache,
onnxruntime and numpy, and ffmpeg on PATH. It never downloads anything."""
import argparse, json, os, re, subprocess, sys
os.environ.setdefault("HF_HUB_OFFLINE", "1")
import numpy as np

SR, WIN, HOP, FRAME = 16000, 160000, 40000, 270      # 10 s windows, every 2.5 s; the model answers every 270 samples
SETS = [(), (0,), (1,), (2,), (0, 1), (0, 2), (1, 2)]  # what the 7 answers mean: up to 3 voices, 2 at once


def pcm(file):
    raw = subprocess.run(["ffmpeg", "-v", "error", "-i", file, "-vn", "-ac", "1", "-ar", str(SR), "-f", "f32le", "-"], capture_output=True).stdout
    return np.frombuffer(raw, np.float32)


def mel_bank(n=80, fft=512):
    m = lambda f: 1127 * np.log(1 + f / 700); b = np.linspace(m(20), m(SR / 2), n + 2); x = m(np.arange(fft // 2) * SR / fft)
    return np.maximum(0, np.minimum((x - b[:-2, None]) / (b[1:-1] - b[:-2])[:, None], (b[2:, None] - x) / (b[2:] - b[1:-1])[:, None]))


BANK = mel_bank()


def fbank(x):
    """80 log mel bands every 10 ms, mean removed: the input the voice model was trained on (Kaldi style)."""
    x = x * 32768; n = 1 + (len(x) - 400) // 160
    f = np.lib.stride_tricks.sliding_window_view(x, 400)[::160][:n].astype(np.float64)
    f = f - f.mean(1, keepdims=True); f = np.concatenate([f[:, :1] * 0.03, f[:, 1:] - 0.97 * f[:, :-1]], 1) * np.hamming(400)
    p = np.abs(np.fft.rfft(f, 512)[:, :256]) ** 2; e = np.log(np.maximum(p @ BANK.T, 1.19e-7))
    return (e - e.mean(0)).astype(np.float32)


def turns(x, seg):
    """[(start, end, local voice, window)] in seconds: who is heard where, inside each window; windows overlap."""
    out = []; pad = np.pad(x, (0, max(0, WIN - len(x)) + (HOP - max(0, len(x) - WIN) % HOP) % HOP)); talk = np.zeros(len(pad) // FRAME + 2); seen = np.zeros_like(talk)
    for w, at in enumerate(range(0, len(pad) - WIN + 1, HOP)):
        y = seg.run(None, {seg.get_inputs()[0].name: pad[None, None, at:at + WIN].astype(np.float32)})[0][0]; best = y.argmax(1); o = at // FRAME
        k = min(len(best), len(talk) - o); talk[o:o + k] += best[:k] > 0; seen[o:o + k] += 1
        for v in range(3):
            on = np.array([v in SETS[b] for b in best]); alone = np.array([SETS[b] == (v,) for b in best])
            if alone.sum() >= 15: out.append((w, at, v, on, alone))
    return out, talk / np.maximum(seen, 1) >= 0.5


def runs(on, gap=0.35, least=0.2):
    """Frames to [(start, end)] seconds: short holes closed, clicks dropped."""
    e = np.flatnonzero(np.diff(np.r_[0, on.astype(int), 0])).reshape(-1, 2) * FRAME / SR; out = []
    for a, b in e:
        if out and a - out[-1][1] < gap: out[-1][1] = b
        else: out.append([a, b])
    return [(a, b) for a, b in out if b - a >= least]


def phrases(talk, total, gap=0.7, pad=0.25, most=25):
    """Stretches to write down: talk with short pauses kept together, a little air around, none longer than Whisper's window."""
    out = []
    for p, q in runs(talk, gap):
        while q - p > most: out.append((p, p + most)); p += most
        out.append((p, q))
    return [(max(0, p - pad), min(total, q + pad)) for p, q in out]


def cluster(E, far, weight):
    """Average-link clustering by the angle between voices; stops when the nearest two are further apart than `far`."""
    G = [[i] for i in range(len(E))]; D = 1 - E @ E.T
    while len(G) > 1:
        best = min(((np.average(D[np.ix_(a, b)], weights=np.outer(weight[a], weight[b])), i, j) for i, a in enumerate(G) for j, b in enumerate(G) if i < j), key=lambda t: t[0])
        if best[0] > far: break
        G[best[1]] += G.pop(best[2])
    return G


GHOST = re.compile(r"^\W*(дякую за (перегляд|увагу)|дякуємо за|субтитр|продовження слідує|thanks for watching|thank you for watching|subtitles by)", re.I)   # what the model writes when it hears nothing it knows


def differ(a, b):
    clean = lambda t: re.sub(r"[^\w]+", "", t.lower())
    return clean(a) != clean(b)


def main():
    a = argparse.ArgumentParser(); a.add_argument("--voices", required=True); a.add_argument("--model", default="large-v3"); a.add_argument("--lang"); a.add_argument("--threads", type=int, default=12)
    a.add_argument("--hint"); a.add_argument("--far", type=float, default=0.62); a.add_argument("--scrap", type=float, default=0.2); a.add_argument("files", nargs="+"); a = a.parse_args()
    import onnxruntime as ort; from faster_whisper import WhisperModel
    o = ort.SessionOptions(); o.intra_op_num_threads = a.threads
    seg, emb = (ort.InferenceSession(os.path.join(a.voices, f), o, providers=["CPUExecutionProvider"]) for f in ("pyannote-segmentation-3.0.onnx", "wespeaker_en_voxceleb_resnet34_LM.onnx"))
    W = WhisperModel(a.model, device="cpu", compute_type="int8", cpu_threads=a.threads); sys.stdout.reconfigure(encoding="utf-8")
    F = []; E = []; who = []; weight = []
    for n, f in enumerate(a.files):
        x = pcm(f); T, talk = turns(x, seg) if len(x) > SR // 2 else ([], np.zeros(1, bool))
        for w, at, v, on, alone in T:
            y = np.concatenate([x[at + i * FRAME:at + (i + 1) * FRAME] for i in np.flatnonzero(alone)] or [x[:0]])
            if len(y) < SR * 0.6: continue
            e = emb.run(None, {emb.get_inputs()[0].name: fbank(y)[None]})[0].ravel(); E.append(e / np.linalg.norm(e)); who.append((n, at, on)); weight.append(len(y) / SR)
        F.append((x, talk))
    G = cluster(np.array(E), a.far, np.array(weight)) if E else []; weight = np.array(weight); G.sort(key=lambda g: -weight[g].sum())
    unit = lambda g: (lambda m: m / np.linalg.norm(m))((np.array(E)[g] * weight[g, None]).sum(0))
    for g in [g for g in G[1:] if len({(who[i][0], who[i][1]) for i in g}) < 6 and sum(np.sum(who[i][2]) for i in g) * FRAME / SR < 12]:   # too little to know a voice by: the nearest one, unless it is clearly another
        k = max((h for h in G if h is not g), key=lambda h: float(unit(h) @ unit(g))); near = float(unit(k) @ unit(g)); print(f"voice scrap {weight[g].sum():.1f} s, {near:.2f} like the nearest", file=sys.stderr)
        if near > a.scrap: k += g; G.remove(g)
    mean = [unit(g) for g in G]; label = {i: k for k, g in enumerate(G) for i in g}
    print(json.dumps({"voices": True, "all": [{"id": k, "voice": [round(float(z), 4) for z in m]} for k, m in enumerate(mean)]}), flush=True)
    for n, f in enumerate(a.files):
        x, talk = F[n]; vote = np.zeros((len(G) or 1, len(talk) + 700))
        for i, (m, at, on) in enumerate(who):
            if m == n: vote[label[i], at // FRAME:at // FRAME + len(on)] += on
        words, alts = [], []
        if len(x) > SR // 2 and talk.any():
            for p, q in phrases(talk, len(x) / SR):               # one phrase at a time: long pauses make Whisper skip words and smear their times
                got = []
                for hint in ([None, a.hint] if a.hint else [None]):
                    w = [(w.word.strip(), w.start + p, min(w.end + p, q), w.probability) for s in W.transcribe(x[int(p * SR):int(q * SR)], language=a.lang, word_timestamps=True, initial_prompt=hint, beam_size=5, temperature=0, condition_on_previous_text=False, vad_filter=False)[0] for w in s.words or []]
                    got.append((np.mean([z[3] for z in w]) + (0.1 if hint else 0) if w and not GHOST.match(" ".join(z[0] for z in w)) else 0, w))
                got.sort(key=lambda g: -g[0]); best = got[0][1]; text = lambda w: " ".join(z[0] for z in w)
                if best and len(got) > 1 and got[1][1] and differ(text(best), text(got[1][1])): alts.append((best[0][1], best[-1][2], text(got[1][1])))
                words += [(t, min(max(s, p + 0.17), e), e, c) for t, s, e, c in best]
        heard = [w for w in words if talk[max(0, int((w[1] - 0.25) * SR / FRAME)):int((w[2] + 0.25) * SR / FRAME) + 1].any()]   # words invented in silence go
        lines = []
        for w in heard:
            i, j = int(w[1] * SR / FRAME), int(w[2] * SR / FRAME) + 1; v = int(vote[:, i:j].sum(1).argmax()) if vote[:, i:j].any() else (lines[-1]["voice"] if lines else 0)
            l = lines[-1] if lines else None
            if not l or l["voice"] != v or w[1] - l["end"] > 0.6 or re.search(r"[.!?…]$", l["words"][-1][0]): lines.append(l := {"start": round(w[1], 2), "end": 0, "voice": v, "words": []})
            l["words"].append([w[0], round(w[1], 2), round(w[2], 2), round(float(w[3]), 2)]); l["end"] = round(w[2], 2)
        for l in lines:
            l["text"] = " ".join(w[0] for w in l["words"]); other = next((t for p, q, t in alts if l["start"] < q and l["end"] > p), None)
            if other and re.sub(r"[^\w]+", "", l["text"].lower()) not in re.sub(r"[^\w]+", "", other.lower()): l["alt"] = other
        print(json.dumps({"file": f, "seconds": round(len(x) / SR, 2), "talk": [[round(p, 2), round(q, 2)] for p, q in runs(talk)], "lines": lines}, ensure_ascii=False), flush=True)


if __name__ == "__main__": main()
