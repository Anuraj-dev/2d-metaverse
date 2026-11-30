import { describe, expect, it } from "vitest";
import { meetingReadiness, nameList, readinessKey, type ReadinessPlayer } from "./meetingReadiness";

const me: ReadinessPlayer = { id: "me", name: "You", self: true, zone: "3" };
const p = (id: string, zone = "3"): ReadinessPlayer => ({ id, name: id.toUpperCase(), self: false, zone });

describe("meetingReadiness", () => {
  it.each([
    { name: "not seated in a room", roomId: null, players: [me], seated: [], out: { kind: "hidden" } },
    { name: "alone in the room", roomId: "3", players: [me], seated: [], out: { kind: "alone", standing: [] } },
    {
      name: "only you seated, others standing",
      roomId: "3",
      players: [me, p("b"), p("a")],
      seated: [],
      out: { kind: "alone", standing: ["A", "B"] },
    },
    {
      name: "two seated, one standing inside",
      roomId: "3",
      players: [me, p("a"), p("d")],
      seated: ["a"],
      out: { kind: "waiting", seated: 2, total: 3, standing: ["D"] },
    },
    {
      name: "people outside the room (door, other rooms, outdoors) never block",
      roomId: "3",
      players: [me, p("a"), p("x", "outdoor"), p("y", "2")],
      seated: ["a"],
      out: { kind: "ready", seated: 2 },
    },
    {
      name: "a large room, everyone seated",
      roomId: "3",
      players: [me, ...Array.from({ length: 11 }, (_, i) => p(`p${i}`))],
      seated: Array.from({ length: 11 }, (_, i) => `p${i}`),
      out: { kind: "ready", seated: 12 },
    },
  ])("$name", ({ roomId, players, seated, out }) => {
    expect(meetingReadiness({ roomId, players, seatedIds: new Set(seated) })).toEqual(out);
  });
});

describe("readinessKey", () => {
  it("differs when the blocker list changes and matches when it doesn't", () => {
    const a = readinessKey({ kind: "waiting", seated: 2, total: 3, standing: ["D"] });
    expect(a).toBe(readinessKey({ kind: "waiting", seated: 2, total: 3, standing: ["D"] }));
    expect(a).not.toBe(readinessKey({ kind: "waiting", seated: 2, total: 3, standing: ["E"] }));
    expect(readinessKey({ kind: "hidden" })).not.toBe(readinessKey({ kind: "ready", seated: 2 }));
  });
});

describe("nameList", () => {
  it.each([
    [[], ""],
    [["Diego"], "Diego"],
    [["Diego", "Mei"], "Diego and Mei"],
    [["A", "B", "C"], "A, B and C"],
    [["A", "B", "C", "D"], "A, B and 2 others"],
  ])("%j → %s", (names, out) => {
    expect(nameList(names)).toBe(out);
  });
});
