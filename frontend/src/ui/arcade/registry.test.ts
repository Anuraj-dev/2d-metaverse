import { describe, expect, it } from "vitest";
import { ARCADE_GAMES } from "@metaverse/shared";
import { ARCADE_CABINETS, cabinetFor, terminalHoldMs } from "./registry";

const HEX = /^#[0-9a-f]{6}$/i;

describe("arcade cabinet registry", () => {
  it("has exactly one entry per shared ARCADE_GAMES id", () => {
    expect(Object.keys(ARCADE_CABINETS).sort()).toEqual([...ARCADE_GAMES].sort());
    for (const game of ARCADE_GAMES) expect(cabinetFor(game).id).toBe(game);
  });

  it.each(ARCADE_GAMES)("%s carries complete attract + deck copy and a valid theme", (game) => {
    const c = ARCADE_CABINETS[game];
    expect(c.title.length).toBeGreaterThan(0);
    expect(c.tagline.length).toBeGreaterThan(0);
    expect(c.howTo.length).toBeGreaterThanOrEqual(2);
    expect(c.controls.length).toBeGreaterThanOrEqual(1);
    for (const v of Object.values(c.theme)) expect(v).toMatch(HEX);
    expect(c.terminalHoldMs).toBeGreaterThan(0);
  });

  it("drops the terminal hold under reduced motion", () => {
    expect(terminalHoldMs("snake", true)).toBe(0);
    expect(terminalHoldMs("snake", false)).toBe(ARCADE_CABINETS.snake.terminalHoldMs);
  });

  it.each(ARCADE_GAMES)("%s lazily loads a renderer component", async (game) => {
    const mod = await ARCADE_CABINETS[game].load();
    expect(typeof mod.default).toBe("function");
  });
});
