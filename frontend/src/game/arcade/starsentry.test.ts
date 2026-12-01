import { describe, expect, it } from "vitest";
import {
  BOSS_EVERY,
  CHAIN_PER_MULT,
  ENEMY_STATS,
  MAX_BOMBS,
  MAX_MULT,
  MAX_WEAPON,
  SENTRY_STEP_MS,
  SENTRY_W,
  START_BOMBS,
  START_LIVES,
  buildWave,
  chainMultiplier,
  initStarSentry,
  isBossWave,
  sentryStep,
  type Enemy,
  type EnemyKind,
  type SentryEvent,
  type SentryInput,
  type SentryState,
} from "./starsentry";

const IDLE: SentryInput = { dx: 0, dy: 0, target: null, bomb: false };

function run(state: SentryState, steps: number, input: SentryInput | ((i: number) => SentryInput) = IDLE) {
  let s = state;
  const events: SentryEvent[] = [];
  for (let i = 0; i < steps; i++) {
    const r = sentryStep(s, typeof input === "function" ? input(i) : input);
    s = r.state;
    events.push(...r.events);
  }
  return { state: s, events };
}

function enemy(kind: EnemyKind, x: number, y: number, hp = ENEMY_STATS[kind].hp): Enemy {
  return { kind, x, y, vx: 0, vy: 0, hp, maxHp: hp, age: 0, fireIn: 99_999, anchorX: x, mode: 0, flash: 999 };
}

/** A quiet field: no schedule, no invulnerability, given enemies. */
function field(enemies: Enemy[], extra: Partial<SentryState> = {}): SentryState {
  return { ...initStarSentry(5), schedule: [], invuln: 0, enemies, ...extra };
}

describe("star sentry — waves", () => {
  it("starts on wave 1 with lives, bombs and a scheduled formation", () => {
    const s = initStarSentry(1);
    expect(s.wave).toBe(1);
    expect(s.lives).toBe(START_LIVES);
    expect(s.bombs).toBe(START_BOMBS);
    expect(s.weapon).toBe(1);
    expect(s.schedule.length).toBeGreaterThan(3);
  });

  it("only spawns drones on wave 1 and adds kinds as waves climb", () => {
    expect(new Set(buildWave(1, 9).schedule.map((s) => s.kind))).toEqual(new Set(["drone"]));
    const kinds = new Set<EnemyKind>();
    for (let seed = 1; seed < 40; seed++) for (const sp of buildWave(6, seed).schedule) kinds.add(sp.kind);
    expect(kinds).toEqual(new Set(["drone", "dart", "tank", "spinner"]));
  });

  it("makes every fifth wave a boss wave", () => {
    expect(isBossWave(BOSS_EVERY)).toBe(true);
    expect(isBossWave(BOSS_EVERY + 1)).toBe(false);
    expect(buildWave(BOSS_EVERY, 3).schedule.some((s) => s.kind === "boss")).toBe(true);
  });

  it("spawns scheduled enemies as the wave clock passes them", () => {
    const s = { ...initStarSentry(2), schedule: [{ at: 50, kind: "drone" as const, x: 100 }] };
    expect(run(s, Math.ceil(60 / SENTRY_STEP_MS)).state.enemies).toHaveLength(1);
  });

  it("clears the wave once the field is empty, then starts the next one", () => {
    const r = sentryStep(field([]), IDLE);
    const clear = r.events.find((e) => e.type === "wave-clear");
    expect(clear).toMatchObject({ wave: 1 });
    expect(r.state.score).toBeGreaterThan(0);
    const next = run(r.state, Math.ceil(2300 / SENTRY_STEP_MS));
    expect(next.state.wave).toBe(2);
    expect(next.events).toContainEqual({ type: "wave", wave: 2, boss: false });
  });
});

