import { describe, expect, it } from "vitest";
import {
  BALL_R,
  BRICK_H,
  BRICK_STEP_MS,
  BRICK_W,
  LEVELS,
  MAX_LIVES,
  MAX_MULT,
  PADDLE_BASE_W,
  PADDLE_Y,
  START_LIVES,
  brickRect,
  brickStep,
  buildLevel,
  comboMultiplier,
  initBrickBlitz,
  type Brick,
  type BrickEvent,
  type BrickInput,
  type BrickState,
} from "./brickblitz";

const IDLE: BrickInput = { left: false, right: false, pointerX: null, fire: false, launch: false };

function run(state: BrickState, steps: number, input: BrickInput = IDLE): { state: BrickState; events: BrickEvent[] } {
  let s = state;
  const events: BrickEvent[] = [];
  for (let i = 0; i < steps; i++) {
    const r = brickStep(s, input);
    s = r.state;
    events.push(...r.events);
  }
  return { state: s, events };
}

/** A live state with a custom wall and one ball. */
function playing(bricks: Brick[], ball: { x: number; y: number; vx: number; vy: number }): BrickState {
  const base = initBrickBlitz(7);
  return { ...base, phase: "play", bricks, balls: [ball] };
}

const brick = (col: number, row: number, kind: Brick["kind"] = "normal", hp = 1): Brick => ({
  col,
  row,
  kind,
  hp,
  maxHp: hp,
});

describe("brick blitz — setup", () => {
  it("starts serving level 1 with full lives and a centred paddle", () => {
    const s = initBrickBlitz(1);
    expect(s.phase).toBe("serve");
    expect(s.level).toBe(1);
    expect(s.lives).toBe(START_LIVES);
    expect(s.paddleX).toBe(BRICK_W / 2);
    expect(s.paddleW).toBe(PADDLE_BASE_W);
    expect(s.bricks.length).toBeGreaterThan(40);
  });

  it.each([
    ["S", "steel", 1],
    ["G", "gold", 1],
    ["B", "bomb", 1],
    ["3", "normal", 3],
  ] as const)("parses layout glyph %s as a %s brick", (glyph, kind, hp) => {
    const found = LEVELS.flatMap((layout, li) =>
      layout.flatMap((line, row) =>
        [...line].flatMap((ch, col) => (ch === glyph ? [{ li, row, col }] : []))
      )
    );
    const first = found[0];
    expect(first).toBeDefined();
    if (!first) return;
    const b = buildLevel(first.li + 1).find((x) => x.row === first.row && x.col === first.col);
    expect(b?.kind).toBe(kind);
    expect(b?.hp).toBe(hp);
  });

  it("toughens normal bricks once the layouts loop", () => {
    const first = buildLevel(1).filter((b) => b.kind === "normal");
    const looped = buildLevel(1 + LEVELS.length).filter((b) => b.kind === "normal");
    expect(looped.length).toBe(first.length);
    expect(looped.every((b, i) => b.hp === Math.min(4, (first[i]?.hp ?? 0) + 1))).toBe(true);
  });
});

describe("brick blitz — serve + paddle", () => {
  it("keeps the ball glued to the paddle until launch", () => {
    const r = run(initBrickBlitz(3), 30, { ...IDLE, right: true });
    expect(r.state.phase).toBe("serve");
    expect(r.state.balls[0]?.x).toBeCloseTo(r.state.paddleX);
  });

  it("launches upward on the launch edge", () => {
    const r = brickStep(initBrickBlitz(3), { ...IDLE, launch: true });
    expect(r.state.phase).toBe("play");
    expect(r.events).toContainEqual({ type: "launch" });
    expect(r.state.balls[0]?.vy).toBeLessThan(0);
  });

  it("auto-launches after an idle serve", () => {
    const r = run(initBrickBlitz(3), Math.ceil(3600 / BRICK_STEP_MS));
    expect(r.state.phase).toBe("play");
  });

  it("clamps the paddle inside the playfield", () => {
    expect(run(initBrickBlitz(1), 400, { ...IDLE, left: true }).state.paddleX).toBe(PADDLE_BASE_W / 2);
    expect(run(initBrickBlitz(1), 400, { ...IDLE, right: true }).state.paddleX).toBe(BRICK_W - PADDLE_BASE_W / 2);
    expect(brickStep(initBrickBlitz(1), { ...IDLE, pointerX: 9999 }).state.paddleX).toBe(BRICK_W - PADDLE_BASE_W / 2);
  });
});

