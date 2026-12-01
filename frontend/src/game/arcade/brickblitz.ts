/**
 * Brick Blitz — pure breakout rules (Arcade 3.0).
 *
 * Plain values in, plain values out: no Phaser/net/DOM imports, every random
 * draw threaded through the serializable `rngSeed` (mulberry32, ./prng), and a
 * fixed `BRICK_STEP_MS` tick. Same seed + same input script ⇒ byte-identical
 * run (asserted in brickblitz.test.ts). The renderer only draws the returned
 * state and turns the returned `events` into juice + sound.
 *
 * Mechanics: a paddle keeps balls alive; bricks have hit points; steel never
 * breaks; gold always drops a capsule; explosive bricks chain-detonate their
 * 3x3 neighbourhood. Breaking bricks without touching the paddle builds a
 * combo multiplier. Capsules: WIDE paddle, MULTI ball, SLOW ball, LASER
 * cannons, MEGA ball (ploughs through bricks) and +1 life.
 */
import { nextFloat } from "./prng";

// ── Geometry ────────────────────────────────────────────────────────────────
export const BRICK_W = 240;
export const BRICK_H = 320;
export const BRICK_STEP_MS = 1000 / 120;
export const COLS = 12;
export const CELL_W = 20;
export const CELL_H = 10;
export const GRID_TOP = 36;
export const PADDLE_Y = 296;
export const PADDLE_H = 6;
export const PADDLE_BASE_W = 40;
export const PADDLE_WIDE_W = 62;
export const BALL_R = 2;
const PADDLE_SPEED = 240; // px/s keyboard
const CAPSULE_SPEED = 62; // px/s
const CAPSULE_W = 16;
const CAPSULE_H = 7;
const BOLT_SPEED = 320;
const BOLT_COOLDOWN_MS = 260;
const MAX_BALLS = 6;
const MAX_BOUNCE_ANGLE = (62 * Math.PI) / 180;

// ── Tuning ──────────────────────────────────────────────────────────────────
export const START_LIVES = 3;
export const MAX_LIVES = 5;
const BASE_SPEED = 150;
const SPEED_PER_LEVEL = 10;
const SPEED_PER_SECOND = 1.6;
const SPEED_CAP = 270;
const SLOW_FACTOR = 0.68;
const AUTO_LAUNCH_MS = 3500;
const CLEAR_HOLD_MS = 1600;
const DROP_CHANCE = 0.13;
export const POWER_MS = { wide: 12_000, slow: 8_000, laser: 9_000, mega: 6_000 } as const;
export const COMBO_PER_MULT = 4;
export const MAX_MULT = 6;

export type BrickKind = "normal" | "steel" | "gold" | "bomb";
export type CapsuleKind = "wide" | "multi" | "slow" | "laser" | "mega" | "life";

export interface Brick {
  readonly col: number;
  readonly row: number;
  readonly kind: BrickKind;
  readonly hp: number;
  readonly maxHp: number;
}

export interface Ball {
  readonly x: number;
  readonly y: number;
  readonly vx: number;
  readonly vy: number;
}

export interface Capsule {
  readonly x: number;
  readonly y: number;
  readonly kind: CapsuleKind;
}

export interface Bolt {
  readonly x: number;
  readonly y: number;
}

export type BrickPhase = "serve" | "play" | "clear" | "over";

export interface BrickState {
  readonly phase: BrickPhase;
  readonly level: number;
  readonly score: number;
  readonly lives: number;
  readonly combo: number;
  readonly bestCombo: number;
  readonly paddleX: number; // centre
  readonly paddleW: number;
  readonly balls: readonly Ball[];
  readonly bricks: readonly Brick[];
  readonly capsules: readonly Capsule[];
  readonly bolts: readonly Bolt[];
  readonly timers: {
    readonly wide: number;
    readonly slow: number;
    readonly laser: number;
    readonly mega: number;
    readonly serve: number;
    readonly clear: number;
    readonly boltCooldown: number;
    /** ms spent in the current level's live play (drives the speed ramp). */
    readonly levelPlay: number;
  };
  readonly rngSeed: number;
}

