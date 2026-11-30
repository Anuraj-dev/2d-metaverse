import { afterEach, describe, expect, it, vi, type Mock } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { SERVER_EVENTS, type ChatCooldownPayload, type MeetingChatMessage } from "@metaverse/shared";
import { bus } from "../game/eventBus";
import { speakingState } from "../media/speakingState";
import { roomVideo } from "../media/livekit";

vi.mock("./MeetingGrid", () => ({
  default: (props: { participants: { id: string }[] }) => (
    <div data-testid="grid-stub" data-count={props.participants.length} />
  ),
}));
// The overlay owns its chat subscription now; stub the net so it mounts without
// a live socket (the send/receive path is covered by MeetingChatPanel + e2e).
const net = vi.hoisted(() => ({
  on: vi.fn(() => () => {}) as unknown as Mock<(event: string, cb: (m: unknown) => void) => () => void>,
  meetingChat: vi.fn(),
  meetingSignal: vi.fn(),
}));
vi.mock("../net/shared", () => ({ sharedNet: () => net }));

import MeetingOverlay from "./MeetingOverlay";

const roster = [
  { id: "me", name: "raja" },
  { id: "p2", name: "bob" },
];

function renderOverlay(revealed: boolean, backdrop: string | null = null) {
  return render(
    <MeetingOverlay
      backdrop={backdrop}
      revealed={revealed}
      participants={roster}
      selfId="me"
      seat={{ sx: 100, sy: 120 }}
      onBurstCovered={() => {}}
    />
  );
}

afterEach(() => {
  cleanup();
  net.on.mockClear();
  // Session-remembered chat-open pref must not leak across cases.
  sessionStorage.clear();
});

/** Grab the overlay's registered meeting-chat handler and feed it a message. */
function deliverChat(text: string, id = "p2", name = "bob"): void {
  const call = net.on.mock.calls.find((c) => c[0] === SERVER_EVENTS.meetingChat);
  const handler = call?.[1] as ((m: MeetingChatMessage) => void) | undefined;
  if (!handler) throw new Error("meeting-chat handler not registered");
  act(() => handler({ roomId: "1", id, name, text }));
}

/** Grab the overlay's chat-cooldown handler and feed it a payload. */
function deliverCooldown(payload: ChatCooldownPayload): void {
  const call = net.on.mock.calls.find((c) => c[0] === SERVER_EVENTS.chatCooldown);
  const handler = call?.[1] as ((p: ChatCooldownPayload) => void) | undefined;
  if (!handler) throw new Error("chat-cooldown handler not registered");
  act(() => handler(payload));
}

