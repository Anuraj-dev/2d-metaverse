/**
 * Side-effect shell around the pure room-access machine (roomAdmin.ts). Owns
 * per-room machine state, the per-knock timeout timers, a Redis mirror of the
 * live state (with TTL), and the translation of machine effects into
 * room-scoped, space-scoped, and per-player socket messages plus the actual
 * room-access grant write (via the injected `admit`).
 *
 * Modeled on meeting-manager.ts: dependencies are injected so the manager stays
 * unit-testable without Socket.IO or Redis, and dispatches are serialized per
 * room through a promise queue — each event awaits a fresh room context
 * (capacity + space) so two racing knocks cannot interleave their transitions.
 *
 * Knocks are bound to the session (socket id) that sent them: a page reload can
 * replace that session while its knock is still queued, and admission must
 * never land on the replacement (which respawned in the world). Each knock is
 * re-checked when its turn in the queue comes — and pending knockers again
 * before an approve / allow-all admits them — so a stale knock is dropped
 * without touching state (a reclaim is consumed only by a real admission).
 *
 * The Redis mirror is write-through only: on a process restart every socket is
 * gone, so restoring occupants would strand ghosts. The mirror is therefore
 * cleared at boot via `resetEphemeralGameState` (the `room-admin:*` prefix) and
 * exists for observability + parity with the board mirror, never for restore.
 */
import type { ServerToClientEvents } from "@metaverse/shared";
import {
  EMPTY_ROOM,
  roomAdminTransition,
  type RoomAdminEvent,
  type RoomAdminState,
} from "./roomAdmin.js";
import type { Logger } from "pino";

type RoomBroadcast = <E extends keyof ServerToClientEvents>(
  target: string,
  event: E,
  ...payload: Parameters<ServerToClientEvents[E]>
) => void;

/** The live state mirrored to Redis (transient knock timers are not persisted). */
export interface RoomAdminSnapshot {
  admin: string | null;
  occupants: string[];
  allowAll: boolean;
}

export interface RoomAdminManagerDeps {
  knockTimeoutMs: number;
  /** How long a reloaded member may walk back in without knocking. */
  reclaimMs: number;
  /** Clock (epoch ms) fed to the pure machine; injectable for tests. */
  now?: () => number;
  /** Whether `sessionId` is still the player's live session (not replaced). */
  isCurrentSession: (playerId: string, sessionId: string) => boolean;
  /** Per-room capacity + owning space, or null for an unknown room. */
  getRoomContext: (roomId: string) => Promise<{ capacity: number; spaceId: string } | null>;
  resolveName: (playerId: string) => string;
  /**
   * Perform the admission side effects for a player: join the room channel,
   * write the room-access grant, evict world media, and feed the meeting
   * trigger. Resolves true once the grant is durably in place. `sessionId` is
   * the knocking session; admission targets that session only, and resolves
   * false (nothing granted) when it is no longer the player's live session.
   */
  admit: (roomId: string, playerId: string, asAdmin: boolean, sessionId: string | undefined) => Promise<boolean>;
  /** Broadcast to everyone in the room channel (occupants + admin). */
  toRoom: RoomBroadcast;
  /** Broadcast to the whole space (door visibility for players near the door). */
  toSpace: RoomBroadcast;
  /** Send directly to a single player's socket (no-op if offline). */
  toPlayer: RoomBroadcast;
  /** Persist (or clear, when null) the Redis mirror of a room's state. */
  persist: (roomId: string, snapshot: RoomAdminSnapshot | null) => void;
  log: Logger;
}

export interface RoomAdminManager {
  /**
   * Feed a room-access event; effects broadcast asynchronously. A `knock` must
   * carry the knocking session's id so a since-replaced session cannot admit.
   */
  dispatch: (roomId: string, event: RoomAdminEvent, sessionId?: string) => void;
  /** The current pending-knock count for a room (test/introspection only). */
  settle: () => Promise<void>;
}

interface RoomRuntime {
  state: RoomAdminState;
  knockTimers: Map<string, NodeJS.Timeout>;
  reclaimTimers: Map<string, NodeJS.Timeout>;
  /** The session each pending (or being-admitted) knock came from. */
  knockSessions: Map<string, string>;
  queue: Promise<void>;
  /** Dispatches queued or running; the room entry may only be dropped at 0. */
  pending: number;
}

