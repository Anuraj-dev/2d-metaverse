/**
 * Star Sentry — pure vertical shoot-'em-up rules (Arcade 3.0).
 *
 * Plain values in/out, no Phaser/net/DOM imports, fixed `SENTRY_STEP_MS` tick,
 * every random draw through the serializable `rngSeed` — so a seed plus an
 * input script replays byte-identically (starsentry.test.ts). The renderer
 * draws the state and turns `events` into juice + sound; it decides nothing.
 *
 * Loop: endless numbered waves of enemy formations; every fifth wave is a boss.
 * The cannon auto-fires; P capsules raise the weapon level (1-4), a hit drops
 * it by one. B (or a capsule) arms NOVA bombs that wipe enemy fire and blast
 * every enemy on screen. Kills chained within a short window grow a score
 * multiplier; taking a hit resets it.
 */
import { nextFloat } from "./prng";

export const SENTRY_W = 240;
export const SENTRY_H = 320;
export const SENTRY_STEP_MS = 1000 / 120;
const DT = SENTRY_STEP_MS / 1000;

export const PLAYER_HITBOX = 2.5;
const PLAYER_SPEED = 135;
const POINTER_SPEED = 230;
const FIELD_TOP = 34;
const FIELD_BOTTOM = SENTRY_H - 12;
const FIRE_COOLDOWN_MS = 115;
const SHOT_SPEED = 360;
export const MAX_WEAPON = 4;
export const START_LIVES = 3;
export const MAX_LIVES = 5;
export const START_BOMBS = 2;
export const MAX_BOMBS = 4;
const INVULN_MS = 2200;
const BOMB_DAMAGE = 10;
const DYING_MS = 1100;
const WAVE_BREAK_MS = 2200;
export const CHAIN_WINDOW_MS = 1600;
export const CHAIN_PER_MULT = 6;
export const MAX_MULT = 8;
export const BOSS_EVERY = 5;

export type EnemyKind = "drone" | "dart" | "tank" | "spinner" | "boss";
export type ItemKind = "power" | "bomb" | "life";

export const ENEMY_STATS: Readonly<Record<EnemyKind, { hp: number; radius: number; points: number }>> = {
  drone: { hp: 1, radius: 6, points: 100 },
  dart: { hp: 2, radius: 6, points: 150 },
  tank: { hp: 9, radius: 9, points: 400 },
  spinner: { hp: 6, radius: 8, points: 300 },
  boss: { hp: 160, radius: 22, points: 5000 },
};

export interface Enemy {
  readonly kind: EnemyKind;
  readonly x: number;
  readonly y: number;
  readonly vx: number;
  readonly vy: number;
  readonly hp: number;
  readonly maxHp: number;
  /** ms alive. */
  readonly age: number;
  /** ms until next shot. */
  readonly fireIn: number;
  /** Formation anchor x (drones sway around it). */
  readonly anchorX: number;
  /** Behaviour-specific phase counter (boss pattern index, dart state…). */
  readonly mode: number;
  /** ms since the last hit (flash). */
  readonly flash: number;
}

export interface Shot {
  readonly x: number;
  readonly y: number;
  readonly vx: number;
  readonly vy: number;
}

export interface Item {
  readonly x: number;
  readonly y: number;
  readonly kind: ItemKind;
  readonly age: number;
}

export interface Spawn {
  readonly at: number; // ms into the wave
  readonly kind: EnemyKind;
  readonly x: number;
}

export type SentryPhase = "play" | "dying" | "over";

export interface SentryState {
  readonly phase: SentryPhase;
  readonly score: number;
  readonly lives: number;
  readonly bombs: number;
  readonly weapon: number;
  readonly x: number;
  readonly y: number;
  readonly invuln: number;
  readonly fireIn: number;
  readonly wave: number;
  readonly waveTime: number;
  /** Remaining scheduled spawns of the current wave (sorted by `at`). */
  readonly schedule: readonly Spawn[];
  /** ms left in the between-waves break (0 = wave live). */
  readonly waveBreak: number;
  readonly enemies: readonly Enemy[];
  readonly shots: readonly Shot[];
  readonly enemyShots: readonly Shot[];
  readonly items: readonly Item[];
  readonly chain: number;
  readonly chainTimer: number;
  readonly dying: number;
  readonly kills: number;
  readonly rngSeed: number;
}

