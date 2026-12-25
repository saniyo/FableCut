"""One recording to text on this computer, for the planner's microphone (FABLECUT_HEAR).

  python planner-hear.py [--model small|medium] [--lang uk] file.wav     (16 kHz, mono, 16 bit)

Needs faster-whisper with the model already in its cache; it never downloads anything."""
import argparse, os, wave
os.environ.setdefault("HF_HUB_OFFLINE", "1")
import numpy as np
from faster_whisper import WhisperModel

a = argparse.ArgumentParser(); a.add_argument("--model", default="small"); a.add_argument("--lang"); a.add_argument("--threads", type=int, default=8); a.add_argument("wav"); a = a.parse_args()
with wave.open(a.wav) as w: pcm = np.frombuffer(w.readframes(w.getnframes()), np.int16).astype(np.float32) / 32768
# samples, not a path: no audio library is needed to read the file again
seg, _ = WhisperModel(a.model, device="cpu", compute_type="int8", cpu_threads=a.threads).transcribe(pcm, language=a.lang, vad_filter=False, condition_on_previous_text=False)
import sys; sys.stdout.reconfigure(encoding="utf-8")
print(" ".join(s.text.strip() for s in seg if s.no_speech_prob < 0.8))
