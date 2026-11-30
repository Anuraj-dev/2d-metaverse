/**
 * Ordering of room/meeting state hand-offs against LiveKit evictions. LiveKit
 * is the one external call in these paths, so it is stubbed here with a gate
 * the test holds closed to model a slow media server: state transitions
 * (admin succession, meeting stand/sit) must never wait behind it, and a
 * player's seat changes must apply in the order they were made.
 */
import { io, type Socket as ClientSocket } from "socket.io-client";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
  createPlayer,
  expectSilence,
  once,
  onceMatching,
  sleep,
  startServer,
  teardown,
  walkToDoor,
  walkToSeat,
  type TestServer,
} from "./helpers.js";

const media = vi.hoisted(() => {
  let gate: Promise<void> | null = null;
  let open: () => void = () => undefined;
  return {
    hold(): void {
      gate = new Promise<void>((resolve) => {
        open = resolve;
      });
    },
    release(): void {
      open();
      gate = null;
    },
    /** Only private-room evictions stall; world-media evictions pass. */
    wait(roomName: string): Promise<void> {
      return roomName.startsWith("room:") ? (gate ?? Promise.resolve()) : Promise.resolve();
    },
  };
});

vi.mock("../../src/media.js", () => ({
  removeMediaParticipant: (roomName: string): Promise<void> => media.wait(roomName),
}));

const LEAVE_GRACE_MS = Number(process.env.LEAVE_GRACE_MS);

let server: TestServer;
const liveSockets: ClientSocket[] = [];

interface Player {
  socket: ClientSocket;
  selfId: string;
}

function connect(token: string): ClientSocket {
  const socket = io(server.baseUrl, { transports: ["websocket"], auth: { token }, reconnection: false });
  liveSockets.push(socket);
  return socket;
}

async function joinAs(token: string): Promise<Player> {
  const socket = connect(token);
  await once(socket, "connect");
  const init = once<{ selfId: string }>(socket, "init");
  socket.emit("join", { spaceId: "1" });
  return { socket, selfId: (await init).selfId };
}

async function knockInto(socket: ClientSocket, roomId: string): Promise<void> {
  const approved = once<{ result: string }>(socket, "knock-result");
  walkToDoor(socket, roomId);
  socket.emit("knock", { roomId });
  expect((await approved).result).toBe("approved");
}

async function sit(player: Player, roomId: string, seatId: number): Promise<void> {
  const confirmed = onceMatching<{ seatId: number; playerId: string | null }>(
    player.socket,
    "seat-update",
    (seat) => seat.seatId === seatId && seat.playerId === player.selfId,
  );
  await walkToSeat(player.socket, roomId, seatId);
  player.socket.emit("seat-sit", { roomId, seatId });
  await confirmed;
}

/** Admin `a` (allow-all on) and guest `b`, both seated, meeting live. */
async function liveMeeting(prefix: string, roomId: string) {
  const userA = await createPlayer(`${prefix}a`);
  const a = await joinAs(userA.token);
  await knockInto(a.socket, roomId);
  const opened = onceMatching<{ allowAll: boolean }>(a.socket, "room-open-state", (p) => p.allowAll);
  a.socket.emit("toggle-allow-all", { roomId, allowAll: true });
  await opened;
  const userB = await createPlayer(`${prefix}b`);
  const b = await joinAs(userB.token);
  await knockInto(b.socket, roomId);
  const started = once(b.socket, "meeting-started");
  await sit(a, roomId, 0);
  await sit(b, roomId, 1);
  await started;
  return { userA, a, b };
}

beforeAll(async () => {
  server = await startServer();
});

afterEach(async () => {
  media.release();
  for (const socket of liveSockets.splice(0)) socket.disconnect();
  await sleep(LEAVE_GRACE_MS + 200);
});

afterAll(async () => {
  await teardown(server);
});

describe("slow LiveKit eviction", () => {
  it("does not hold up the admin hand-off when a seated admin reloads", async () => {
    const { userA, a, b } = await liveMeeting("mo7", "2");
    // Back to knock mode, with a knock waiting on the admin.
    const closed = onceMatching<{ allowAll: boolean }>(a.socket, "room-open-state", (p) => !p.allowAll);
    a.socket.emit("toggle-allow-all", { roomId: "2", allowAll: false });
    await closed;
    const userC = await createPlayer("mo7c");
    const c = await joinAs(userC.token);
    const pending = onceMatching<{ knocks: Array<{ id: string }> }>(a.socket, "knock-pending", (p) =>
      p.knocks.some((k) => k.id === c.selfId),
    );
    walkToDoor(c.socket, "2");
    c.socket.emit("knock", { roomId: "2" });
    await pending;

    // LiveKit stalls; the admin reloads mid-meeting.
    media.hold();
    const handedOff = onceMatching<{ admin: { id: string } | null }>(
      b.socket,
      "admin-changed",
      (p) => p.admin?.id === b.selfId,
      1_500,
    );
    const reloaded = joinAs(userA.token);
    await handedOff;

    // The successor answers the waiting knock while LiveKit is still stalled.
    const admitted = once<{ result: string }>(c.socket, "knock-result");
    b.socket.emit("approve-knock", { roomId: "2", playerId: c.selfId });
    expect((await admitted).result).toBe("approved");
    await reloaded; // the reload itself completed without waiting on LiveKit
  });

  it("keeps a player in the meeting when they stand and sit straight back down", async () => {
    const { a, b } = await liveMeeting("mo5", "3");
    media.hold(); // the stand's eviction stalls
    const left = onceMatching<{ playerId: string }>(b.socket, "meeting-participant-left", (p) => p.playerId === a.selfId);
    const rejoined = onceMatching<{ participant: { id: string } }>(
      b.socket,
      "meeting-participant-joined",
      (p) => p.participant.id === a.selfId,
    );
    a.socket.emit("seat-stand");
    a.socket.emit("seat-sit", { roomId: "3", seatId: 0 });
    // The stand reaches the meeting at once, eviction or not...
    expect((await left).playerId).toBe(a.selfId);
    await sleep(200);
    media.release();
    // ...and the re-sit lands after it, so a is a participant again.
    expect((await rejoined).participant.id).toBe(a.selfId);
  });

  it("never lets a queued sit from an expired session seat the player's fresh session", async () => {
    const { userA, a, b } = await liveMeeting("mo3", "4");
    media.hold(); // the stand's eviction stalls, so the re-sit queues behind it
    a.socket.emit("seat-stand");
    a.socket.emit("seat-sit", { roomId: "4", seatId: 0 });
    await sleep(100);
    a.socket.disconnect();
    await sleep(LEAVE_GRACE_MS + 200); // grace expires: the old session is gone
    // a signs back in and re-enters through the still-open door.
    const fresh = await joinAs(userA.token);
    await knockInto(fresh.socket, "4");
    const sat = expectSilence(b.socket, "seat-update", 500, (p: { playerId: string | null }) => p.playerId === a.selfId);
    media.release(); // the stale sit now gets its turn
    await sat;
  });
});
