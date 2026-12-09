// Multiplayer link: a websocket to the relay server at /ws on the page's own
// host, which also serves this page. Every run is started through the server,
// even with only one player. Peer state is kept here; rendering is client.js's job.

const SEND_EVERY = 0.05; // s between our state updates (20 Hz)
const STALE_AFTER = 3; // s without an update before a peer counts as gone (e.g. a hidden tab)
const RETRY_EVERY = 3; // s between reconnect attempts
const VOICE_BACKLOG = 16384; // bytes unsent before we skip voice frames (~1 s)

export class Net {
  // onStart(seed, fromId): a run starts for everyone, us included.
  // onVoice(id, bytes): a frame of a nearby player's voice (see voice.js).
  // onLeave(id): a player is gone.
  constructor({ onStart, onVoice, onLeave }) {
    this.onStart = onStart;
    this.onVoice = onVoice;
    this.onLeave = onLeave;
    this.voiceSent = 0; // frame counts, for debugging and the play-test
    this.voiceRecv = 0;
    this.voiceSentBytes = 0;
    this.ws = null;
    this.id = null;
    this.online = false;
    this.peers = new Map(); // id -> peer (see onState)
    this.sendT = 0;
    this.connect();
  }

  connect() {
    const proto = location.protocol === "https:" ? "wss:" : "ws:";
    const ws = new WebSocket(`${proto}//${location.host}/ws`);
    this.ws = ws;
    ws.binaryType = "arraybuffer";
    ws.onmessage = (e) => {
      if (e.data instanceof ArrayBuffer) {
        // voice: sender id (uint32, big-endian), then the frame (voice.js)
        if (e.data.byteLength <= 4) return;
        this.voiceRecv++;
        const id = new DataView(e.data).getUint32(0);
        this.onVoice(id, new Uint8Array(e.data, 4));
        return;
      }
      let m;
      try {
        m = JSON.parse(e.data);
      } catch {
        return;
      }
      if (m.type === "welcome") {
        this.id = m.id;
        this.online = true;
      } else if (m.type === "state") this.onState(m);
      else if (m.type === "leave") {
        this.peers.delete(m.id);
        this.onLeave(m.id);
      } else if (m.type === "start") this.onStart(m.seed, m.id);
    };
    ws.onclose = () => {
      this.online = false;
      this.ws = null;
      for (const id of this.peers.keys()) this.onLeave(id);
      this.peers.clear();
      setTimeout(() => this.connect(), RETRY_EVERY * 1000);
    };
  }

  onState(m) {
    const now = performance.now() / 1000;
    let p = this.peers.get(m.id);
    if (!p) {
      p = { id: m.id, x: m.x, h: m.h, vx: 0, trail: [] };
      this.peers.set(m.id, p);
    } else if (now > p.recvT) {
      // estimate horizontal speed to extrapolate between updates
      const vx = (m.x - p.rx) / (now - p.recvT);
      p.vx = m.mode === "play" && vx >= 0 && vx < 2000 ? vx : 0;
    }
    Object.assign(p, {
      mode: m.mode,
      rx: m.x, // last reported world x of the blob centre
      rh: m.h, // last reported height
      vh: m.vh,
      sq: m.sq,
      mouth: m.mouth,
      score: m.score,
      // player name; anything but 8 alphanumerics is dropped
      name:
        typeof m.name === "string" && /^[0-9a-z]{8}$/i.test(m.name)
          ? m.name
          : null,
      // keyboard moved them this run (shown as ⌨️ after the name)
      kb: m.kb === true,
      // blob colour; anything but #rrggbb falls back to the default
      color:
        typeof m.color === "string" && /^#[0-9a-f]{6}$/i.test(m.color)
          ? m.color
          : null,
      recvT: now,
    });
  }

  send(obj) {
    if (this.ws && this.online) this.ws.send(JSON.stringify(obj));
  }

  // A frame of our voice. Skipped rather than queued when the connection is
  // backed up: late voice is no use.
  sendVoice(bytes) {
    if (!this.ws || !this.online || this.ws.bufferedAmount > VOICE_BACKLOG)
      return;
    this.ws.send(bytes);
    this.voiceSent++;
    this.voiceSentBytes += bytes.byteLength;
  }

  // Ask the server to start a run for everyone (dropped while offline).
  requestStart(seed) {
    this.send(seed === null ? { type: "start" } : { type: "start", seed });
  }

  // Peers we've heard from recently.
  activePeers() {
    const now = performance.now() / 1000;
    return [...this.peers.values()].filter((p) => now - p.recvT < STALE_AFTER);
  }

  // Whether some other player is mid-run (or about to be): starting a new run
  // now would yank it out from under them.
  othersBusy() {
    return this.activePeers().some(
      (p) => p.mode === "play" || p.mode === "countdown",
    );
  }

  // Per frame: send our state now and then, and advance the peers' smoothed
  // positions (extrapolated a little past their last update).
  update(dt, state) {
    this.sendT -= dt;
    if (this.sendT <= 0) {
      this.sendT = SEND_EVERY;
      this.send({ type: "state", ...state });
    }
    const now = performance.now() / 1000;
    const k = 1 - Math.exp(-dt * 15);
    for (const p of this.peers.values()) {
      const tx = p.rx + p.vx * Math.min(0.25, now - p.recvT);
      if (Math.abs(tx - p.x) > 300) {
        // a new run, not movement: jump there instead of sweeping across
        p.x = tx;
        p.trail.length = 0;
      } else p.x += (tx - p.x) * k;
      p.h += (p.rh - p.h) * k;
      // a fading trail of where it just was, for the ghosting effect
      p.trail.unshift({ x: p.x, h: p.h });
      if (p.trail.length > 12) p.trail.length = 12;
    }
  }
}