export interface BrickInput {
  readonly left: boolean;
  readonly right: boolean;
  /** Pointer x in logical px, or null when the pointer is not steering. */
  readonly pointerX: number | null;
  /** Primary button held (laser autofire). */
  readonly fire: boolean;
  /** Primary button / tap edge this step (launch). */
  readonly launch: boolean;
}

export type BrickEvent =
  | { readonly type: "launch" }
  | { readonly type: "bounce"; readonly x: number; readonly y: number; readonly surface: "wall" | "paddle" | "steel" }
  | { readonly type: "hit"; readonly x: number; readonly y: number; readonly row: number; readonly kind: BrickKind }
  | {
      readonly type: "break";
      readonly x: number;
      readonly y: number;
      readonly row: number;
      readonly kind: BrickKind;
      readonly points: number;
      readonly combo: number;
    }
  | { readonly type: "explode"; readonly x: number; readonly y: number }
  | { readonly type: "drop"; readonly kind: CapsuleKind }
  | { readonly type: "catch"; readonly kind: CapsuleKind; readonly x: number }
  | { readonly type: "laser"; readonly x: number }
  | { readonly type: "ball-lost"; readonly x: number }
  | { readonly type: "life-lost"; readonly lives: number }
  | { readonly type: "clear"; readonly level: number; readonly bonus: number }
  | { readonly type: "over" };

export interface BrickStep {
  readonly state: BrickState;
  readonly events: readonly BrickEvent[];
}

// ── Levels ──────────────────────────────────────────────────────────────────
// 12 columns each. '.' empty · 1-3 normal hp · S steel · G gold · B bomb.
export const LEVELS: readonly (readonly string[])[] = [
  ["............", "111111111111", "111111111111", "222222222222", "111111111111", "11111G111111"],
  [".....11.....", "....1111....", "...112211...", "..11B22B11..", ".1111GG1111.", "111111111111"],
  ["..1......1..", "...1....1...", "..22222222..", ".221B22B122.", "222222222222", "2.222GG222.2", "2.2......2.2", "...22..22..."],
  ["S1S1S1S1S1S1", "111111111111", "2B22222222B2", "............", "33G333333G33", "1S1S1S1S1S1S"],
  [".....GG.....", "....2112....", "...211112...", "..21B11B12..", "...211112...", "....2112....", "SSSS....SSSS"],
  ["1.1.1.1.1.1.", ".2.2.2.2.2.2", "3.3.B.3.3.3.", ".2.2.2.2.2.2", "1.1.1.G.1.1.", "SS........SS"],
  ["..33....33..", ".3223..3223.", "32B1233212B3", "322222222223", ".3222GG2223.", "..32222223..", "...322223...", "....3333...."],
  ["S3333333333S", "S2B222222B2S", "S2222GG2222S", "S1111111111S", "S1111111111S", "SSSS....SSSS"],
];

function hpBoost(level: number): number {
  return Math.min(2, Math.floor((level - 1) / LEVELS.length));
}

/** Build the brick wall for a 1-based level (cycles the layouts, harder each loop). */
export function buildLevel(level: number): Brick[] {
  const layout = LEVELS[(level - 1) % LEVELS.length] ?? LEVELS[0] ?? [];
  const boost = hpBoost(level);
  const bricks: Brick[] = [];
  layout.forEach((line, row) => {
    for (let col = 0; col < COLS; col++) {
      const ch = line[col] ?? ".";
      if (ch === ".") continue;
      if (ch === "S") bricks.push({ col, row, kind: "steel", hp: 1, maxHp: 1 });
      else if (ch === "G") bricks.push({ col, row, kind: "gold", hp: 1 + boost, maxHp: 1 + boost });
      else if (ch === "B") bricks.push({ col, row, kind: "bomb", hp: 1, maxHp: 1 });
      else {
        const hp = Math.min(4, Number(ch) + boost);
        bricks.push({ col, row, kind: "normal", hp, maxHp: hp });
      }
    }
  });
  return bricks;
}

