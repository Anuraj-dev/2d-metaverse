import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setMediaPrefs } from "./mediaPrefs";

/**
 * RoomVideo join failure path (PRD 23 review fix): a failed token fetch or
 * LiveKit connect must fully unwind — `lkRoom` back to null (via the same
 * setRoom path, so onRoomChanged subscribers fire and MeetingGrid falls back
 * to roster tiles) and a later join() retries with a fresh connection instead
 * of short-circuiting on the dead Room. `livekit-client` is mocked at the
 * module seam (same pattern as livekit.stage.test.ts) — assertions target the
 * public lkRoom/onRoomChanged surface, never RTC internals.
 */
const lk = vi.hoisted(() => {
  const connect = vi.fn(async () => {});
  const disconnect = vi.fn(async () => {});
  const localParticipant = {
    setMicrophoneEnabled: vi.fn(async () => {}),
    setCameraEnabled: vi.fn(async () => {}),
    setScreenShareEnabled: vi.fn(async () => {}),
    getTrackPublications: () => [],
  };
  // Room event handlers by name, so tests can replay what LiveKit would emit.
  const handlers = new Map<string, (...args: unknown[]) => void>();
  class FakeRoom {
    localParticipant = localParticipant;
    on(event: string, cb: (...args: unknown[]) => void) {
      handlers.set(event, cb);
      return this;
    }
    connect = connect;
    disconnect = disconnect;
  }
  return { connect, disconnect, localParticipant, handlers, FakeRoom };
});

vi.mock("livekit-client", () => ({
  Room: lk.FakeRoom,
  RoomEvent: {
    TrackSubscribed: "trackSubscribed",
    TrackUnsubscribed: "trackUnsubscribed",
    ParticipantDisconnected: "participantDisconnected",
    LocalTrackUnpublished: "localTrackUnpublished",
    ActiveSpeakersChanged: "activeSpeakersChanged",
    Reconnecting: "reconnecting",
    Reconnected: "reconnected",
    Disconnected: "disconnected",
  },
  Track: {
    Kind: { Audio: "audio", Video: "video" },
    Source: { ScreenShare: "screen_share" },
  },
}));
vi.mock("../net/auth", () => ({
  serverBase: "http://backend.test",
  authToken: () => "jwt",
}));

import { roomVideo } from "./livekit";
import { localModeration } from "./localModeration";

const okTokenFetch = () =>
  vi.fn(async () => ({
    ok: true,
    json: async () => ({ livekitToken: "tok", url: "wss://lk.test" }),
  }));

let warnSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  vi.stubGlobal("fetch", okTokenFetch());
  setMediaPrefs({ micOn: true, camOn: true });
  lk.connect.mockReset().mockResolvedValue(undefined);
  lk.disconnect.mockReset().mockResolvedValue(undefined);
  lk.localParticipant.setMicrophoneEnabled.mockClear().mockResolvedValue(undefined);
  lk.localParticipant.setCameraEnabled.mockClear().mockResolvedValue(undefined);
  lk.localParticipant.setScreenShareEnabled.mockClear().mockResolvedValue(undefined);
  lk.handlers.clear();
  // The failure paths log via console.warn by design — keep test output clean.
  warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(async () => {
  // roomVideo is a singleton — always return it to the left state between cases.
  await roomVideo.leave();
  warnSpy.mockRestore();
  vi.unstubAllGlobals();
});

