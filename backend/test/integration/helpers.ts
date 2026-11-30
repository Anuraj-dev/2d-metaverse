/**
 * Shared plumbing for the integration suite. Boots the real app in-process on
 * an ephemeral port (same wiring as production via createServer()) against the
 * services configured in setup.ts.
 */
import type { AddressInfo } from "node:net";
import type { Socket as ClientSocket } from "socket.io-client";
import { createServer } from "../../src/app.js";
import { issueToken } from "../../src/auth.js";
import { getGeometryManifest } from "../../src/geometry.js";
import { pool } from "../../src/db.js";
import { migrate } from "../../src/migrate.js";
import { PROXIMITY_TOLERANCE_TILES, insideRoom, nearRoomDoor } from "../../src/proximity.js";
import { hashSecret } from "../../src/password.js";
import { redis } from "../../src/redis.js";
import { seed } from "../../src/seed.js";

const runId = `it${Date.now().toString(36)}${Math.floor(Math.random() * 1000)}`;

/** Unique lowercase username for this run; cleaned up by deleteRunUsers(). */
export function uniqueName(prefix: string): string {
  return `${runId}_${prefix}`.toLowerCase().slice(0, 32);
}

export interface TestServer {
  baseUrl: string;
  close: () => Promise<void>;
}

/**
 * Prepare the schema and seed data (both idempotent), flush the dedicated
 * Redis test DB, and boot the app on an ephemeral port. Callers own close().
 */
export async function startServer(): Promise<TestServer> {
  if (!redis.isOpen) await redis.connect();
  await redis.flushDb(); // never assume clean state — logical DB 1 is ours
  await migrate();
  await seed();
  const { server, io } = createServer();
  const baseUrl = await new Promise<string>((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve(`http://127.0.0.1:${(server.address() as AddressInfo).port}`));
  });
  return {
    baseUrl,
    close: async () => {
      void io.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  };
}

/** Delete every user created by this run and disconnect the shared clients. */
export async function teardown(server?: TestServer): Promise<void> {
  await pool.query("DELETE FROM users WHERE username LIKE $1", [`${runId}\\_%`]);
  if (server) await server.close();
  if (redis.isOpen) await redis.flushDb();
  if (redis.isOpen) await redis.quit();
  await pool.end();
}

export interface ApiResult {
  status: number;
  json: any;
}

export async function api(
  baseUrl: string,
  path: string,
  options: { token?: string; body?: unknown; method?: string } = {}
): Promise<ApiResult> {
  const { token, body, method = body ? "POST" : "GET" } = options;
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      ...(body ? { "content-type": "application/json" } : {}),
      ...(token ? { authorization: `Bearer ${token}` } : {})
    },
    ...(body ? { body: JSON.stringify(body) } : {})
  });
  let json: unknown;
  try {
    json = await response.json();
  } catch {
    json = null;
  }
  return { status: response.status, json };
}

export const TEST_PASSWORD = "integration-password-123";

/** Sign a user up through the real REST API and return their JWT. */
export async function createUser(baseUrl: string, prefix: string): Promise<{ username: string; token: string }> {
  const username = uniqueName(prefix);
  const signup = await api(baseUrl, "/api/v1/signup", { body: { username, password: TEST_PASSWORD } });
  if (signup.status !== 200) throw new Error(`signup failed for ${username}: ${signup.status}`);
  const signin = await api(baseUrl, "/api/v1/signin", { body: { username, password: TEST_PASSWORD } });
  if (signin.status !== 200) throw new Error(`signin failed for ${username}: ${signin.status}`);
  return { username, token: signin.json.token as string };
}

let sharedHash: Promise<string> | undefined;

/**
 * Create a user directly in Postgres and mint their JWT with the server's own
 * signer. Sidesteps the REST auth limiter (40 requests / 15 min / IP shared
 * per process) so socket suites can create many players; the REST paths get
 * their own dedicated coverage in the API suite.
 */