export function brickRect(b: { col: number; row: number }): { x: number; y: number; w: number; h: number } {
  return { x: b.col * CELL_W, y: GRID_TOP + b.row * CELL_H, w: CELL_W - 1, h: CELL_H - 1 };
}

/** Bricks that must be destroyed to clear the level (steel never counts). */
export function breakableLeft(bricks: readonly Brick[]): number {
  let n = 0;
  for (const b of bricks) if (b.kind !== "steel") n += 1;
  return n;
}

export function baseSpeed(level: number): number {
  return Math.min(SPEED_CAP, BASE_SPEED + SPEED_PER_LEVEL * (level - 1));
}

/** Current ball speed: level base + time-in-level ramp, slowed by SLOW. */
export function ballSpeed(state: BrickState): number {
  const ramp = (state.timers.levelPlay / 1000) * SPEED_PER_SECOND;
  const speed = Math.min(SPEED_CAP, baseSpeed(state.level) + ramp);
  return state.timers.slow > 0 ? speed * SLOW_FACTOR : speed;
}

export function comboMultiplier(combo: number): number {
  return Math.min(MAX_MULT, 1 + Math.floor(combo / COMBO_PER_MULT));
}

function brickPoints(b: Brick): number {
  if (b.kind === "gold") return 120;
  if (b.kind === "bomb") return 25;
  return 10 * b.maxHp;
}

// ── Init ────────────────────────────────────────────────────────────────────
export function initBrickBlitz(seed: number): BrickState {
  return {
    phase: "serve",
    level: 1,
    score: 0,
    lives: START_LIVES,
    combo: 0,
    bestCombo: 0,
    paddleX: BRICK_W / 2,
    paddleW: PADDLE_BASE_W,
    balls: [stuckBall(BRICK_W / 2)],
    bricks: buildLevel(1),
    capsules: [],
    bolts: [],
    timers: { wide: 0, slow: 0, laser: 0, mega: 0, serve: 0, clear: 0, boltCooldown: 0, levelPlay: 0 },
    rngSeed: seed >>> 0,
  };
}

function stuckBall(paddleX: number): Ball {
  return { x: paddleX, y: PADDLE_Y - BALL_R - 1, vx: 0, vy: 0 };
}

// ── Step ────────────────────────────────────────────────────────────────────
interface Mut {
  phase: BrickPhase;
  level: number;
  score: number;
  lives: number;
  combo: number;
  bestCombo: number;
  paddleX: number;
  paddleW: number;
  balls: Ball[];
  bricks: Brick[];
  capsules: Capsule[];
  bolts: Bolt[];
  timers: {
    wide: number;
    slow: number;
    laser: number;
    mega: number;
    serve: number;
    clear: number;
    boltCooldown: number;
    levelPlay: number;
  };
  rngSeed: number;
  events: BrickEvent[];
}

function rand(m: Mut): number {
  const r = nextFloat(m.rngSeed);
  m.rngSeed = r.seed;
  return r.value;
}

const CAPSULE_TABLE: readonly (readonly [CapsuleKind, number])[] = [
  ["wide", 22],
  ["multi", 22],
  ["laser", 18],
  ["slow", 14],
  ["mega", 14],
  ["life", 6],
];

function rollCapsule(m: Mut): CapsuleKind {
  const total = CAPSULE_TABLE.reduce((s, [, w]) => s + w, 0);
  let r = rand(m) * total;
  for (const [kind, w] of CAPSULE_TABLE) {
    if (r < w) return kind;
    r -= w;
  }
  return "wide";
}