describe("RoomVideo.join failure cleanup", () => {
  it("joins a room receive-only on a consent-safe cold start", async () => {
    setMediaPrefs({ micOn: false, camOn: false });

    await roomVideo.join("42");

    expect(roomVideo.lkRoom).not.toBeNull();
    expect(lk.localParticipant.setMicrophoneEnabled).not.toHaveBeenCalled();
    expect(lk.localParticipant.setCameraEnabled).not.toHaveBeenCalled();
  });

  it("replays devices explicitly enabled earlier in the browser session", async () => {
    setMediaPrefs({ micOn: true, camOn: true });

    await roomVideo.join("42");

    expect(lk.localParticipant.setMicrophoneEnabled).toHaveBeenCalledWith(true);
    expect(lk.localParticipant.setCameraEnabled).toHaveBeenCalledWith(true);
  });

  it("a failed connect resets lkRoom to null and notifies onRoomChanged", async () => {
    lk.connect.mockRejectedValueOnce(new Error("connect failed"));
    const changed = vi.fn();
    const off = roomVideo.onRoomChanged(changed);

    await roomVideo.join("42");

    // Roster fallback engages: no dead Room is left on the public surface.
    expect(roomVideo.lkRoom).toBeNull();
    // setRoom fired for both the optimistic set and the unwind back to null.
    expect(changed).toHaveBeenCalled();
    off();
  });

  it("a failed token fetch leaves lkRoom null", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: false, status: 500 })));
    await roomVideo.join("42");
    expect(roomVideo.lkRoom).toBeNull();
  });

  it("a second join() after a failure attempts a fresh connect (no short-circuit)", async () => {
    lk.connect.mockRejectedValueOnce(new Error("connect failed"));
    await roomVideo.join("42");
    expect(roomVideo.lkRoom).toBeNull();

    await roomVideo.join("42");
    expect(lk.connect).toHaveBeenCalledTimes(2);
    expect(roomVideo.lkRoom).not.toBeNull();
  });

  it("a successful join keeps the room even if applying media prefs fails", async () => {
    lk.localParticipant.setCameraEnabled.mockRejectedValueOnce(
      new Error("getUserMedia denied")
    );
    await roomVideo.join("42");
    // Pref failure is not a connection failure: stay on the LiveKit path.
    expect(roomVideo.lkRoom).not.toBeNull();
  });
});

/** A remote audio track as LiveKit hands it to TrackSubscribed. */
function remoteAudio() {
  const el = document.createElement("audio");
  return { el, track: { kind: "audio", attach: () => el, detach: () => [el] } };
}

describe("RoomVideo screen-share audio", () => {
  it("asks the picker for tab/system audio and publishes it as music", async () => {
    await roomVideo.join("42");

    await roomVideo.setScreenShareEnabled(true);

    const [on, capture, publish] = lk.localParticipant.setScreenShareEnabled.mock.calls[0] as unknown as [
      boolean,
      { audio: MediaTrackConstraints; systemAudio: string; suppressLocalAudioPlayback: boolean },
      { audioPreset: unknown; dtx: boolean; forceStereo: boolean },
    ];
    expect(on).toBe(true);
    // Voice processing would mangle music/video sound — capture it raw.
    expect(capture.audio).toMatchObject({
      echoCancellation: false,
      noiseSuppression: false,
      autoGainControl: false,
    });
    expect(capture.systemAudio).toBe("include");
    // The presenter keeps hearing their own tab.
    expect(capture.suppressLocalAudioPlayback).toBe(false);
    expect(publish).toMatchObject({ audioPreset: { maxBitrate: 128_000 }, dtx: false, forceStereo: true });
  });

  it("keeps a peer's mic and shared audio as separate elements", async () => {
    await roomVideo.join("42");
    const subscribed = lk.handlers.get("trackSubscribed")!;
    const unsubscribed = lk.handlers.get("trackUnsubscribed")!;
    const peer = { identity: "p1" };
    const mic = remoteAudio();
    const share = remoteAudio();

    subscribed(mic.track, { trackSid: "TR_mic" }, peer);
    subscribed(share.track, { trackSid: "TR_share" }, peer);
    unsubscribed(mic.track, { trackSid: "TR_mic" }, peer);

    // Stopping the mic must not cut the shared tab's sound.
    expect(mic.el.isConnected).toBe(false);
    expect(share.el.isConnected).toBe(true);
  });

  it("silences a muted peer's mic and shared audio alike", async () => {
    await roomVideo.join("42");
    const subscribed = lk.handlers.get("trackSubscribed")!;
    const peer = { identity: "p1" };
    const mic = remoteAudio();
    const share = remoteAudio();
    subscribed(mic.track, { trackSid: "TR_mic" }, peer);
    subscribed(share.track, { trackSid: "TR_share" }, peer);

    localModeration.toggleMute("p1");

    expect(mic.el.volume).toBe(0);
    expect(share.el.volume).toBe(0);
    localModeration.toggleMute("p1");
    expect(mic.el.volume).toBe(1);
  });
});

