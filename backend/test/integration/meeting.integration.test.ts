/**
 * Meeting lifecycle at the socket seam (PRD 10): the server derives the
 * all-seated trigger from real seat + room state and broadcasts the
 * meeting-lifecycle events room-scoped. The trigger rules themselves are
 * exhaustively unit-tested in test/meeting.test.ts; these tests prove the
 * wiring — real sockets, real Redis seats, real countdown timer
 * (MEETING_COUNTDOWN_MS is shrunk to 300ms by setup.ts).
 */
import { io, type Socket as ClientSocket } from "socket.io-client";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import {
  createPlayer,
  expectSilence,
  once,
  onceMatching,
  sleep,
  startServer,
  stepAcrossThreshold,
  teardown,
  walkToDoor,
  walkInside,
  walkToSeat,
  type TestServer,
} from "./helpers.js";

const COUNTDOWN_MS = Number(process.env.MEETING_COUNTDOWN_MS);
const LEAVE_GRACE_MS = Number(process.env.LEAVE_GRACE_MS);

let server: TestServer;
let base: string;
const liveSockets: ClientSocket[] = [];

function connect(token: string): ClientSocket {
  const socket = io(base, { transports: ["websocket"], auth: { token }, reconnection: false });
  liveSockets.push(socket);
  return socket;
}

async function joinAs(token: string) {
  const socket = connect(token);
  await once(socket, "connect");
  const init = once<{ selfId: string }>(socket, "init");
  socket.emit("join", { spaceId: "1" });
  return { socket, selfId: (await init).selfId };
}

interface Player {
  socket: ClientSocket;
  selfId: string;
}

/** Walk to the door, knock, and wait to be admitted (used once allow-all is
 *  open, or as the first-in admin). PRD 25.23 requires door proximity to knock. */
async function knockInto(socket: ClientSocket, roomId: string): Promise<void> {
  const approved = once<{ result: string }>(socket, "knock-result");
  walkToDoor(socket, roomId);
  socket.emit("knock", { roomId });
  expect((await approved).result).toBe("approved");
}

/**
 * The first player into a room becomes its admin (PRD 14); it then opens the
 * door (allow-all) so co-tenants can walk straight in. These meeting tests only
 * need players co-located — knock/approve gating is covered in
 * socket.integration.test.ts.
 */
async function adminInRoom(prefix: string, roomId: string): Promise<Player> {
  const user = await createPlayer(prefix);
  const { socket, selfId } = await joinAs(user.token);
  await knockInto(socket, roomId);
  const opened = onceMatching<{ roomId: string; allowAll: boolean }>(
    socket,
    "room-open-state",
    (payload) => payload.roomId === roomId && payload.allowAll,
  );
  socket.emit("toggle-allow-all", { roomId, allowAll: true });
  await opened;
  return { socket, selfId };
}

/** A co-tenant entering a room already opened by its admin (auto-admitted). */
async function joinOpenRoom(prefix: string, roomId: string): Promise<Player> {
  const user = await createPlayer(prefix);
  const { socket, selfId } = await joinAs(user.token);
  await knockInto(socket, roomId);
  return { socket, selfId };
}

async function sit(player: Player, roomId: string, seatId: number): Promise<unknown> {
  const confirmed = onceMatching<{ seatId: number; playerId: string | null }>(
    player.socket,
    "seat-update",
    (seat) => seat.seatId === seatId && seat.playerId === player.selfId,
  );
  // PRD 25.23: walk onto the seat (in-room + proximity) before sitting.
  await walkToSeat(player.socket, roomId, seatId);
  player.socket.emit("seat-sit", { roomId, seatId });
  return confirmed;
}

beforeAll(async () => {
  server = await startServer();
  base = server.baseUrl;
});

afterEach(async () => {
  for (const socket of liveSockets.splice(0)) socket.disconnect();
  // Let grace timers from this test's players expire so their delayed
  // stand/leave dispatches cannot broadcast into the next test's room.
  await sleep(LEAVE_GRACE_MS + 200);
});

afterAll(async () => {
  await teardown(server);
});

