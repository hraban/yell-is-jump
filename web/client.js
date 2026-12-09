// Browser front end: canvas rendering, microphone capture and pitch detection,
// keyboard / pointer input, persistence and the frame loop. The game itself
// lives in game.js and is driven from here.
import {
  Game,
  W,
  H,
  T,
  GY,
  ROWS,
  R,
  HMAX,
  BX,
  CALIB_TIME,
  hzToPitch,
  PITCH_REST,
  speed,
  strHash,
  parseSeed,
} from "./game.js";
import { Net } from "./net.js";
import { Voice, hearGain } from "./voice.js";

const FONT =
  'ui-rounded, "Arial Rounded MT Bold", "Comic Sans MS", system-ui, sans-serif';
const COL = {
  bg: "#0e0f16",
  grid: "#151724",
  cloud: "#171927",
  ground: "#2d2f45",
  groundTop: "#5d8f45",
  wall: "#8a5a44",
  wallDark: "#6b4334",
  gate: "#4a5bb0",
  gateDark: "#38468a",
  gateEdge: "#6c7ed6",
  blob: "#f3ead9",
  cheek: "#f29bb6",
  ink: "#14141c",
  text: "#f3ead9",
  yellow: "#f2d65c",
  pink: "#e7739c",
  green: "#8fc46a",
  meterOff: "#22243a",
  dim: "#8c8aa8",
};

const BEST_KEY = "yellIsJumpBest";

const PLAYER_KEY = "yellIsJumpPlayer";

const OLD_COLOR_KEY = "yellIsJumpColor"; // pre-player-config colour, migrated

const HEX_COLOR = /^#[0-9a-f]{6}$/i;

const PLAYER_NAME = /^[0-9a-z]{8}$/i;

// Blob colour: light pastels only, so the dark face stays readable on any of them.
function randomBlobColor() {
  const h = Math.random() * 360,
    s = 0.55 + Math.random() * 0.3,
    l = 0.72 + Math.random() * 0.1;
  const f = (n) => {
    const k = (n + h / 30) % 12,
      v = l - s * Math.min(l, 1 - l) * Math.max(-1, Math.min(k - 3, 9 - k, 1));
    return Math.round(v * 255)
      .toString(16)
      .padStart(2, "0");
  };
  return `#${f(0)}${f(8)}${f(4)}`;
}

function randomPlayerName() {
  const chars =
    "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
  let s = "";
  for (let i = 0; i < 8; i++)
    s += chars[Math.floor(Math.random() * chars.length)];
  return s;
}

// This player's config ({ name, color }), kept in localStorage as one JSON
// object. Any field that's missing or invalid is picked at random and saved.
const player = (() => {
  let stored = {};
  try {
    const parsed = JSON.parse(localStorage.getItem(PLAYER_KEY));
    if (parsed && typeof parsed === "object") stored = parsed;
  } catch {}
  const oldColor = localStorage.getItem(OLD_COLOR_KEY);
  const cfg = {
    name:
      typeof stored.name === "string" && PLAYER_NAME.test(stored.name)
        ? stored.name
        : randomPlayerName(),
    color:
      typeof stored.color === "string" && HEX_COLOR.test(stored.color)
        ? stored.color
        : oldColor && HEX_COLOR.test(oldColor)
          ? oldColor
          : randomBlobColor(),
  };
  localStorage.setItem(PLAYER_KEY, JSON.stringify(cfg));
  localStorage.removeItem(OLD_COLOR_KEY);
  return cfg;
})();

const game = new Game({
  seed: parseSeed(new URLSearchParams(location.search).get("seed")),
  best: +(localStorage.getItem(BEST_KEY) || 0),
});

let savedBest = game.best;

const cv = document.getElementById("c");

const ctx = cv.getContext("2d");

let scale = 1,
  offX = 0,
  offY = 0;
function resize() {
  const dpr = window.devicePixelRatio || 1;
  cv.width = Math.floor(innerWidth * dpr);
  cv.height = Math.floor(innerHeight * dpr);
  scale = Math.min(cv.width / W, cv.height / H);
  offX = (cv.width - W * scale) / 2;
  offY = (cv.height - H * scale) / 2;
}
addEventListener("resize", resize);
resize();

// Wobble helpers.  Everything "boils" between 3 hand-drawn-looking frames, a
// few times a second.
let now = 0,
  wf = 0;
function hash(a, b, c) {
  let h =
    Math.imul(a | 0, 374761393) ^
    Math.imul(b | 0, 668265263) ^
    Math.imul(c | 0, 2246822519);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
}

function wobRect(x, y, w, h, seed, col, c = 4, amp = 2.4) {
  const p = [
    [x + c, y],
    [x + w - c, y],
    [x + w, y + c],
    [x + w, y + h - c],
    [x + w - c, y + h],
    [x + c, y + h],
    [x, y + h - c],
    [x, y + c],
  ];
  ctx.fillStyle = col;
  ctx.beginPath();
  for (let i = 0; i < p.length; i++) {
    const jx = (hash(seed, wf, i * 2) - 0.5) * amp,
      jy = (hash(seed, wf, i * 2 + 1) - 0.5) * amp;
    if (i) ctx.lineTo(p[i][0] + jx, p[i][1] + jy);
    else ctx.moveTo(p[i][0] + jx, p[i][1] + jy);
  }
  ctx.closePath();
  ctx.fill();
}