describe("brick blitz — ball physics", () => {
  it("bounces off the paddle, angled by where it lands, and resets the combo", () => {
    const s = { ...playing([brick(0, 0)], { x: BRICK_W / 2 + 15, y: PADDLE_Y - BALL_R - 0.5, vx: 0, vy: 150 }), combo: 5 };
    const r = brickStep(s, IDLE);
    expect(r.events.some((e) => e.type === "bounce" && e.surface === "paddle")).toBe(true);
    expect(r.state.balls[0]?.vy).toBeLessThan(0);
    expect(r.state.balls[0]?.vx).toBeGreaterThan(0);
    expect(r.state.combo).toBe(0);
  });

  it("reflects off the side walls", () => {
    const r = brickStep(playing([brick(0, 0)], { x: BRICK_W - BALL_R - 0.2, y: 200, vx: 150, vy: -60 }), IDLE);
    expect(r.state.balls[0]?.vx).toBeLessThan(0);
  });

  it("never lets the ball travel nearly horizontally", () => {
    const r = brickStep(playing([brick(0, 0)], { x: 120, y: 200, vx: 150, vy: 0.01 }), IDLE);
    const b = r.state.balls[0];
    expect(b).toBeDefined();
    if (!b) return;
    expect(Math.abs(b.vy) / Math.hypot(b.vx, b.vy)).toBeGreaterThanOrEqual(0.27);
  });
});

describe("brick blitz — bricks", () => {
  /** Ball parked just below a brick, moving up into it. */
  function into(target: Brick, others: Brick[] = []): BrickState {
    const r = brickRect(target);
    return playing([target, ...others], { x: r.x + r.w / 2, y: r.y + r.h + BALL_R + 0.5, vx: 0, vy: -150 });
  }

  it("breaks a 1-hp brick, scores it and bounces the ball", () => {
    const r = brickStep(into(brick(5, 3), [brick(0, 0)]), IDLE);
    expect(r.state.bricks).toHaveLength(1);
    expect(r.state.score).toBe(10);
    expect(r.state.balls[0]?.vy).toBeGreaterThan(0);
    expect(r.events.find((e) => e.type === "break")).toMatchObject({ points: 10, combo: 1 });
  });

  it("chips a tough brick before breaking it", () => {
    const r = brickStep(into(brick(5, 3, "normal", 3), [brick(0, 0)]), IDLE);
    expect(r.state.bricks[0]?.hp).toBe(2);
    expect(r.events.some((e) => e.type === "hit")).toBe(true);
  });

  it("never breaks steel", () => {
    const r = brickStep(into(brick(5, 3, "steel"), [brick(0, 0)]), IDLE);
    expect(r.state.bricks).toHaveLength(2);
    expect(r.events.some((e) => e.type === "bounce" && e.surface === "steel")).toBe(true);
  });

  it("detonates a bomb's neighbourhood", () => {
    const r = brickStep(into(brick(5, 3, "bomb"), [brick(4, 3), brick(6, 2), brick(5, 4, "normal", 3), brick(0, 0)]), IDLE);
    expect(r.events.some((e) => e.type === "explode")).toBe(true);
    expect(r.state.bricks.map((b) => `${b.col},${b.row}`)).toEqual(["0,0"]);
  });

  it("multiplies points by the combo", () => {
    expect(comboMultiplier(0)).toBe(1);
    expect(comboMultiplier(4)).toBe(2);
    expect(comboMultiplier(999)).toBe(MAX_MULT);
    const r = brickStep({ ...into(brick(5, 3), [brick(0, 0)]), combo: 7 }, IDLE);
    expect(r.state.score).toBe(10 * comboMultiplier(8));
  });

  it("always drops a capsule from gold", () => {
    const r = brickStep(into(brick(5, 3, "gold"), [brick(0, 0)]), IDLE);
    expect(r.state.capsules).toHaveLength(1);
    expect(r.events.some((e) => e.type === "drop")).toBe(true);
  });
});

