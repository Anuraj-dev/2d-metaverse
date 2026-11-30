import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, act, cleanup } from "@testing-library/react";
import { bus } from "./game/eventBus";

/**
 * App-shell test: pins the world-audio ⇄ room-video ⇄ stage-video media-transition
 * chain and the connected/connecting HUD state. The game canvas and every HUD child
 * are stubbed; the LiveKit media manager and the net layer are mocked, so assertions
 * target *which* media-manager calls fire (and their serialization/unmount guards),
 * never Phaser or DOM internals.
 */

// --- Media manager (LiveKit) doubles -------------------------------------
const media = vi.hoisted(() => {
  const ok = () => vi.fn().mockResolvedValue(undefined);
  const live = () => vi.fn().mockResolvedValue({ status: "live" });
  return {
    worldAudio: { start: ok(), stop: ok(), setMicEnabled: vi.fn() },
    roomVideo: {
      join: ok(),
      leave: ok(),
      retry: ok(),
      abandon: vi.fn(),
      onTracks: vi.fn(() => () => {}),
      setMicEnabled: vi.fn(),
      setCamEnabled: vi.fn(),
    },
    stageVideo: {
      joinAsAudience: ok(),
      goOffAir: ok(),
      goLive: live(),
      leave: ok(),
      onTracks: vi.fn(() => () => {}),
      setMicEnabled: vi.fn(),
      setCamEnabled: vi.fn(),
    },
  };
});
vi.mock("./media/livekit", () => media);

// --- Net double: a tiny emitter the test can drive -----------------------
const netMock = vi.hoisted(() => {
  const handlers: Record<string, Set<(p: unknown) => void>> = {};
  const net = {
    selfId: "",
    on: (ev: string, cb: (p: unknown) => void) => {
      const set = (handlers[ev] ??= new Set());
      set.add(cb);
      return () => set.delete(cb);
    },
    emit: (ev: string, p?: unknown) => handlers[ev]?.forEach((cb) => cb(p)),
    connect: vi.fn(),
    move: vi.fn(),
    chat: vi.fn(),
    whisper: vi.fn(),
    enterRoom: vi.fn(),
    leaveRoom: vi.fn(),
    sit: vi.fn(),
    stand: vi.fn(),
    disconnect: vi.fn(),
  };
  return { handlers, net };
});
vi.mock("./net/shared", () => ({ sharedNet: () => netMock.net }));

// --- Config: real mode, well-configured ----------------------------------
vi.mock("./net/auth", () => ({ USE_MOCK: false }));
vi.mock("./net/config", () => ({ MISCONFIGURED: false }));

// Spy on the operational reporter to assert reconnect outcomes are reported.
const reportReconnect = vi.hoisted(() => vi.fn());
vi.mock("./operationalReport", () => ({
  getOperationalReporter: () => ({
    reportReconnect,
    reportMediaPublishFailure: vi.fn(),
    reportAuthTransport: vi.fn(),
  }),
}));

// --- Heavy children stubbed so the test isolates App's orchestration ------
vi.mock("./game/GameCanvas", () => ({ default: () => <div data-testid="game-canvas" /> }));
vi.mock("./ui/Landing", () => ({
  default: (props: { onEntered: () => void }) => (
    <button onClick={props.onEntered}>enter-space</button>
  ),
}));
vi.mock("./ui/Roster", () => ({ default: () => null }));
vi.mock("./ui/Minimap", () => ({ default: () => null }));
vi.mock("./ui/Settings", () => ({ default: () => null }));
vi.mock("./ui/TouchControls", () => ({ default: () => null }));
vi.mock("./ui/HelpOverlay", () => ({ default: () => null }));
vi.mock("./ui/SfxBridge", () => ({ default: () => null }));
vi.mock("./ui/SpeakingBridge", () => ({ default: () => null }));
vi.mock("./ui/RoomAccessLayer", () => ({ default: () => null }));
vi.mock("./ui/RoomAdminPanel", () => ({ default: () => null }));
vi.mock("./ui/ControlBar", () => ({ default: () => null }));
vi.mock("./ui/InteractionHint", () => ({ default: () => null }));
vi.mock("./ui/InteractableModal", () => ({ default: () => null }));
vi.mock("./ui/StageScreen", () => ({ default: () => null }));
vi.mock("./ui/ChatBox", () => ({ default: () => null }));
vi.mock("./ui/ChatToast", () => ({ default: () => null }));
// The meeting overlay (lazy, motion + LiveKit components) is stubbed to a
// props echo so the app-shell tests assert App's portal orchestration —
// mount/unmount, reveal flag, backdrop, roster — not the visuals.
// Every overlay mount records its Phase B callback (a fresh mount = a fresh
// portal attempt; the real overlay's charge timer is mount-only).
const overlayMounts = vi.hoisted(() => [] as (() => void)[]);
vi.mock("./ui/MeetingOverlay", async () => {
  const { useEffect } = await import("react");
  const MeetingOverlayStub = (props: {
    revealed: boolean;
    backdrop: HTMLCanvasElement | null;
    participants: { id: string }[];
    onBurstCovered: () => void;
  }) => {
    // eslint-disable-next-line react-hooks/exhaustive-deps -- mount-only, like the real charge timer
    useEffect(() => void overlayMounts.push(props.onBurstCovered), []);
    return (
      <div
        data-testid="meeting-overlay"
        data-revealed={String(props.revealed)}
        data-backdrop={props.backdrop?.id ?? ""}
        data-count={props.participants.length}
      >
        <button onClick={props.onBurstCovered}>burst-covered</button>
      </div>
    );
  };
  return { default: MeetingOverlayStub };
});