export interface SentryInput {
  readonly dx: number; // -1..1
  readonly dy: number; // -1..1
  /** Pointer target in logical px, or null. */
  readonly target: { x: number; y: number } | null;
  /** Bomb edge this step. */
  readonly bomb: boolean;
}

export type SentryEvent =
  | { readonly type: "shot"; readonly x: number; readonly y: number }
  | { readonly type: "hit"; readonly x: number; readonly y: number }
  | {
      readonly type: "kill";
      readonly x: number;
      readonly y: number;
      readonly kind: EnemyKind;
      readonly points: number;
      readonly chain: number;
    }
  | { readonly type: "enemy-fire"; readonly x: number; readonly y: number }
  | { readonly type: "player-hit"; readonly x: number; readonly y: number; readonly lives: number }
  | { readonly type: "bomb"; readonly x: number; readonly y: number }
  | { readonly type: "pickup"; readonly kind: ItemKind; readonly x: number; readonly y: number; readonly maxed: boolean }
  | { readonly type: "wave"; readonly wave: number; readonly boss: boolean }
  | { readonly type: "wave-clear"; readonly wave: number; readonly bonus: number }
  | { readonly type: "over" };

export interface SentryStep {
  readonly state: SentryState;
  readonly events: readonly SentryEvent[];
}

export function chainMultiplier(chain: number): number {
  return Math.min(MAX_MULT, 1 + Math.floor(chain / CHAIN_PER_MULT));
}

export function isBossWave(wave: number): boolean {
  return wave % BOSS_EVERY === 0;
}

// ── RNG helpers ─────────────────────────────────────────────────────────────
function rnd(seed: number): { v: number; seed: number } {
  const r = nextFloat(seed);
  return { v: r.value, seed: r.seed };
}

/** Build a wave's spawn schedule (deterministic from the seed). */
export function buildWave(wave: number, seed: number): { schedule: Spawn[]; seed: number } {
  let s = seed;
  const draw = () => {
    const r = rnd(s);
    s = r.seed;
    return r.v;
  };
  if (isBossWave(wave)) {
    // A drone screen, then the boss.
    const schedule: Spawn[] = [];
    for (let i = 0; i < 5; i++) schedule.push({ at: i * 220, kind: "drone", x: 40 + i * 40 });
    schedule.push({ at: 2600, kind: "boss", x: SENTRY_W / 2 });
    return { schedule, seed: s };
  }
  const groups = Math.min(12, 3 + wave);
  const schedule: Spawn[] = [];
  let t = 400;
  for (let g = 0; g < groups; g++) {
    const roll = draw();
    const kinds: EnemyKind[] = ["drone"];
    if (wave >= 2) kinds.push("dart");
    if (wave >= 3) kinds.push("tank");
    if (wave >= 4) kinds.push("spinner");
    const kind = kinds[Math.floor(roll * kinds.length)] ?? "drone";
    const lane = 30 + draw() * (SENTRY_W - 60);
    if (kind === "drone") {
      // A line of drones in formation.
      const n = 4 + Math.floor(draw() * 3);
      const left = Math.max(24, Math.min(SENTRY_W - 24 - (n - 1) * 26, lane - ((n - 1) * 26) / 2));
      for (let i = 0; i < n; i++) schedule.push({ at: t + i * 140, kind, x: left + i * 26 });
    } else if (kind === "dart") {
      const n = 2 + Math.floor(draw() * 2);
      for (let i = 0; i < n; i++) schedule.push({ at: t + i * 260, kind, x: 30 + draw() * (SENTRY_W - 60) });
    } else {
      schedule.push({ at: t, kind, x: lane });
    }
    t += Math.max(900, 2200 - wave * 90) + draw() * 600;
  }
  return { schedule, seed: s };
}