describe("meeting trigger", () => {
  it("a solo sitter starts no countdown", async () => {
    const a = await adminInRoom("ms", "1");
    await sit(a, "1", 0);
    await expectSilence(a.socket, "meeting-countdown");
  });

  it("all seated (2 players) starts a countdown for both, then the meeting", async () => {
    const a = await adminInRoom("m2a", "1");
    const b = await joinOpenRoom("m2b", "1");

    await sit(a, "1", 0);
    const countdownA = once<{ roomId: string; durationMs: number; participants: { id: string; name: string }[] }>(
      a.socket,
      "meeting-countdown",
    );
    const countdownB = once(b.socket, "meeting-countdown");
    const startedA = once<{ roomId: string; participants: { id: string }[] }>(a.socket, "meeting-started");
    const startedB = once<{ roomId: string; participants: { id: string }[] }>(b.socket, "meeting-started");
    await sit(b, "1", 1);

    const countdown = await countdownA;
    await countdownB;
    expect(countdown.roomId).toBe("1");
    expect(countdown.durationMs).toBe(COUNTDOWN_MS);
    expect(countdown.participants.map((participant) => participant.id).sort()).toEqual(
      [a.selfId, b.selfId].sort(),
    );

    const started = await startedA;
    await startedB;
    expect(started.participants.map((participant) => participant.id).sort()).toEqual([a.selfId, b.selfId].sort());
  });

  it("meeting events are room-scoped: a player outside the room hears nothing", async () => {
    const outsider = await createPlayer("mout");
    const { socket: outsiderSocket } = await joinAs(outsider.token);
    const a = await adminInRoom("mra", "2");
    const b = await joinOpenRoom("mrb", "2");

    await sit(a, "2", 0);
    const started = once(a.socket, "meeting-started");
    await sit(b, "2", 1);
    await started;
    await expectSilence(outsiderSocket, "meeting-countdown");
    await expectSilence(outsiderSocket, "meeting-started");
  });

  it("standing during the countdown cancels it and no meeting starts", async () => {
    const a = await adminInRoom("mca", "3");
    const b = await joinOpenRoom("mcb", "3");

    await sit(a, "3", 0);
    const countdown = once(b.socket, "meeting-countdown");
    await sit(b, "3", 1);
    await countdown;

    const canceledA = once<{ roomId: string; reason: string }>(a.socket, "meeting-countdown-canceled");
    b.socket.emit("seat-stand");
    expect((await canceledA).reason).toBe("stand");
    // The canceled countdown's timer must never fire.
    await expectSilence(a.socket, "meeting-started", COUNTDOWN_MS + 300);
  });

  it("an unseated entry cancels the countdown; it re-arms when the entrant sits", async () => {
    const a = await adminInRoom("mea", "4");
    const b = await joinOpenRoom("meb", "4");
    // Pre-connect the entrant: only the (fast) knock round trip may sit
    // between the countdown arming and the cancellation, or the 300ms
    // countdown could elapse first and flake the test.
    const userC = await createPlayer("mec");
    const c: Player = await joinAs(userC.token);

    await sit(a, "4", 0);
    const countdown = once(a.socket, "meeting-countdown");
    await sit(b, "4", 1);
    await countdown;

    const canceled = once<{ reason: string }>(a.socket, "meeting-countdown-canceled");
    // Room 4 is open (allow-all): c's knock auto-admits; walking INSIDE
    // unseated is what makes them an occupant who cancels the countdown.
    await knockInto(c.socket, "4");
    await walkInside(c.socket, "4");
    expect((await canceled).reason).toBe("unseated-entry");

    const rearmed = once<{ participants: { id: string }[] }>(a.socket, "meeting-countdown");
    const started = once<{ participants: { id: string }[] }>(c.socket, "meeting-started");
    await sit(c, "4", 2);
    expect((await rearmed).participants).toHaveLength(3);
    expect((await started).participants.map((participant) => participant.id).sort()).toEqual(
      [a.selfId, b.selfId, c.selfId].sort(),
    );
  });

  it("an admitted visitor still at the door does not block the meeting (large-room regression)", async () => {
    const a = await adminInRoom("mda", "6");
    const b = await joinOpenRoom("mdb", "6");
    const userC = await createPlayer("mdc");
    const c: Player = await joinAs(userC.token);

    // c is admitted (joins the room channel) but never walks in.
    await knockInto(c.socket, "6");
    await sit(a, "6", 0);
    const started = once<{ participants: { id: string }[] }>(a.socket, "meeting-started");
    await sit(b, "6", 1);
    expect((await started).participants.map((p) => p.id).sort()).toEqual([a.selfId, b.selfId].sort());
  });

  it("a visitor admitted while already inside re-arms the meeting on stepping back out to the door", async () => {
    const a = await adminInRoom("mta", "2");
    const b = await joinOpenRoom("mtb", "2");
    const userC = await createPlayer("mtc");
    const c: Player = await joinAs(userC.token);

    // The open door lets c walk into the interior BEFORE admission; it then
    // knocks from just inside and is admitted while standing in the room.
    walkToDoor(c.socket, "2");
    await stepAcrossThreshold(c.socket, "2", true);
    await knockInto(c.socket, "2");

    // c stands inside unseated, so the two sitters cannot arm a countdown.
    await sit(a, "2", 0);
    await sit(b, "2", 1);
    await expectSilence(a.socket, "meeting-countdown");

    // c's first move after admission takes them back out to the doorway: that
    // crossing must re-check the trigger, so the all-seated room now starts.
    const countdown = once(a.socket, "meeting-countdown");
    const started = once<{ participants: { id: string }[] }>(a.socket, "meeting-started", 3_000);
    await stepAcrossThreshold(c.socket, "2", false);
    await countdown;
    expect((await started).participants.map((p) => p.id).sort()).toEqual([a.selfId, b.selfId].sort());
  });

  it("a fresh login replacing a seated participant releases them from the meeting and its traffic", async () => {
    const b = await adminInRoom("mxb", "3");
    const userA = await createPlayer("mxa");
    const a: Player = await joinAs(userA.token);
    await knockInto(a.socket, "3");

    await sit(a, "3", 0);
    const started = once(b.socket, "meeting-started");
    await sit(b, "3", 1);
    await started;

    // A second tab logs in fresh (not a recovery): it respawns in the world,
    // so the old seated session must leave the meeting immediately.
    const left = onceMatching<{ playerId: string }>(
      b.socket,
      "meeting-participant-left",
      (payload) => payload.playerId === a.selfId,
    );
    const fresh = await joinAs(userA.token);
    expect(fresh.selfId).toBe(a.selfId);
    expect((await left).playerId).toBe(a.selfId);

    // The meeting continues for b alone; b's reaction never reaches a's new
    // session (which is not in the room).
    const echo = once(b.socket, "meeting-signal");
    const leaked = expectSilence(fresh.socket, "meeting-signal", 500);
    b.socket.emit("meeting-signal", { kind: "reaction", reaction: "heart" });
    await echo;
    await leaked;
  });

  it("a latecomer who sits mid-meeting joins in place with the full roster", async () => {
    const a = await adminInRoom("mla", "5");
    const b = await joinOpenRoom("mlb", "5");

    await sit(a, "5", 0);
    const started = once(a.socket, "meeting-started");
    await sit(b, "5", 1);
    await started;

    // Entering an active meeting room unseated cancels nothing (no countdown
    // is pending) and does not disturb the meeting.
    const c = await joinOpenRoom("mlc", "5");
    await expectSilence(a.socket, "meeting-ended");

    const joinedSeenByA = once<{
      participant: { id: string; name: string };
      participants: { id: string }[];
    }>(a.socket, "meeting-participant-joined");
    const joinedSeenByC = once<{ participant: { id: string }; participants: { id: string }[] }>(
      c.socket,
      "meeting-participant-joined",
    );
    await sit(c, "5", 2);

    const joined = await joinedSeenByA;
    expect(joined.participant.id).toBe(c.selfId);
    expect(joined.participants.map((participant) => participant.id).sort()).toEqual(
      [a.selfId, b.selfId, c.selfId].sort(),
    );
    // The latecomer's own client gets the same roster (it never saw meeting-started).
    expect((await joinedSeenByC).participants).toHaveLength(3);
  });

  it("a participant standing leaves alone; the last leaver ends the meeting", async () => {
    const a = await adminInRoom("mfa", "6");
    const b = await joinOpenRoom("mfb", "6");

    await sit(a, "6", 0);
    const started = once(a.socket, "meeting-started");
    await sit(b, "6", 1);
    await started;

    const leftSeenByA = once<{ playerId: string }>(a.socket, "meeting-participant-left");
    b.socket.emit("seat-stand");
    expect((await leftSeenByA).playerId).toBe(b.selfId);
    // One participant remains: the meeting continues (no auto-end at 1).
    await expectSilence(a.socket, "meeting-ended");

    const ended = once<{ roomId: string }>(a.socket, "meeting-ended");
    const lastLeft = once<{ playerId: string }>(a.socket, "meeting-participant-left");
    a.socket.emit("seat-stand");
    expect((await lastLeft).playerId).toBe(a.selfId);
    expect((await ended).roomId).toBe("6");
  });

  it("a disconnected participant leaves the meeting only after the grace window", async () => {
    const a = await adminInRoom("mga", "1");
    const b = await joinOpenRoom("mgb", "1");

    await sit(a, "1", 0);
    const started = once(a.socket, "meeting-started");
    await sit(b, "1", 1);
    await started;

    b.socket.disconnect();
    // Within grace the seat is held: no participant-left yet.
    await expectSilence(a.socket, "meeting-participant-left", Math.floor(LEAVE_GRACE_MS / 2));
    const left = await onceMatching<{ playerId: string }>(
      a.socket,
      "meeting-participant-left",
      (payload) => payload.playerId === b.selfId,
      LEAVE_GRACE_MS + 2_000,
    );
    expect(left.playerId).toBe(b.selfId);
    const ended = once(a.socket, "meeting-ended");
    a.socket.emit("seat-stand");
    await ended;
  });
});

