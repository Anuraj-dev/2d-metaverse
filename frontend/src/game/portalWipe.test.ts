import { describe, expect, it } from "vitest";
import { WIPE_CELL_MS, cellJitter, planWipe } from "./portalWipe";

describe("planWipe", () => {
  it("covers the whole viewport with whole cells", () => {
    const plan = planWipe(1000, 600, { x: 500, y: 300 }, 400, 40);
    expect(plan.cols * plan.cell).toBeGreaterThanOrEqual(1000);
    expect(plan.rows * plan.cell).toBeGreaterThanOrEqual(600);
    expect(plan.cells).toHaveLength(plan.cols * plan.rows);
  });

  it("starts at the origin and spreads outward", () => {
    const plan = planWipe(1000, 600, { x: 0, y: 0 }, 400, 40, 0);
    const first = plan.cells.find((c) => c.col === 0 && c.row === 0);
    const last = plan.cells.find((c) => c.col === plan.cols - 1 && c.row === plan.rows - 1);
    expect(first?.delay).toBeLessThan(20);
    expect(last?.delay).toBeGreaterThan(380);
    expect(plan.totalMs).toBe(Math.max(...plan.cells.map((c) => c.delay)) + WIPE_CELL_MS);
  });

  it("is deterministic", () => {
    const a = planWipe(800, 450, { x: 120, y: 90 }, 300);
    const b = planWipe(800, 450, { x: 120, y: 90 }, 300);
    expect(a).toEqual(b);
  });

  it("keeps the DOM cost bounded on huge screens", () => {
    const plan = planWipe(5120, 2880, { x: 0, y: 0 }, 400, 24);
    expect(plan.cells.length).toBeLessThanOrEqual(1200);
    expect(plan.cell).toBeGreaterThanOrEqual(24);
  });

  it("survives a zero-size viewport", () => {
    const plan = planWipe(0, 0, { x: 0, y: 0 }, 400);
    expect(plan.cells.length).toBe(1);
  });

  it("checkerboards the paper texture", () => {
    const plan = planWipe(200, 200, { x: 0, y: 0 }, 100, 40);
    expect(plan.cells.filter((c) => c.alt).length).toBeGreaterThan(0);
    expect(plan.cells.find((c) => c.col === 0 && c.row === 0)?.alt).toBe(false);
    expect(plan.cells.find((c) => c.col === 1 && c.row === 0)?.alt).toBe(true);
  });
});

describe("cellJitter", () => {
  it("stays in [0, 1] and varies", () => {
    const values = Array.from({ length: 50 }, (_, i) => cellJitter(i, i * 3));
    for (const v of values) {
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThanOrEqual(1);
    }
    expect(new Set(values.map((v) => v.toFixed(3))).size).toBeGreaterThan(30);
  });
});
