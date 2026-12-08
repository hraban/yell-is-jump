"use strict";
// ---------------------------------------------------------------- constants
const W = 960,
  H = 540,
  T = 24,
  GY = 480,
  ROWS = 20;
// Horizontal speed is v = SPEED_MIN + SPEED_PITCH * pitch, with pitch in 0..1
// (log-scaled between PITCH_LO and PITCH_HI Hz). Silence / unvoiced sound counts
// as pitch 0, so the blob always creeps forward at SPEED_MIN.
const SPEED_MIN = 100; // px/s at the lowest pitch (or silence)
const SPEED_PITCH = 200; // extra px/s at the highest pitch
const PITCH_LO = 90, // Hz mapped to pitch 0
  PITCH_HI = 700; // Hz mapped to pitch 1
const BX = 230; // blob screen x
const R = 17; // blob radius
const HMAX = ROWS * T - 2 * R;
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

// ---------------------------------------------------------------- canvas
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

// ---------------------------------------------------------------- wobble helpers
// Everything "boils" between 3 hand-drawn-looking frames, a few times a second.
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
function strHash(s) {
  let h = 7;
  for (const ch of s) h = (Math.imul(h, 31) + ch.charCodeAt(0)) | 0;
  return h;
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
  for (let i = 0; i < str.length; i++) {
    const ch = str[i];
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

// ---------------------------------------------------------------- audio
let audioCtx = null,
  analyser = null,
  abuf = null,
  micOK = false;
let noiseFloor = -60,
  rangeDb = 30;
let micLevel = 0,
  kbLevel = 0,
  level = 0;
let micPitch = 0, // smoothed mic pitch, 0..1
  kbPitch = 0,
  pitch = 0,
  pitchHz = 0; // last raw detected frequency, for debugging / the HUD
let calibSamples = [];
const statusEl = document.getElementById("status");
const rangeEl = document.getElementById("range");
rangeEl.addEventListener("input", () => {
  rangeDb = +rangeEl.value;
});
rangeDb = +rangeEl.value;

async function startMic() {
  if (micOK) {
    audioCtx.resume();
    return true;
  }
  try {
    audioCtx = new (window.AudioContext || window.webkitAudioContext)();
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
    abuf = new Float32Array(analyser.fftSize);
    micOK = true;
    statusEl.textContent = "mic: on";
    return true;
  } catch (e) {
    console.warn("microphone unavailable", e);
    statusEl.textContent = "mic: blocked (hold SPACE)";
    return false;
  }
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
function hzToPitch(hz) {
  if (hz <= 0) return 0;
  const t = Math.log(hz / PITCH_LO) / Math.log(PITCH_HI / PITCH_LO);
  return Math.min(1, Math.max(0, t));
}
function speed() {
  return SPEED_MIN + SPEED_PITCH * pitch;
}

function updateLevel(dt) {
  let raw = 0,
    rawPitch = -1; // -1: no fresh pitch reading this frame
  if (micOK) {
    const db = readDb();
    if (mode === "calib") calibSamples.push(db);
    raw = Math.min(1, Math.max(0, (db - (noiseFloor + 8)) / rangeDb));
    // only trust pitch when there's actually some voice above the room noise
    if (raw > 0.02) {
      pitchHz = detectPitch(abuf, audioCtx.sampleRate);
      if (pitchHz > 0) rawPitch = hzToPitch(pitchHz);
    } else pitchHz = 0;
    if (rawPitch >= 0)
      micPitch += (rawPitch - micPitch) * (1 - Math.exp(-dt * 10));
    // unvoiced or silent: glide back down to the base speed
    else micPitch -= micPitch * (1 - Math.exp(-dt * 3));
  }
  // keyboard fallback for pitch: hold RIGHT ARROW to sing higher
  kbPitch = rightHeld
    ? Math.min(1, kbPitch + dt * 1.5)
    : Math.max(0, kbPitch - dt * 2);
  pitch = Math.max(micPitch, kbPitch);
  // fast attack, slower release: keeps the blob from jittering
  const k = raw > micLevel ? 1 - Math.exp(-dt * 25) : 1 - Math.exp(-dt * 7);
  micLevel += (raw - micLevel) * k;
  // keyboard fallback: hold space to "yell" gradually louder
  kbLevel = spaceHeld
    ? Math.min(1, kbLevel + dt * 1.1)
    : Math.max(0, kbLevel - dt * 1.6);
  level = Math.max(micLevel, kbLevel);
}

// ---------------------------------------------------------------- game state
let mode = "title"; // title | calib | play | bonk
let modeT = 0;
let camX = 0,
  score = 0,
  best = +(localStorage.getItem("yellIsJumpBest") || 0);
let obstacles = [],
  nextObsX = 0,
  obsCount = 0,
  bannerT = 0,
  bannerLevel = 1;
let blob = { h: 0, vh: 0, dx: 0, sq: 0 };
let quietSinceBonk = false,
  yellHold = 0;
let spaceHeld = false,
  rightHeld = false;

// ---------------------------------------------------------------- level rng
// Obstacles come from a seeded PRNG (mulberry32) so a course can be replayed.
// `?seed=N` in the URL pins the seed: every run and retry gets the same course.
// Without it, each run picks a fresh random seed (stored in `levelSeed`).
function mulberry32(a) {
  return function () {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const SEED_PARAM = new URLSearchParams(location.search).get("seed");
const FIXED_SEED =
  SEED_PARAM === null
    ? null
    : /^-?\d+$/.test(SEED_PARAM)
      ? Number(SEED_PARAM) | 0
      : strHash(SEED_PARAM);
let levelSeed = 0,
  levelRnd = Math.random;

function reset() {
  levelSeed = FIXED_SEED ?? (Math.random() * 4294967296) | 0;
  levelRnd = mulberry32(levelSeed);
  camX = 0;
  score = 0;
  obstacles = [];
  obsCount = 0;
  nextObsX = BX + 760;
  blob = { h: 0, vh: 0, dx: 0, sq: 0 };
  bannerT = 0;
}
reset();

function genObstacle() {
  const d = obsCount++;
  const rnd = levelRnd;
  const w = d > 20 && rnd() < 0.3 ? 3 : 2;
  const gateP = d < 4 ? 0 : Math.min(0.65, 0.3 + d * 0.015);
  let o;
  if (rnd() < gateP) {
    const gap = Math.max(
      d < 35 ? 3 : 2,
      Math.min(9, Math.round(9 - d * 0.15 + rnd() * 1.5)),
    );
    const bot = Math.floor(rnd() * (ROWS - 1 - gap + 1)); // 0 .. 19-gap
    o = { type: "gate", gap, bot };
  } else {
    const hT = Math.max(1, Math.min(17, Math.round(1 + d * 0.4 + rnd() * 3)));
    o = { type: "pillar", hT };
  }
  o.x = nextObsX;
  o.w = w;
  o.id = d + 1;
  o.passed = false;
  obstacles.push(o);
  nextObsX += o.w * T + T * (11 + rnd() * 5);
}

function rectsOf(o) {
  const sx = o.x - camX,
    w = o.w * T;
  if (o.type === "pillar") return [{ x: sx, y: GY - o.hT * T, w, h: o.hT * T }];
  const r = [];
  if (o.bot > 0) r.push({ x: sx, y: GY - o.bot * T, w, h: o.bot * T });
  const topY = GY - (o.bot + o.gap) * T;
  if (topY > 0) r.push({ x: sx, y: 0, w, h: topY });
  return r;
}
function blobCenter() {
  return { x: BX + blob.dx, y: GY - blob.h - R };
}
function hits(rc, cx, cy, r) {
  const nx = Math.max(rc.x, Math.min(cx, rc.x + rc.w));
  const ny = Math.max(rc.y, Math.min(cy, rc.y + rc.h));
  return (nx - cx) ** 2 + (ny - cy) ** 2 < r * r;
}

function setMode(m) {
  mode = m;
  modeT = 0;
}

let starting = false;
async function begin() {
  if (mode !== "title" || starting) return;
  starting = true;
  const ok = await startMic();
  reset();
  if (ok) {
    calibSamples = [];
    setMode("calib");
  } else setMode("play");
}
function retry() {
  if (mode !== "bonk" || modeT < 0.6) return;
  reset();
  setMode("play");
}

// ---------------------------------------------------------------- update
function update(dt) {
  modeT += dt;
  updateLevel(dt);
  bannerT = Math.max(0, bannerT - dt);

  if (mode === "calib") {
    blob.h = 0;
    if (modeT > 1.6) {
      const s = calibSamples.slice().sort((a, b) => a - b);
      noiseFloor = Math.max(
        -80,
        s.length ? s[Math.floor(s.length * 0.6)] : -60,
      );
      setMode("play");
    }
    return;
  }
  if (mode === "title") {
    blob.h = Math.abs(Math.sin(now * 2.2)) * 30;
    return;
  }
  if (mode === "bonk") {
    // gentle: slide back a touch and settle onto whatever is below
    blob.dx += (-10 - blob.dx) * (1 - Math.exp(-dt * 10));
    const c = blobCenter();
    let floor = 0;
    for (const o of obstacles)
      for (const rc of rectsOf(o)) {
        if (rc.x < c.x + R && rc.x + rc.w > c.x - R && rc.y >= c.y)
          floor = Math.max(floor, GY - rc.y);
      }
    blob.vh -= 900 * dt;
    blob.h += blob.vh * dt;
    if (blob.h <= floor) {
      blob.h = floor;
      blob.vh = 0;
    }
    blob.sq += (1 - blob.sq) * (1 - Math.exp(-dt * 8));
    // yell-to-retry, once you've gone quiet first
    if (modeT > 0.8) {
      if (micLevel < 0.15) quietSinceBonk = true;
      if (quietSinceBonk && micLevel > 0.5) yellHold += dt;
      else yellHold = 0;
      if (yellHold > 0.3) retry();
    }
    return;
  }

  // ---- play
  camX += speed() * dt;
  while (nextObsX < camX + W + 200) genObstacle();
  obstacles = obstacles.filter((o) => o.x + o.w * T > camX - 50);

  const target = level * HMAX;
  if (target > blob.h) {
    const nh = blob.h + (target - blob.h) * (1 - Math.exp(-dt * 9));
    blob.vh = (nh - blob.h) / dt;
    blob.h = nh;
  } else {
    blob.vh = Math.min(blob.vh, 120) - 1300 * dt;
    blob.h += blob.vh * dt;
    if (blob.h < target) {
      blob.h = target;
      blob.vh = 0;
    }
  }

  const c = blobCenter();
  for (const o of obstacles) {
    for (const rc of rectsOf(o)) {
      if (hits(rc, c.x, c.y, R * 0.82)) {
        setMode("bonk");
        blob.vh = 0;
        blob.sq = 0;
        quietSinceBonk = false;
        yellHold = 0;
        if (score > best) {
          best = score;
          localStorage.setItem("yellIsJumpBest", best);
        }
        return;
      }
    }
    if (!o.passed && o.x + o.w * T - camX < c.x - R) {
      o.passed = true;
      score++;
      if (score % 10 === 0) {
        bannerT = 2.2;
        bannerLevel = score / 10 + 1;
      }
    }
  }
}

// ---------------------------------------------------------------- draw
function drawBackground() {
  ctx.fillStyle = COL.bg;
  ctx.fillRect(0, 0, W, H);
  // faint scrolling grid
  ctx.strokeStyle = COL.grid;
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (let x = -(camX % T); x < W; x += T) {
    ctx.moveTo(x + 0.5, 0);
    ctx.lineTo(x + 0.5, GY);
  }
  for (let y = GY; y >= 0; y -= T) {
    ctx.moveTo(0, y + 0.5);
    ctx.lineTo(W, y + 0.5);
  }
  ctx.stroke();
  // slow parallax clouds
  const px = camX * 0.25 + now * 6,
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
  const sx = o.x - camX;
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
  const start = Math.floor(camX / T);
  for (let i = start - 1; i < start + W / T + 2; i++) {
    const x = i * T - camX;
    wobRect(x + 1, GY + 1, T - 2, T - 2, i * 3, COL.groundTop);
    for (let r = 1; r < 3; r++)
      wobRect(x + 1, GY + r * T + 1, T - 2, T - 2, i * 3 + r, COL.ground);
    if (hash(i, 0, 9) < 0.2) drawTuft(x + T / 2, GY + 1, i);
  }
}

function drawBlob() {
  const c = blobCenter();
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

  wobCircle(c.x, cy, R, 77, COL.blob, sx, sy, 18, 0.07);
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
  const m = level;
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
  const top = level * HMAX + 2 * R;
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

// horizontal pitch / speed meter along the top
function drawPitchMeter() {
  const n = 12,
    x0 = 40,
    y = 14,
    lit = Math.round(pitch * n);
  for (let i = 0; i < n; i++)
    wobRect(
      x0 + i * 16,
      y,
      12,
      12,
      700 + i,
      i < lit || i === 0 ? (i >= 9 ? COL.pink : COL.green) : COL.meterOff,
      3,
      1.4,
    );
  drawText("pitch is speed", x0, y + 26, 13, COL.dim, "left");
}

function drawHud() {
  drawPitchMeter();
  drawText(`${score}`, W - 24, 28, 26, COL.yellow, "right");
  drawText(`best ${best}`, W - 24, 56, 15, COL.dim, "right");
  if (bannerT > 0) {
    ctx.globalAlpha = Math.min(1, bannerT * 2);
    drawWords(
      [
        ["LEVEL", COL.pink, false],
        [`${bannerLevel}`, COL.yellow, true],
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
  for (const o of obstacles) drawObstacle(o);
  drawGround();
  drawBlob();
  drawMeter();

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
      "(it will ask for your microphone. no mic? hold SPACE to rise, RIGHT to speed up)",
      W / 2,
      400,
      15,
      COL.dim,
    );
  } else if (mode === "calib") {
    drawWords(
      [
        ["YOU", COL.pink, false],
        ["IS", COL.text, "plain"],
        ["QUIET", COL.yellow, true],
      ],
      W / 2,
      150,
      36,
    );
    drawText(
      "shh... listening to the room for a moment",
      W / 2,
      220,
      18,
      COL.text,
    );
    const n = 12,
      done = Math.min(n, Math.floor((modeT / 1.6) * n));
    for (let i = 0; i < n; i++)
      wobRect(
        W / 2 - n * 13 + i * 26,
        250,
        20,
        20,
        900 + i,
        i < done ? COL.yellow : COL.meterOff,
        4,
      );
  } else if (mode === "play") {
    drawHud();
    if (camX < 500) {
      ctx.globalAlpha = Math.max(0, 1 - camX / 500);
      drawText("get loud!", W / 2, 130, 26, COL.yellow);
      ctx.globalAlpha = 1;
    }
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
      drawText(
        micOK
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
  ctx.restore();
}

// ---------------------------------------------------------------- input & loop
cv.addEventListener("pointerdown", () => {
  if (mode === "title") begin();
  else if (mode === "bonk") retry();
});
addEventListener("keydown", (e) => {
  if (e.code === "ArrowRight") {
    e.preventDefault();
    rightHeld = true;
    return;
  }
  if (e.code !== "Space") return;
  e.preventDefault();
  if (e.repeat) return;
  spaceHeld = true;
  if (mode === "title") begin();
  else if (mode === "bonk") {
    retry();
    spaceHeld = false;
  }
});
addEventListener("keyup", (e) => {
  if (e.code === "Space") spaceHeld = false;
  if (e.code === "ArrowRight") rightHeld = false;
});
document.getElementById("recal").addEventListener("click", async (e) => {
  e.currentTarget.blur();
  if (await startMic()) {
    reset();
    calibSamples = [];
    setMode("calib");
  }
});

let last = performance.now();
function frame(t) {
  const dt = Math.min(0.05, (t - last) / 1000);
  last = t;
  now = t / 1000;
  wf = Math.floor(now * 4.5) % 3;
  update(dt);
  draw();
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
