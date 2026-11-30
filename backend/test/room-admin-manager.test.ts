import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { pino } from "pino";
import { createRoomAdminManager, type RoomAdminManager } from "../src/room-admin-manager.js";

/**
 * The room-access manager is the side-effect shell around the pure machine
 * (roomAdmin.ts, exhaustively tested separately). These cover what only the
 * shell owns: binding knocks to the session that sent them, and reclaim
 * expiry bookkeeping that must not depend on the room lookup.
 */

const ROOM = "room-1";
const RECLAIM_MS = 1_000;

interface Sent {
  target: string;
  event: string;
  payload: unknown;
}

function makeManager(capacity = 5) {
  const sessions = new Map<string, string>();
  const admits: Array<{ playerId: string; asAdmin: boolean; sessionId: string | undefined }> = [];
  const toRoom: Sent[] = [];
  const toPlayer: Sent[] = [];
  const toSpace: Sent[] = [];
  let clock = 0;
  let contextFails = false;
  let admitHook: ((playerId: string) => boolean) | undefined;
  const manager: RoomAdminManager = createRoomAdminManager({
    knockTimeoutMs: 60_000,
    reclaimMs: RECLAIM_MS,
    now: () => clock,
    isCurrentSession: (playerId, sessionId) => sessions.get(playerId) === sessionId,
    getRoomContext: () =>
      contextFails ? Promise.reject(new Error("db down")) : Promise.resolve({ capacity, spaceId: "1" }),
    resolveName: (playerId) => playerId,
    admit: (_roomId, playerId, asAdmin, sessionId) => {
      admits.push({ playerId, asAdmin, sessionId });
      return Promise.resolve(admitHook ? admitHook(playerId) : true);
    },
    toRoom: (target, event, ...payload) => toRoom.push({ target, event, payload: payload[0] }),
    toSpace: (target, event, ...payload) => toSpace.push({ target, event, payload: payload[0] }),
    toPlayer: (target, event, ...payload) => toPlayer.push({ target, event, payload: payload[0] }),
    persist: () => undefined,
    log: pino({ level: "silent" }),
  });
  /** Connect (or reload) `playerId` as session `sessionId`. */
  const connect = (playerId: string, sessionId: string): void => {
    sessions.set(playerId, sessionId);
  };
  const knock = (playerId: string): void => {
    manager.dispatch(ROOM, { type: "knock", playerId }, sessions.get(playerId));
  };
  return {
    manager,
    admits,
    toRoom,
    toPlayer,
    toSpace,
    connect,
    knock,
    setClock: (ms: number) => {
      clock = ms;
    },
    failContext: (fails: boolean) => {
      contextFails = fails;
    },
    onAdmit: (hook: (playerId: string) => boolean) => {
      admitHook = hook;
    },
  };
}

/** a is admin with b inside (b knocked and was approved). */
async function roomWithGuest(h: ReturnType<typeof makeManager>): Promise<void> {
  h.connect("a", "a1");
  h.connect("b", "b1");
  h.knock("a");
  h.knock("b");
  h.manager.dispatch(ROOM, { type: "approve", by: "a", playerId: "b" });
  await h.manager.settle();
  expect(h.admits.map((x) => x.playerId)).toEqual(["a", "b"]);
}

describe("room-admin manager: knocks are bound to the knocking session", () => {
  it("drops a queued knock whose session a second reload replaced, keeping the reclaim for the live session", async () => {
    const h = makeManager();
    await roomWithGuest(h);
    // First reload: a steps out (b inherits) with a reclaim.
    h.connect("a", "a2");
    h.manager.dispatch(ROOM, { type: "session-replaced", playerId: "a" });
    await h.manager.settle();
    // a2 knocks at the door; a second reload (a3) lands before that knock is
    // processed. The release of a2 (not in the room) withdraws its knock.
    h.knock("a");
    h.connect("a", "a3");
    h.manager.dispatch(ROOM, { type: "leave", playerId: "a" });
    await h.manager.settle();
    expect(h.admits).toHaveLength(2); // nothing admitted for the stale knock

    // The live session still walks straight back in as admin.
    h.knock("a");
    await h.manager.settle();
    expect(h.admits[2]).toEqual({ playerId: "a", asAdmin: true, sessionId: "a3" });
    expect(h.toRoom.filter((m) => m.event === "knock-pending")).toEqual([
      expect.objectContaining({ payload: { roomId: ROOM, knocks: [{ id: "b", name: "b" }] } }),
      expect.objectContaining({ payload: { roomId: ROOM, knocks: [] } }),
    ]);
  });

  it("withdraws a pending knock from a replaced session instead of admitting the replacement", async () => {
    const h = makeManager();
    h.connect("a", "a1");
    h.connect("c", "c1");
    h.knock("a");
    h.knock("c");
    await h.manager.settle();
    h.connect("c", "c2"); // c reloads; its approve races ahead of the release's leave
    h.manager.dispatch(ROOM, { type: "approve", by: "a", playerId: "c" });
    await h.manager.settle();
    expect(h.admits.map((x) => x.playerId)).toEqual(["a"]);
    expect(h.toRoom.at(-1)).toEqual({ target: ROOM, event: "knock-pending", payload: { roomId: ROOM, knocks: [] } });
  });

  it("takes a player back out when their session is replaced mid-admission", async () => {
    const h = makeManager();
    h.connect("a", "a1");
    h.connect("c", "c1");
    h.knock("a");
    h.knock("c");
    await h.manager.settle();
    h.onAdmit((playerId) => playerId !== "c");
    h.manager.dispatch(ROOM, { type: "approve", by: "a", playerId: "c" });
    await h.manager.settle();
    expect(h.toPlayer).not.toContainEqual(expect.objectContaining({ target: "c", event: "knock-result" }));
    // c is not a phantom occupant: its next knock is an ordinary request.
    h.onAdmit(() => true);
    h.connect("c", "c2");
    h.knock("c");
    await h.manager.settle();
    expect(h.toRoom.at(-1)).toEqual({
      target: ROOM,
      event: "knock-pending",
      payload: { roomId: ROOM, knocks: [{ id: "c", name: "c" }] },
    });
  });
});

