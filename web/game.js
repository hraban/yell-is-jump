// Game logic: world, physics, level generation, collisions, scoring and the
// mode machine. It touches no DOM, audio, storage or clock: the host feeds it
// time steps and input levels through `Game#update`, and reads its state back.
// It runs in the browser today only incidentally; it should stay portable.

// ---------------------------------------------------------------- constants
export const W = 960, // visible world width: obstacles are generated this far ahead
  H = 540,
  T = 24, // tile size
  GY = 480, // ground y
  ROWS = 20;
// Horizontal speed is v = SPEED_MIN + SPEED_PITCH * pitch, with pitch in 0..1
// (log-scaled between PITCH_LO and PITCH_HI Hz). Silence / unvoiced sound counts
// as PITCH_REST, halfway, so the base speed sits midway between the slowest
// (lowest pitch) and fastest (highest pitch): singing low slows the blob down.
export const SPEED_MIN = 100; // px/s at the lowest pitch
export const SPEED_PITCH = 200; // extra px/s at the highest pitch
export const PITCH_LO = 90, // Hz mapped to pitch 0
  PITCH_HI = 700; // Hz mapped to pitch 1
export const PITCH_REST = 0.5; // pitch assumed during silence: the base speed
export const BX = 230; // blob screen x
export const R = 17; // blob radius
export const HMAX = ROWS * T - 2 * R;
export const CALIB_TIME = 1.6; // seconds spent listening to the room
export const RETRY_DELAY = 0.6; // seconds after a bonk before a retry is accepted
export const COUNTDOWN_TIME = 5; // seconds of "get ready" before a run actually starts

export function hzToPitch(hz) {
  if (hz <= 0) return 0;
  const t = Math.log(hz / PITCH_LO) / Math.log(PITCH_HI / PITCH_LO);
  return Math.min(1, Math.max(0, t));
}
export function speed(pitch) {
  return SPEED_MIN + SPEED_PITCH * pitch;
}

