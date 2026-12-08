// Proximity voice chat. Our microphone goes to the server in 20 ms frames of
// 16 kHz mono, compressed with Opus (WebCodecs) where the browser has it and
// μ-law otherwise; the server passes them on to players near us, and their
// frames come back to be mixed here at a volume set by how far apart the two
// blobs are. Capture and playback run in voice-worklet.js.
//
// A frame on the wire is one codec byte (CODEC_*) and then the payload: an
// Opus packet, or 320 μ-law bytes. The server relays it untouched.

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

export const CODEC_MULAW = 0,
  CODEC_OPUS = 1;

const RATE = 16000, // capture rate, as voice-worklet.js produces it
  FRAME_US = 20000; // frame length in µs
const OPUS = {
  codec: "opus",
  sampleRate: RATE,
  numberOfChannels: 1,
  bitrate: 24000, // plenty for speech; ~60 B a frame vs 320 for μ-law
  opus: { frameDuration: FRAME_US, application: "voip" },
};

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

// Packs a payload behind its codec byte.
function tagged(codec, bytes) {
  const out = new Uint8Array(1 + bytes.byteLength);
  out[0] = codec;
  out.set(bytes, 1);
  return out;
}

export class Voice {
  // onPacket(bytes) gets each encoded frame of our voice, ready for the wire.
  constructor(audioCtx, onPacket) {
    this.ctx = audioCtx;
    this.onPacket = onPacket;
    this.out = null;
    this.played = 0; // frames decoded and handed to the mixer, for the play-test
    this.enc = null; // Opus encoder; null: μ-law
    this.encT = 0; // next encoder timestamp, µs
    this.decoders = new Map(); // id -> {dec, t}, Opus decoders per player
    this.canOpus = typeof AudioDecoder === "function";
    this.ready = Promise.all([
      audioCtx.audioWorklet.addModule("voice-worklet.js"),
      this.openEncoder(),
    ])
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

  async openEncoder() {
    try {
      if (!(await AudioEncoder.isConfigSupported(OPUS)).supported) return;
      const enc = new AudioEncoder({
        output: (chunk) => {
          const b = new Uint8Array(chunk.byteLength);
          chunk.copyTo(b);
          this.onPacket(tagged(CODEC_OPUS, b));
        },
        error: (e) => {
          console.warn("opus encoder failed; sending μ-law", e);
          this.enc = null;
        },
      });
      enc.configure(OPUS);
      this.enc = enc;
    } catch {
      // no WebCodecs (or not a secure context): μ-law it is
    }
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

  // Encode a 20 ms frame of our voice; the result goes to onPacket (a moment
  // later, for Opus).
  send(f32) {
    if (this.enc?.state !== "configured") {
      this.onPacket(tagged(CODEC_MULAW, muLawEncode(f32)));
      return;
    }
    if (this.enc.encodeQueueSize > 4) return; // falling behind: skip a frame
    const data = new AudioData({
      format: "f32",
      sampleRate: RATE,
      numberOfFrames: f32.length,
      numberOfChannels: 1,
      timestamp: this.encT,
      data: f32,
    });
    this.encT += FRAME_US;
    this.enc.encode(data);
    data.close();
  }

  // A frame of player id's voice, as it came off the wire.
  receive(id, u8) {
    if (u8.length < 2) return;
    const payload = u8.subarray(1);
    if (u8[0] === CODEC_MULAW) this.play(id, RATE, muLawDecode(payload));
    else if (u8[0] === CODEC_OPUS && this.canOpus) {
      const d = this.decoder(id);
      if (d.dec.decodeQueueSize > 8) return;
      d.dec.decode(
        new EncodedAudioChunk({
          type: "key", // every Opus packet decodes on its own
          timestamp: d.t,
          data: payload,
        }),
      );
      d.t += FRAME_US;
    }
  }

  decoder(id) {
    let d = this.decoders.get(id);
    if (d?.dec.state === "closed") d = null; // it failed: start over
    if (!d) {
      const dec = new AudioDecoder({
        output: (a) => {
          // decoders hand back 48 kHz whatever went in; the mixer copes
          const samples = new Float32Array(a.numberOfFrames);
          a.copyTo(samples, { planeIndex: 0, format: "f32-planar" });
          this.play(id, a.sampleRate, samples);
          a.close();
        },
        error: (e) => console.warn("opus decoder failed", e),
      });
      dec.configure({ codec: "opus", sampleRate: RATE, numberOfChannels: 1 });
      d = { dec, t: 0 };
      this.decoders.set(id, d);
    }
    return d;
  }

  play(id, rate, samples) {
    this.played++;
    this.out?.port.postMessage({ id, rate, samples }, [samples.buffer]);
  }

  // gains: [[id, gain], ...]; anyone left out is silent.
  setGains(gains) {
    this.out?.port.postMessage({ gains });
  }

  leave(id) {
    const d = this.decoders.get(id);
    if (d && d.dec.state !== "closed") d.dec.close();
    this.decoders.delete(id);
    this.out?.port.postMessage({ leave: id });
  }
}