describe("room-admin manager: admission bound to the knocking session through completion", () => {
  it("returns the reclaim, and replies to nobody, when a reload lands mid-admission", async () => {
    const h = makeManager();
    await roomWithGuest(h);
    h.connect("a", "a2");
    h.manager.dispatch(ROOM, { type: "session-replaced", playerId: "a" });
    await h.manager.settle();
    // a2 walks back in on its reclaim, but a3 replaces it while the admission
    // awaits; the admission rolls back.
    h.knock("a");
    h.onAdmit(() => {
      h.connect("a", "a3");
      return false;
    });
    const sentBefore = h.toPlayer.length;
    const roomBefore = h.toRoom.length;
    await h.manager.settle();
    expect(h.toPlayer.slice(sentBefore)).toEqual([]);
    // b stays admin throughout; a's rolled-back promotion is never announced.
    const announced = h.toRoom.slice(roomBefore).filter((m) => m.event === "admin-changed");
    expect(announced.map((m) => (m.payload as { admin: { id: string } | null }).admin?.id)).not.toContain("a");

    // The live session still holds the reclaim and walks straight back in as admin.
    h.onAdmit(() => true);
    h.knock("a");
    await h.manager.settle();
    expect(h.admits.at(-1)).toEqual({ playerId: "a", asAdmin: true, sessionId: "a3" });
    expect(h.toPlayer).toContainEqual({ target: "a", event: "knock-result", payload: { roomId: ROOM, result: "approved" } });
  });

  it("sends no approval when the session is replaced after the grant landed", async () => {
    const h = makeManager();
    h.connect("a", "a1");
    h.connect("c", "c1");
    h.knock("a");
    h.knock("c");
    await h.manager.settle();
    h.onAdmit((playerId) => {
      if (playerId === "c") h.connect("c", "c2");
      return true;
    });
    h.manager.dispatch(ROOM, { type: "approve", by: "a", playerId: "c" });
    await h.manager.settle();
    expect(h.toPlayer.filter((m) => m.target === "c")).toEqual([]);
  });
});

describe("room-admin manager: door state", () => {
  it("broadcasts the door from the committed occupancy after an allow-all admission rolls back", async () => {
    const h = makeManager(3);
    await roomWithGuest(h); // a + b: two of three slots
    h.connect("c", "c1");
    h.connect("d", "d1");
    h.knock("c");
    h.knock("d");
    await h.manager.settle();
    // Allow-all admits c (filling the room) and turns d away; c's session is
    // replaced while it is being admitted, so c is rolled back out.
    h.onAdmit((playerId) => playerId !== "c");
    h.manager.dispatch(ROOM, { type: "toggle-allow-all", by: "a", value: true });
    await h.manager.settle();
    const doors = h.toSpace.filter((m) => m.event === "room-open-state");
    expect(doors.at(-1)?.payload).toEqual({ roomId: ROOM, allowAll: true, atCapacity: false });
  });
});

describe("room-admin manager: reclaim expiry", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("clears an expired reclaim even while the room lookup is failing", async () => {
    const h = makeManager();
    await roomWithGuest(h);
    h.connect("a", "a2");
    h.manager.dispatch(ROOM, { type: "session-replaced", playerId: "a" });
    await h.manager.settle();
    // The database is down exactly when the reclaim's timer fires. The clock
    // is frozen, so only the timer path (not the expiresAt check) can lapse it.
    h.failContext(true);
    await vi.advanceTimersByTimeAsync(RECLAIM_MS + 1);
    await h.manager.settle();
    h.failContext(false);

    h.knock("a");
    await h.manager.settle();
    expect(h.admits).toHaveLength(2); // an ordinary knock now, not a reclaim
    expect(h.toRoom.at(-1)).toEqual({
      target: ROOM,
      event: "knock-pending",
      payload: { roomId: ROOM, knocks: [{ id: "a", name: "a" }] },
    });
  });

  it("refuses a lapsed reclaim by its timestamp even if the expiry never ran", async () => {
    const h = makeManager();
    await roomWithGuest(h);
    h.connect("a", "a2");
    h.manager.dispatch(ROOM, { type: "session-replaced", playerId: "a" });
    await h.manager.settle();
    h.setClock(RECLAIM_MS); // time has passed, but no timer fired yet
    h.knock("a");
    await h.manager.settle();
    expect(h.admits).toHaveLength(2);
  });
});