export function initStarSentry(seed: number): SentryState {
  const { schedule, seed: s } = buildWave(1, seed >>> 0);
  return {
    phase: "play",
    score: 0,
    lives: START_LIVES,
    bombs: START_BOMBS,
    weapon: 1,
    x: SENTRY_W / 2,
    y: SENTRY_H - 40,
    invuln: 1200,
    fireIn: 0,
    wave: 1,
    waveTime: 0,
    schedule,
    waveBreak: 0,
    enemies: [],
    shots: [],
    enemyShots: [],
    items: [],
    chain: 0,
    chainTimer: 0,
    dying: 0,
    kills: 0,
    rngSeed: s,
  };
}

// ── Step ────────────────────────────────────────────────────────────────────
interface Mut {
  phase: SentryPhase;
  score: number;
  lives: number;
  bombs: number;
  weapon: number;
  x: number;
  y: number;
  invuln: number;
  fireIn: number;
  wave: number;
  waveTime: number;
  schedule: Spawn[];
  waveBreak: number;
  enemies: Enemy[];
  shots: Shot[];
  enemyShots: Shot[];
  items: Item[];
  chain: number;
  chainTimer: number;
  dying: number;
  kills: number;
  rngSeed: number;
  events: SentryEvent[];
}

function rand(m: Mut): number {
  const r = nextFloat(m.rngSeed);
  m.rngSeed = r.seed;
  return r.value;
}

function bulletSpeed(m: Mut): number {
  return Math.min(125, 72 + m.wave * 4);
}

function aimed(m: Mut, ex: number, ey: number, speed: number, spread = 0): Shot {
  const a = Math.atan2(m.y - ey, m.x - ex) + spread;
  return { x: ex, y: ey, vx: Math.cos(a) * speed, vy: Math.sin(a) * speed };
}

function ring(ex: number, ey: number, count: number, speed: number, offset: number): Shot[] {
  const out: Shot[] = [];
  for (let i = 0; i < count; i++) {
    const a = offset + (i / count) * Math.PI * 2;
    out.push({ x: ex, y: ey, vx: Math.cos(a) * speed, vy: Math.sin(a) * speed });
  }
  return out;
}

function spawnEnemy(m: Mut, sp: Spawn): void {
  const stats = ENEMY_STATS[sp.kind];
  const hp = sp.kind === "boss" ? stats.hp + m.wave * 24 : stats.hp + (sp.kind === "drone" ? 0 : Math.floor(m.wave / 6));
  m.enemies.push({
    kind: sp.kind,
    x: sp.x,
    y: sp.kind === "boss" ? -30 : -10,
    vx: 0,
    vy: 0,
    hp,
    maxHp: hp,
    age: 0,
    fireIn: sp.kind === "boss" ? 1800 : 700 + rand(m) * 1400,
    anchorX: sp.x,
    mode: 0,
    flash: 999,
  });
}