/** Remove brick at index `i`, scoring it and spawning drops / detonations. */
function destroyBrick(m: Mut, i: number, chain: number): void {
  const b = m.bricks[i];
  if (!b || b.kind === "steel") return;
  m.bricks.splice(i, 1);
  m.combo += 1;
  m.bestCombo = Math.max(m.bestCombo, m.combo);
  const points = brickPoints(b) * comboMultiplier(m.combo);
  m.score += points;
  const r = brickRect(b);
  const cx = r.x + r.w / 2;
  const cy = r.y + r.h / 2;
  m.events.push({ type: "break", x: cx, y: cy, row: b.row, kind: b.kind, points, combo: m.combo });
  if (b.kind === "gold" || rand(m) < DROP_CHANCE) {
    const kind = rollCapsule(m);
    m.capsules.push({ x: cx, y: cy, kind });
    m.events.push({ type: "drop", kind });
  }
  if (b.kind === "bomb" && chain < 6) {
    m.events.push({ type: "explode", x: cx, y: cy });
    // Detonate the 3x3 neighbourhood (re-find by grid cell — indices shift).
    for (let dr = -1; dr <= 1; dr++) {
      for (let dc = -1; dc <= 1; dc++) {
        if (dr === 0 && dc === 0) continue;
        const j = m.bricks.findIndex((o) => o.col === b.col + dc && o.row === b.row + dr);
        if (j >= 0) destroyBrick(m, j, chain + 1);
      }
    }
  }
}

/** Apply one point of damage to brick `i` (bolts and normal ball hits). */
function damageBrick(m: Mut, i: number, mega: boolean): void {
  const b = m.bricks[i];
  if (!b || b.kind === "steel") return;
  if (mega || b.hp <= 1) {
    destroyBrick(m, i, 0);
    return;
  }
  m.bricks[i] = { ...b, hp: b.hp - 1 };
  m.score += 5;
  const r = brickRect(b);
  m.events.push({ type: "hit", x: r.x + r.w / 2, y: r.y + r.h / 2, row: b.row, kind: b.kind });
}

/** Re-normalise a velocity to `speed`, keeping it from going too flat. */
function normalise(vx: number, vy: number, speed: number): { vx: number; vy: number } {
  const len = Math.hypot(vx, vy) || 1;
  let nx = vx / len;
  let ny = vy / len;
  const minY = 0.28;
  if (Math.abs(ny) < minY) {
    ny = ny < 0 ? -minY : minY;
    nx = Math.sign(nx || 1) * Math.sqrt(1 - minY * minY);
  }
  return { vx: nx * speed, vy: ny * speed };
}

function moveBall(m: Mut, ball: Ball, dt: number, speed: number): Ball | null {
  const v = normalise(ball.vx, ball.vy, speed);
  let { vx, vy } = v;
  let x = ball.x + vx * dt;
  let y = ball.y + vy * dt;

  // Walls.
  if (x - BALL_R < 0) {
    x = BALL_R;
    vx = Math.abs(vx);
    m.events.push({ type: "bounce", x, y, surface: "wall" });
  } else if (x + BALL_R > BRICK_W) {
    x = BRICK_W - BALL_R;
    vx = -Math.abs(vx);
    m.events.push({ type: "bounce", x, y, surface: "wall" });
  }
  if (y - BALL_R < 16) {
    y = 16 + BALL_R;
    vy = Math.abs(vy);
    m.events.push({ type: "bounce", x, y, surface: "wall" });
  }

  // Paddle.
  const half = m.paddleW / 2;
  if (
    vy > 0 &&
    y + BALL_R >= PADDLE_Y &&
    y - BALL_R <= PADDLE_Y + PADDLE_H &&
    x >= m.paddleX - half - BALL_R &&
    x <= m.paddleX + half + BALL_R
  ) {
    const offset = Math.max(-1, Math.min(1, (x - m.paddleX) / (half + BALL_R)));
    const angle = offset * MAX_BOUNCE_ANGLE;
    vx = Math.sin(angle) * speed;
    vy = -Math.cos(angle) * speed;
    y = PADDLE_Y - BALL_R;
    m.combo = 0;
    m.events.push({ type: "bounce", x, y, surface: "paddle" });
  }

  // Bricks — resolve the first overlapping brick this step.
  const mega = m.timers.mega > 0;
  for (let i = 0; i < m.bricks.length; i++) {
    const b = m.bricks[i];
    if (!b) continue;
    const r = brickRect(b);
    const ox = Math.min(x + BALL_R, r.x + r.w) - Math.max(x - BALL_R, r.x);
    const oy = Math.min(y + BALL_R, r.y + r.h) - Math.max(y - BALL_R, r.y);
    if (ox <= 0 || oy <= 0) continue;
    if (b.kind === "steel" || !mega) {
      if (ox < oy) {
        vx = x < r.x + r.w / 2 ? -Math.abs(vx) : Math.abs(vx);
        x += x < r.x + r.w / 2 ? -ox : ox;
      } else {
        vy = y < r.y + r.h / 2 ? -Math.abs(vy) : Math.abs(vy);
        y += y < r.y + r.h / 2 ? -oy : oy;
      }
    }
    if (b.kind === "steel") m.events.push({ type: "bounce", x, y, surface: "steel" });
    else damageBrick(m, i, mega);
    break;
  }

  if (y - BALL_R > BRICK_H) {
    m.events.push({ type: "ball-lost", x });
    return null;
  }
  return { x, y, vx, vy };
}

