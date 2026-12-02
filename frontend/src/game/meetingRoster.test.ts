import { describe, expect, it } from "vitest";
import {
  TILE_TINTS,
  avatarScaleFor,
  peopleOrder,
  rosterChangeText,
  rosterChanges,
  tileTint,
} from "./meetingRoster";

const me = { id: "me", name: "Raja" };
const a = { id: "a", name: "aanya" };
const b = { id: "b", name: "Bob" };
const c = { id: "c", name: "Chen" };
const d = { id: "d", name: "Dee" };

describe("rosterChanges", () => {
  it.each([
    { name: "no change", prev: [me, a], next: [me, a], joined: [], left: [] },
    { name: "one joins", prev: [me, a], next: [me, a, b], joined: [b], left: [] },
    { name: "one leaves", prev: [me, a, b], next: [me, b], joined: [], left: [a] },
    { name: "swap", prev: [me, a], next: [me, b], joined: [b], left: [a] },
    { name: "self join is ignored", prev: [a], next: [a, me], joined: [], left: [] },
    { name: "self leave is ignored", prev: [me, a], next: [a], joined: [], left: [] },
    { name: "from empty", prev: [], next: [me, a, b], joined: [a, b], left: [] },
  ])("$name", ({ prev, next, joined, left }) => {
    expect(rosterChanges(prev, next, "me")).toEqual({ joined, left });
  });
});

describe("rosterChangeText", () => {
  it.each([
    { joined: [], left: [], text: null },
    { joined: [a], left: [], text: "aanya joined" },
    { joined: [a, b], left: [], text: "aanya and Bob joined" },
    { joined: [a, b, c], left: [], text: "aanya and 2 others joined" },
    { joined: [], left: [d], text: "Dee left" },
    { joined: [b], left: [d], text: "Bob joined, Dee left" },
  ])("$text", ({ joined, left, text }) => {
    expect(rosterChangeText({ joined, left })).toBe(text);
  });
});

describe("peopleOrder", () => {
  it("puts you first, then the admin, then everyone else alphabetically", () => {
    expect(peopleOrder([c, b, me, a], "me", "c").map((p) => p.id)).toEqual(["me", "c", "a", "b"]);
  });
  it("keeps you first when you are the admin", () => {
    expect(peopleOrder([b, me, a], "me", "me").map((p) => p.id)).toEqual(["me", "a", "b"]);
  });
  it("sorts case-insensitively with no admin", () => {
    expect(peopleOrder([b, a], "zz", null).map((p) => p.name)).toEqual(["aanya", "Bob"]);
  });
  it("does not mutate its input", () => {
    const input = [b, a];
    peopleOrder(input, "me", null);
    expect(input).toEqual([b, a]);
  });
});

describe("tileTint", () => {
  it("is deterministic and from the palette", () => {
    for (const id of ["me", "a", "player-123", ""]) {
      expect(tileTint(id)).toBe(tileTint(id));
      expect(TILE_TINTS).toContain(tileTint(id));
    }
  });
  it("spreads ids across several tints", () => {
    const tints = new Set(Array.from({ length: 40 }, (_, i) => tileTint(`p${i}`)));
    expect(tints.size).toBeGreaterThan(3);
  });
});

describe("avatarScaleFor", () => {
  it.each([
    [0, 3],
    [Number.NaN, 3],
    [-10, 3],
    [100, 2],
    [192, 3],
    [256, 4],
    [400, 6],
    [2000, 8],
  ])("height %d → scale %d", (h, scale) => {
    expect(avatarScaleFor(h)).toBe(scale);
  });
});

describe("peopleOrder with raised hands", () => {
  it("lists raised hands right after you, in raise order, ahead of the admin", () => {
    expect(peopleOrder([a, b, c, d, me], "me", "a", ["d", "b"]).map((p) => p.id)).toEqual(["me", "d", "b", "a", "c"]);
  });
  it("your own raised hand still keeps you first", () => {
    expect(peopleOrder([b, me], "me", null, ["me", "b"]).map((p) => p.id)).toEqual(["me", "b"]);
  });
});