function wobCircle(x, y, r, seed, col, sx = 1, sy = 1, n = 16, amp = 0.08) {
  ctx.fillStyle = col;
  ctx.beginPath();
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2;
    const rr = r * (1 + (hash(seed, wf, i) - 0.5) * amp);
    const px = x + Math.cos(a) * rr * sx,
      py = y + Math.sin(a) * rr * sy;
    if (i) ctx.lineTo(px, py);
    else ctx.moveTo(px, py);
  }
  ctx.closePath();
  ctx.fill();
}

function drawText(str, x, y, size, color, align = "center") {
  ctx.font = `800 ${size}px ${FONT}`;
  ctx.textBaseline = "middle";
  ctx.fillStyle = color;
  const w = ctx.measureText(str).width;
  let cx = align === "center" ? x - w / 2 : align === "right" ? x - w : x;
  // per grapheme, so emoji (surrogates, variation selectors) stay whole
  const chars =
    /[^\x00-\x7f]/.test(str) && Intl.Segmenter
      ? Array.from(new Intl.Segmenter().segment(str), (g) => g.segment)
      : Array.from(str);
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i];
    const jx = (hash(i, wf, ch.charCodeAt(0)) - 0.5) * size * 0.07;
    const jy = (hash(i + 99, wf, ch.charCodeAt(0)) - 0.5) * size * 0.09;
    ctx.fillText(ch, cx + jx, y + jy);
    cx += ctx.measureText(ch).width;
  }
}

function wordWidth(str, size) {
  ctx.font = `800 ${size}px ${FONT}`;
  return ctx.measureText(str).width + size * 0.7;
}

// A "rule word" tile: outlined (noun-ish) or filled (property-ish).
function drawWord(str, x, y, size, color, filled) {
  const bw = wordWidth(str, size),
    bh = size * 1.4;
  const bx = x - bw / 2,
    by = y - bh / 2,
    seed = strHash(str);
  wobRect(bx, by, bw, bh, seed, color, 6);
  if (filled) {
    drawText(str, x, y + 1, size, COL.ink);
  } else {
    wobRect(bx + 3, by + 3, bw - 6, bh - 6, seed + 1, COL.bg, 5);
    drawText(str, x, y + 1, size, color);
  }
}

function drawWords(words, cx, y, size) {
  const gap = size * 0.45;
  const ws = words.map((w) => wordWidth(w[0], size));
  let x = cx - (ws.reduce((a, b) => a + b, 0) + gap * (ws.length - 1)) / 2;
  words.forEach((w, i) => {
    if (w[2] === "plain") drawText(w[0], x + ws[i] / 2, y, size, w[1]);
    else drawWord(w[0], x + ws[i] / 2, y, size, w[1], w[2]);
    x += ws[i] + gap;
  });
}

// Audio & input levels.  Everything the player does, boiled down to the numbers
// the game consumes.
const input = {
  micOK: false,
  noiseFloor: -60,
  rangeDb: 30,
  micLevel: 0,
  kbLevel: 0,
  level: 0,
  micPitch: PITCH_REST, // smoothed mic pitch, 0..1
  kbPitch: PITCH_REST,
  pitch: PITCH_REST,
  pitchHz: 0, // last raw detected frequency, for debugging / the HUD
  talkHold: 0, // s left of sending our voice: kept topped up while we're audible
  spaceHeld: false,
  rightHeld: false,
  leftHeld: false,
  usedKb: false, // keyboard moved the blob at some point this run (shown as ⌨️)
};

// One audio context for everything: mic analysis, and voice chat both ways.
// It starts suspended until a user gesture (startMic resumes it).
const audioCtx = new (window.AudioContext || window.webkitAudioContext)();
const voice = new Voice(audioCtx, (bytes) => net.sendVoice(bytes));
let analyser = null,
  abuf = null;

// Room-noise calibration runs alongside the game, not as part of it: on the
// first run (during the countdown) and whenever "recalibrate" is pressed.
let calibSamples = [],
  calibT = 0, // seconds of listening left; 0: not calibrating
  calibrated = false;

function calibrate() {
  calibSamples = [];
  calibT = CALIB_TIME;
}

const statusEl = document.getElementById("status");

const rangeEl = document.getElementById("range");

rangeEl.addEventListener("input", () => {
  input.rangeDb = +rangeEl.value;
});

input.rangeDb = +rangeEl.value;

// Ask for the microphone as soon as the page loads, so the permission prompt
// is out of the way before the player starts a run. getUserMedia needs no user
// gesture; the AudioContext may start suspended until one (startMic resumes it).
async function openMic() {
  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
      },
    });
    const src = audioCtx.createMediaStreamSource(stream);
    analyser = audioCtx.createAnalyser();
    analyser.fftSize = 2048; // ~43 ms at 48 kHz: room for low voices
    src.connect(analyser);
    voice.attachMic(src, sendVoiceFrame);
    abuf = new Float32Array(analyser.fftSize);
    input.micOK = true;
    statusEl.textContent = "mic: on";
    return true;
  } catch (e) {
    console.warn("microphone unavailable", e);
    statusEl.textContent = "mic: blocked (hold SPACE)";
    return false;
  }
}
statusEl.textContent = "mic: asking…";
let micPromise = openMic();

