// Proximity voice chat. Our microphone goes to the server in 20 ms frames of
// 16 kHz μ-law; the server passes them on to players near us, and their
// frames come back to be mixed here at a volume set by how far apart the two
// blobs are. Capture and playback run in voice-worklet.js.

// Hearing range, in world px between blob centres. Volume falls with the
// inverse square of distance beyond HEAR_NEAR (full volume inside it), shifted
// down a touch so it fades to silence at HEAR_FAR, a quarter of the screen
// (W / 4) away. The server's relay cutoff (hearRange) must stay above it.
export const HEAR_NEAR = 40,
  HEAR_FAR = 240;

export function hearGain(d) {
  if (d >= HEAR_FAR) return 0;
  const r = Math.max(d, HEAR_NEAR),
    floor = (HEAR_NEAR / HEAR_FAR) ** 2;
  return ((HEAR_NEAR / r) ** 2 - floor) / (1 - floor);
}

// G.711 μ-law: 8 bits a sample.
const BIAS = 0x84,
  CLIP = 32635;
export function muLawEncode(f32) {
  const out = new Uint8Array(f32.length);
  for (let i = 0; i < f32.length; i++) {
    let s = Math.round(Math.max(-1, Math.min(1, f32[i])) * 32767);
    const sign = s < 0 ? 0x80 : 0;
    if (sign) s = -s;
    s = Math.min(s, CLIP) + BIAS;
    let exp = 7;
    for (let m = 0x4000; (s & m) === 0 && exp > 0; m >>= 1) exp--;
    const mant = (s >> (exp + 3)) & 0x0f;
    out[i] = ~(sign | (exp << 4) | mant) & 0xff;
  }
  return out;
}

const DECODE = new Float32Array(256);
for (let i = 0; i < 256; i++) {
  const u = ~i & 0xff,
    exp = (u >> 4) & 7,
    s = (((u & 0x0f) << 3) + BIAS) << exp;
  DECODE[i] = (u & 0x80 ? BIAS - s : s - BIAS) / 32768;
}
export function muLawDecode(u8) {
  const out = new Float32Array(u8.length);
  for (let i = 0; i < u8.length; i++) out[i] = DECODE[u8[i]];
  return out;
}

export class Voice {
  constructor(audioCtx) {
    this.ctx = audioCtx;
    this.out = null;
    this.ready = audioCtx.audioWorklet
      .addModule("voice-worklet.js")
      .then(() => {
        this.out = new AudioWorkletNode(audioCtx, "voice-out", {
          numberOfInputs: 0,
          outputChannelCount: [1],
        });
        this.out.connect(audioCtx.destination);
        return true;
      })
      .catch((e) => {
        console.warn("voice chat unavailable", e);
        return false;
      });
  }

  // Capture from the mic source node; onFrame gets each 20 ms Float32Array.
  async attachMic(src, onFrame) {
    if (!(await this.ready)) return;
    const node = new AudioWorkletNode(this.ctx, "voice-in", {
      outputChannelCount: [1],
    });
    node.port.onmessage = (e) => onFrame(e.data);
    src.connect(node);
    // its output is silence, but being wired to the speakers keeps it running
    node.connect(this.ctx.destination);
  }

  // A frame of player id's voice, as it came off the wire.
  receive(id, u8) {
    const samples = muLawDecode(u8);
    this.out?.port.postMessage({ id, samples }, [samples.buffer]);
  }

  // gains: [[id, gain], ...]; anyone left out is silent.
  setGains(gains) {
    this.out?.port.postMessage({ gains });
  }

  leave(id) {
    this.out?.port.postMessage({ leave: id });
  }
}