/** Move one enemy and maybe fire. Returns null when it leaves the field. */
function updateEnemy(m: Mut, e: Enemy): Enemy | null {
  const age = e.age + SENTRY_STEP_MS;
  let { x, y, vx, vy, fireIn, mode } = e;
  const shots: Shot[] = [];
  fireIn -= SENTRY_STEP_MS;
  const sp = bulletSpeed(m);
  switch (e.kind) {
    case "drone": {
      y += 42 * DT;
      x = e.anchorX + Math.sin(age / 340) * 26;
      if (fireIn <= 0) {
        if (m.wave >= 2 && y < SENTRY_H * 0.6) shots.push(aimed(m, x, y + 4, sp * 0.85));
        fireIn = 2600 + rand(m) * 1800;
      }
      break;
    }
    case "dart": {
      if (mode === 0) {
        y += 95 * DT;
        if (y >= 60 + (e.anchorX % 50)) {
          mode = 1;
          vx = 0;
          vy = 0;
        }
      } else if (mode < 600) {
        mode += SENTRY_STEP_MS; // hover, telegraphing the dash
        if (mode >= 600) {
          const a = Math.atan2(m.y - y, m.x - x);
          vx = Math.cos(a) * 175;
          vy = Math.sin(a) * 175;
          mode = 600;
        }
      } else {
        x += vx * DT;
        y += vy * DT;
      }
      break;
    }
    case "tank": {
      if (y < 78) y += 26 * DT;
      else {
        vx = vx === 0 ? 32 : vx;
        x += vx * DT;
        if (x < 24 || x > SENTRY_W - 24) vx = -vx;
        y += 3 * DT;
      }
      if (fireIn <= 0 && y > 20) {
        for (const spread of [-0.22, 0, 0.22]) shots.push(aimed(m, x, y + 8, sp, spread));
        fireIn = Math.max(1100, 1900 - m.wave * 40);
      }
      break;
    }
    case "spinner": {
      if (age < 9000) {
        if (y < 70) y += 40 * DT;
        x = e.anchorX + Math.sin(age / 900) * 40;
      } else {
        y -= 50 * DT;
      }
      if (fireIn <= 0 && age < 9000) {
        shots.push(...ring(x, y, 8, sp * 0.8, mode * 0.3));
        mode += 1;
        fireIn = 1350;
      }
      break;
    }
    case "boss": {
      if (y < 62) y += 30 * DT;
      else x = SENTRY_W / 2 + Math.sin(age / 1500) * 70;
      if (fireIn <= 0 && y >= 62) {
        const pattern = mode % 3;
        if (pattern === 0) {
          for (let i = -3; i <= 3; i++) shots.push(aimed(m, x, y + 16, sp, i * 0.14));
          fireIn = 900;
        } else if (pattern === 1) {
          shots.push(...ring(x, y, 16, sp * 0.75, (mode * Math.PI) / 16));
          fireIn = 1100;
        } else {
          // Spiral burst: several quick rings, each rotated.
          for (let k = 0; k < 3; k++) shots.push(...ring(x, y + 6, 6, sp * (0.7 + k * 0.12), mode * 0.4 + k * 0.35));
          fireIn = 1000;
        }
        mode += 1;
      }
      break;
    }
  }
  if (shots.length > 0) {
    m.enemyShots.push(...shots);
    m.events.push({ type: "enemy-fire", x, y });
  }
  if (y > SENTRY_H + 24 || y < -60 || x < -40 || x > SENTRY_W + 40) {
    if (!(e.kind === "boss" && y < 62)) return null;
  }
  return { ...e, x, y, vx, vy, age, fireIn, mode, flash: e.flash + SENTRY_STEP_MS };
}

function rollDrop(m: Mut, kind: EnemyKind, x: number, y: number): void {
  if (kind === "boss") {
    m.items.push({ x: x - 10, y, kind: "power", age: 0 }, { x: x + 10, y, kind: "bomb", age: 0 });
    if (m.lives < MAX_LIVES) m.items.push({ x, y: y - 8, kind: "life", age: 0 });
    return;
  }
  const big = kind === "tank" || kind === "spinner";
  const r = rand(m);
  if (r < (big ? 0.3 : 0.06)) m.items.push({ x, y, kind: "power", age: 0 });
  else if (r < (big ? 0.4 : 0.085)) m.items.push({ x, y, kind: "bomb", age: 0 });
}

function damage(m: Mut, i: number, amount: number): void {
  const e = m.enemies[i];
  if (!e) return;
  const hp = e.hp - amount;
  if (hp > 0) {
    m.enemies[i] = { ...e, hp, flash: 0 };
    m.events.push({ type: "hit", x: e.x, y: e.y });
    return;
  }
  m.enemies.splice(i, 1);
  m.chain = m.chainTimer > 0 ? m.chain + 1 : 1;
  m.chainTimer = CHAIN_WINDOW_MS;
  m.kills += 1;
  const points = ENEMY_STATS[e.kind].points * chainMultiplier(m.chain);
  m.score += points;
  m.events.push({ type: "kill", x: e.x, y: e.y, kind: e.kind, points, chain: m.chain });
  rollDrop(m, e.kind, e.x, e.y);
}