describe("RoomVideo media status (meeting bar)", () => {
  it("goes connecting → connected on a good join, and back to idle on leave", async () => {
    const seen: string[] = [];
    const off = roomVideo.onStatusChanged(() => seen.push(roomVideo.getStatus()));
    await roomVideo.join("1");
    expect(roomVideo.getStatus()).toBe("connected");
    await roomVideo.leave();
    off();
    expect(seen).toEqual(["connecting", "connected", "idle"]);
  });

  it("reports reconnecting while LiveKit recovers, and connected again after", async () => {
    await roomVideo.join("1");
    lk.handlers.get("reconnecting")?.();
    expect(roomVideo.getStatus()).toBe("reconnecting");
    lk.handlers.get("reconnected")?.();
    expect(roomVideo.getStatus()).toBe("connected");
  });

  it("an unexpected drop is 'failed'; our own leave is not", async () => {
    await roomVideo.join("1");
    lk.handlers.get("disconnected")?.();
    expect(roomVideo.getStatus()).toBe("failed");
    await roomVideo.leave();
    expect(roomVideo.getStatus()).toBe("idle");
    // A leave whose disconnect emits Disconnected synchronously stays idle.
    await roomVideo.join("1");
    lk.disconnect.mockImplementationOnce(async () => lk.handlers.get("disconnected")?.());
    await roomVideo.leave();
    expect(roomVideo.getStatus()).toBe("idle");
  });

  it("a failed connect is 'failed', and retry reconnects to the same room", async () => {
    lk.connect.mockRejectedValueOnce(new Error("no route"));
    await roomVideo.join("7");
    expect(roomVideo.getStatus()).toBe("failed");
    expect(roomVideo.lkRoom).toBeNull();
    await roomVideo.retry();
    expect(roomVideo.getStatus()).toBe("connected");
    expect(roomVideo.lkRoom).not.toBeNull();
  });
});