describe("admin reload (fresh login replacing the room admin)", () => {
  /** Admin `a` alone in a knock-mode room admits `b` by approving its knock. */
  async function knockModeRoomWithGuest(roomId: string, prefix: string) {
    const userA = await createPlayer(`${prefix}a`);
    const a: Player = await joinAs(userA.token);
    await knockInto(a.socket, roomId);
    const userB = await createPlayer(`${prefix}b`);
    const b: Player = await joinAs(userB.token);
    const pending = onceMatching<{ knocks: Array<{ id: string }> }>(
      a.socket,
      "knock-pending",
      (payload) => payload.knocks.some((k) => k.id === b.selfId),
    );
    const approved = once<{ result: string }>(b.socket, "knock-result");
    walkToDoor(b.socket, roomId);
    b.socket.emit("knock", { roomId });
    await pending;
    a.socket.emit("approve-knock", { roomId, playerId: b.selfId });
    expect((await approved).result).toBe("approved");
    return { userA, a, b };
  }

  it("walks the reloaded admin straight back in as admin, and both can start a meeting", async () => {
    const { userA, a, b } = await knockModeRoomWithGuest("4", "rl");
    await walkInside(b.socket, "4");

    // The reload: a fresh connection joins while the old socket is still live.
    // Adminship hands off at once, so the remaining player is never left
    // waiting on an admin who is mid-reload.
    const handedOff = onceMatching<{ admin: { id: string } | null }>(
      b.socket,
      "admin-changed",
      (payload) => payload.admin?.id === b.selfId,
    );
    const fresh: Player = await joinAs(userA.token);
    expect(fresh.selfId).toBe(a.selfId);
    await handedOff;

    // Walking back to the door re-admits without a knock request, and the
    // returning admin takes adminship back.
    const noKnockRequest = expectSilence(b.socket, "knock-pending", 500);
    const readmitted = once<{ roomId: string; result: string }>(fresh.socket, "knock-result");
    const regained = onceMatching<{ admin: { id: string } | null }>(
      b.socket,
      "admin-changed",
      (payload) => payload.admin?.id === a.selfId,
    );
    const selfAdmin = onceMatching<{ admin: { id: string } | null }>(
      fresh.socket,
      "admin-changed",
      (payload) => payload.admin?.id === a.selfId,
    );
    walkToDoor(fresh.socket, "4");
    fresh.socket.emit("knock", { roomId: "4" });
    expect(await readmitted).toEqual({ roomId: "4", result: "approved" });
    await regained;
    await selfAdmin;
    await noKnockRequest;

    // Both sit: the meeting starts for the returning admin and the guest.
    await sit(fresh, "4", 0);
    const startedForAdmin = once(fresh.socket, "meeting-started");
    const startedForGuest = once(b.socket, "meeting-started");
    await sit(b, "4", 1);
    await startedForAdmin;
    await startedForGuest;
  });

  it("never leaves a knocker waiting on an admin who reloaded out of an otherwise empty room", async () => {
    const userA = await createPlayer("rka");
    const a: Player = await joinAs(userA.token);
    await knockInto(a.socket, "6");
    const userB = await createPlayer("rkb");
    const b: Player = await joinAs(userB.token);
    const pending = onceMatching<{ knocks: Array<{ id: string }> }>(
      a.socket,
      "knock-pending",
      (payload) => payload.knocks.some((k) => k.id === b.selfId),
    );
    const answered = once<{ roomId: string; result: string }>(b.socket, "knock-result");
    walkToDoor(b.socket, "6");
    b.socket.emit("knock", { roomId: "6" });
    await pending;

    // The admin reloads before answering: the room empties, so the knock is
    // answered (denied) at once rather than hanging until it times out…
    await joinAs(userA.token);
    expect(await answered).toEqual({ roomId: "6", result: "denied" });

    // …and knocking again walks the knocker into the empty room as its admin.
    const admitted = once<{ roomId: string; result: string }>(b.socket, "knock-result");
    const promoted = onceMatching<{ admin: { id: string } | null }>(
      b.socket,
      "admin-changed",
      (payload) => payload.admin?.id === b.selfId,
    );
    b.socket.emit("knock", { roomId: "6" });
    expect(await admitted).toEqual({ roomId: "6", result: "approved" });
    await promoted;
  });
});