describe("brick blitz — capsules", () => {
  function catching(kind: BrickState["capsules"][number]["kind"], extra: Partial<BrickState> = {}): BrickState {
    const base = playing([brick(0, 0)], { x: 30, y: 100, vx: 80, vy: -120 });
    return { ...base, capsules: [{ x: base.paddleX, y: PADDLE_Y - 2, kind }], ...extra };
  }

  it.each(["wide", "slow", "laser", "mega"] as const)("starts the %s timer", (kind) => {
    const r = brickStep(catching(kind), IDLE);
    expect(r.state.timers[kind]).toBeGreaterThan(0);
    expect(r.events).toContainEqual(expect.objectContaining({ type: "catch", kind }));
  });

  it("splits every ball into three on MULTI", () => {
    expect(brickStep(catching("multi"), IDLE).state.balls).toHaveLength(3);
  });

  it("adds a life on +1UP, capped", () => {
    expect(brickStep(catching("life"), IDLE).state.lives).toBe(START_LIVES + 1);
    expect(brickStep(catching("life", { lives: MAX_LIVES }), IDLE).state.lives).toBe(MAX_LIVES);
  });

  it("fires laser bolts only while LASER is live and fire is held", () => {
    const base = playing([brick(0, 0)], { x: 30, y: 100, vx: 80, vy: -120 });
    expect(brickStep(base, { ...IDLE, fire: true }).state.bolts).toHaveLength(0);
    const armed = { ...base, timers: { ...base.timers, laser: 5000 } };
    const r = brickStep(armed, { ...IDLE, fire: true });
    expect(r.state.bolts).toHaveLength(2);
    expect(r.events.some((e) => e.type === "laser")).toBe(true);
  });
});

describe("brick blitz — lives + levels", () => {
  it("loses a life when the last ball drops, then re-serves", () => {
    const r = brickStep(playing([brick(0, 0)], { x: 20, y: BRICK_H + 10, vx: 0, vy: 150 }), IDLE);
    expect(r.state.lives).toBe(START_LIVES - 1);
    expect(r.state.phase).toBe("serve");
    expect(r.events).toContainEqual({ type: "life-lost", lives: START_LIVES - 1 });
  });

  it("ends the run on the last life and then ignores input", () => {
    const s = { ...playing([brick(0, 0)], { x: 20, y: BRICK_H + 10, vx: 0, vy: 150 }), lives: 1 };
    const r = brickStep(s, IDLE);
    expect(r.state.phase).toBe("over");
    expect(r.events).toContainEqual({ type: "over" });
    expect(brickStep(r.state, { ...IDLE, launch: true }).state).toBe(r.state);
  });

  it("clears the level when only steel remains, banks a bonus and builds the next wall", () => {
    const target = brick(5, 3);
    const r0 = brickRect(target);
    const s = playing([target, brick(0, 0, "steel")], { x: r0.x + r0.w / 2, y: r0.y + r0.h + BALL_R + 0.5, vx: 0, vy: -150 });
    const r = brickStep(s, IDLE);
    expect(r.state.phase).toBe("clear");
    const clear = r.events.find((e) => e.type === "clear");
    expect(clear).toMatchObject({ level: 1 });
    const next = run(r.state, Math.ceil(1700 / BRICK_STEP_MS));
    expect(next.state.level).toBe(2);
    expect(next.state.phase).toBe("serve");
    expect(next.state.bricks.length).toBe(buildLevel(2).length);
  });
});

describe("brick blitz — determinism", () => {
  it("replays identically from the same seed and input script", () => {
    const script = (i: number): BrickInput => ({
      left: i % 90 < 30,
      right: i % 90 > 60,
      pointerX: null,
      fire: true,
      launch: i === 5,
    });
    const play = (seed: number) => {
      let s = initBrickBlitz(seed);
      for (let i = 0; i < 3000; i++) s = brickStep(s, script(i)).state;
      return s;
    };
    expect(play(42)).toEqual(play(42));
  });
});