describe("MeetingOverlay", () => {
  it("charges the portal ring at the seat (no grid) before the reveal", () => {
    renderOverlay(false);
    expect(screen.getByTestId("portal-ring").className).toContain("charging");
    expect(screen.queryByTestId("grid-stub")).toBeNull();
  });

  it("signals Phase B once the portal has charged — not before", () => {
    vi.useFakeTimers();
    try {
      const onBurstCovered = vi.fn();
      render(
        <MeetingOverlay
          backdrop={null}
          revealed={false}
          participants={roster}
          selfId="me"
          seat={{ sx: 100, sy: 120 }}
          onBurstCovered={onBurstCovered}
        />,
      );
      act(() => vi.advanceTimersByTime(200));
      expect(onBurstCovered).not.toHaveBeenCalled();
      act(() => vi.advanceTimersByTime(1000));
      expect(onBurstCovered).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("shows the frozen room around the portal as soon as Phase A captures it", () => {
    const { container } = renderOverlay(false, "data:image/png;base64,abc");
    const world = container.querySelector(".portal-world") as HTMLElement;
    expect(world.style.backgroundImage).toContain("data:image/png;base64,abc");
  });

  it("opens the portal onto the meeting on reveal (the grid lives inside the portal window)", () => {
    const props = {
      backdrop: null,
      participants: roster,
      selfId: "me",
      seat: { sx: 100, sy: 120 },
      onBurstCovered: () => {},
    };
    const { rerender, container } = render(<MeetingOverlay {...props} revealed={false} />);
    rerender(<MeetingOverlay {...props} revealed />);
    const view = container.querySelector(".meeting-portal-view") as HTMLElement;
    expect(view.contains(screen.getByTestId("grid-stub"))).toBe(true);
    expect(view.style.clipPath).toMatch(/^circle\(/);
  });

  it("drops the portal clip once fully open, so a resize cannot cut off the controls", () => {
    const { container } = renderOverlay(true);
    const view = container.querySelector(".meeting-portal-view") as HTMLElement;
    expect(view.style.clipPath).toBe("none");
  });

  it("cross-fades to the grid over the blurred snapshot after the reveal", () => {
    const { container } = renderOverlay(true, "data:image/png;base64,abc");
    expect(screen.getByTestId("grid-stub").getAttribute("data-count")).toBe("2");
    const backdrop = container.querySelector(".meeting-backdrop") as HTMLElement;
    expect(backdrop.style.backgroundImage).toContain("data:image/png;base64,abc");
  });

  it("mounts the in-meeting chat panel alongside the grid once revealed", () => {
    renderOverlay(true);
    expect(screen.getByTestId("meeting-chat")).toBeTruthy();
    // …and not before the reveal (the burst still covers the viewport).
    cleanup();
    renderOverlay(false);
    expect(screen.queryByTestId("meeting-chat")).toBeNull();
  });

  it("still renders a backdrop when the frame snapshot failed", () => {
    const { container } = renderOverlay(true, null);
    const backdrop = container.querySelector(".meeting-backdrop") as HTMLElement;
    expect(backdrop).toBeTruthy();
    expect(backdrop.style.backgroundImage).toBe("");
  });

  it("Leave stands up via the bus (per-person portal-out path)", () => {
    renderOverlay(true);
    let stood = false;
    const off = bus.on("do-stand", () => {
      stood = true;
    });
    fireEvent.click(screen.getByTitle("Leave meeting"));
    expect(stood).toBe(true);
    off();
  });

  it("no longer renders duplicate mic/cam controls (they live on the global bar)", () => {
    renderOverlay(true);
    expect(screen.queryByLabelText("Mute microphone")).toBeNull();
    expect(screen.queryByLabelText("Turn camera off")).toBeNull();
  });

  it("shows a decluttered top bar: participant count + elapsed timer (PRD 23)", () => {
    renderOverlay(true);
    expect(screen.getByTestId("meeting-count").textContent).toContain("2");
    expect(screen.getByTestId("meeting-timer").textContent).toBe("0:00");
  });

  it("toggles the chat panel closed and badges unread arrivals (PRD 23)", () => {
    renderOverlay(true);
    // Default open.
    expect(screen.getByTestId("meeting-chat")).toBeTruthy();
    // Close it — the grid reclaims the width; the top-bar toggle remains.
    fireEvent.click(screen.getByTestId("meeting-chat-close"));
    expect(screen.queryByTestId("meeting-chat")).toBeNull();
    const toggle = screen.getByTestId("meeting-chat-toggle");
    expect(toggle.getAttribute("aria-pressed")).toBe("false");
    // A message arriving while closed bumps the unread badge…
    deliverChat("hi there");
    expect(toggle.textContent).toContain("1");
    expect(toggle.getAttribute("aria-label")).toBe("Chat, 1 unread");
    // …and reopening clears it (and focuses the composer).
    fireEvent.click(toggle);
    expect(screen.getByTestId("meeting-chat")).toBeTruthy();
    expect(screen.getByTestId("meeting-chat-toggle").textContent).not.toContain("1");
    expect(document.activeElement).toBe(screen.getByTestId("meeting-chat-input"));
  });

  it("switches the side panel to People: everyone listed, you first", () => {
    renderOverlay(true);
    fireEvent.click(screen.getByTestId("meeting-people-toggle"));
    const people = screen.getByTestId("meeting-people");
    expect(screen.queryByTestId("meeting-chat")).toBeNull();
    const names = Array.from(people.querySelectorAll(".meeting-person-name")).map((n) => n.textContent);
    expect(names).toEqual(["raja", "bob"]);
    expect(people.textContent).toContain("You");
  });

  it("names the room in the top bar", () => {
    render(
      <MeetingOverlay
        roomId="1"
        backdrop={null}
        revealed
        participants={roster}
        selfId="me"
        seat={null}
        onBurstCovered={() => {}}
      />,
    );
    expect(screen.getByText("Mandakini Hostel · Room 1")).toBeTruthy();
  });

  it("announces roster changes with a toast and a chat system line", () => {
    const { rerender } = renderOverlay(true);
    const props = {
      backdrop: null,
      revealed: true,
      selfId: "me",
      seat: { sx: 100, sy: 120 },
      onBurstCovered: () => {},
    };
    rerender(<MeetingOverlay {...props} participants={[...roster, { id: "p3", name: "mei" }]} />);
    expect(screen.getAllByText("mei joined").length).toBe(2); // toast + system line
    rerender(<MeetingOverlay {...props} participants={[{ id: "me", name: "raja" }]} />);
    expect(screen.getAllByText("bob and mei left").length).toBeGreaterThan(0);
    // Alone now: the solo hint explains how others join.
    expect(screen.getByText("You're the only one here")).toBeTruthy();
  });

  it("surfaces a meeting-chat cooldown notice with retry timing (not a silent drop)", () => {
    renderOverlay(true);
    expect(screen.queryByTestId("meeting-chat-notice")).toBeNull();
    deliverCooldown({ scope: "meeting", retryAfterMs: 4000 });
    expect(screen.getByTestId("meeting-chat-notice").textContent).toBe(
      "You're sending messages too fast. Wait 4s.",
    );
  });

  it("ignores a non-meeting cooldown scope (ChatBox owns world/whisper)", () => {
    renderOverlay(true);
    deliverCooldown({ scope: "world", retryAfterMs: 4000 });
    expect(screen.queryByTestId("meeting-chat-notice")).toBeNull();
  });

  it("remembers the closed chat preference for the session", () => {
    renderOverlay(true);
    fireEvent.click(screen.getByTestId("meeting-chat-close"));
    cleanup();
    // A fresh overlay in the same session honours the remembered closed state.
    renderOverlay(true);
    expect(screen.queryByTestId("meeting-chat")).toBeNull();
    expect(screen.getByTestId("meeting-chat-toggle")).toBeTruthy();
  });

  it("still honours the legacy closed-chat preference", () => {
    sessionStorage.setItem("meeting-chat-open", "0");
    renderOverlay(true);
    expect(screen.queryByTestId("meeting-chat")).toBeNull();
  });

  describe("hands, reactions and who is talking", () => {
    function deliverSignal(msg: unknown): void {
      const call = net.on.mock.calls.find((c) => c[0] === SERVER_EVENTS.meetingSignal);
      const handler = call?.[1] as ((m: unknown) => void) | undefined;
      if (!handler) throw new Error("meeting-signal handler not registered");
      act(() => handler(msg));
    }
    afterEach(() => {
      speakingState.clear("room");
      net.meetingSignal.mockClear();
    });

    it("raises and lowers your hand through the server, with H as a shortcut", () => {
      renderOverlay(true);
      fireEvent.click(screen.getByTestId("meeting-hand-toggle"));
      expect(net.meetingSignal).toHaveBeenLastCalledWith({ kind: "hand", raised: true });
      // The server echo is what flips the local state.
      deliverSignal({ roomId: "1", id: "me", name: "raja", signal: { kind: "hand", raised: true } });
      expect(screen.getByTestId("meeting-hand-toggle").getAttribute("aria-pressed")).toBe("true");
      fireEvent.keyDown(window, { key: "h" });
      expect(net.meetingSignal).toHaveBeenLastCalledWith({ kind: "hand", raised: false });
    });

    it("says so when the server never echoes a signal (older backend), and recovers on an echo", () => {
      vi.useFakeTimers();
      try {
        renderOverlay(true);
        const hand = () => screen.getByTestId("meeting-hand-toggle");
        expect(hand().getAttribute("data-signals")).toBe("unknown");
        fireEvent.keyDown(window, { key: "h" });
        expect(hand().getAttribute("data-signals")).toBe("pending");
        act(() => vi.advanceTimersByTime(4999));
        expect(screen.queryByText("Hands and reactions aren't available on this server yet")).toBeNull();
        act(() => vi.advanceTimersByTime(1));
        expect(hand().getAttribute("data-signals")).toBe("unsupported");
        expect(screen.getByText("Hands and reactions aren't available on this server yet")).toBeTruthy();
        expect(hand().getAttribute("title")).toBe("Raising a hand isn't available on this server yet");
        // Sending again retries; the echo marks the server as relaying for good.
        fireEvent.click(hand());
        expect(net.meetingSignal).toHaveBeenLastCalledWith({ kind: "hand", raised: true });
        deliverSignal({ roomId: "1", id: "me", name: "raja", signal: { kind: "hand", raised: true } });
        expect(hand().getAttribute("data-signals")).toBe("supported");
        expect(hand().getAttribute("aria-pressed")).toBe("true");
      } finally {
        vi.useRealTimers();
      }
    });

    it("an echo before the deadline means no warning", () => {
      vi.useFakeTimers();
      try {
        renderOverlay(true);
        fireEvent.click(screen.getByTestId("meeting-hand-toggle"));
        deliverSignal({ roomId: "1", id: "me", name: "raja", signal: { kind: "hand", raised: true } });
        act(() => vi.advanceTimersByTime(10_000));
        expect(screen.getByTestId("meeting-hand-toggle").getAttribute("data-signals")).toBe("supported");
        expect(screen.queryByText("Hands and reactions aren't available on this server yet")).toBeNull();
      } finally {
        vi.useRealTimers();
      }
    });

    it("ignores shortcuts while typing in the chat", () => {
      renderOverlay(true);
      const input = screen.getByTestId("meeting-chat-input");
      fireEvent.keyDown(input, { key: "h" });
      expect(net.meetingSignal).not.toHaveBeenCalled();
    });

    it("queues other people's hands in raise order and announces them", () => {
      renderOverlay(true);
      let rang = 0;
      const off = bus.on("meeting-hand-raised", () => (rang += 1));
      deliverSignal({ roomId: "1", id: "p2", name: "bob", signal: { kind: "hand", raised: true } });
      off();
      expect(rang).toBe(1);
      expect(screen.getByText("bob raised a hand")).toBeTruthy();
      expect(screen.getByTestId("meeting-people-toggle").getAttribute("aria-label")).toBe("People, 1 hands raised");
      fireEvent.click(screen.getByTestId("meeting-people-toggle"));
      expect(screen.getByText("Raised hands (1)")).toBeTruthy();
    });

    it("sends a reaction from the tray and shows who reacted", () => {
      renderOverlay(true);
      fireEvent.click(screen.getByTestId("meeting-react-toggle"));
      fireEvent.click(screen.getByRole("menuitem", { name: "Love it" }));
      expect(net.meetingSignal).toHaveBeenLastCalledWith({ kind: "reaction", reaction: "heart" });
      expect(screen.queryByRole("menu", { name: "Reactions" })).toBeNull();
      deliverSignal({ roomId: "1", id: "p2", name: "bob", signal: { kind: "reaction", reaction: "party" } });
      expect(document.querySelector(".meeting-reaction-chip")?.textContent).toContain("bob");
    });

    it("names who is speaking in the top bar (you included)", () => {
      renderOverlay(true);
      expect(screen.getByTestId("meeting-speaking").textContent).toBe("In meeting");
      act(() => speakingState.setSpeakers("room", ["p2"]));
      expect(screen.getByTestId("meeting-speaking").textContent).toBe("bob is speaking");
      act(() => speakingState.setSpeakers("room", ["p2", "me"]));
      expect(screen.getByTestId("meeting-speaking").textContent).toBe("You and bob are speaking");
      act(() => speakingState.setSpeakers("room", []));
      expect(screen.getByTestId("meeting-speaking").textContent).toBe("In meeting");
    });

    it("toggles speaker view with the button and L, remembered for the session", () => {
      renderOverlay(true);
      const toggle = () => screen.getByTestId("meeting-layout-toggle");
      expect(toggle().getAttribute("aria-label")).toBe("Switch to speaker view");
      fireEvent.click(toggle());
      expect(toggle().getAttribute("aria-label")).toBe("Switch to grid view");
      expect(sessionStorage.getItem("meeting-layout")).toBe("speaker");
      fireEvent.keyDown(window, { key: "l" });
      expect(toggle().getAttribute("aria-label")).toBe("Switch to speaker view");
    });
  });

  describe("meeting media status", () => {
    afterEach(() => vi.restoreAllMocks());
    it("shows nothing while connected / when no media was attempted", () => {
      renderOverlay(true);
      expect(screen.queryByTestId("meeting-media-status")).toBeNull();
    });
    it("shows a failure with Retry that asks the app's media queue to reconnect", () => {
      vi.spyOn(roomVideo, "getStatus").mockReturnValue("failed");
      const retry = vi.spyOn(roomVideo, "retry").mockResolvedValue();
      const requested = vi.fn();
      const off = bus.on("meeting-media-retry", requested);
      renderOverlay(true);
      expect(screen.getByTestId("meeting-media-status").textContent).toContain("Audio & video unavailable");
      fireEvent.click(screen.getByRole("button", { name: /Retry/ }));
      off();
      // Never straight to the transport: a direct retry could race a leave.
      expect(retry).not.toHaveBeenCalled();
      expect(requested).toHaveBeenCalledTimes(1);
    });
    it("shows a calm note while reconnecting, without Retry", () => {
      vi.spyOn(roomVideo, "getStatus").mockReturnValue("reconnecting");
      renderOverlay(true);
      expect(screen.getByTestId("meeting-media-status").textContent).toContain("reconnecting");
      expect(screen.queryByRole("button", { name: /Retry/ })).toBeNull();
    });
  });
});