function launch(m: Mut): void {
  const speed = baseSpeed(m.level);
  const angle = (rand(m) * 2 - 1) * 0.35;
  m.balls = m.balls.map((b) => ({ ...b, vx: Math.sin(angle) * speed, vy: -Math.cos(angle) * speed }));
  m.phase = "play";
  m.timers.serve = 0;
  m.events.push({ type: "launch" });
}

function applyCapsule(m: Mut, c: Capsule): void {
  m.events.push({ type: "catch", kind: c.kind, x: c.x });
  switch (c.kind) {
    case "wide":
      m.timers.wide = POWER_MS.wide;
      break;
    case "slow":
      m.timers.slow = POWER_MS.slow;
      break;
    case "laser":
      m.timers.laser = POWER_MS.laser;
      break;
    case "mega":
      m.timers.mega = POWER_MS.mega;
      break;
    case "life":
      m.lives = Math.min(MAX_LIVES, m.lives + 1);
      break;
    case "multi": {
      const extra: Ball[] = [];
      for (const b of m.balls) {
        if (m.balls.length + extra.length >= MAX_BALLS) break;
        const speed = Math.hypot(b.vx, b.vy) || baseSpeed(m.level);
        for (const turn of [-0.45, 0.45]) {
          if (m.balls.length + extra.length >= MAX_BALLS) break;
          const a = Math.atan2(b.vy, b.vx) + turn;
          extra.push({ x: b.x, y: b.y, vx: Math.cos(a) * speed, vy: Math.sin(a) * speed });
        }
      }
      m.balls = [...m.balls, ...extra];
      break;
    }
  }
}