export async function createPlayer(prefix: string): Promise<{ id: string; username: string; token: string }> {
  sharedHash ??= hashSecret(TEST_PASSWORD);
  const username = uniqueName(prefix);
  const inserted = await pool.query<{ id: string }>(
    "INSERT INTO users (username, password_hash) VALUES ($1, $2) RETURNING id",
    [username, await sharedHash]
  );
  const id = inserted.rows[0]!.id;
  return { id, username, token: issueToken({ id, username }) };
}

/** Await one emission of an event, failing loudly on timeout. */
export function once<T = any>(socket: ClientSocket, event: string, timeoutMs = 3_000): Promise<T> {
  return onceMatching(socket, event, () => true, timeoutMs);
}

/**
 * Await the first emission of an event whose payload satisfies the predicate,
 * ignoring the rest. Needed where late grace-timers from a previous test's
 * disconnected players can still broadcast into the shared space.
 */
export function onceMatching<T = any>(
  socket: ClientSocket,
  event: string,
  predicate: (payload: T) => boolean,
  timeoutMs = 3_000
): Promise<T> {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      socket.off(event, listener);
      reject(new Error(`Timed out waiting for "${event}"`));
    }, timeoutMs);
    const listener = (payload: T) => {
      if (!predicate(payload)) return;
      clearTimeout(timeout);
      socket.off(event, listener);
      resolve(payload);
    };
    socket.on(event, listener);
  });
}