// Called from a user gesture: resumes audio (others' voices play even without
// a mic of our own) and waits for the permission answer.
async function startMic() {
  audioCtx.resume();
  if (!(await micPromise)) {
    // denied or failed at load: try once more now that there's a gesture
    micPromise = openMic();
    if (!(await micPromise)) return false;
  }
  await audioCtx.resume();
  return true;
}

// A 20 ms frame off the mic: sent on only while we're making some noise (a
// few dB over the room, with a short hold so words don't get clipped), and
// only while the game is running (rAF stops in a hidden tab).
const TALK_DB = 6,
  TALK_HOLD = 0.3;
function sendVoiceFrame(f32) {
  if (input.talkHold > 0 && performance.now() / 1000 - now < 0.25)
    voice.send(f32);
}

// Each frame: how loud everyone else is, from how far their blob is from our
// ears. In follow mode our ears ride along with the player we watch: we hear
// what they hear, and them at full volume. (The server routes the frames to
// match; see the "follow" field of our state.)
let voiceGains = [];
function updateVoice() {
  const x = watched ? watched.x : game.blobCenter().x + game.camX,
    h = watched ? watched.h : game.blob.h;
  voiceGains = net
    .activePeers()
    .map((p) => [
      p.id,
      p === watched ? 1 : hearGain(Math.hypot(p.x - x, p.h - h)),
    ])
    .filter(([, g]) => g > 0);
  voice.setGains(voiceGains);
}

function readDb() {
  analyser.getFloatTimeDomainData(abuf);
  let s = 0;
  for (let i = 0; i < abuf.length; i++) s += abuf[i] * abuf[i];
  return 20 * Math.log10(Math.sqrt(s / abuf.length) + 1e-9);
}

// McLeod-style pitch detector on the buffer readDb() just filled: normalized
// square difference function, first key maximum above 0.85 * the global max,
// parabolic interpolation. Returns Hz, or 0 if the sound isn't clearly pitched.
function detectPitch(buf, sr) {
  const n = buf.length,
    minLag = Math.floor(sr / 1200),
    maxLag = Math.min(Math.floor(sr / 60), n >> 1);
  const nsdf = new Float32Array(maxLag + 2);
  for (let lag = minLag; lag <= maxLag + 1; lag++) {
    let acf = 0,
      m = 0;
    for (let i = 0; i < n - lag; i++) {
      const a = buf[i],
        b = buf[i + lag];
      acf += a * b;
      m += a * a + b * b;
    }
    nsdf[lag] = m > 0 ? (2 * acf) / m : 0;
  }
  // collect the highest point of every positive lobe (after the first dip)
  const peaks = [];
  let lag = minLag;
  while (lag <= maxLag && nsdf[lag] > 0) lag++;
  while (lag <= maxLag) {
    while (lag <= maxLag && nsdf[lag] <= 0) lag++;
    let best = -1;
    while (lag <= maxLag && nsdf[lag] > 0) {
      if (best < 0 || nsdf[lag] > nsdf[best]) best = lag;
      lag++;
    }
    if (best > 0) peaks.push(best);
  }
  if (!peaks.length) return 0;
  const top = Math.max(...peaks.map((p) => nsdf[p]));
  if (top < 0.6) return 0; // noise / breath: no clear pitch
  const p = peaks.find((p) => nsdf[p] >= 0.85 * top);
  const a = nsdf[p - 1],
    b = nsdf[p],
    c = nsdf[p + 1];
  const den = a - 2 * b + c;
  const shift = den !== 0 ? (0.5 * (a - c)) / den : 0;
  return sr / (p + shift);
}

