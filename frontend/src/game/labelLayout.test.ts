import { describe, expect, it } from "vitest";
import { LABEL_HEIGHT, layoutLabels } from "./labelLayout";

const row = LABEL_HEIGHT + 1;

describe("layoutLabels", () => {
  it("leaves far-apart labels where they are", () => {
    const out = layoutLabels([
      { id: "a", x: 0, y: 100, width: 30 },
      { id: "b", x: 200, y: 100, width: 30 },
    ]);
    expect([out.get("a"), out.get("b")]).toEqual([-0, -0]);
  });

  it("lifts the label of the player further back when two overlap", () => {
    const out = layoutLabels([
      { id: "back", x: 10, y: 96, width: 40 },
      { id: "front", x: 0, y: 100, width: 40 },
    ]);
    expect(out.get("front")).toBe(-0);
    expect(out.get("back")).toBe(-row);
  });

  it("stacks a crowd into rows without overlap", () => {
    const out = layoutLabels([
      { id: "a", x: 0, y: 100, width: 40 },
      { id: "b", x: 4, y: 99, width: 40 },
      { id: "c", x: 8, y: 98, width: 40 },
    ]);
    expect([out.get("a"), out.get("b"), out.get("c")]).toEqual([-0, -row, -2 * row]);
  });

  it("caps how high a label can be pushed", () => {
    const labels = Array.from({ length: 10 }, (_, i) => ({ id: `p${i}`, x: 0, y: 100 - i, width: 40 }));
    const lifts = [...layoutLabels(labels).values()];
    expect(Math.min(...lifts)).toBe(-4 * row);
  });

  it("is deterministic for equal depths", () => {
    const labels = [
      { id: "b", x: 0, y: 100, width: 40 },
      { id: "a", x: 0, y: 100, width: 40 },
    ];
    const out = layoutLabels(labels);
    expect(out.get("a")).toBe(-0);
    expect(out.get("b")).toBe(-row);
  });
});
