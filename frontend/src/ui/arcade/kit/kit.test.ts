import { describe, expect, it } from "vitest";
import { buttonForKey } from "./keymap";
import { clientToLogical, createArcadeInput } from "./useArcadeInput";

describe("cabinet keymap", () => {
  it.each([
    ["ArrowLeft", "left"],
    ["a", "left"],
    ["D", "right"],
    ["ArrowUp", "up"],
    ["s", "down"],
    [" ", "a"],
    ["Enter", "a"],
    ["z", "a"],
    ["x", "b"],
    ["Shift", "b"],
  ] as const)("maps %j to the %s button", (key, button) => {
    expect(buttonForKey(key)).toBe(button);
  });

  it.each(["m", "M", "f", "F", "Escape", "Tab"])("leaves %j to the overlay (mute/fullscreen/pause)", (key) => {
    expect(buttonForKey(key)).toBeNull();
  });
});

describe("clientToLogical", () => {
  const rect = { left: 100, top: 50, width: 600, height: 400 };
  it("removes the letterbox around a portrait game", () => {
    // 240x320 into 600x400 → scale 1.25, 150px side bars.
    expect(clientToLogical(100 + 150, 50, rect, 240, 320)).toEqual({ x: 0, y: 0, inside: true });
    expect(clientToLogical(100 + 300, 250, rect, 240, 320)).toEqual({ x: 120, y: 160, inside: true });
  });
  it("flags points in the side bars as outside", () => {
    expect(clientToLogical(110, 200, rect, 240, 320).inside).toBe(false);
  });
});

describe("createArcadeInput", () => {
  it("drains edge presses and taps but keeps held state", () => {
    const input = createArcadeInput(240, 320);
    input.state.pressed.add("a");
    input.state.held.add("left");
    input.state.taps = 2;
    input.state.tap = { x: 10, y: 20 };
    const edges = input.drain();
    expect([...edges.pressed]).toEqual(["a"]);
    expect(edges.taps).toBe(2);
    expect(edges.tap).toEqual({ x: 10, y: 20 });
    const again = input.drain();
    expect(again.pressed.size).toBe(0);
    expect(again.tap).toBeNull();
    expect(input.state.held.has("left")).toBe(true);
  });
});