function updateInput(dt) {
  let raw = 0,
    rawPitch = -1; // -1: no fresh pitch reading this frame
  if (input.micOK) {
    const db = readDb();
    if (db > input.noiseFloor + TALK_DB) input.talkHold = TALK_HOLD;
    else input.talkHold = Math.max(0, input.talkHold - dt);
    if (calibT > 0) {
      calibSamples.push(db);
      calibT -= dt;
      if (calibT <= 0) {
        calibT = 0;
        finishCalibration();
      }
    }
    raw = Math.min(
      1,
      Math.max(0, (db - (input.noiseFloor + 8)) / input.rangeDb),
    );
    // only trust pitch when there's actually some voice above the room noise
    if (raw > 0.02) {
      input.pitchHz = detectPitch(abuf, audioCtx.sampleRate);
      if (input.pitchHz > 0) rawPitch = hzToPitch(input.pitchHz);
    } else input.pitchHz = 0;
    if (rawPitch >= 0)
      input.micPitch += (rawPitch - input.micPitch) * (1 - Math.exp(-dt * 10));
    // unvoiced or silent: glide back to the base speed
    else
      input.micPitch += (PITCH_REST - input.micPitch) * (1 - Math.exp(-dt * 3));
  }
  // keyboard fallback for pitch: hold RIGHT ARROW to sing higher, LEFT lower;
  // let go and it drifts back to the base speed
  const kbDir = (input.rightHeld ? 1 : 0) - (input.leftHeld ? 1 : 0);
  if (kbDir)
    input.kbPitch = Math.min(1, Math.max(0, input.kbPitch + kbDir * dt * 1.5));
  else if (input.kbPitch > PITCH_REST)
    input.kbPitch = Math.max(PITCH_REST, input.kbPitch - dt * 2);
  else input.kbPitch = Math.min(PITCH_REST, input.kbPitch + dt * 2);
  // whichever strays further from the base speed wins
  input.pitch =
    Math.abs(input.kbPitch - PITCH_REST) > Math.abs(input.micPitch - PITCH_REST)
      ? input.kbPitch
      : input.micPitch;
  // fast attack, slower release: keeps the blob from jittering
  const k =
    raw > input.micLevel ? 1 - Math.exp(-dt * 25) : 1 - Math.exp(-dt * 7);
  input.micLevel += (raw - input.micLevel) * k;
  // keyboard fallback: hold space to "yell" gradually louder
  input.kbLevel = input.spaceHeld
    ? Math.min(1, input.kbLevel + dt * 1.1)
    : Math.max(0, input.kbLevel - dt * 1.6);
  input.level = Math.max(input.micLevel, input.kbLevel);
  // flag a run that the keyboard helped along; the flag lasts until the run ends
  // (play only: the Space tap that starts a run from the title doesn't count)
  if (game.mode === "play") {
    if (input.spaceHeld || input.rightHeld || input.leftHeld)
      input.usedKb = true;
  } else input.usedKb = false;
}
// The room's noise floor: a high-ish percentile of what we heard while calibrating.
function finishCalibration() {
  const s = calibSamples.slice().sort((a, b) => a - b);
  input.noiseFloor = Math.max(
    -80,
    s.length ? s[Math.floor(s.length * 0.6)] : -60,
  );
  calibrated = true;
}

// ---------------------------------------------------------------- view
// What the screen shows: normally our own run (viewX is game.camX), but once
// bonked a player can switch on follow mode and watch the current leader.
let viewX = 0,
  following = false, // follow mode switched on (only kept while bonked)
  watched = null, // the peer the view is on, or null for our own run
  viewKey = null, // whose view viewX tracks: a peer id, or "self"
  viewOff = 0; // eases the view across when it switches to someone else

// The leader: of the players still running, the highest score (then the
// furthest along).
function leader() {
  let best = null;
  for (const p of net.activePeers())
    if (
      p.mode === "play" &&
      (!best ||
        (p.score ?? 0) > (best.score ?? 0) ||
        ((p.score ?? 0) === (best.score ?? 0) && p.x > best.x))
    )
      best = p;
  return best;
}

function updateView(dt) {
  if (game.mode !== "bonk") following = false;
  watched = following ? leader() : null;
  const target = watched ? watched.x - BX : game.camX,
    key = watched ? watched.id : "self";
  if (key !== viewKey) {
    viewOff = viewX - target;
    viewKey = key;
  } else viewOff *= Math.exp(-dt * 6);
  if (Math.abs(viewOff) < 0.5) viewOff = 0;
  viewX = target + viewOff;
  // the course round the leader may not exist here yet: we share their seed
  if (watched) game.extendCourse(viewX + W + 200);
  followBtn.hidden = !(game.mode === "bonk" && (following || leader()));
  followBtn.textContent = following ? "back to my blob" : "follow mode";
  // over the canvas at world (W/2, y): under the bonk text, or while watching
  // up top, out of the leader's way
  const dpr = window.devicePixelRatio || 1,
    y = watched ? 140 : 310;
  followBtn.style.left = `${(offX + (W / 2) * scale) / dpr}px`;
  followBtn.style.top = `${(offY + y * scale) / dpr}px`;
}

// ---------------------------------------------------------------- draw
function drawBackground() {
  ctx.fillStyle = COL.bg;
  ctx.fillRect(0, 0, W, H);
  // faint scrolling grid
  ctx.strokeStyle = COL.grid;
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (let x = -(viewX % T); x < W; x += T) {
    ctx.moveTo(x + 0.5, 0);
    ctx.lineTo(x + 0.5, GY);
  }
  for (let y = GY; y >= 0; y -= T) {
    ctx.moveTo(0, y + 0.5);
    ctx.lineTo(W, y + 0.5);
  }
  ctx.stroke();
  // slow parallax clouds
  const px = viewX * 0.25 + now * 6,
    slot = 320;
  for (
    let k = Math.floor(px / slot) - 1;
    k < Math.floor((px + W) / slot) + 2;
    k++
  ) {
    const x = k * slot - px + hash(k, 1, 0) * 120;
    const y = 50 + hash(k, 2, 0) * 240;
    const s = 0.7 + hash(k, 3, 0) * 0.6;
    wobCircle(x, y, 26 * s, k * 3, COL.cloud, 1.3, 1);
    wobCircle(x + 28 * s, y - 10 * s, 30 * s, k * 3 + 1, COL.cloud, 1.2, 1);
    wobCircle(x + 56 * s, y, 24 * s, k * 3 + 2, COL.cloud, 1.3, 1);
  }
}

