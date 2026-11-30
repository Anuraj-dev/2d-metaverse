import { describe, expect, it } from "vitest";
import type { MeetingChatMessage } from "@metaverse/shared";
import {
  EMPTY_MEETING_CHAT,
  MEETING_CHAT_MAX_LINES,
  appendMeetingChat,
  appendMeetingSystem,
  continuesRun,
  emptyMeetingChat,
  setMeetingChatOpen,
  type MeetingChatState,
} from "./meetingChat";

const SELF = "me";

function msg(over: Partial<MeetingChatMessage> = {}): MeetingChatMessage {
  return { roomId: "1", id: "other", name: "Bob", text: "hi", ...over };
}

describe("appendMeetingChat", () => {
  it("appends a line with a monotonic key and the sender's name", () => {
    const next = appendMeetingChat(EMPTY_MEETING_CHAT, msg({ text: "hello" }), SELF);
    expect(next.lines).toEqual([{ key: 0, senderId: "other", name: "Bob", text: "hello", self: false }]);
    expect(next.nextKey).toBe(1);
  });

  it("flags the local player's own lines via the sender id", () => {
    const next = appendMeetingChat(EMPTY_MEETING_CHAT, msg({ id: SELF, name: "Me", text: "yo" }), SELF);
    expect(next.lines[0]?.self).toBe(true);
  });

  it("assigns distinct, increasing keys across appends", () => {
    const one = appendMeetingChat(EMPTY_MEETING_CHAT, msg({ text: "a" }), SELF);
    const two = appendMeetingChat(one, msg({ text: "b" }), SELF);
    expect(two.lines.map((line) => line.key)).toEqual([0, 1]);
    expect(two.lines.map((line) => line.text)).toEqual(["a", "b"]);
    expect(two.nextKey).toBe(2);
  });

  it("does not mutate the previous state", () => {
    const one = appendMeetingChat(EMPTY_MEETING_CHAT, msg(), SELF);
    appendMeetingChat(one, msg({ text: "again" }), SELF);
    expect(one.lines).toHaveLength(1);
    expect(EMPTY_MEETING_CHAT.lines).toHaveLength(0);
  });

  it("caps the transcript at MEETING_CHAT_MAX_LINES, dropping the oldest", () => {
    let state: MeetingChatState = EMPTY_MEETING_CHAT;
    const total = MEETING_CHAT_MAX_LINES + 5;
    for (let i = 0; i < total; i += 1) state = appendMeetingChat(state, msg({ text: `m${i}` }), SELF);
    expect(state.lines).toHaveLength(MEETING_CHAT_MAX_LINES);
    // Oldest five fell off; keys keep climbing (stable across the drop).
    expect(state.lines[0]?.text).toBe("m5");
    expect(state.lines[0]?.key).toBe(5);
    expect(state.lines.at(-1)?.text).toBe(`m${total - 1}`);
    expect(state.nextKey).toBe(total);
  });
});

describe("meeting chat open/unread (PRD 23)", () => {
  it("defaults to open with no unread", () => {
    expect(EMPTY_MEETING_CHAT.open).toBe(true);
    expect(EMPTY_MEETING_CHAT.unread).toBe(0);
    expect(emptyMeetingChat(false).open).toBe(false);
  });

  it("does not accrue unread while open", () => {
    const next = appendMeetingChat(EMPTY_MEETING_CHAT, msg(), SELF);
    expect(next.unread).toBe(0);
  });

  it("counts messages that arrive while closed", () => {
    let state = setMeetingChatOpen(EMPTY_MEETING_CHAT, false);
    state = appendMeetingChat(state, msg({ text: "a" }), SELF);
    state = appendMeetingChat(state, msg({ text: "b" }), SELF);
    expect(state.unread).toBe(2);
  });

  it("never counts the local player's own lines as unread", () => {
    let state = setMeetingChatOpen(EMPTY_MEETING_CHAT, false);
    state = appendMeetingChat(state, msg({ id: SELF, name: "Me", text: "mine" }), SELF);
    expect(state.unread).toBe(0);
  });

  it("clears unread on reopen and preserves it while closed", () => {
    let state = setMeetingChatOpen(EMPTY_MEETING_CHAT, false);
    state = appendMeetingChat(state, msg(), SELF);
    expect(state.unread).toBe(1);
    // Toggling closed→closed is a no-op that preserves the count.
    expect(setMeetingChatOpen(state, false)).toBe(state);
    state = setMeetingChatOpen(state, true);
    expect(state.unread).toBe(0);
    expect(state.open).toBe(true);
  });
});

describe("appendMeetingSystem + continuesRun", () => {
  it("appends a system line that never bumps unread", () => {
    const closed = emptyMeetingChat(false);
    const next = appendMeetingSystem(closed, "Mei joined");
    expect(next.lines).toEqual([{ key: 0, senderId: "", name: "", text: "Mei joined", self: false, system: true }]);
    expect(next.unread).toBe(0);
    expect(next.nextKey).toBe(1);
  });

  it("caps history like relayed lines", () => {
    let s: MeetingChatState = EMPTY_MEETING_CHAT;
    for (let i = 0; i < MEETING_CHAT_MAX_LINES + 3; i += 1) s = appendMeetingSystem(s, `n${i}`);
    expect(s.lines).toHaveLength(MEETING_CHAT_MAX_LINES);
    expect(s.lines[0]?.text).toBe("n3");
  });

  it.each([
    { name: "no previous line", prev: undefined, line: { senderId: "a" }, out: false },
    { name: "same sender", prev: { senderId: "a" }, line: { senderId: "a" }, out: true },
    { name: "different sender", prev: { senderId: "a" }, line: { senderId: "b" }, out: false },
    { name: "after a system line", prev: { senderId: "", system: true as const }, line: { senderId: "" }, out: false },
    { name: "a system line itself", prev: { senderId: "" }, line: { senderId: "", system: true as const }, out: false },
  ])("continuesRun: $name", ({ prev, line, out }) => {
    const base = { key: 0, name: "n", text: "t", self: false };
    expect(continuesRun(prev ? { ...base, ...prev } : undefined, { ...base, ...line })).toBe(out);
  });
});