function fire(m: Mut): void {
  const make = (dx: number, angle: number): Shot => ({
    x: m.x + dx,
    y: m.y - 6,
    vx: Math.sin(angle) * SHOT_SPEED,
    vy: -Math.cos(angle) * SHOT_SPEED,
  });
  const w = m.weapon;
  if (w <= 1) m.shots.push(make(0, 0));
  else if (w === 2) m.shots.push(make(-3, 0), make(3, 0));
  else if (w === 3) m.shots.push(make(-3, 0), make(3, 0), make(-5, -0.2), make(5, 0.2));
  else m.shots.push(make(0, 0), make(-4, 0), make(4, 0), make(-6, -0.18), make(6, 0.18), make(-7, -0.36), make(7, 0.36));
  m.fireIn = FIRE_COOLDOWN_MS;
  m.events.push({ type: "shot", x: m.x, y: m.y });
}

function hitPlayer(m: Mut): void {
  m.lives -= 1;
  m.weapon = Math.max(1, m.weapon - 1);
  m.chain = 0;
  m.chainTimer = 0;
  m.invuln = INVULN_MS;
  // Mercy: clear nearby bullets so a hit never chains into another.
  m.enemyShots = m.enemyShots.filter((b) => Math.hypot(b.x - m.x, b.y - m.y) > 60);
  m.events.push({ type: "player-hit", x: m.x, y: m.y, lives: m.lives });
  if (m.lives <= 0) {
    m.phase = "dying";
    m.dying = DYING_MS;
  }
}