describe("RoomVideo join invalidated by leave (PR 183 review: retry after leaving)", () => {
  /** A token fetch the test resolves by hand, to land a leave mid-request. */
  function deferredTokenFetch() {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        await gate;
        return { ok: true, json: async () => ({ livekitToken: "tok", url: "wss://lk.test" }) };
      }),
    );
    return () => release();
  }

  it("a leave during the token fetch stops the join from ever connecting", async () => {
    const release = deferredTokenFetch();
    const joining = roomVideo.join("9");
    await roomVideo.leave();
    release();
    await joining;

    expect(lk.connect).not.toHaveBeenCalled();
    expect(roomVideo.lkRoom).toBeNull();
    expect(roomVideo.getStatus()).toBe("idle");
    expect(lk.localParticipant.setMicrophoneEnabled).not.toHaveBeenCalled();
    expect(lk.localParticipant.setCameraEnabled).not.toHaveBeenCalled();
  });

  it("a leave during connect closes the late connection and publishes nothing", async () => {
    let finishConnect: () => void = () => {};
    lk.connect.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finishConnect = resolve;
        }),
    );
    const joining = roomVideo.join("9");
    await vi.waitFor(() => expect(lk.connect).toHaveBeenCalled());
    await roomVideo.leave();
    lk.disconnect.mockClear();
    finishConnect();
    await joining;

    expect(lk.disconnect).toHaveBeenCalledTimes(1);
    expect(roomVideo.lkRoom).toBeNull();
    expect(roomVideo.getStatus()).toBe("idle");
    expect(lk.localParticipant.setMicrophoneEnabled).not.toHaveBeenCalled();
    expect(lk.localParticipant.setCameraEnabled).not.toHaveBeenCalled();
  });

  it("abandon during a Retry's connect publishes nothing and closes the late connection", async () => {
    setMediaPrefs({ micOn: true, camOn: true });
    await roomVideo.join("9");
    let finishConnect: () => void = () => {};
    lk.connect.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finishConnect = resolve;
        }),
    );
    lk.localParticipant.setMicrophoneEnabled.mockClear();
    lk.localParticipant.setCameraEnabled.mockClear();
    const retrying = roomVideo.retry();
    await vi.waitFor(() => expect(lk.connect).toHaveBeenCalledTimes(2));
    lk.disconnect.mockClear();

    roomVideo.abandon();
    // The half-open retry room is cut synchronously, not after the queue drains.
    expect(lk.disconnect).toHaveBeenCalledTimes(1);
    expect(roomVideo.getStatus()).toBe("idle");
    finishConnect();
    await retrying;

    expect(lk.localParticipant.setMicrophoneEnabled).not.toHaveBeenCalled();
    expect(lk.localParticipant.setCameraEnabled).not.toHaveBeenCalled();
    expect(roomVideo.getStatus()).toBe("idle");
    // The ordered leave still unwinds the room.
    await roomVideo.leave();
    expect(roomVideo.lkRoom).toBeNull();
  });

  it("abandon while a Retry awaits its teardown stops the Retry from joining again", async () => {
    await roomVideo.join("9");
    let finishDisconnect: () => void = () => {};
    lk.disconnect.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finishDisconnect = resolve;
        }),
    );
    lk.connect.mockClear();
    const retrying = roomVideo.retry();
    await vi.waitFor(() => expect(lk.disconnect).toHaveBeenCalledTimes(1));

    roomVideo.abandon();
    finishDisconnect();
    await retrying;

    expect(lk.connect).not.toHaveBeenCalled();
    expect(roomVideo.getStatus()).toBe("idle");
    expect(roomVideo.lkRoom).toBeNull();
  });

  it("abandon during the publish step stops the mic from following the camera", async () => {
    setMediaPrefs({ micOn: true, camOn: true });
    let finishCam: () => void = () => {};
    lk.localParticipant.setCameraEnabled.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finishCam = resolve;
        }),
    );
    const joining = roomVideo.join("9");
    await vi.waitFor(() => expect(lk.localParticipant.setCameraEnabled).toHaveBeenCalled());
    roomVideo.abandon();
    expect(lk.disconnect).toHaveBeenCalledTimes(1);
    finishCam();
    await joining;
    expect(lk.localParticipant.setMicrophoneEnabled).not.toHaveBeenCalled();
  });

  it("abandon's own disconnect is not reported as a failed drop, and retry is then a no-op", async () => {
    await roomVideo.join("9");
    lk.disconnect.mockImplementationOnce(async () => lk.handlers.get("disconnected")?.());
    roomVideo.abandon();
    await Promise.resolve();
    expect(roomVideo.getStatus()).toBe("idle");
    lk.connect.mockClear();
    await roomVideo.retry();
    expect(lk.connect).not.toHaveBeenCalled();
  });

  it("retry after the player left is a no-op", async () => {
    lk.connect.mockRejectedValueOnce(new Error("no route"));
    await roomVideo.join("7");
    expect(roomVideo.getStatus()).toBe("failed");
    await roomVideo.leave();
    lk.connect.mockClear();

    await roomVideo.retry();

    expect(lk.connect).not.toHaveBeenCalled();
    expect(roomVideo.lkRoom).toBeNull();
  });
});
