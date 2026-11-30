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
import { PORTAL_OPEN_EASING, PORTAL_OPEN_MS, portalWindow } from "../game/portalReveal";

const roster = [
  { id: "me", name: "raja" },
  { id: "p2", name: "bob" },
];

function renderOverlay(revealed: boolean, backdrop: HTMLCanvasElement | null = null) {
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
  vi.restoreAllMocks();
  net.on.mockClear();
  // Session-remembered chat-open pref must not leak across cases.
  sessionStorage.clear();
});

/** A Phase A frame as WorldScene hands it over: a plain canvas copy. */
function frame(width = 800, height = 480): HTMLCanvasElement {
  const c = document.createElement("canvas");
  c.width = width;
  c.height = height;
  return c;
}

/**
 * jsdom has no 2D canvas: stand in a recording context so the backdrop blur
 * path runs. `withFilter: false` models an engine without `ctx.filter`.
 */
function stubCanvas2d({ withFilter = true } = {}) {
  const ctx = {
    drawImage: vi.fn(),
    fillRect: vi.fn(),
    fillStyle: "",
    ...(withFilter ? { filter: "none" } : {}),
  };
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(
    () => ctx as unknown as CanvasRenderingContext2D,
  );
  return ctx;
}

/** A controllable stand-in for the WAAPI open animation. */
function stubAnimate() {
  const anim = { onfinish: null as (() => void) | null, cancel: vi.fn() };
  const animate = vi.fn(() => anim as unknown as Animation);
  Object.defineProperty(HTMLElement.prototype, "animate", { value: animate, configurable: true, writable: true });
  return {
    animate,
    anim,
    finish: () => act(() => anim.onfinish?.()),
    restore: () => {
      Reflect.deleteProperty(HTMLElement.prototype, "animate");
    },
  };
}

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

  it("shows the frozen room around the portal as soon as Phase A captures it (the canvas itself, never re-encoded)", () => {
    stubCanvas2d();
    const shot = frame();
    const { container } = renderOverlay(false, shot);
    const world = container.querySelector(".portal-world");
    expect(world?.firstChild).toBe(shot);
  });

  it("opens the portal as ONE compositor transform from the ring's size, then drops the window entirely", () => {
    const waapi = stubAnimate();
    try {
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
      // The grid lives inside the round window, which starts at the ring's size…
      expect(view.contains(screen.getByTestId("grid-stub"))).toBe(true);
      expect(view.classList.contains("is-open")).toBe(false);
      const win = portalWindow({ x: 100, y: 120 }, window.innerWidth, window.innerHeight);
      expect(view.style.transform).toBe(`scale(${win.fromScale})`);
      expect(view.style.width).toBe(`${win.size}px`);
      // …and scales up with a single transform-only animation — no clip-path
      // or radius written per frame.
      expect(waapi.animate).toHaveBeenCalledTimes(1);
      expect(waapi.animate).toHaveBeenCalledWith(
        [{ transform: `scale(${win.fromScale})` }, { transform: "none" }],
        { duration: PORTAL_OPEN_MS, easing: PORTAL_OPEN_EASING, fill: "forwards" },
      );
      expect(view.style.clipPath).toBe("");
      // The ring bursts as the window opens.
      expect(screen.getByTestId("portal-ring").className).toContain("is-bursting");

      waapi.finish();
      // Fully open: no window styling, no clip, no transform — a resize or
      // rotation can never cut off the controls. The ring is gone.
      expect(view.classList.contains("is-open")).toBe(true);
      expect(view.getAttribute("style") ?? "").toBe("");
      expect(screen.queryByTestId("portal-ring")).toBeNull();
      expect(waapi.anim.cancel).toHaveBeenCalled();
    } finally {
      waapi.restore();
    }
  });

  it("lands open at once where WAAPI is unavailable", () => {
    expect("animate" in HTMLElement.prototype).toBe(false); // jsdom
    const props = {
      backdrop: null,
      participants: roster,
      selfId: "me",
      seat: { sx: 100, sy: 120 },
      onBurstCovered: () => {},
    };
    const { rerender, container } = render(<MeetingOverlay {...props} revealed={false} />);
    rerender(<MeetingOverlay {...props} revealed />);
    expect(container.querySelector(".meeting-portal-view.is-open")).toBeTruthy();
  });

  it("mounted already revealed: fully open, with no window clip at all", () => {
    const { container } = renderOverlay(true);
    const view = container.querySelector(".meeting-portal-view") as HTMLElement;
    expect(view.classList.contains("is-open")).toBe(true);
    expect(view.getAttribute("style")).toBeNull();
    expect(screen.queryByTestId("portal-ring")).toBeNull();
  });

  it("blurs the frozen frame ONCE into a 1/8-size backdrop canvas (no CSS filter)", () => {
    const ctx = stubCanvas2d();
    const shot = frame(800, 480);
    const { container } = renderOverlay(true, shot);
    expect(screen.getByTestId("grid-stub").getAttribute("data-count")).toBe("2");
    const blurred = container.querySelector(".meeting-backdrop canvas") as HTMLCanvasElement;
    expect(blurred).toBeTruthy();
    expect(blurred).not.toBe(shot);
    expect([blurred.width, blurred.height]).toEqual([100, 60]);
    expect(ctx.drawImage).toHaveBeenCalledWith(shot, 0, 0, 100, 60);
    expect(ctx.filter).toContain("blur(");
    expect(ctx.fillRect).not.toHaveBeenCalled();
  });

  it("falls back to a dim scrim where the 2D canvas has no filter support", () => {
    const ctx = stubCanvas2d({ withFilter: false });
    const { container } = renderOverlay(true, frame());
    expect(container.querySelector(".meeting-backdrop canvas")).toBeTruthy();
    expect(ctx.fillRect).toHaveBeenCalledTimes(1);
  });

  it("mounts the in-meeting chat panel alongside the grid once revealed", () => {
    renderOverlay(true);
    expect(screen.getByTestId("meeting-chat")).toBeTruthy();
    // …and not before the reveal (the ring is still charging).
    cleanup();
    renderOverlay(false);
    expect(screen.queryByTestId("meeting-chat")).toBeNull();
  });

  it("still renders a backdrop when the frame copy failed", () => {
    const { container } = renderOverlay(true, null);
    const backdrop = container.querySelector(".meeting-backdrop") as HTMLElement;
    expect(backdrop).toBeTruthy();
    expect(backdrop.childElementCount).toBe(0);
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

    it("reports an unechoed signal as unconfirmed, never as missing server support, and recovers on an echo", () => {
      vi.useFakeTimers();
      // After a quiet minute (no earlier send can hold the server's rate window).
      vi.setSystemTime(Date.now() + 60_000);
      try {
        renderOverlay(true);
        const hand = () => screen.getByTestId("meeting-hand-toggle");
        expect(hand().getAttribute("data-signals")).toBe("unknown");
        fireEvent.keyDown(window, { key: "h" });
        expect(hand().getAttribute("data-signals")).toBe("pending");
        act(() => vi.advanceTimersByTime(4999));
        expect(screen.queryByText("Couldn't confirm your hand or reaction reached the room")).toBeNull();
        act(() => vi.advanceTimersByTime(1));
        expect(hand().getAttribute("data-signals")).toBe("unsupported");
        // A reload resets the client's last-send time while the server's rate
        // window lives on, so a throttled first send looks just like this:
        // the copy may only say the signal went unconfirmed.
        expect(screen.getByText("Couldn't confirm your hand or reaction reached the room")).toBeTruthy();
        expect(screen.queryByText(/server/i)).toBeNull();
        expect(hand().getAttribute("title")).toBe("Couldn't confirm your hand or reaction reached the room");
        expect(screen.getByTestId("meeting-react-toggle").getAttribute("title")).toBe(
          "Couldn't confirm your hand or reaction reached the room",
        );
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

    it("a re-entry right after a burst of signals does not call a relaying server unsupported", () => {
      vi.useFakeTimers();
      vi.setSystemTime(Date.now() + 60_000);
      const deliverToLatest = (msg: unknown) => {
        const call = net.on.mock.calls.findLast((c) => c[0] === SERVER_EVENTS.meetingSignal);
        const handler = call?.[1] as ((m: unknown) => void) | undefined;
        if (!handler) throw new Error("meeting-signal handler not registered");
        act(() => handler(msg));
      };
      const warning = "Couldn't confirm your hand or reaction reached the room";
      try {
        // First meeting: the server relays (echo), then the player leaves.
        const first = renderOverlay(true);
        fireEvent.click(screen.getByTestId("meeting-hand-toggle"));
        deliverToLatest({ roomId: "1", id: "me", name: "raja", signal: { kind: "hand", raised: true } });
        expect(screen.getByTestId("meeting-hand-toggle").getAttribute("data-signals")).toBe("supported");
        first.unmount();

        // Quick re-entry: a fresh overlay. Its first send lands inside the
        // server's rate window and is dropped silently: no echo.
        act(() => vi.advanceTimersByTime(2_000));
        renderOverlay(true);
        const hand = () => screen.getByTestId("meeting-hand-toggle");
        fireEvent.click(hand());
        expect(hand().getAttribute("data-signals")).toBe("pending");
        act(() => vi.advanceTimersByTime(5_000));
        expect(hand().getAttribute("data-signals")).toBe("unknown");
        expect(screen.queryByText(warning)).toBeNull();

        // A send after a quiet window that still gets no echo IS conclusive.
        act(() => vi.advanceTimersByTime(12_000));
        fireEvent.click(hand());
        act(() => vi.advanceTimersByTime(5_000));
        expect(hand().getAttribute("data-signals")).toBe("unsupported");
        expect(screen.getByText(warning)).toBeTruthy();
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
        expect(screen.queryByText("Couldn't confirm your hand or reaction reached the room")).toBeNull();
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
