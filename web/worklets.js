// Mic capture: mixes inputs to mono, posts 40 ms Int16 chunks at the context rate (16 kHz).
class Capture extends AudioWorkletProcessor {
  constructor() { super(); this.buf = new Int16Array(640); this.n = 0; }
  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (!ch) return true;
    for (let i = 0; i < ch.length; i++) {
      const s = Math.max(-1, Math.min(1, ch[i]));
      this.buf[this.n++] = s < 0 ? s * 0x8000 : s * 0x7fff;
      if (this.n === this.buf.length) { this.port.postMessage(this.buf.buffer.slice(0)); this.n = 0; }
    }
    return true;
  }
}
registerProcessor('capture', Capture);

// Voice activity on the raw mic only (before clinic noise is mixed in), to time response latency.
class Level extends AudioWorkletProcessor {
  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (ch) { let s = 0; for (let i = 0; i < ch.length; i++) s += ch[i] * ch[i]; this.port.postMessage(Math.sqrt(s / ch.length)); }
    return true;
  }
}
registerProcessor('level', Level);