function drawObstacle(o) {
  const sx = o.x - viewX;
  if (sx > W + 10 || sx + o.w * T < -10) return;
  for (let col = 0; col < o.w; col++) {
    const x = sx + col * T;
    if (o.type === "pillar") {
      for (let r = 0; r < o.hT; r++) {
        const y = GY - (r + 1) * T,
          seed = o.id * 1000 + r * 7 + col;
        wobRect(x + 1, y + 1, T - 2, T - 2, seed, COL.wall);
        ctx.fillStyle = COL.wallDark;
        ctx.fillRect(x + 5, y + T / 2 - 1, T - 10, 3);
        if ((r + col) % 2) ctx.fillRect(x + T / 2 - 1, y + 4, 3, T / 2 - 5);
      }
      // a little grass tuft on top
      if (col === 0) drawTuft(sx + (o.w * T) / 2, GY - o.hT * T, o.id);
    } else {
      for (let r = 0; r < ROWS; r++) {
        if (r >= o.bot && r < o.bot + o.gap) continue;
        const y = GY - (r + 1) * T,
          seed = o.id * 1000 + r * 7 + col;
        const edge = r === o.bot - 1 || r === o.bot + o.gap;
        wobRect(
          x + 1,
          y + 1,
          T - 2,
          T - 2,
          seed,
          edge ? COL.gateEdge : COL.gate,
        );
        ctx.fillStyle = COL.gateDark;
        ctx.beginPath();
        ctx.arc(x + T / 2, y + T / 2, 3, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }
}
function drawTuft(x, y, seed) {
  ctx.fillStyle = COL.groundTop;
  for (let i = -1; i <= 1; i++) {
    const hgt = 6 + hash(seed, wf, i + 5) * 4;
    ctx.beginPath();
    ctx.moveTo(x + i * 6 - 3, y);
    ctx.lineTo(x + i * 6 + (hash(seed, wf, i) - 0.5) * 3, y - hgt);
    ctx.lineTo(x + i * 6 + 3, y);
    ctx.fill();
  }
}

function drawGround() {
  const start = Math.floor(viewX / T);
  for (let i = start - 1; i < start + W / T + 2; i++) {
    const x = i * T - viewX;
    wobRect(x + 1, GY + 1, T - 2, T - 2, i * 3, COL.groundTop);
    for (let r = 1; r < 3; r++)
      wobRect(x + 1, GY + r * T + 1, T - 2, T - 2, i * 3 + r, COL.ground);
    if (hash(i, 0, 9) < 0.2) drawTuft(x + T / 2, GY + 1, i);
  }
}

// b: { x (screen x of the centre), h, vh, sq, mode, mouth, color }
function drawBlob(b) {
  const blob = b,
    mode = b.mode;
  const c = { x: b.x, y: GY - b.h - R };
  let sy = 1 + Math.max(-0.15, Math.min(0.2, blob.vh / 1500));
  if (blob.h < 1 && mode === "play") sy *= 1 + Math.sin(now * 14) * 0.05;
  if (mode === "bonk") sy *= 1 - 0.22 * blob.sq;
  const sx = 1 / sy;
  const cy = c.y + R * (1 - sy); // keep feet planted when squashing
  // shadow on the ground
  ctx.fillStyle = "#1d1f2e";
  ctx.beginPath();
  ctx.ellipse(
    c.x,
    GY - 2,
    R * Math.max(0.3, 1 - blob.h / 400),
    3,
    0,
    0,
    Math.PI * 2,
  );
  ctx.fill();

  wobCircle(c.x, cy, R, 77, b.color || COL.blob, sx, sy, 18, 0.07);
  // face looks to the right
  const ex = c.x + 3,
    ey = cy - 4 * sy;
  ctx.fillStyle = COL.ink;
  if (mode === "bonk") {
    ctx.strokeStyle = COL.ink;
    ctx.lineWidth = 2.2;
    ctx.lineCap = "round";
    for (const dx of [0, 9]) {
      ctx.beginPath();
      ctx.moveTo(ex + dx - 3, ey - 3);
      ctx.lineTo(ex + dx + 3, ey + 3);
      ctx.moveTo(ex + dx + 3, ey - 3);
      ctx.lineTo(ex + dx - 3, ey + 3);
      ctx.stroke();
    }
    // small wavy mouth
    ctx.beginPath();
    ctx.moveTo(ex - 1, cy + 7);
    ctx.quadraticCurveTo(ex + 2, cy + 4, ex + 5, cy + 7);
    ctx.quadraticCurveTo(ex + 8, cy + 10, ex + 11, cy + 7);
    ctx.stroke();
    // three little stars drifting round its head
    for (let i = 0; i < 3; i++) {
      const a = now * 3 + (i * Math.PI * 2) / 3;
      drawStar(c.x + Math.cos(a) * 18, cy - R * sy - 6 + Math.sin(a) * 4, 4);
    }
    return;
  }
  const blink = now % 3.7 < 0.12;
  for (const dx of [0, 9]) {
    ctx.beginPath();
    if (blink) ctx.rect(ex + dx - 2.5, ey, 5, 1.6);
    else ctx.ellipse(ex + dx, ey, 2.4, 3.6, 0, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.fillStyle = COL.cheek;
  ctx.beginPath();
  ctx.ellipse(c.x + 14, cy + 2, 3, 2, 0, 0, Math.PI * 2);
  ctx.fill();
  // mouth opens as you yell
  const m = b.mouth;
  ctx.fillStyle = COL.ink;
  if (m < 0.06) {
    ctx.strokeStyle = COL.ink;
    ctx.lineWidth = 1.8;
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.arc(ex + 5, cy + 3, 3, 0.2, Math.PI - 0.2);
    ctx.stroke();
  } else {
    ctx.beginPath();
    ctx.ellipse(ex + 5, cy + 5, 2 + m * 3, 1.5 + m * 5.5, 0, 0, Math.PI * 2);
    ctx.fill();
  }
}

// A player's name floating just above their blob, in their own colour but
// faint, so it tags the blob without competing with the course.
const NAME_SIZE = 11,
  NAME_GAP = 14; // from the top of the blob to the name's centre line
// The name as shown: with ⌨️ after it if the keyboard moved them this run.
function nameLabel(name, kb) {
  return name && kb ? `${name} ⌨️` : name;
}
function drawName(name, x, h, color, alpha) {
  if (!name) return;
  const a = ctx.globalAlpha;
  ctx.globalAlpha = alpha;
  drawText(name, x, GY - h - 2 * R - NAME_GAP, NAME_SIZE, color || COL.blob);
  ctx.globalAlpha = a;
}

function ownBlob() {
  return {
    ...game.blob,
    x: game.blobCenter().x + game.camX - viewX,
    mode: game.mode,
    mouth: input.level,
    color: player.color,
  };
}

// Other players: translucent, trailing a fading smear of where they just were.
// Off-screen ones get a little arrow at the edge.
const GHOST_ALPHA = 0.38;
function drawGhosts() {
  for (const p of net.activePeers()) {
    const sx = p.x - viewX;
    if (sx < -R || sx > W + R) {
      const y = Math.max(20, Math.min(GY - 10, GY - p.h - R));
      const right = sx > W;
      const ax = right ? W - 12 : 34; // clear of the loudness meter
      ctx.globalAlpha = 0.6;
      ctx.fillStyle = p.color || COL.blob;
      ctx.beginPath();
      ctx.moveTo(ax + (right ? 8 : -8), y);
      ctx.lineTo(ax + (right ? -4 : 4), y - 7);
      ctx.lineTo(ax + (right ? -4 : 4), y + 7);
      ctx.fill();
      drawText(`${p.score ?? 0}`, ax + (right ? -16 : 16), y, 13, COL.dim);
      // name hugs the screen edge (so it never runs off it), above the arrow
      // unless that would hit the top of the screen
      if (p.name) {
        ctx.globalAlpha = 0.5;
        const ny = y - 14 > 26 ? y - 14 : y + 14;
        drawText(
          nameLabel(p.name, p.kb),
          ax + (right ? 8 : -8),
          ny,
          NAME_SIZE,
          p.color || COL.blob,
          right ? "right" : "left",
        );
      }
      ctx.globalAlpha = 1;
      continue;
    }
    for (let i = p.trail.length - 1; i >= 2; i -= 2) {
      const t = p.trail[i];
      ctx.globalAlpha = GHOST_ALPHA * 0.35 * (1 - i / p.trail.length);
      wobCircle(t.x - viewX, GY - t.h - R, R * 0.9, 77, p.color || COL.blob);
    }
    ctx.globalAlpha = p === watched ? 0.85 : GHOST_ALPHA;
    drawBlob({
      x: sx,
      h: p.h,
      vh: p.vh || 0,
      sq: p.sq || 0,
      mode: p.mode,
      mouth: p.mouth || 0,
      color: p.color,
    });
    const scoreGap = p.name ? NAME_GAP + 14 : 14;
    if (p.mode === "play" || p.mode === "bonk")
      drawText(`${p.score ?? 0}`, sx, GY - p.h - 2 * R - scoreGap, 13, COL.dim);
    drawName(nameLabel(p.name, p.kb), sx, p.h, p.color, 0.5);
    ctx.globalAlpha = 1;
  }
}

function drawStar(x, y, r) {
  ctx.fillStyle = COL.yellow;
  ctx.beginPath();
  for (let i = 0; i < 10; i++) {
    const a = -Math.PI / 2 + (i * Math.PI) / 5,
      rr = i % 2 ? r * 0.45 : r;
    ctx.lineTo(x + Math.cos(a) * rr, y + Math.sin(a) * rr);
  }
  ctx.closePath();
  ctx.fill();
}

function drawMeter() {
  ctx.fillStyle = COL.bg;
  ctx.fillRect(0, 0, 26, GY);
  const top = input.level * HMAX + 2 * R;
  for (let r = 0; r < ROWS; r++) {
    const y = GY - (r + 1) * T;
    const lit = r * T < top - T * 0.5 || r === 0;
    wobRect(
      6,
      y + 4,
      14,
      T - 8,
      500 + r,
      lit ? (r > 15 ? COL.pink : COL.yellow) : COL.meterOff,
      3,
      1.6,
    );
  }
}

// horizontal pitch / speed meter along the top, centred on the base speed
// (PITCH_REST): singing above it lights blocks rightward (faster), below it
// leftward (slower). Silence settles back to the middle with nothing lit.
function drawPitchMeter() {
  const half = 6,
    cx = 40 + half * 16 + 4, // centre line between the two halves
    y = 14,
    d = input.pitch - PITCH_REST,
    span = d >= 0 ? 1 - PITCH_REST : PITCH_REST,
    lit = span > 0 ? Math.round((Math.abs(d) / span) * half) : 0;
  for (let i = 0; i < half; i++) {
    const on = i < lit;
    // right half: speed-up, outward from the centre
    wobRect(
      cx + 4 + i * 16,
      y,
      12,
      12,
      700 + i,
      on && d > 0 ? (i >= half - 2 ? COL.pink : COL.green) : COL.meterOff,
      3,
      1.4,
    );
    // left half: slow-down, outward from the centre
    wobRect(
      cx - 16 - i * 16,
      y,
      12,
      12,
      720 + i,
      on && d < 0 ? (i >= half - 2 ? COL.gate : COL.gateEdge) : COL.meterOff,
      3,
      1.4,
    );
  }
  ctx.fillStyle = COL.dim;
  ctx.fillRect(cx - 1, y - 3, 2, 18);
  drawText("pitch is speed", 40, y + 26, 13, COL.dim, "left");
}

function drawHud() {
  drawPitchMeter();
  drawText(`${game.score}`, W - 24, 28, 26, COL.yellow, "right");
  drawText(`best ${game.best}`, W - 24, 56, 15, COL.dim, "right");
  if (game.bannerT > 0) {
    ctx.globalAlpha = Math.min(1, game.bannerT * 2);
    drawWords(
      [
        ["LEVEL", COL.pink, false],
        [`${game.bannerLevel}`, COL.yellow, true],
      ],
      W / 2,
      50,
      26,
    );
    ctx.globalAlpha = 1;
  }
}

function draw() {
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.fillStyle = "#08080c";
  ctx.fillRect(0, 0, cv.width, cv.height);
  ctx.setTransform(scale, 0, 0, scale, offX, offY);
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, 0, W, H);
  ctx.clip();

  drawBackground();
  for (const o of game.obstacles) drawObstacle(o);
  drawGround();
  drawGhosts();
  const own = ownBlob();
  drawBlob(own);
  drawName(
    nameLabel(player.name, input.usedKb),
    own.x,
    own.h,
    player.color,
    0.55,
  );
  drawMeter();

  const { mode, modeT, score, best } = game;
  if (mode === "title") {
    drawWords(
      [
        ["YELL", COL.pink, false],
        ["IS", COL.text, "plain"],
        ["JUMP", COL.yellow, true],
      ],
      W / 2,
      130,
      46,
    );
    drawText(
      "yell, sing or hum: the louder you are, the higher it floats.",
      W / 2,
      220,
      20,
      COL.text,
    );
    drawText(
      "the higher your pitch, the faster it rolls. deep is slow.",
      W / 2,
      250,
      20,
      COL.text,
    );
    drawText(
      "hop the walls, squeeze through the holes.",
      W / 2,
      280,
      20,
      COL.text,
    );
    if (net.othersBusy())
      drawText(
        "a run is under way: you'll join the next one",
        W / 2,
        350,
        20,
        COL.green,
      );
    else
      drawWords(
        [
          ["CLICK", COL.green, false],
          ["IS", COL.text, "plain"],
          ["START", COL.green, true],
        ],
        W / 2,
        350,
        24,
      );
    drawText(
      "(it will ask for your microphone. no mic? hold SPACE to rise, RIGHT/LEFT for speed)",
      W / 2,
      400,
      15,
      COL.dim,
    );
  } else if (mode === "countdown") {
    drawHud();
    if (calibT <= 0) drawText("get ready...", W / 2, 150, 30, COL.text);
    drawText(`${game.countdownLeft()}`, W / 2, 260, 120, COL.yellow);
  } else if (mode === "play") {
    drawHud();
    if (game.camX < 500) {
      ctx.globalAlpha = Math.max(0, 1 - game.camX / 500);
      drawText("get loud!", W / 2, 130, 26, COL.yellow);
      ctx.globalAlpha = 1;
    }
  } else if (mode === "bonk" && watched) {
    drawHud();
    drawText(
      `watching ${watched.name || "the leader"}: ${watched.score ?? 0}`,
      W / 2,
      100,
      22,
      watched.color || COL.text,
    );
  } else if (mode === "bonk") {
    drawHud();
    drawWords(
      [
        ["BLOB", COL.pink, false],
        ["IS", COL.text, "plain"],
        ["BONK", COL.yellow, true],
      ],
      W / 2,
      140,
      40,
    );
    drawText(
      score > 0 && score >= best
        ? `new best: ${score}!`
        : `score ${score}   ·   best ${best}`,
      W / 2,
      210,
      22,
      COL.text,
    );
    if (modeT > 0.8) {
      const a = 0.6 + Math.sin(now * 4) * 0.25;
      ctx.globalAlpha = a;
      const busy = net.activePeers().filter((p) => p.mode === "play").length;
      drawText(
        busy
          ? `waiting for ${busy} other player${busy > 1 ? "s" : ""} to bonk...`
          : input.micOK
            ? "yell, click or press SPACE to try again"
            : "click or press SPACE to try again",
        W / 2,
        260,
        18,
        COL.dim,
      );
      ctx.globalAlpha = 1;
    }
  }
  if (calibT > 0) drawCalibration();
  const n = net.activePeers().length + 1;
  drawText(
    !net.online
      ? "offline: reconnecting..."
      : n > 1
        ? `${n} players online`
        : "online: just you",
    W - 24,
    80,
    13,
    COL.dim,
    "right",
  );
  ctx.restore();
}

function drawCalibration() {
  drawWords(
    [
      ["YOU", COL.pink, false],
      ["IS", COL.text, "plain"],
      ["QUIET", COL.yellow, true],
    ],
    W / 2,
    80,
    30,
  );
  drawText(
    "shh... listening to the room for a moment",
    W / 2,
    126,
    18,
    COL.text,
  );
  const n = 12,
    done = Math.min(n, Math.floor((1 - calibT / CALIB_TIME) * n));
  for (let i = 0; i < n; i++)
    wobRect(
      W / 2 - n * 13 + i * 26,
      146,
      20,
      20,
      900 + i,
      i < done ? COL.yellow : COL.meterOff,
      4,
    );
}

// ---------------------------------------------------------------- input & loop
// A run starts for everyone at once: whoever starts it asks the server, which
// tells all players (with a shared level seed) and they all begin the
// countdown. Offline, it just starts here.
const net = new Net({
  onStart: (seed) => startRun(seed),
  onVoice: (id, bytes) => voice.receive(id, bytes),
  onLeave: (id) => voice.leave(id),
});

function startRun(seed) {
  game.start(seed);
  // Resume audio if we can (someone else may have started this run, so
  // there's no click of ours behind it), and calibrate during the countdown.
  // (Without a click of ours the browser may hold the audio back until one;
  // calibrating then, mid-run, would mistake the player for the room.)
  startMic().then((ok) => {
    if (ok && !calibrated && calibT <= 0 && game.mode === "countdown")
      calibrate();
  });
}

let lastRequest = -1;
function requestStart() {
  // Don't pull a run out from under someone still playing; and one request
  // per second is plenty while the server's answer is on its way.
  if (net.othersBusy() || now - lastRequest < 1) return;
  lastRequest = now;
  net.requestStart(game.fixedSeed);
}

// Our input wants a new run: from the title screen, or after a bonk.
function wantStart() {
  if (game.mode === "title" || game.canRetry()) requestStart();
}

cv.addEventListener("pointerdown", () => {
  startMic(); // a click is the gesture the browser wants before audio runs
  wantStart();
});
addEventListener("keydown", (e) => {
  if (e.code === "ArrowRight" || e.code === "ArrowLeft") {
    e.preventDefault();
    if (e.code === "ArrowRight") input.rightHeld = true;
    else input.leftHeld = true;
    return;
  }
  if (e.code !== "Space") return;
  e.preventDefault();
  if (e.repeat) return;
  input.spaceHeld = true;
  if (game.mode === "title" || game.mode === "bonk") {
    // after a bonk, this press is "try again", not "rise"
    if (game.mode === "bonk") input.spaceHeld = false;
    startMic();
    wantStart();
  }
});
addEventListener("keyup", (e) => {
  if (e.code === "Space") input.spaceHeld = false;
  if (e.code === "ArrowRight") input.rightHeld = false;
  if (e.code === "ArrowLeft") input.leftHeld = false;
});
const followBtn = document.getElementById("follow");
followBtn.addEventListener("click", (e) => {
  e.currentTarget.blur();
  following = !following;
});
document.getElementById("recal").addEventListener("click", async (e) => {
  e.currentTarget.blur();
  if (await startMic()) calibrate();
});

let last = performance.now();
function frame(t) {
  const dt = Math.min(0.05, (t - last) / 1000);
  last = t;
  now = t / 1000;
  wf = Math.floor(now * 4.5) % 3;

  updateInput(dt);
  game.update(dt, {
    level: input.level,
    voice: input.micLevel,
    pitch: input.pitch,
  });
  if (game.retryRequested) {
    game.retryRequested = false;
    wantStart();
  }
  const blob = game.blob;
  net.update(dt, {
    mode: game.mode,
    x: Math.round(game.blobCenter().x + game.camX),
    h: Math.round(blob.h),
    vh: Math.round(blob.vh),
    sq: +blob.sq.toFixed(2),
    mouth: +input.level.toFixed(2),
    score: game.score,
    name: player.name,
    kb: input.usedKb,
    color: player.color,
    follow: watched?.id ?? 0, // the server routes voice by it
  });
  if (game.best !== savedBest) {
    savedBest = game.best;
    localStorage.setItem(BEST_KEY, savedBest);
  }

  updateVoice();
  updateView(dt);
  draw();
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);

// Handles for play-testing and poking around from the dev console.
window.debug = {
  game,
  input,
  speed,
  net,
  view: () => ({ viewX, following, watched: watched?.id ?? null }),
  voice,
  voiceGains: () => voiceGains,
};