/** Advance the run by one fixed step. */
export function brickStep(state: BrickState, input: BrickInput): BrickStep {
  if (state.phase === "over") return { state, events: [] };
  const dtMs = BRICK_STEP_MS;
  const dt = dtMs / 1000;
  const m: Mut = {
    ...state,
    balls: [...state.balls],
    bricks: [...state.bricks],
    capsules: [...state.capsules],
    bolts: [...state.bolts],
    timers: { ...state.timers },
    events: [],
  };
  // Level-clear interlude: hold, then build the next wall.
  if (m.phase === "clear") {
    m.timers.clear -= dtMs;
    if (m.timers.clear <= 0) {
      m.level += 1;
      m.bricks = buildLevel(m.level);
      m.phase = "serve";
      m.balls = [stuckBall(m.paddleX)];
      m.capsules = [];
      m.bolts = [];
      m.timers = { wide: 0, slow: 0, laser: 0, mega: 0, serve: 0, clear: 0, boltCooldown: 0, levelPlay: 0 };
      m.paddleW = PADDLE_BASE_W;
      m.combo = 0;
    }
    return finish(m);
  }

  // Power timers.
  for (const k of ["wide", "slow", "laser", "mega"] as const) {
    if (m.timers[k] > 0) m.timers[k] = Math.max(0, m.timers[k] - dtMs);
  }
  m.timers.boltCooldown = Math.max(0, m.timers.boltCooldown - dtMs);
  // Paddle width eases toward its target so WIDE grows/shrinks smoothly.
  const targetW = m.timers.wide > 0 ? PADDLE_WIDE_W : PADDLE_BASE_W;
  m.paddleW += Math.sign(targetW - m.paddleW) * Math.min(Math.abs(targetW - m.paddleW), 60 * dt);

  // Paddle movement.
  const half = m.paddleW / 2;
  if (input.pointerX !== null) {
    m.paddleX = input.pointerX;
  } else {
    if (input.left) m.paddleX -= PADDLE_SPEED * dt;
    if (input.right) m.paddleX += PADDLE_SPEED * dt;
  }
  m.paddleX = Math.max(half, Math.min(BRICK_W - half, m.paddleX));

  if (m.phase === "serve") {
    m.balls = m.balls.map(() => stuckBall(m.paddleX));
    m.timers.serve += dtMs;
    if (input.launch || m.timers.serve >= AUTO_LAUNCH_MS) launch(m);
    return finish(m);
  }

  m.timers.levelPlay += dtMs;
  const speed = ballSpeed({ ...state, level: m.level, timers: m.timers });

  // Lasers.
  if (m.timers.laser > 0 && input.fire && m.timers.boltCooldown <= 0) {
    m.bolts.push({ x: m.paddleX - half + 3, y: PADDLE_Y - 2 }, { x: m.paddleX + half - 3, y: PADDLE_Y - 2 });
    m.timers.boltCooldown = BOLT_COOLDOWN_MS;
    m.events.push({ type: "laser", x: m.paddleX });
  }
  const bolts: Bolt[] = [];
  for (const bolt of m.bolts) {
    const y = bolt.y - BOLT_SPEED * dt;
    if (y < 16) continue;
    const hit = m.bricks.findIndex((b) => {
      const r = brickRect(b);
      return bolt.x >= r.x && bolt.x <= r.x + r.w && y >= r.y && y <= r.y + r.h;
    });
    if (hit >= 0) {
      const target = m.bricks[hit];
      if (target?.kind === "steel") m.events.push({ type: "bounce", x: bolt.x, y, surface: "steel" });
      else damageBrick(m, hit, false);
      continue;
    }
    bolts.push({ x: bolt.x, y });
  }
  m.bolts = bolts;

  // Balls.
  const balls: Ball[] = [];
  for (const ball of m.balls) {
    const moved = moveBall(m, ball, dt, speed);
    if (moved) balls.push(moved);
  }
  m.balls = balls;

  // Capsules.
  const capsules: Capsule[] = [];
  const caught: Capsule[] = [];
  for (const c of m.capsules) {
    const y = c.y + CAPSULE_SPEED * dt;
    if (
      y + CAPSULE_H / 2 >= PADDLE_Y &&
      y - CAPSULE_H / 2 <= PADDLE_Y + PADDLE_H &&
      Math.abs(c.x - m.paddleX) <= m.paddleW / 2 + CAPSULE_W / 2
    ) {
      caught.push(c);
      continue;
    }
    if (y - CAPSULE_H < BRICK_H) capsules.push({ ...c, y });
  }
  m.capsules = capsules;
  for (const c of caught) applyCapsule(m, c);

  // Out of balls → lose a life.
  if (m.balls.length === 0) {
    m.lives -= 1;
    m.combo = 0;
    m.timers = { ...m.timers, wide: 0, slow: 0, laser: 0, mega: 0, serve: 0, boltCooldown: 0 };
    m.capsules = [];
    m.bolts = [];
    m.events.push({ type: "life-lost", lives: m.lives });
    if (m.lives <= 0) {
      m.phase = "over";
      m.events.push({ type: "over" });
    } else {
      m.phase = "serve";
      m.balls = [stuckBall(m.paddleX)];
    }
    return finish(m);
  }

  // Level clear.
  if (breakableLeft(m.bricks) === 0) {
    const bonus = 250 * m.level + 50 * m.lives;
    m.score += bonus;
    m.phase = "clear";
    m.timers.clear = CLEAR_HOLD_MS;
    m.balls = [];
    m.capsules = [];
    m.bolts = [];
    m.events.push({ type: "clear", level: m.level, bonus });
  }
  return finish(m);
}

function finish(m: Mut): BrickStep {
  const { events, ...rest } = m;
  return { state: rest, events };
}