// ---------------------------------------------------------------- level rng
// Obstacles come from a seeded PRNG (mulberry32) so a course can be replayed.
// A fixed seed gives every run and retry the same course; without one, each
// run picks a fresh random seed (stored in `levelSeed`), unless the host hands
// one to `start` (multiplayer: everyone in a run shares the server's seed).
export function mulberry32(a) {
  return function () {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
export function strHash(s) {
  let h = 7;
  for (const ch of s) h = (Math.imul(h, 31) + ch.charCodeAt(0)) | 0;
  return h;
}
// Seed from a user-supplied string: integers are taken as-is, anything else is
// hashed. null stays null (no fixed seed).
export function parseSeed(str) {
  if (str === null || str === undefined) return null;
  return /^-?\d+$/.test(str) ? Number(str) | 0 : strHash(str);
}

function hits(rc, cx, cy, r) {
  const nx = Math.max(rc.x, Math.min(cx, rc.x + rc.w));
  const ny = Math.max(rc.y, Math.min(cy, rc.y + rc.h));
  return (nx - cx) ** 2 + (ny - cy) ** 2 < r * r;
}

// ---------------------------------------------------------------- game
export class Game {
  // seed: fixed level seed, or null for a fresh random course per run.
  // best: best score so far (the host persists it).
  constructor({ seed = null, best = 0 } = {}) {
    this.fixedSeed = seed;
    this.best = best;
    this.mode = "title"; // title | countdown | play | bonk
    this.modeT = 0;
    this.t = 0; // total elapsed game time
    this.quietSinceBonk = false;
    this.yellHold = 0;
    this.retryRequested = false; // set by yelling after a bonk; the host acts on it
    this.reset();
  }

  reset(seed = null) {
    this.levelSeed = seed ?? this.fixedSeed ?? (Math.random() * 4294967296) | 0;
    this.levelRnd = mulberry32(this.levelSeed);
    this.camX = 0;
    this.score = 0;
    this.obstacles = [];
    this.obsCount = 0;
    this.nextObsX = BX + 760;
    this.blob = { h: 0, vh: 0, dx: 0, sq: 0 };
    this.bannerT = 0;
    this.bannerLevel = 1;
  }

  setMode(m) {
    this.mode = m;
    this.modeT = 0;
  }

  // Fresh run on the course `seed` (null: the fixed seed, or a random one),
  // after a countdown.
  start(seed = null) {
    this.reset(seed);
    this.retryRequested = false;
    this.setMode("countdown");
  }

  // Whole seconds left on the countdown (5, 4, ... 1), or 0 outside it.
  countdownLeft() {
    return this.mode === "countdown"
      ? Math.max(1, Math.ceil(COUNTDOWN_TIME - this.modeT))
      : 0;
  }

  // Whether a bonked blob has lain still long enough to try again. Starting
  // the next run is up to the host (in multiplayer it starts everyone's).
  canRetry() {
    return this.mode === "bonk" && this.modeT >= RETRY_DELAY;
  }

  genObstacle() {
    const d = this.obsCount++;
    const rnd = this.levelRnd;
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
    o.x = this.nextObsX;
    o.w = w;
    o.id = d + 1;
    o.passed = false;
    this.obstacles.push(o);
    this.nextObsX += o.w * T + T * (11 + rnd() * 5);
  }

  // Generate the course out to world x `x`. Besides the run itself, the host
  // uses this to show the course around another player further along.
  extendCourse(x) {
    while (this.nextObsX < x) this.genObstacle();
  }

  // Solid rectangles of an obstacle, in screen coordinates.
  rectsOf(o) {
    const sx = o.x - this.camX,
      w = o.w * T;
    if (o.type === "pillar")
      return [{ x: sx, y: GY - o.hT * T, w, h: o.hT * T }];
    const r = [];
    if (o.bot > 0) r.push({ x: sx, y: GY - o.bot * T, w, h: o.bot * T });
    const topY = GY - (o.bot + o.gap) * T;
    if (topY > 0) r.push({ x: sx, y: 0, w, h: topY });
    return r;
  }

  blobCenter() {
    return { x: BX + this.blob.dx, y: GY - this.blob.h - R };
  }

  // input: { level, voice, pitch }, all 0..1.
  //   level: how high to float (mic or keyboard, whichever is louder)
  //   voice: mic loudness alone; yelling it retries after a bonk
  //   pitch: how fast to roll
  update(dt, { level = 0, voice = 0, pitch = PITCH_REST } = {}) {
    this.t += dt;
    this.modeT += dt;
    this.bannerT = Math.max(0, this.bannerT - dt);
    const blob = this.blob;

    if (this.mode === "countdown") {
      blob.h = 0;
      blob.vh = 0;
      if (this.modeT >= COUNTDOWN_TIME) this.setMode("play");
      return;
    }
    if (this.mode === "title") {
      blob.h = Math.abs(Math.sin(this.t * 2.2)) * 30;
      return;
    }
    if (this.mode === "bonk") {
      // gentle: slide back a touch and settle onto whatever is below
      blob.dx += (-10 - blob.dx) * (1 - Math.exp(-dt * 10));
      const c = this.blobCenter();
      let floor = 0;
      for (const o of this.obstacles)
        for (const rc of this.rectsOf(o)) {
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
      if (this.modeT > 0.8) {
        if (voice < 0.15) this.quietSinceBonk = true;
        if (this.quietSinceBonk && voice > 0.5) this.yellHold += dt;
        else this.yellHold = 0;
        if (this.yellHold > 0.3) this.retryRequested = true;
      }
      return;
    }

    // ---- play
    this.camX += speed(pitch) * dt;
    this.extendCourse(this.camX + W + 200);
    this.obstacles = this.obstacles.filter(
      (o) => o.x + o.w * T > this.camX - 50,
    );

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

    const c = this.blobCenter();
    for (const o of this.obstacles) {
      for (const rc of this.rectsOf(o)) {
        if (hits(rc, c.x, c.y, R * 0.82)) {
          this.setMode("bonk");
          blob.vh = 0;
          blob.sq = 0;
          this.quietSinceBonk = false;
          this.yellHold = 0;
          this.best = Math.max(this.best, this.score);
          return;
        }
      }
      if (!o.passed && o.x + o.w * T - this.camX < c.x - R) {
        o.passed = true;
        this.score++;
        if (this.score % 10 === 0) {
          this.bannerT = 2.2;
          this.bannerLevel = this.score / 10 + 1;
        }
      }
    }
  }
}