describe("star sentry — combat", () => {
  it("auto-fires without input", () => {
    const r = sentryStep(field([enemy("tank", 20, 40)]), IDLE);
    expect(r.state.shots.length).toBeGreaterThan(0);
    expect(r.events.some((e) => e.type === "shot")).toBe(true);
  });

  it.each([
    [1, 1],
    [2, 2],
    [3, 4],
    [4, 7],
  ])("weapon level %i fires %i shots per volley", (weapon, count) => {
    const r = sentryStep(field([enemy("tank", 20, 40)], { weapon }), IDLE);
    expect(r.state.shots).toHaveLength(count);
  });

  it("kills an enemy its shots reach and scores it", () => {
    // A dart hovers (telegraphing its dash) once it reaches its lane: a still target.
    const s = field([enemy("dart", SENTRY_W / 2, 200, 1)], { y: 260, x: SENTRY_W / 2 });
    const r = run(s, 30);
    const kill = r.events.find((e) => e.type === "kill");
    expect(kill).toMatchObject({ kind: "dart", chain: 1 });
    expect(r.state.kills).toBe(1);
  });

  it("chains kills into a capped multiplier", () => {
    expect(chainMultiplier(0)).toBe(1);
    expect(chainMultiplier(CHAIN_PER_MULT)).toBe(2);
    expect(chainMultiplier(10_000)).toBe(MAX_MULT);
  });

  it("a NOVA bomb wipes enemy fire and blasts every enemy", () => {
    const s = field([enemy("drone", 40, 60), enemy("dart", 120, 80), enemy("tank", 200, 90, 30)], {
      enemyShots: [{ x: 10, y: 10, vx: 0, vy: 50 }],
    });
    const r = sentryStep(s, { ...IDLE, bomb: true });
    expect(r.state.bombs).toBe(START_BOMBS - 1);
    expect(r.state.enemyShots).toHaveLength(0);
    expect(r.state.enemies.map((e) => e.kind)).toEqual(["tank"]);
    expect(r.events.some((e) => e.type === "bomb")).toBe(true);
  });

  it("does nothing on bomb with none left", () => {
    const r = sentryStep(field([enemy("drone", 40, 60)], { bombs: 0 }), { ...IDLE, bomb: true });
    expect(r.state.enemies).toHaveLength(1);
  });
});

describe("star sentry — player", () => {
  it("is hit by a bullet, loses a life + a weapon level and turns invulnerable", () => {
    const s = field([enemy("tank", 10, 40)], { weapon: 3, enemyShots: [{ x: SENTRY_W / 2, y: 279, vx: 0, vy: 60 }] });
    const r = sentryStep(s, IDLE);
    expect(r.state.lives).toBe(START_LIVES - 1);
    expect(r.state.weapon).toBe(2);
    expect(r.state.invuln).toBeGreaterThan(0);
    expect(r.events.some((e) => e.type === "player-hit")).toBe(true);
  });

  it("ignores hits while invulnerable", () => {
    const s = field([enemy("tank", 10, 40)], { invuln: 500, enemyShots: [{ x: SENTRY_W / 2, y: 279, vx: 0, vy: 60 }] });
    expect(sentryStep(s, IDLE).state.lives).toBe(START_LIVES);
  });

  it("dies on the last life, plays out the explosion, then is over for good", () => {
    const s = field([enemy("tank", 10, 40)], { lives: 1, enemyShots: [{ x: SENTRY_W / 2, y: 279, vx: 0, vy: 60 }] });
    const dying = sentryStep(s, IDLE).state;
    expect(dying.phase).toBe("dying");
    const done = run(dying, Math.ceil(1200 / SENTRY_STEP_MS));
    expect(done.state.phase).toBe("over");
    expect(done.events).toContainEqual({ type: "over" });
    expect(sentryStep(done.state, { ...IDLE, bomb: true }).state).toBe(done.state);
  });

  it("collects power, bomb and life capsules (with caps)", () => {
    const at = (kind: "power" | "bomb" | "life") => ({ x: SENTRY_W / 2, y: 278, kind, age: 0 });
    const base = field([enemy("tank", 10, 40)]);
    expect(sentryStep({ ...base, items: [at("power")] }, IDLE).state.weapon).toBe(2);
    expect(sentryStep({ ...base, items: [at("bomb")] }, IDLE).state.bombs).toBe(START_BOMBS + 1);
    expect(sentryStep({ ...base, items: [at("life")] }, IDLE).state.lives).toBe(START_LIVES + 1);
    const maxed = sentryStep({ ...base, weapon: MAX_WEAPON, bombs: MAX_BOMBS, items: [at("power")] }, IDLE);
    expect(maxed.state.weapon).toBe(MAX_WEAPON);
    expect(maxed.events).toContainEqual(expect.objectContaining({ type: "pickup", maxed: true }));
  });

  it("steers toward a pointer target and stays inside the field", () => {
    const r = run(field([enemy("tank", 10, 40)]), 400, { ...IDLE, target: { x: 9999, y: -9999 } });
    expect(r.state.x).toBe(SENTRY_W - 8);
    expect(r.state.y).toBeGreaterThan(30);
  });
});

describe("star sentry — determinism", () => {
  it("replays identically from the same seed and input script", () => {
    const script = (i: number): SentryInput => ({
      dx: Math.sin(i / 50),
      dy: Math.cos(i / 70) * 0.5,
      target: null,
      bomb: i % 1500 === 700,
    });
    const play = (seed: number) => run(initStarSentry(seed), 6000, script).state;
    expect(play(77)).toEqual(play(77));
  });
});
