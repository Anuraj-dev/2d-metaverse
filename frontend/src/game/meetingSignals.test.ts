import { describe, expect, it } from "vitest";
import type { MeetingSignalMessage } from "@metaverse/shared";
import {
  EMPTY_SIGNALS,
  MAX_BURSTS,
  applySignal,
  expireBurst,
  handPosition,
  latestBurstById,
  nextSignalSupport,
  nextSpotlight,
  pruneSignals,
  speakingSummary,
  type MeetingSignalsState,
  type SignalSupport,
  type SignalSupportEvent,
} from "./meetingSignals";

const hand = (id: string, raised: boolean): MeetingSignalMessage => ({
  roomId: "1",
  id,
  name: id.toUpperCase(),
  signal: { kind: "hand", raised },
});
const react = (id: string, reaction: "heart" | "party" = "heart"): MeetingSignalMessage => ({
  roomId: "1",
  id,
  name: id.toUpperCase(),
  signal: { kind: "reaction", reaction },
});

function fold(msgs: MeetingSignalMessage[], s: MeetingSignalsState = EMPTY_SIGNALS): MeetingSignalsState {
  return msgs.reduce(applySignal, s);
}

describe("hands", () => {
  it("queues raised hands in raise order", () => {
    const s = fold([hand("a", true), hand("b", true), hand("c", true)]);
    expect(s.hands.map((h) => h.id)).toEqual(["a", "b", "c"]);
    expect(handPosition(s, "b")).toBe(2);
    expect(handPosition(s, "z")).toBeNull();
  });

  it.each([
    { name: "raise twice is a no-op", msgs: [hand("a", true), hand("a", true)], out: ["a"] },
    { name: "lower when down is a no-op", msgs: [hand("a", false)], out: [] },
    { name: "lower removes and keeps the rest's order", msgs: [hand("a", true), hand("b", true), hand("a", false)], out: ["b"] },
    { name: "re-raise goes to the back", msgs: [hand("a", true), hand("b", true), hand("a", false), hand("a", true)], out: ["b", "a"] },
  ])("$name", ({ msgs, out }) => {
    expect(fold(msgs).hands.map((h) => h.id)).toEqual(out);
  });

  it("returns the same state object when nothing changes", () => {
    const s = fold([hand("a", true)]);
    expect(applySignal(s, hand("a", true))).toBe(s);
  });

  it("prunes hands of people who left", () => {
    const s = fold([hand("a", true), hand("b", true)]);
    expect(pruneSignals(s, ["b", "c"]).hands.map((h) => h.id)).toEqual(["b"]);
    expect(pruneSignals(s, ["a", "b"])).toBe(s);
  });
});

describe("reaction bursts", () => {
  it("appends bursts with increasing keys and expires them by key", () => {
    const s = fold([react("a"), react("b", "party")]);
    expect(s.bursts.map((b) => [b.key, b.id, b.reaction])).toEqual([
      [0, "a", "heart"],
      [1, "b", "party"],
    ]);
    const after = expireBurst(s, 0);
    expect(after.bursts.map((b) => b.key)).toEqual([1]);
    expect(expireBurst(after, 99)).toBe(after);
  });

  it("caps simultaneous bursts", () => {
    const s = fold(Array.from({ length: MAX_BURSTS + 5 }, () => react("a")));
    expect(s.bursts).toHaveLength(MAX_BURSTS);
    expect(s.bursts[0]?.key).toBe(5);
  });

  it("reactions don't touch hands, and vice versa", () => {
    const s = fold([hand("a", true), react("a")]);
    expect(s.hands).toHaveLength(1);
    expect(s.bursts).toHaveLength(1);
  });

  it("latestBurstById keeps the newest per sender", () => {
    const s = fold([react("a", "heart"), react("b"), react("a", "party")]);
    const latest = latestBurstById(s);
    expect(latest.get("a")?.reaction).toBe("party");
    expect(latest.get("b")?.key).toBe(1);
  });
});

describe("nextSpotlight", () => {
  const ids = ["me", "a", "b"];
  it.each([
    { name: "first remote by default", prev: null, speaking: [], out: "a" },
    { name: "a remote speaker takes it", prev: "a", speaking: ["b"], out: "b" },
    { name: "the holder keeps it while still talking", prev: "b", speaking: ["a", "b"], out: "b" },
    { name: "first talker when the holder is quiet", prev: "a", speaking: ["b"], out: "b" },
    { name: "sticky in silence", prev: "b", speaking: [], out: "b" },
    { name: "self talking never steals it", prev: "a", speaking: ["me"], out: "a" },
    { name: "holder left → first remote", prev: "zz", speaking: [], out: "a" },
    { name: "self held with remotes present → first remote", prev: "me", speaking: [], out: "a" },
  ])("$name", ({ prev, speaking, out }) => {
    expect(nextSpotlight(prev, new Set(speaking), ids, "me")).toBe(out);
  });

  it("alone in the meeting → yourself", () => {
    expect(nextSpotlight(null, new Set(), ["me"], "me")).toBe("me");
    expect(nextSpotlight("me", new Set(["me"]), ["me"], "me")).toBe("me");
  });

  it("empty roster → null", () => {
    expect(nextSpotlight("a", new Set(), [], "me")).toBeNull();
  });
});

describe("speakingSummary", () => {
  it.each([
    [[], null],
    [["Aanya"], "Aanya is speaking"],
    [["Aanya", "Rohan"], "Aanya and Rohan are speaking"],
    [["Aanya", "Rohan", "Mei"], "Aanya, Rohan and 1 more are speaking"],
    [["A", "B", "C", "D"], "A, B and 2 more are speaking"],
  ])("%j → %s", (names, out) => {
    expect(speakingSummary(names)).toBe(out);
  });
});

describe("nextSignalSupport (old servers drop meeting-signal silently)", () => {
  const table: [SignalSupport, SignalSupportEvent, SignalSupport][] = [
    ["unknown", "sent", "pending"],
    ["unknown", "echo", "supported"],
    ["unknown", "deadline", "unknown"],
    ["pending", "sent", "pending"],
    ["pending", "echo", "supported"],
    ["pending", "deadline", "unsupported"],
    ["supported", "sent", "supported"],
    ["supported", "echo", "supported"],
    ["supported", "deadline", "supported"],
    ["unsupported", "sent", "pending"],
    ["unsupported", "echo", "supported"],
    ["unsupported", "deadline", "unsupported"],
  ];
  it.each(table)("%s + %s -> %s", (state, event, next) => {
    expect(nextSignalSupport(state, event)).toBe(next);
  });
});