import App from "./App";

const SELF = "me";

/** Enter the space and land the initial `init` so world audio starts. */
async function enterAndInit() {
  fireEvent.click(screen.getByText("enter-space"));
  await act(async () => {
    netMock.net.emit("init", { selfId: SELF });
  });
  await waitFor(() => expect(media.worldAudio.start).toHaveBeenCalledWith("1", SELF));
}

async function emit(fn: () => void) {
  await act(async () => {
    fn();
  });
}

/** A promise whose resolution the test controls — used to hold a transition open. */
function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

beforeEach(async () => {
  netMock.net.selfId = "";
  reportReconnect.mockClear();
  for (const k of Object.keys(netMock.handlers)) delete netMock.handlers[k];
  for (const group of Object.values(media)) {
    for (const fn of Object.values(group)) if (vi.isMockFunction(fn)) fn.mockClear();
  }
  // Consent-safe defaults between cases — setMic persists prefs across tests.
  const { setMediaPrefs } = await import("./media/mediaPrefs");
  setMediaPrefs({ micOn: false, camOn: false });
});

afterEach(() => cleanup());

describe("App shell", () => {
  it("shows Landing until entered, then the stubbed game canvas", async () => {
    render(<App />);
    expect(screen.getByText("enter-space")).toBeTruthy();
    expect(screen.queryByTestId("game-canvas")).toBeNull();
    fireEvent.click(screen.getByText("enter-space"));
    // GameCanvas is lazy-loaded behind Suspense.
    expect(await screen.findByTestId("game-canvas")).toBeTruthy();
  });

  it("starts world audio on init and flips the HUD to connected", async () => {
    render(<App />);
    fireEvent.click(screen.getByText("enter-space"));
    expect(await screen.findByText(/connecting/)).toBeTruthy();
    await act(async () => {
      netMock.net.emit("init", { selfId: SELF });
    });
    await waitFor(() => expect(screen.getByText(/^connected$/)).toBeTruthy());
    expect(media.worldAudio.start).toHaveBeenCalledWith("1", SELF);
    expect(media.worldAudio.start).toHaveBeenCalledTimes(1);
  });

  it("surfaces a truthful reconnecting state on a transient socket drop", async () => {
    render(<App />);
    await enterAndInit();
    await waitFor(() => expect(screen.getByText(/^connected$/)).toBeTruthy());

    await emit(() => netMock.net.emit("socket-disconnect", { reason: "transport close" }));
    await waitFor(() => expect(screen.getByText(/^reconnecting…$/)).toBeTruthy());
    // The transition is reported as a bounded reconnect outcome (PRD 25.8).
    expect(reportReconnect).toHaveBeenCalledWith("reconnecting");
  });

  it("acknowledges a recovered reconnect, then settles back to connected", async () => {
    vi.useFakeTimers();
    try {
      render(<App />);
      fireEvent.click(screen.getByText("enter-space"));
      await act(async () => {
        netMock.net.emit("socket-connect", { recovered: false });
        netMock.net.emit("init", { selfId: SELF });
      });
      await act(async () => {
        netMock.net.emit("socket-disconnect", { reason: "ping timeout" });
        netMock.net.emit("socket-reconnecting", { attempt: 1 });
        netMock.net.emit("socket-connect", { recovered: true });
      });
      expect(screen.getByText(/^reconnected$/)).toBeTruthy();
      // The re-emitted authoritative init must not clear the acknowledgement.
      await act(async () => {
        netMock.net.emit("init", { selfId: SELF });
      });
      expect(screen.getByText(/^reconnected$/)).toBeTruthy();
      await act(async () => {
        await vi.runOnlyPendingTimersAsync();
      });
      expect(screen.getByText(/^connected$/)).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });

  it("shows disconnected when the server drops the socket for good", async () => {
    render(<App />);
    await enterAndInit();
    await emit(() => netMock.net.emit("socket-disconnect", { reason: "io server disconnect" }));
    await waitFor(() => expect(screen.getByText(/^disconnected$/)).toBeTruthy());
    expect(reportReconnect).toHaveBeenCalledWith("gone");
  });

  it("arrives receive-only without issuing a device publish command", async () => {
    render(<App />);
    await enterAndInit();

    await waitFor(() => expect(media.stageVideo.joinAsAudience).toHaveBeenCalled());
    expect(media.worldAudio.setMicEnabled).not.toHaveBeenCalled();
    expect(media.roomVideo.setMicEnabled).not.toHaveBeenCalled();
    expect(media.roomVideo.setCamEnabled).not.toHaveBeenCalled();
    expect(media.stageVideo.setMicEnabled).not.toHaveBeenCalled();
    expect(media.stageVideo.setCamEnabled).not.toHaveBeenCalled();
  });

  it("entering a private room stops world audio and detaches room + stage video", async () => {
    render(<App />);
    await enterAndInit();
    await emit(() => bus.emit("room-entered", { roomId: "D" }));
    await waitFor(() => expect(media.worldAudio.stop).toHaveBeenCalled());
    expect(media.roomVideo.leave).toHaveBeenCalled();
    // No stage audio inside a private room (PRD 17 private-room exception).
    expect(media.stageVideo.leave).toHaveBeenCalled();
  });

  it("finishes world and stage privacy cut-offs before joining room media", async () => {
    render(<App />);
    await enterAndInit();
    const order: string[] = [];
    media.worldAudio.stop
      .mockImplementationOnce(async () => void order.push("world-stop"))
      .mockImplementationOnce(async () => void order.push("world-stop"));
    media.roomVideo.leave.mockImplementationOnce(async () => void order.push("room-leave"));
    media.stageVideo.leave.mockImplementationOnce(async () => void order.push("stage-leave"));
    media.roomVideo.join.mockImplementationOnce(async () => void order.push("room-join"));

    await emit(() => {
      bus.emit("room-entered", { roomId: "D" });
      netMock.net.emit("seat-update", { roomId: "D", playerId: SELF });
    });

    await waitFor(() => expect(order).toContain("room-join"));
    expect(order.slice(0, 3)).toEqual(["world-stop", "room-leave", "stage-leave"]);
    expect(order.indexOf("stage-leave")).toBeLessThan(order.indexOf("room-join"));
  });

  it("sitting (seat-update for self) stops world audio and joins the room video", async () => {
    render(<App />);
    await enterAndInit();
    await emit(() => netMock.net.emit("seat-update", { roomId: "D", playerId: SELF }));
    await waitFor(() => expect(media.roomVideo.join).toHaveBeenCalledWith("D"));
    expect(media.worldAudio.stop).toHaveBeenCalled();
  });

  it("ignores a seat-update for a different player", async () => {
    render(<App />);
    await enterAndInit();
    await emit(() => netMock.net.emit("seat-update", { roomId: "D", playerId: "someone-else" }));
    // give the promise chain a chance to (not) run
    await Promise.resolve();
    expect(media.roomVideo.join).not.toHaveBeenCalled();
  });

  it("standing leaves the room video", async () => {
    render(<App />);
    await enterAndInit();
    await emit(() => bus.emit("stood"));
    await waitFor(() => expect(media.roomVideo.leave).toHaveBeenCalled());
  });

  it("meeting media Retry runs on the media queue, after a pending stand's leave", async () => {
    render(<App />);
    await enterAndInit();
    const order: string[] = [];
    let finishJoin: () => void = () => {};
    media.roomVideo.join.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finishJoin = () => {
            order.push("room-join");
            resolve();
          };
        }),
    );
    media.roomVideo.leave.mockImplementationOnce(async () => void order.push("room-leave"));
    media.roomVideo.retry.mockImplementationOnce(async () => void order.push("retry"));
    const done = vi.fn();

    await emit(() => netMock.net.emit("seat-update", { roomId: "D", playerId: SELF }));
    await waitFor(() => expect(media.roomVideo.join).toHaveBeenCalled());
    // Stand and Retry while the seat join is in flight.
    await emit(() => {
      bus.emit("stood");
      bus.emit("meeting-media-retry", { done });
    });
    // Retry must wait its turn: nothing runs while the seat join is in flight.
    expect(media.roomVideo.retry).not.toHaveBeenCalled();
    await act(async () => finishJoin());

    await waitFor(() => expect(done).toHaveBeenCalled());
    expect(order).toEqual(["room-join", "room-leave", "retry"]);
  });

  it("a stand cuts room media at once, even while a Retry is still connecting", async () => {
    render(<App />);
    await enterAndInit();
    let finishRetry: () => void = () => {};
    media.roomVideo.retry.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finishRetry = resolve;
        }),
    );
    media.roomVideo.abandon.mockClear();
    media.roomVideo.leave.mockClear();
    await emit(() => bus.emit("meeting-media-retry"));
    await waitFor(() => expect(media.roomVideo.retry).toHaveBeenCalled());

    act(() => bus.emit("stood"));
    // Synchronous: the in-flight Retry is invalidated before it can publish...
    expect(media.roomVideo.abandon).toHaveBeenCalledTimes(1);
    // ...while the ordered leave still waits its turn behind it.
    expect(media.roomVideo.leave).not.toHaveBeenCalled();
    await act(async () => finishRetry());
    await waitFor(() => expect(media.roomVideo.leave).toHaveBeenCalledTimes(1));
  });

  it("a stand while the seat job still waits on world audio never joins the room", async () => {
    render(<App />);
    await enterAndInit();
    const gate = deferred();
    media.worldAudio.stop.mockImplementationOnce(() => gate.promise);
    await emit(() => netMock.net.emit("seat-update", { roomId: "D", playerId: SELF }));
    await waitFor(() => expect(media.worldAudio.stop).toHaveBeenCalledTimes(1));

    act(() => bus.emit("stood"));
    gate.resolve();
    await waitFor(() => expect(media.roomVideo.leave).toHaveBeenCalledTimes(1));
    expect(media.roomVideo.join).not.toHaveBeenCalled();

    // A later sit is a fresh intent and joins as usual.
    await emit(() => netMock.net.emit("seat-update", { roomId: "D", playerId: SELF }));
    await waitFor(() => expect(media.roomVideo.join).toHaveBeenCalledWith("D"));
  });

  it("leaving a room leaves room video then restarts world audio", async () => {
    render(<App />);
    await enterAndInit();
    media.worldAudio.start.mockClear();
    await emit(() => bus.emit("room-left", { roomId: "D" }));
    await waitFor(() => expect(media.worldAudio.start).toHaveBeenCalledWith("1", SELF));
    expect(media.roomVideo.leave).toHaveBeenCalled();
  });

  it("subscribes to the stage as audience on init (server-wide, PRD 17)", async () => {
    render(<App />);
    await enterAndInit();
    await waitFor(() => expect(media.stageVideo.joinAsAudience).toHaveBeenCalledWith("1", SELF));
  });

  it("the single live / stop-live lifecycle drives the stage publish reconnect", async () => {
    render(<App />);
    await enterAndInit();
    await emit(() => bus.emit("stage-on-air"));
    await waitFor(() => expect(media.worldAudio.setMicEnabled).toHaveBeenCalledWith(true));
    await waitFor(() => expect(media.stageVideo.goLive).toHaveBeenCalledWith("1", SELF));
    await emit(() => bus.emit("stage-off-air"));
    await waitFor(() => expect(media.stageVideo.goOffAir).toHaveBeenCalledWith("1", SELF));
    // Consent-safe default was muted: stop (or walk-off) must re-mute the world mic.
    await waitFor(() => expect(media.worldAudio.setMicEnabled).toHaveBeenLastCalledWith(false));
  });

  it("keeps a pre-existing world mic on when the stage broadcast ends", async () => {
    const { setMediaPrefs } = await import("./media/mediaPrefs");
    setMediaPrefs({ micOn: true });
    render(<App />);
    await enterAndInit();
    media.worldAudio.setMicEnabled.mockClear();
    await emit(() => bus.emit("stage-on-air"));
    await waitFor(() => expect(media.stageVideo.goLive).toHaveBeenCalledWith("1", SELF));
    await emit(() => bus.emit("stage-off-air"));
    await waitFor(() => expect(media.stageVideo.goOffAir).toHaveBeenCalledWith("1", SELF));
    // setMic(true) on go-live is fine; setMic(false) must not follow stop.
    expect(media.worldAudio.setMicEnabled.mock.calls.map((c) => c[0])).not.toContain(false);
  });

  it("re-mutes and re-opens the single prompt when starting live is denied", async () => {
    media.stageVideo.goLive.mockResolvedValueOnce({ status: "denied" });
    let failed = false;
    const off = bus.on("stage-live-failed", () => (failed = true));
    render(<App />);
    await enterAndInit();

    await emit(() => bus.emit("stage-on-air"));
    await waitFor(() => expect(failed).toBe(true));
    expect(media.worldAudio.setMicEnabled).toHaveBeenNthCalledWith(1, true);
    expect(media.worldAudio.setMicEnabled).toHaveBeenNthCalledWith(2, false);
    off();
  });

  it("holds a queued transition until the pending one fully settles, then runs in order", async () => {
    render(<App />);
    await enterAndInit();
    const gate = deferred();
    const order: string[] = [];
    // op1 (seat-update): stop world audio → join room video. Its first step
    // blocks on the gate so a second transition can pile up behind it.
    media.worldAudio.stop.mockImplementationOnce(() => {
      order.push("world-stop");
      return gate.promise;
    });
    media.roomVideo.join.mockImplementationOnce(async () => void order.push("room-join"));
    media.stageVideo.goLive.mockImplementationOnce(async () => {
      order.push("stage-live");
      return { status: "live" } as const;
    });

    await emit(() => netMock.net.emit("seat-update", { roomId: "D", playerId: SELF }));
    // op2 (stage-on-air) enqueued while op1 is still pending on the gate.
    await emit(() => bus.emit("stage-on-air"));

    await waitFor(() => expect(order).toEqual(["world-stop"]));
    // Neither the rest of op1 nor any of op2 may start while op1 is pending —
    // this fails if the serialized mediaTransition queue is removed.
    expect(media.roomVideo.join).not.toHaveBeenCalled();
    expect(media.stageVideo.goLive).not.toHaveBeenCalled();

    gate.resolve();
    await waitFor(() =>
      expect(order).toEqual(["world-stop", "room-join", "stage-live"])
    );
  });

  it("shows the meeting countdown toast and clears it on cancellation", async () => {
    render(<App />);
    await enterAndInit();
    await emit(() =>
      netMock.net.emit("meeting-countdown", {
        roomId: "D",
        durationMs: 3000,
        participants: [
          { id: SELF, name: "me" },
          { id: "p2", name: "bob" },
        ],
      })
    );
    expect(await screen.findByTestId("meeting-countdown")).toBeTruthy();
    await emit(() =>
      netMock.net.emit("meeting-countdown-canceled", { roomId: "D", reason: "stand" })
    );
    expect(screen.queryByTestId("meeting-countdown")).toBeNull();
    expect(screen.queryByTestId("meeting-overlay")).toBeNull();
  });

  it("clears the meeting countdown when the player leaves the room before it resolves", async () => {
    render(<App />);
    await enterAndInit();
    await emit(() =>
      netMock.net.emit("meeting-countdown", {
        roomId: "D",
        durationMs: 3000,
        participants: [
          { id: SELF, name: "me" },
          { id: "p2", name: "bob" },
        ],
      })
    );
    expect(await screen.findByTestId("meeting-countdown")).toBeTruthy();
    await emit(() => bus.emit("room-left", { roomId: "D" }));
    expect(screen.queryByTestId("meeting-countdown")).toBeNull();
  });

  it("portals in on meeting-started: portal-enter fires, overlay mounts, reveal waits for A then B", async () => {
    render(<App />);
    await enterAndInit();
    const busEvents: string[] = [];
    const offEnter = bus.on("portal-enter", () => busEvents.push("portal-enter"));
    const offVisible = bus.on("meeting-grid-visible", () => busEvents.push("grid-visible"));

    await emit(() =>
      netMock.net.emit("meeting-started", {
        roomId: "D",
        participants: [
          { id: SELF, name: "me" },
          { id: "p2", name: "bob" },
        ],
      })
    );
    const overlay = await screen.findByTestId("meeting-overlay");
    expect(overlay.getAttribute("data-revealed")).toBe("false");
    expect(overlay.getAttribute("data-count")).toBe("2");
    await waitFor(() => expect(busEvents).toContain("portal-enter"));

    // Phase A finishes first (A-before-B ordering): still not revealed. Its
    // frame is a canvas copy, handed through untouched.
    const peak = document.createElement("canvas");
    peak.id = "peak-frame";
    await emit(() => bus.emit("portal-phase-a-done", { image: peak }));
    expect(screen.getByTestId("meeting-overlay").getAttribute("data-revealed")).toBe("false");
    expect(busEvents).not.toContain("grid-visible");

    // Phase B (burst covered) completes the pair: reveal, with the backdrop.
    fireEvent.click(screen.getByText("burst-covered"));
    await waitFor(() =>
      expect(screen.getByTestId("meeting-overlay").getAttribute("data-revealed")).toBe("true")
    );
    expect(screen.getByTestId("meeting-overlay").getAttribute("data-backdrop")).toBe("peak-frame");
    expect(busEvents).toContain("grid-visible");
    offEnter();
    offVisible();
  });

  it("reveals with the opposite ordering too (B ready before A done)", async () => {
    render(<App />);
    await enterAndInit();
    await emit(() =>
      netMock.net.emit("meeting-started", {
        roomId: "D",
        participants: [
          { id: SELF, name: "me" },
          { id: "p2", name: "bob" },
        ],
      })
    );
    await screen.findByTestId("meeting-overlay");
    fireEvent.click(screen.getByText("burst-covered"));
    expect(screen.getByTestId("meeting-overlay").getAttribute("data-revealed")).toBe("false");
    await emit(() => bus.emit("portal-phase-a-done", { image: null }));
    await waitFor(() =>
      expect(screen.getByTestId("meeting-overlay").getAttribute("data-revealed")).toBe("true")
    );
  });

  it("portals out alone on own participant-left; a remote's departure only shrinks the roster", async () => {
    render(<App />);
    await enterAndInit();
    const busEvents: string[] = [];
    const offExit = bus.on("portal-exit", () => busEvents.push("portal-exit"));
    await emit(() =>
      netMock.net.emit("meeting-started", {
        roomId: "D",
        participants: [
          { id: SELF, name: "me" },
          { id: "p2", name: "bob" },
          { id: "p3", name: "cat" },
        ],
      })
    );
    await screen.findByTestId("meeting-overlay");

    // A remote leaves: overlay stays, roster shrinks.
    await emit(() =>
      netMock.net.emit("meeting-participant-left", { roomId: "D", playerId: "p2" })
    );
    expect(screen.getByTestId("meeting-overlay").getAttribute("data-count")).toBe("2");
    expect(busEvents).toEqual([]);

    // Own departure: overlay unmounts and the scene is woken via portal-exit.
    await emit(() =>
      netMock.net.emit("meeting-participant-left", { roomId: "D", playerId: SELF })
    );
    expect(screen.queryByTestId("meeting-overlay")).toBeNull();
    await waitFor(() => expect(busEvents).toContain("portal-exit"));
    offExit();
  });

  it("Leave is instant: our own stand unmounts the overlay and wakes the world in the same frame", async () => {
    render(<App />);
    await enterAndInit();
    const busEvents: string[] = [];
    const offExit = bus.on("portal-exit", () => busEvents.push("portal-exit"));
    const offHidden = bus.on("meeting-grid-hidden", () => busEvents.push("grid-hidden"));
    await emit(() =>
      netMock.net.emit("meeting-started", {
        roomId: "D",
        participants: [
          { id: SELF, name: "me" },
          { id: "p2", name: "bob" },
        ],
      })
    );
    await screen.findByTestId("meeting-overlay");
    await emit(() => bus.emit("portal-phase-a-done", { image: null }));
    fireEvent.click(screen.getByText("burst-covered"));
    await waitFor(() =>
      expect(screen.getByTestId("meeting-overlay").getAttribute("data-revealed")).toBe("true")
    );

    // The LiveKit disconnect hangs (a slow network): the leave must not care.
    const slowLeave = deferred();
    media.roomVideo.leave.mockImplementationOnce(() => slowLeave.promise);

    // Leave → WorldScene stands → "stood". No server echo yet, no timers
    // advanced, no microtasks flushed: one synchronous React commit.
    act(() => {
      bus.emit("stood");
    });
    expect(screen.queryByTestId("meeting-overlay")).toBeNull();
    expect(busEvents).toEqual(["grid-hidden", "portal-exit"]);
    // The media leave still runs (queued, not gating anything).
    await waitFor(() => expect(media.roomVideo.leave).toHaveBeenCalled());
    expect(busEvents).toEqual(["grid-hidden", "portal-exit"]);

    // The server's participant-left echo lands later on an idle handoff: inert.
    await emit(() =>
      netMock.net.emit("meeting-participant-left", { roomId: "D", playerId: SELF })
    );
    expect(busEvents).toEqual(["grid-hidden", "portal-exit"]);
    expect(screen.queryByTestId("meeting-overlay")).toBeNull();
    slowLeave.resolve();
    offExit();
    offHidden();
  });

  it("standing mid-entry cancels the cinematic and exits at once", async () => {
    render(<App />);
    await enterAndInit();
    const busEvents: string[] = [];
    const offEnter = bus.on("portal-enter", () => busEvents.push("portal-enter"));
    const offExit = bus.on("portal-exit", () => busEvents.push("portal-exit"));
    await emit(() =>
      netMock.net.emit("meeting-started", {
        roomId: "D",
        participants: [
          { id: SELF, name: "me" },
          { id: "p2", name: "bob" },
        ],
      })
    );
    await waitFor(() => expect(busEvents).toEqual(["portal-enter"]));
    act(() => {
      bus.emit("stood");
    });
    expect(screen.queryByTestId("meeting-overlay")).toBeNull();
    expect(busEvents).toEqual(["portal-enter", "portal-exit"]);
    // The held Phase A op was released: later queue work still runs.
    media.stageVideo.goLive.mockClear();
    await emit(() => bus.emit("stage-on-air"));
    await waitFor(() => expect(media.stageVideo.goLive).toHaveBeenCalled());
    offEnter();
    offExit();
  });

  it("a stand outside a meeting never fires portal-exit", async () => {
    render(<App />);
    await enterAndInit();
    const exit = vi.fn();
    const offExit = bus.on("portal-exit", exit);
    await emit(() => bus.emit("stood"));
    expect(exit).not.toHaveBeenCalled();
    offExit();
  });

  it("holds the media queue for Phase A and cancels it when self leaves mid-cinematic (no late reveal)", async () => {
    render(<App />);
    await enterAndInit();
    const busEvents: string[] = [];
    const offEnter = bus.on("portal-enter", () => busEvents.push("portal-enter"));
    const offExit = bus.on("portal-exit", () => busEvents.push("portal-exit"));
    const offVisible = bus.on("meeting-grid-visible", () => busEvents.push("grid-visible"));

    await emit(() =>
      netMock.net.emit("meeting-started", {
        roomId: "D",
        participants: [
          { id: SELF, name: "me" },
          { id: "p2", name: "bob" },
        ],
      })
    );
    await screen.findByTestId("meeting-overlay");
    await waitFor(() => expect(busEvents).toContain("portal-enter"));

    // Phase A is still running (no portal-phase-a-done): the portal-in op must
    // HOLD the queue — an op enqueued behind it may not start.
    media.stageVideo.goLive.mockClear();
    await emit(() => bus.emit("stage-on-air"));
    expect(media.stageVideo.goLive).not.toHaveBeenCalled();

    // Self leaves mid-cinematic: portal-exit fires at once (not queued), the
    // cancellation settles the pending Phase A so the queue drains (the stage
    // op runs), and the overlay is gone.
    act(() => {
      netMock.net.emit("meeting-participant-left", { roomId: "D", playerId: SELF });
    });
    expect(busEvents).toContain("portal-exit");
    await waitFor(() => expect(media.stageVideo.goLive).toHaveBeenCalled());
    expect(busEvents.indexOf("portal-enter")).toBeLessThan(busEvents.indexOf("portal-exit"));
    expect(screen.queryByTestId("meeting-overlay")).toBeNull();

    // The abandoned cinematic completing late must be inert: no overlay
    // resurrection, no reveal. (Scene-side, the portal generation guard makes
    // the same late callback skip its snapshot/sleep entirely.)
    await emit(() => bus.emit("portal-phase-a-done", { image: document.createElement("canvas") }));
    expect(screen.queryByTestId("meeting-overlay")).toBeNull();
    expect(busEvents).not.toContain("grid-visible");
    offEnter();
    offExit();
    offVisible();
  });

  it("leaving before the queued Phase A op starts never wedges: it skips the cinematic and exits", async () => {
    // Regression for the meeting-Leave stuck bug. The portal-in media-queue op
    // is queued BEHIND a still-pending seat transition, so it has not begun
    // when the leave arrives (settlePhaseA is still null — the old short-circuit
    // silently lost the release and the exit op stalled behind an entry that
    // never resolved). The machine now cancels the not-yet-started entry.
    render(<App />);
    await enterAndInit();
    const busEvents: string[] = [];
    const offEnter = bus.on("portal-enter", () => busEvents.push("portal-enter"));
    const offExit = bus.on("portal-exit", () => busEvents.push("portal-exit"));

    // Gate op1 (seat-update) so the portal-in op cannot start behind it.
    const gate = deferred();
    media.worldAudio.stop.mockImplementationOnce(() => gate.promise);
    await emit(() => netMock.net.emit("seat-update", { roomId: "D", playerId: SELF }));
    await waitFor(() => expect(media.worldAudio.stop).toHaveBeenCalledTimes(1));

    // Meeting starts (portal-in op enqueued, NOT started — held behind the gate).
    await emit(() =>
      netMock.net.emit("meeting-started", {
        roomId: "D",
        participants: [
          { id: SELF, name: "me" },
          { id: "p2", name: "bob" },
        ],
      })
    );
    await screen.findByTestId("meeting-overlay");
    expect(busEvents).not.toContain("portal-enter");

    // Leave arrives before the entry op ran: the world wakes immediately —
    // portal-exit no longer waits behind the held queue at all.
    await emit(() =>
      netMock.net.emit("meeting-participant-left", { roomId: "D", playerId: SELF })
    );
    expect(screen.queryByTestId("meeting-overlay")).toBeNull();
    expect(busEvents).toEqual(["portal-exit"]);

    // Drain the queue: the entry op self-cancels (no portal-enter into a world
    // we already left). A sentinel op behind it proves the queue drained.
    const drained = vi.fn();
    await emit(() => bus.emit("meeting-media-retry", { done: drained }));
    gate.resolve();
    await waitFor(() => expect(drained).toHaveBeenCalled());
    expect(busEvents).toEqual(["portal-exit"]);
    offEnter();
    offExit();
  });

  it("a re-sit before the canceled entry's queued op ran plays exactly one entry, for the new attempt", async () => {
    render(<App />);
    await enterAndInit();
    const busEvents: string[] = [];
    // At each portal-enter, how far the re-sit's media had got: the new
    // attempt's cinematic must start only after the stand's leave and the
    // re-sit's join ran, never as the stale attempt-1 op ahead of them. (The
    // first sit's join never runs: the stand made its waiting seat job stale.)
    const mediaAtEnter: { leaves: number; joins: number }[] = [];
    const offEnter = bus.on("portal-enter", () => {
      busEvents.push("portal-enter");
      mediaAtEnter.push({
        leaves: media.roomVideo.leave.mock.calls.length,
        joins: media.roomVideo.join.mock.calls.length,
      });
    });
    const offVisible = bus.on("meeting-grid-visible", () => busEvents.push("grid-visible"));
    const roster = [
      { id: SELF, name: "me" },
      { id: "p2", name: "bob" },
    ];
    // Slow media holds the queue, so attempt 1's enter op stays queued.
    const gate = deferred();
    media.worldAudio.stop.mockImplementationOnce(() => gate.promise);
    await emit(() => netMock.net.emit("seat-update", { roomId: "D", playerId: SELF }));
    await waitFor(() => expect(media.worldAudio.stop).toHaveBeenCalledTimes(1));
    await emit(() => netMock.net.emit("meeting-started", { roomId: "D", participants: roster }));
    await screen.findByTestId("meeting-overlay");

    // Stand (cancels attempt 1 before its op ran), then sit straight back in.
    await emit(() => bus.emit("stood"));
    expect(screen.queryByTestId("meeting-overlay")).toBeNull();
    await emit(() => netMock.net.emit("seat-update", { roomId: "D", playerId: SELF }));
    await emit(() =>
      netMock.net.emit("meeting-participant-joined", {
        roomId: "D",
        participant: { id: SELF, name: "me" },
        participants: roster,
      }),
    );
    await screen.findByTestId("meeting-overlay");

    // Drain: attempt 1's op must skip; only attempt 2 plays its Phase A.
    gate.resolve();
    await waitFor(() => expect(busEvents).toContain("portal-enter"));
    expect(busEvents).toEqual(["portal-enter"]);
    expect(mediaAtEnter).toEqual([{ leaves: 1, joins: 1 }]);

    // Attempt 2 completes normally and releases the queue behind it.
    await emit(() => bus.emit("portal-phase-a-done", { image: null }));
    fireEvent.click(screen.getByText("burst-covered"));
    await waitFor(() =>
      expect(screen.getByTestId("meeting-overlay").getAttribute("data-revealed")).toBe("true"),
    );
    const drained = vi.fn();
    await emit(() => bus.emit("meeting-media-retry", { done: drained }));
    await waitFor(() => expect(drained).toHaveBeenCalled());
    expect(busEvents).toEqual(["portal-enter", "grid-visible"]);
    offEnter();
    offVisible();
  });

  it("a Phase A completion with no entry op holding the queue reveals nothing", async () => {
    render(<App />);
    await enterAndInit();
    const visible = vi.fn();
    const offVisible = bus.on("meeting-grid-visible", visible);
    const gate = deferred();
    media.worldAudio.stop.mockImplementationOnce(() => gate.promise);
    await emit(() => netMock.net.emit("seat-update", { roomId: "D", playerId: SELF }));
    await emit(() =>
      netMock.net.emit("meeting-started", {
        roomId: "D",
        participants: [
          { id: SELF, name: "me" },
          { id: "p2", name: "bob" },
        ],
      }),
    );
    await screen.findByTestId("meeting-overlay");
    // The entry op is still queued: a stray completion plus Phase B is not a reveal.
    await emit(() => bus.emit("portal-phase-a-done", { image: null }));
    fireEvent.click(screen.getByText("burst-covered"));
    expect(screen.getByTestId("meeting-overlay").getAttribute("data-revealed")).toBe("false");
    expect(visible).not.toHaveBeenCalled();
    gate.resolve();
    offVisible();
  });

  it("re-sitting during portal-out mounts a fresh overlay that charges again", async () => {
    render(<App />);
    await enterAndInit();
    const roster = [
      { id: SELF, name: "me" },
      { id: "p2", name: "bob" },
    ];
    await emit(() => netMock.net.emit("meeting-started", { roomId: "D", participants: roster }));
    await screen.findByTestId("meeting-overlay");
    await emit(() => bus.emit("portal-phase-a-done", { image: null }));
    fireEvent.click(screen.getByText("burst-covered"));
    await waitFor(() =>
      expect(screen.getByTestId("meeting-overlay").getAttribute("data-revealed")).toBe("true")
    );
    overlayMounts.length = 0;
    const firstBurst = vi.fn();
    const offEnter = bus.on("portal-enter", firstBurst);

    // Leave and sit straight back down in the same tick.
    await emit(() => {
      netMock.net.emit("meeting-participant-left", { roomId: "D", playerId: SELF });
      netMock.net.emit("meeting-participant-joined", {
        roomId: "D",
        participant: { id: SELF, name: "me" },
        participants: roster,
      });
    });
    // A NEW overlay mounted (its mount-only charge runs again).
    await waitFor(() => expect(overlayMounts).toHaveLength(1));
    await waitFor(() => expect(firstBurst).toHaveBeenCalled());
    expect(screen.getByTestId("meeting-overlay").getAttribute("data-revealed")).toBe("false");
    offEnter();
  });

  it("ignores a Phase B burst from an earlier portal attempt", async () => {
    render(<App />);
    await enterAndInit();
    const roster = [
      { id: SELF, name: "me" },
      { id: "p2", name: "bob" },
    ];
    overlayMounts.length = 0;
    await emit(() => netMock.net.emit("meeting-started", { roomId: "D", participants: roster }));
    await screen.findByTestId("meeting-overlay");
    const staleBurst = overlayMounts[0];
    if (!staleBurst) throw new Error("first overlay never mounted");
    // Leave mid-entry, then rejoin: attempt 2.
    await emit(() => {
      netMock.net.emit("meeting-participant-left", { roomId: "D", playerId: SELF });
      netMock.net.emit("meeting-participant-joined", {
        roomId: "D",
        participant: { id: SELF, name: "me" },
        participants: roster,
      });
    });
    await waitFor(() => expect(overlayMounts).toHaveLength(2));
    await emit(() => bus.emit("portal-phase-a-done", { image: null }));
    // The first overlay's late burst must not reveal attempt 2.
    await act(async () => staleBurst());
    expect(screen.getByTestId("meeting-overlay").getAttribute("data-revealed")).toBe("false");
    fireEvent.click(screen.getByText("burst-covered"));
    await waitFor(() =>
      expect(screen.getByTestId("meeting-overlay").getAttribute("data-revealed")).toBe("true")
    );
  });

  it("a latecomer portals in on their own participant-joined", async () => {
    render(<App />);
    await enterAndInit();
    await emit(() =>
      netMock.net.emit("meeting-participant-joined", {
        roomId: "D",
        participant: { id: SELF, name: "me" },
        participants: [
          { id: "p2", name: "bob" },
          { id: "p3", name: "cat" },
          { id: SELF, name: "me" },
        ],
      })
    );
    const overlay = await screen.findByTestId("meeting-overlay");
    expect(overlay.getAttribute("data-count")).toBe("3");
    expect(overlay.getAttribute("data-revealed")).toBe("false");
  });

  it("unmount mid-transition: queued ops are dropped, teardown waits for the pending op", async () => {
    const { unmount } = render(<App />);
    await enterAndInit();
    const gate = deferred();
    media.worldAudio.stop.mockImplementationOnce(() => gate.promise);

    // op1 starts and blocks on the gate…
    await emit(() => netMock.net.emit("seat-update", { roomId: "D", playerId: SELF }));
    await waitFor(() => expect(media.worldAudio.stop).toHaveBeenCalledTimes(1));
    // …op2 (stage-on-air) is queued behind it, not yet started.
    media.stageVideo.goLive.mockClear();
    await emit(() => bus.emit("stage-on-air"));
    expect(media.stageVideo.goLive).not.toHaveBeenCalled();

    unmount();
    // Teardown must not run while op1 is still pending.
    expect(media.stageVideo.leave).not.toHaveBeenCalled();

    gate.resolve();
    await waitFor(() => {
      expect(media.roomVideo.leave).toHaveBeenCalled();
      expect(media.stageVideo.leave).toHaveBeenCalled();
    });
    // op1 had already started, so it ran to completion after the gate opened…
    expect(media.roomVideo.join).toHaveBeenCalledWith("D");
    // …but the queued op2 was dropped by the disposed guard.
    expect(media.stageVideo.goLive).not.toHaveBeenCalled();

    // Listeners are gone: a post-unmount bus event triggers no new joins.
    bus.emit("stage-on-air");
    await Promise.resolve();
    expect(media.stageVideo.goLive).not.toHaveBeenCalled();
  });
});