/** Assert an event (optionally: matching a predicate) does NOT arrive within the window. */
export async function expectSilence(
  socket: ClientSocket,
  event: string,
  windowMs = 300,
  predicate: (payload: any) => boolean = () => true
): Promise<void> {
  let received: unknown;
  const listener = (payload: unknown) => {
    if (received === undefined && predicate(payload)) received = payload ?? "(no payload)";
  };
  socket.on(event, listener);
  await sleep(windowMs);
  socket.off(event, listener);
  if (received !== undefined) {
    throw new Error(`Expected no "${event}" but received: ${JSON.stringify(received)}`);
  }
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/* --------- door/seat proximity positioning (PRD 25.23 gated flows) ----------
 * The server now requires authoritative door proximity to knock and seat
 * proximity (plus tracked room membership) to sit — checked against each
 * socket's own move-anchor. So a test must physically walk a player to the door
 * before knocking / to the seat before sitting. Coordinates are derived from the
 * authoritative geometry manifest (not hardcoded) so they follow a regenerated
 * campus automatically. */

function doorCenter(roomId: string): { x: number; y: number } {
  const door = getGeometryManifest().doors.find((d) => d.roomId === roomId);
  if (!door) throw new Error(`no door geometry for room ${roomId}`);
  return { x: door.x + Math.floor(door.width / 2), y: door.y + Math.floor(door.height / 2) };
}

function seatCenter(roomId: string, seatId: number): { x: number; y: number } {
  const manifest = getGeometryManifest();
  const seat = manifest.seats.find((s) => s.roomId === roomId && s.seatId === seatId);
  if (!seat) throw new Error(`no seat geometry for room ${roomId} seat ${seatId}`);
  const half = Math.floor(manifest.tile.size / 2);
  return { x: seat.x + half, y: seat.y + half };
}

/**
 * Walk `socket` to a room's door — call immediately before emitting `knock`.
 * The move to the door is a player's FIRST move, which re-anchors from spawn
 * regardless of distance and is always accepted; the server sets `moveAnchor`
 * synchronously before the following `knock` handler runs, so no wait is needed.
 */
export function walkToDoor(socket: ClientSocket, roomId: string): void {
  const { x, y } = doorCenter(roomId);
  socket.emit("move", { x, y, dir: "down" });
}

/**
 * Walk an admitted `socket` from its door anchor onto a seat — call immediately
 * before emitting `seat-sit`. The door→seat step is a SECOND move (speed-
 * checked): a settle delay grows the time-integrated speed budget past the
 * ≤112px intra-room distance so the step is in-envelope and the anchor advances
 * onto the seat before the sit is validated.
 */
export async function walkToSeat(socket: ClientSocket, roomId: string, seatId: number): Promise<void> {
  const { x, y } = seatCenter(roomId, seatId);
  await sleep(250);
  socket.emit("move", { x, y, dir: "down" });
}

/**
 * Step an admitted `socket` from its door anchor two tiles INTO the room's
 * interior (towards the room centre) without sitting — the server counts a
 * player as standing "in the room" for the meeting trigger only once their
 * anchor is inside the interior. Same settle delay as `walkToSeat`.
 */
export async function walkInside(socket: ClientSocket, roomId: string): Promise<void> {
  const manifest = getGeometryManifest();
  const room = manifest.rooms.find((r) => r.roomId === roomId);
  if (!room) throw new Error(`no interior geometry for room ${roomId}`);
  const door = doorCenter(roomId);
  const inward = room.y + room.height / 2 > door.y ? 1 : -1;
  await sleep(250);
  socket.emit("move", { x: door.x, y: door.y + inward * 2 * manifest.tile.size, dir: inward > 0 ? "down" : "up" });
}

/**
 * A point on the door's inward axis that is still within knock range of the
 * door AND on the requested side of the interior threshold (`inside` true: the
 * anchor already counts as standing in the room; false: it is in the doorway /
 * just outside). Derived from the same pure predicates the server uses, so it
 * follows a regenerated campus.
 */
function thresholdPoint(roomId: string, inside: boolean): { x: number; y: number } {
  const manifest = getGeometryManifest();
  const room = manifest.rooms.find((r) => r.roomId === roomId);
  if (!room) throw new Error(`no interior geometry for room ${roomId}`);
  const door = doorCenter(roomId);
  const inward = room.y + room.height / 2 > door.y ? 1 : -1;
  const tolerance = PROXIMITY_TOLERANCE_TILES * manifest.tile.size;
  // Walk from well outside to well inside; the first point on the wanted side
  // that is still knock-range of the door wins (inside) / the last one (outside).
  let found: { x: number; y: number } | undefined;
  for (let step = -2 * manifest.tile.size; step <= 2 * manifest.tile.size; step += 1) {
    const point = { x: door.x, y: door.y + inward * step };
    if (!nearRoomDoor(point, manifest.doors, roomId, tolerance)) continue;
    if (insideRoom(point, manifest.rooms, roomId) !== inside) continue;
    found = point;
    if (inside) break;
  }
  if (!found) throw new Error(`no ${inside ? "inside" : "doorway"} knock point for room ${roomId}`);
  return found;
}

/**
 * Step `socket` (already anchored at the door) across the room's interior
 * threshold while staying in knock range of the door — `inside` true lands just
 * within the interior, false just outside it. Same settle delay as `walkToSeat`.
 */
export async function stepAcrossThreshold(socket: ClientSocket, roomId: string, inside: boolean): Promise<void> {
  const { x, y } = thresholdPoint(roomId, inside);
  await sleep(250);
  socket.emit("move", { x, y, dir: "down" });
}

function boardSeatCenter(tableId: string, seat: number): { x: number; y: number } {
  const manifest = getGeometryManifest();
  const chair = manifest.boardSeats.find((s) => s.tableId === tableId && s.seat === seat);
  if (!chair) throw new Error(`no board seat geometry for table ${tableId} seat ${seat}`);
  const half = Math.floor(manifest.tile.size / 2);
  return { x: chair.x + half, y: chair.y + half };
}

/**
 * Walk `socket` onto a plaza board chair — call immediately before emitting
 * `board-sit` (PRD 25.24 gates the sit on anchor proximity to the chair tile).
 * This is the player's FIRST move, which re-anchors from spawn regardless of
 * distance and is always accepted; the server sets `moveAnchor` synchronously
 * before the following `board-sit` handler runs, so no wait is needed.
 */
export function walkToBoardSeat(socket: ClientSocket, tableId: string, seat: number): void {
  const { x, y } = boardSeatCenter(tableId, seat);
  socket.emit("move", { x, y, dir: "down" });
}
