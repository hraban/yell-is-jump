// Audio worklet processors for voice chat (see voice.js). They run on the
// audio thread, so they keep to plain arithmetic and talk to the page only
// through their message ports.

const RATE = 16000; // voice sample rate on the wire
const FRAME = 320; // samples per frame: 20 ms

// Microphone -> 16 kHz frames. A two-pole low-pass keeps the worst of the
// aliasing out, then linear interpolation picks out the 16 kHz samples. Each
// full frame is posted to the page as a Float32Array.
class VoiceIn extends AudioWorkletProcessor {
  constructor() {
    super();
    this.ratio = sampleRate / RATE; // input samples per output sample
    this.a = 1 - Math.exp((-2 * Math.PI * 6500) / sampleRate);
    this.lp1 = 0;
    this.lp2 = 0;
    this.prev = 0;
    this.t = 0; // next output position, in input samples after `prev`
    this.buf = new Float32Array(FRAME);
    this.n = 0;
  }

  process(inputs) {
    const ch = inputs[0][0];
    if (!ch) return true;
    for (let i = 0; i < ch.length; i++) {
      this.lp1 += this.a * (ch[i] - this.lp1);
      this.lp2 += this.a * (this.lp1 - this.lp2);
      const cur = this.lp2;
      while (this.t <= 1) {
        this.buf[this.n++] = this.prev + (cur - this.prev) * this.t;
        this.t += this.ratio;
        if (this.n === FRAME) {
          this.port.postMessage(this.buf, [this.buf.buffer]);
          this.buf = new Float32Array(FRAME);
          this.n = 0;
        }
      }
      this.t -= 1;
      this.prev = cur;
    }
    return true;
  }
}

// Everyone else's voices, mixed. Each player's frames go into a queue of
// their own, at whatever rate they were decoded at (16 kHz μ-law, 48 kHz from
// Opus), which starts playing once START s are buffered (to ride out network
// jitter), rebuffers when it runs dry and skips ahead when it lags more than
// MAX behind. Each player's volume comes from the page.
//
// Messages from the page:
//   {id, rate, samples: Float32Array}  a frame of player id's voice
//   {gains: [[id, gain], ...]}         volumes; anyone left out is silent
//   {leave: id}                        forget player id
const CAP = 48000; // queue capacity, samples: 1 s at 48 kHz
const START = 0.06; // s
const MAX = 0.25; // s
class VoiceOut extends AudioWorkletProcessor {
  constructor() {
    super();
    this.gk = 1 - Math.exp(-1 / (0.02 * sampleRate)); // ~20 ms volume glide
    this.streams = new Map();
    this.port.onmessage = (e) => this.onMessage(e.data);
  }

  stream(id) {
    let s = this.streams.get(id);
    if (!s) {
      s = {
        rate: RATE, // of the queued samples
        step: RATE / sampleRate, // queue samples per output sample
        start: Math.round(RATE * START), // START and MAX, in queue samples
        max: Math.round(RATE * MAX),
        q: new Float32Array(CAP),
        r: 0, // read index
        n: 0, // samples queued
        t: 0, // fraction between q[r] and q[r+1]
        playing: false,
        gain: 0, // target volume
        g: 0, // current volume, gliding toward `gain`
      };
      this.streams.set(id, s);
    }
    return s;
  }

  onMessage(m) {
    if (m.samples) {
      const s = this.stream(m.id);
      if (m.rate !== s.rate) {
        // a different codec, so a different rate: start the queue afresh
        s.rate = m.rate;
        s.step = m.rate / sampleRate;
        s.start = Math.round(m.rate * START);
        s.max = Math.round(m.rate * MAX);
        s.r = s.n = s.t = 0;
        s.playing = false;
      }
      const k = Math.min(m.samples.length, CAP - s.n);
      for (let i = 0; i < k; i++) s.q[(s.r + s.n + i) % CAP] = m.samples[i];
      s.n += k;
      if (s.n > s.max) {
        // too far behind: drop the backlog down to the start level
        s.r = (s.r + s.n - s.start) % CAP;
        s.n = s.start;
      }
    } else if (m.gains) {
      for (const s of this.streams.values()) s.gain = 0;
      for (const [id, g] of m.gains) this.stream(id).gain = g;
    } else if (m.leave !== undefined) this.streams.delete(m.leave);
  }

  process(_inputs, outputs) {
    const out = outputs[0][0];
    for (const s of this.streams.values()) {
      if (!s.playing) {
        if (s.n < s.start) continue;
        s.playing = true;
      }
      for (let i = 0; i < out.length; i++) {
        if (s.n < 2) {
          // ran dry: wait for a fresh buffer before playing on
          s.playing = false;
          break;
        }
        const a = s.q[s.r],
          b = s.q[(s.r + 1) % CAP];
        s.g += (s.gain - s.g) * this.gk;
        out[i] += (a + (b - a) * s.t) * s.g;
        s.t += s.step;
        while (s.t >= 1) {
          s.t -= 1;
          s.r = (s.r + 1) % CAP;
          s.n--;
        }
      }
    }
    return true;
  }
}

registerProcessor("voice-in", VoiceIn);
registerProcessor("voice-out", VoiceOut);
