import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render } from "@testing-library/react";
import { bus } from "../game/eventBus";

const notify = vi.hoisted(() => vi.fn());
vi.mock("./tabAttention", () => ({ notifyAttention: notify }));
type Handler = (p: unknown) => void;
const net = vi.hoisted(() => {
  const handlers = new Map<string, Handler>();
  return { handlers, selfId: "me", on: (e: string, cb: Handler) => (handlers.set(e, cb), () => handlers.delete(e)) };
});
vi.mock("../net/shared", () => ({ sharedNet: () => net }));

import AttentionBridge from "./AttentionBridge";

afterEach(() => {
  cleanup();
  notify.mockClear();
});

describe("AttentionBridge", () => {
  it("alerts on a knock, a raised hand, your meeting starting and a whisper to you", () => {
    render(<AttentionBridge />);
    act(() => bus.emit("knock-received", { roomId: "3", name: "Diego" }));
    act(() => bus.emit("meeting-hand-raised", { name: "Mei" }));
    act(() => bus.emit("meeting-started", { roomId: "3", participants: [{ id: "me", name: "raja" }] }));
    act(() => net.handlers.get("whisper")?.({ from: "b", fromName: "Bo", text: "psst" }));
    expect(notify.mock.calls.map(([a]) => (a as { kind: string; text: string }).text)).toEqual([
      "Diego is knocking",
      "Mei raised a hand",
      "Your meeting started",
      "Whisper from Bo",
    ]);
  });

  it("ignores other rooms' meetings and your own whispers", () => {
    render(<AttentionBridge />);
    act(() => bus.emit("meeting-started", { roomId: "3", participants: [{ id: "x", name: "x" }] }));
    act(() => net.handlers.get("whisper")?.({ from: "me", fromName: "raja", text: "hi" }));
    expect(notify).not.toHaveBeenCalled();
  });
});