export function sentryStep(state: SentryState, input: SentryInput): SentryStep {
  if (state.phase === "over") return { state, events: [] };
  const m: Mut = {
    ...state,
    schedule: [...state.schedule],
    enemies: [...state.enemies],
    shots: [...state.shots],
    enemyShots: [...state.enemyShots],
    items: [...state.items],
    events: [],
  };

  if (m.phase === "dying") {
    m.dying -= SENTRY_STEP_MS;
    // The world keeps drifting behind the explosion.
    m.enemyShots = m.enemyShots
      .map((b) => ({ ...b, x: b.x + b.vx * DT, y: b.y + b.vy * DT }))
      .filter((b) => b.y > -10 && b.y < SENTRY_H + 10);
    if (m.dying <= 0) {
      m.phase = "over";
      m.events.push({ type: "over" });
    }
    return finish(m);
  }

  // ── Player movement ──
  if (input.target) {
    const dx = input.target.x - m.x;
    const dy = input.target.y - m.y;
    const dist = Math.hypot(dx, dy);
    const stepLen = Math.min(dist, POINTER_SPEED * DT);
    if (dist > 0.01) {
      m.x += (dx / dist) * stepLen;
      m.y += (dy / dist) * stepLen;
    }
  } else {
    const len = Math.hypot(input.dx, input.dy) || 1;
    m.x += (input.dx / len) * PLAYER_SPEED * DT * Math.min(1, Math.hypot(input.dx, input.dy));
    m.y += (input.dy / len) * PLAYER_SPEED * DT * Math.min(1, Math.hypot(input.dx, input.dy));
  }
  m.x = Math.max(8, Math.min(SENTRY_W - 8, m.x));
  m.y = Math.max(FIELD_TOP + 20, Math.min(FIELD_BOTTOM, m.y));
  m.invuln = Math.max(0, m.invuln - SENTRY_STEP_MS);
  m.chainTimer = Math.max(0, m.chainTimer - SENTRY_STEP_MS);
  if (m.chainTimer === 0) m.chain = 0;

  // ── Bomb ──
  if (input.bomb && m.bombs > 0) {
    m.bombs -= 1;
    m.enemyShots = [];
    m.invuln = Math.max(m.invuln, 900);
    m.events.push({ type: "bomb", x: m.x, y: m.y });
    for (let i = m.enemies.length - 1; i >= 0; i--) {
      const e = m.enemies[i];
      if (e && e.y > -8) damage(m, i, e.kind === "boss" ? BOMB_DAMAGE * 3 : BOMB_DAMAGE);
    }
  }

  // ── Fire ──
  m.fireIn -= SENTRY_STEP_MS;
  if (m.fireIn <= 0) fire(m);

  // ── Waves ──
  if (m.waveBreak > 0) {
    m.waveBreak -= SENTRY_STEP_MS;
    if (m.waveBreak <= 0) {
      m.waveBreak = 0;
      m.wave += 1;
      m.waveTime = 0;
      const built = buildWave(m.wave, m.rngSeed);
      m.schedule = built.schedule;
      m.rngSeed = built.seed;
      m.events.push({ type: "wave", wave: m.wave, boss: isBossWave(m.wave) });
    }
  } else {
    m.waveTime += SENTRY_STEP_MS;
    while (m.schedule.length > 0 && (m.schedule[0]?.at ?? Infinity) <= m.waveTime) {
      const sp = m.schedule.shift();
      if (sp) spawnEnemy(m, sp);
    }
  }

  // ── Enemies ──
  const enemies: Enemy[] = [];
  for (const e of m.enemies) {
    const next = updateEnemy(m, e);
    if (next) enemies.push(next);
  }
  m.enemies = enemies;

  // ── Player shots vs enemies ──
  const shots: Shot[] = [];
  for (const s of m.shots) {
    const x = s.x + s.vx * DT;
    const y = s.y + s.vy * DT;
    if (y < FIELD_TOP - 20 || x < -4 || x > SENTRY_W + 4) continue;
    const hit = m.enemies.findIndex((e) => {
      const r = ENEMY_STATS[e.kind].radius;
      return Math.abs(e.x - x) <= r && Math.abs(e.y - y) <= r + 3 && e.y > 0;
    });
    if (hit >= 0) {
      damage(m, hit, 1);
      continue;
    }
    shots.push({ ...s, x, y });
  }
  m.shots = shots;

  // ── Enemy shots + bodies vs player ──
  const enemyShots: Shot[] = [];
  let hit = false;
  for (const b of m.enemyShots) {
    const x = b.x + b.vx * DT;
    const y = b.y + b.vy * DT;
    if (y < -10 || y > SENTRY_H + 10 || x < -10 || x > SENTRY_W + 10) continue;
    if (!hit && m.invuln <= 0 && Math.hypot(x - m.x, y - m.y) <= PLAYER_HITBOX + 2) {
      hit = true;
      continue;
    }
    enemyShots.push({ ...b, x, y });
  }
  m.enemyShots = enemyShots;
  if (!hit && m.invuln <= 0) {
    hit = m.enemies.some((e) => Math.hypot(e.x - m.x, e.y - m.y) <= ENEMY_STATS[e.kind].radius + PLAYER_HITBOX);
  }
  if (hit) hitPlayer(m);

  // ── Items ──
  const items: Item[] = [];
  for (const it of m.items) {
    const y = it.y + 38 * DT;
    const x = it.x + Math.sin((it.age + SENTRY_STEP_MS) / 260) * 0.25;
    if (y > SENTRY_H + 8) continue;
    if (m.phase === "play" && Math.hypot(x - m.x, y - m.y) <= 11) {
      let maxed = false;
      if (it.kind === "power") {
        if (m.weapon >= MAX_WEAPON) {
          maxed = true;
          m.score += 1000;
        } else m.weapon += 1;
      } else if (it.kind === "bomb") {
        if (m.bombs >= MAX_BOMBS) {
          maxed = true;
          m.score += 500;
        } else m.bombs += 1;
      } else {
        m.lives = Math.min(MAX_LIVES, m.lives + 1);
      }
      m.events.push({ type: "pickup", kind: it.kind, x, y, maxed });
      continue;
    }
    items.push({ ...it, x, y, age: it.age + SENTRY_STEP_MS });
  }
  m.items = items;

  // ── Wave clear ──
  if (m.waveBreak === 0 && m.schedule.length === 0 && m.enemies.length === 0 && m.phase === "play") {
    const bonus = 300 * m.wave * (isBossWave(m.wave) ? 3 : 1);
    m.score += bonus;
    m.waveBreak = WAVE_BREAK_MS;
    m.events.push({ type: "wave-clear", wave: m.wave, bonus });
  }

  return finish(m);
}

function finish(m: Mut): SentryStep {
  const { events, ...rest } = m;
  return { state: rest, events };
}