export function createRoomAdminManager(deps: RoomAdminManagerDeps): RoomAdminManager {
  const rooms = new Map<string, RoomRuntime>();
  const now = deps.now ?? Date.now;

  const named = (playerId: string): { id: string; name: string } => ({ id: playerId, name: deps.resolveName(playerId) });

  const snapshotOf = (state: RoomAdminState): RoomAdminSnapshot | null =>
    state === EMPTY_ROOM || (state.admin === null && state.occupants.length === 0)
      ? null
      : { admin: state.admin, occupants: [...state.occupants], allowAll: state.allowAll };

  const clearTimer = (timers: Map<string, NodeJS.Timeout>, playerId: string): void => {
    const timer = timers.get(playerId);
    if (timer) {
      clearTimeout(timer);
      timers.delete(playerId);
    }
  };
  const clearKnockTimer = (room: RoomRuntime, playerId: string): void => clearTimer(room.knockTimers, playerId);

  const isStale = (room: RoomRuntime, playerId: string): boolean => {
    const sessionId = room.knockSessions.get(playerId);
    return sessionId !== undefined && !deps.isCurrentSession(playerId, sessionId);
  };

  const apply = async (roomId: string, room: RoomRuntime, event: RoomAdminEvent, sessionId?: string): Promise<void> => {
    if (event.type === "reclaim-expired") {
      // Expiry touches no occupancy, so it needs no room lookup: clearing the
      // claim can never be held hostage by a failing database read.
      await step(roomId, room, event, null);
      return;
    }
    const ctx = await deps.getRoomContext(roomId);
    if (!ctx) {
      deps.log.warn({ roomId, event: event.type }, "room-admin dispatch for unknown room");
      return;
    }
    if (event.type === "knock") {
      // Re-check the knocking session now that the knock's turn has come: a
      // reload may have replaced it while it sat in the queue.
      if (sessionId !== undefined && !deps.isCurrentSession(event.playerId, sessionId)) {
        deps.log.info({ roomId, playerId: event.playerId }, "dropping knock from a replaced session");
        return;
      }
      if (sessionId !== undefined) room.knockSessions.set(event.playerId, sessionId);
      else room.knockSessions.delete(event.playerId);
    }
    if (event.type === "approve" || event.type === "toggle-allow-all") {
      // Withdraw knocks whose session was replaced before they can be admitted.
      for (const knocker of room.state.knocks.filter((k) => isStale(room, k))) {
        await step(roomId, room, { type: "leave", playerId: knocker }, ctx);
      }
    }
    await step(roomId, room, event, ctx);
    // A knock that ended without registering (stay / capacity) keeps no binding.
    if (event.type === "knock" && !room.state.knocks.includes(event.playerId)) room.knockSessions.delete(event.playerId);
  };

  const step = async (
    roomId: string,
    room: RoomRuntime,
    event: RoomAdminEvent,
    ctx: { capacity: number; spaceId: string } | null,
  ): Promise<void> => {
    // Only `reclaim-expired` runs without a context, and it changes no occupancy.
    const capacity = ctx?.capacity ?? Number.POSITIVE_INFINITY;
    const before = room.state;
    const { state, effects } = roomAdminTransition(room.state, event, { capacity, now: now(), reclaimMs: deps.reclaimMs });
    room.state = state;

    for (const effect of effects) {
      switch (effect.type) {
        case "admit": {
          // Side effects (join + grant) must land before the knocker is told to
          // enter, so the downstream seat/LiveKit checks see the grant.
          const knockSession = room.knockSessions.get(effect.playerId);
          room.knockSessions.delete(effect.playerId);
          if (!(await deps.admit(roomId, effect.playerId, effect.asAdmin, knockSession))) {
            // The session was replaced before or during admission: nothing is
            // granted (admit rolled it back), so take the player straight back
            // out rather than leave a phantom — and hand back any reclaim this
            // admission used, since only a successful admission consumes it.
            const claim = before.returning.find((r) => r.playerId === effect.playerId) ?? null;
            await step(roomId, room, { type: "admission-failed", playerId: effect.playerId, claim }, ctx);
            break;
          }
          // Replies go by player id, so never send one once the knocking
          // session is gone: it would reach the replacement, which has no
          // access. (The replacement's release revokes this grant and steps the
          // player out with a reclaim through its own queued dispatch.)
          if (knockSession !== undefined && !deps.isCurrentSession(effect.playerId, knockSession)) break;
          deps.toPlayer(effect.playerId, "knock-result", { roomId, result: "approved" });
          // The room-scoped admin-changed / room-open-state broadcasts fired
          // before this player joined the channel, so seed their HUD directly
          // with the room's current admin + door state (non-admins only — the
          // fresh admin receives the admin-changed broadcast below). Read from
          // the committed state: an earlier admission in the same batch may
          // have been rolled back since this transition was computed.
          const current = room.state;
          if (!effect.asAdmin && current.admin !== null) {
            deps.toPlayer(effect.playerId, "admin-changed", {
              roomId,
              admin: named(current.admin),
              reason: "initial",
            });
          }
          deps.toPlayer(effect.playerId, "room-open-state", {
            roomId,
            allowAll: current.allowAll,
            atCapacity: current.occupants.length >= capacity,
          });
          // Knocks queued before this player joined the channel (e.g. while a
          // reloading admin was away) — seed the list so they can be answered.
          if (current.knocks.length > 0) {
            deps.toPlayer(effect.playerId, "knock-pending", { roomId, knocks: current.knocks.map(named) });
          }
          break;
        }
        case "reclaim-registered": {
          clearTimer(room.reclaimTimers, effect.playerId);
          const { playerId } = effect;
          const timer = setTimeout(() => {
            // Disarm first: the bookkeeping never outlives the timer, whatever
            // happens to the expiry dispatch (the claim also carries its own
            // expiresAt, so a lost dispatch cannot extend it).
            if (room.reclaimTimers.get(playerId) === timer) room.reclaimTimers.delete(playerId);
            dispatch(roomId, { type: "reclaim-expired", playerId });
          }, Math.max(0, effect.expiresAt - now()));
          room.reclaimTimers.set(playerId, timer);
          break;
        }
        case "reclaim-cleared":
          clearTimer(room.reclaimTimers, effect.playerId);
          break;
        case "admin-changed":
          // A rolled-back admission (nested step) may already have superseded
          // this transition's admin; never announce a stale one.
          if (effect.admin !== room.state.admin) break;
          deps.toRoom(roomId, "admin-changed", {
            roomId,
            admin: effect.admin ? named(effect.admin) : null,
            reason: effect.reason,
          });
          break;
        case "knocks-changed":
          deps.toRoom(roomId, "knock-pending", { roomId, knocks: effect.knocks.map(named) });
          break;
        case "knock-registered":
          clearKnockTimer(room, effect.playerId);
          room.knockTimers.set(
            effect.playerId,
            setTimeout(() => dispatch(roomId, { type: "knock-timeout", playerId: effect.playerId }), deps.knockTimeoutMs),
          );
          break;
        case "knock-resolved":
          clearKnockTimer(room, effect.playerId);
          room.knockSessions.delete(effect.playerId);
          // `canceled` is client-initiated — the knocker already knows.
          if (effect.result !== "canceled") {
            deps.toPlayer(effect.playerId, "knock-result", { roomId, result: effect.result });
          }
          break;
        case "room-open-state":
          if (!ctx) break;
          // Door state from the final committed occupancy, not the effect's
          // snapshot: a rollback during this transition's admissions may have
          // freed a slot after the effect was computed.
          deps.toSpace(ctx.spaceId, "room-open-state", {
            roomId,
            allowAll: room.state.allowAll,
            atCapacity: room.state.occupants.length >= capacity,
          });
          break;
        case "capacity-alert":
          deps.toPlayer(effect.playerId, "capacity-alert", { roomId });
          break;
      }
    }

    deps.persist(roomId, snapshotOf(room.state));
  };

  const dispatch = (roomId: string, event: RoomAdminEvent, sessionId?: string): void => {
    let room = rooms.get(roomId);
    if (!room) {
      room = {
        state: EMPTY_ROOM,
        knockTimers: new Map(),
        reclaimTimers: new Map(),
        knockSessions: new Map(),
        queue: Promise.resolve(),
        pending: 0,
      };
      rooms.set(roomId, room);
    }
    const current = room;
    current.pending += 1;
    current.queue = current.queue
      .then(() => apply(roomId, current, event, sessionId))
      .catch((error: unknown) => {
        deps.log.error({ err: error, roomId, event }, "room-admin dispatch failed");
      })
      .finally(() => {
        current.pending -= 1;
        // Drop a fully-settled empty room so the map never leaks. Never drop
        // mid-queue (a queued dispatch still holds this object) or while a knock
        // or reclaim timer is armed (its firing must find the room's state).
        if (
          current.pending === 0 &&
          current.knockTimers.size === 0 &&
          current.reclaimTimers.size === 0 &&
          current.state.admin === null &&
          current.state.occupants.length === 0
        ) {
          rooms.delete(roomId);
        }
      });
  };

  const settle = async (): Promise<void> => {
    await Promise.all([...rooms.values()].map((room) => room.queue));
  };

  return { dispatch, settle };
}