describe("meeting chat anti-spam (PRD 25.11)", () => {
  it("refuses the 21st meeting-chat line in the window with a typed cooldown", async () => {
    // The cooldown is enforced on the meeting-chat send regardless of whether a
    // live meeting exists — being in a room is enough to type; the limiter guards
    // the send itself. The window is 20 per player, so the 21st is refused.
    const a = await adminInRoom("spamc", "1");
    for (let index = 0; index < 20; index += 1) {
      a.socket.emit("meeting-chat", { text: `spam ${index}` });
    }
    const cooled = once<{ scope: string; retryAfterMs: number }>(a.socket, "chat-cooldown");
    a.socket.emit("meeting-chat", { text: "one too many" });
    const payload = await cooled;
    expect(payload.scope).toBe("meeting");
    expect(payload.retryAfterMs).toBeGreaterThan(0);
  });
});

describe("meeting signals: hands and reactions fan out to participants", () => {
  interface SignalMsg {
    roomId: string;
    id: string;
    name: string;
    signal: { kind: "hand"; raised: boolean } | { kind: "reaction"; reaction: string };
  }

  it("a raised hand and a reaction reach every participant (sender included), not a spectator", async () => {
    const userA = await createPlayer("msa");
    const a: Player = await joinAs(userA.token);
    await knockInto(a.socket, "1");
    const opened = onceMatching<{ roomId: string; allowAll: boolean }>(
      a.socket,
      "room-open-state",
      (payload) => payload.roomId === "1" && payload.allowAll,
    );
    a.socket.emit("toggle-allow-all", { roomId: "1", allowAll: true });
    await opened;
    const userB = await createPlayer("msb");
    const b: Player = await joinAs(userB.token);
    await knockInto(b.socket, "1");

    await sit(a, "1", 0);
    const started = once(a.socket, "meeting-started");
    await sit(b, "1", 1);
    await started;
    // An unseated latecomer is in the room but not a participant.
    const c = await joinOpenRoom("msc", "1");

    const handSeenByA = once<SignalMsg>(a.socket, "meeting-signal");
    const handSeenByB = once<SignalMsg>(b.socket, "meeting-signal");
    const spectatorHand = expectSilence(c.socket, "meeting-signal", 500);
    a.socket.emit("meeting-signal", { kind: "hand", raised: true });
    const expected = { roomId: "1", id: a.selfId, name: userA.username, signal: { kind: "hand", raised: true } };
    expect(await handSeenByA).toEqual(expected);
    expect(await handSeenByB).toEqual(expected);
    await spectatorHand;

    const reactSeenByA = once<SignalMsg>(a.socket, "meeting-signal");
    b.socket.emit("meeting-signal", { kind: "reaction", reaction: "party" });
    expect(await reactSeenByA).toEqual({
      roomId: "1",
      id: b.selfId,
      name: userB.username,
      signal: { kind: "reaction", reaction: "party" },
    });

    // A malformed signal is dropped silently.
    const dropped = expectSilence(a.socket, "meeting-signal", 500);
    b.socket.emit("meeting-signal", { kind: "reaction", reaction: "skull" });
    await dropped;
  });
});
