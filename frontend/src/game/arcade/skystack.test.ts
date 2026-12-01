import { describe, expect, it } from "vitest";
import {
  BASE_W,
  PERFECT_POINTS,
  PERFECT_TOLERANCE,
  REGROW_FROM_COMBO,
  REGROW_PX,
  SLAB_POINTS,
  STACK_STEP_MS,
  initSkyStack,
  slideSpeed,
  stackHeight,
  stackStep,
  type StackEvent,
  type StackState,
} from "./skystack";

/** A state whose sliding slab sits `offset` px right of the tower top. */
function aligned(offset: number, extra: Partial<StackState> = {}): StackState {
  const s = initSkyStack(3);
  const top = s.tower[s.tower.length - 1];
  if (!top) throw new Error("tower has a base");
  return { ...s, current: { x: top.x + offset, w: top.w }, ...extra };
}

describe("sky stack — sliding", () => {
  it("starts with a base slab and a slab sliding in from the side", () => {
    const s = initSkyStack(1);
    expect(s.phase).toBe("play");
    expect(s.tower).toHaveLength(1);
    expect(stackHeight(s)).toBe(0);
    expect(s.current.w).toBe(BASE_W);
  });

  it("slides and bounces between the margins", () => {
    let s = initSkyStack(1);
    const xs: number[] = [];
    for (let i = 0; i < 1200; i++) {
      s = stackStep(s, false).state;
      xs.push(s.current.x);
    }
    expect(Math.max(...xs) - Math.min(...xs)).toBeGreaterThan(150);
    expect(s.phase).toBe("play");
  });

  it("speeds up with height, capped", () => {
    expect(slideSpeed(20)).toBeGreaterThan(slideSpeed(1));
    expect(slideSpeed(10_000)).toBe(slideSpeed(100_000));
  });
});

describe("sky stack — dropping", () => {
  it.each([0, PERFECT_TOLERANCE, -PERFECT_TOLERANCE])("a drop %spx off is PERFECT: no slice, full width", (offset) => {
    const r = stackStep(aligned(offset), true);
    const top = r.state.tower[r.state.tower.length - 1];
    expect(top?.w).toBe(BASE_W);
    expect(r.state.combo).toBe(1);
    expect(r.state.score).toBe(SLAB_POINTS + PERFECT_POINTS);
    expect(r.events).toContainEqual(expect.objectContaining({ type: "perfect", combo: 1, grew: false }));
  });

  it.each([12, -20, 60])("a drop %spx off slices the overhang into debris", (offset) => {
    const r = stackStep(aligned(offset), true);
    const top = r.state.tower[r.state.tower.length - 1];
    expect(top?.w).toBeCloseTo(BASE_W - Math.abs(offset));
    expect(r.state.combo).toBe(0);
    expect(r.state.debris).toHaveLength(1);
    expect(r.state.debris[0]?.w).toBeCloseTo(Math.abs(offset));
    const place = r.events.find((e): e is Extract<StackEvent, { type: "place" }> => e.type === "place");
    expect(place?.cut).toBeCloseTo(Math.abs(offset));
  });

  it("regrows the slab from the third perfect in a row", () => {
    const s = aligned(0, { combo: REGROW_FROM_COMBO - 1 });
    const narrow = { ...s, tower: [{ x: 70, w: 80 }], current: { x: 70, w: 80 } };
    const r = stackStep(narrow, true);
    const top = r.state.tower[r.state.tower.length - 1];
    expect(top?.w).toBe(80 + REGROW_PX);
    expect(top?.x).toBe(70 - REGROW_PX / 2);
    expect(r.events).toContainEqual(expect.objectContaining({ type: "perfect", grew: true }));
  });

  it("never regrows past the base width", () => {
    const r = stackStep(aligned(0, { combo: 9 }), true);
    expect(r.state.tower[r.state.tower.length - 1]?.w).toBe(BASE_W);
  });

  it("missing the tower tumbles the slab, then ends the run", () => {
    const r = stackStep(aligned(BASE_W + 5), true);
    expect(r.state.phase).toBe("falling");
    expect(r.events).toContainEqual(expect.objectContaining({ type: "miss" }));
    let s = r.state;
    const events: StackEvent[] = [];
    for (let i = 0; i < Math.ceil(1200 / STACK_STEP_MS); i++) {
      const n = stackStep(s, true);
      s = n.state;
      events.push(...n.events);
    }
    expect(s.phase).toBe("over");
    expect(events).toContainEqual({ type: "over" });
    expect(stackStep(s, true).state).toBe(s);
  });
});

describe("sky stack — determinism", () => {
  it("builds the same tower from the same seed and drop timings", () => {
    const play = (seed: number) => {
      let s = initSkyStack(seed);
      for (let i = 0; i < 8000 && s.phase === "play"; i++) s = stackStep(s, i % 157 === 0 && i > 0).state;
      return s;
    };
    expect(play(11)).toEqual(play(11));
  });
});
