/* FableCut voice-worklet — hands the microphone's samples to voice-ui.js, stamped with the audio clock. */
class FableCutVoiceTap extends AudioWorkletProcessor {
  constructor() { super(); this.buf = new Float32Array(1024); this.n = 0; this.at = 0; }
  process(inputs) {
    const ch = inputs[0];
    if (!ch || !ch.length) return true;
    if (!this.n) this.at = currentFrame;
    const L = ch[0], R = ch.length > 1 ? ch[1] : null;
    for (let i = 0; i < L.length; i++) this.buf[this.n + i] = R ? (L[i] + R[i]) / 2 : L[i];
    this.n += L.length;
    if (this.n >= this.buf.length) {
      this.port.postMessage({ frame: this.at, data: this.buf }, [this.buf.buffer]);
      this.buf = new Float32Array(1024); this.n = 0;
    }
    return true;
  }
}
registerProcessor("fablecut-voice-tap", FableCutVoiceTap);
