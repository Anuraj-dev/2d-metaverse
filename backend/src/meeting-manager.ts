/**
 * Side-effect shell around the pure meeting trigger machine (meeting.ts).
 * Owns per-room machine state, the cancelable countdown timer, and the
 * translation of machine effects into room-scoped socket broadcasts.
 *
 * Dependencies are injected (snapshot reader, name resolver, broadcaster) so
 * the manager itself stays unit-testable without Socket.IO or Redis; the
 * socket layer provides the real implementations.
 *
 * Dispatches are serialized per room: each event awaits a fresh post-event
 * snapshot, so two racing sits cannot interleave their transitions. The
 * snapshot is assembled seats-first: the (async) seat read is awaited, then the
 * (synchronous) occupant sample is taken and the transition applied in the same
 * tick — so a player who walks in while the seat lookup is in flight can never
 * be missed by a stale occupant list.
 */
import type { MeetingParticipant, MeetingSignalPayload, ServerToClientEvents } from "@metaverse/shared";
import {
  IDLE_MEETING,
  meetingRelayRecipients,
  meetingTransition,
  type MeetingEvent,
  type MeetingState,
  type RoomMeetingSnapshot,
} from "./meeting.js";
import type { Logger } from "pino";

type MeetingBroadcast = <E extends keyof ServerToClientEvents>(
  roomId: string,
  event: E,
  ...payload: Parameters<ServerToClientEvents[E]>
) => void;

/** Deliver one event to a single participant's socket (per-player, not room-wide). */
type MeetingSendToPlayer = <E extends keyof ServerToClientEvents>(
  playerId: string,
  event: E,
  ...payload: Parameters<ServerToClientEvents[E]>
) => void;

export interface MeetingManagerDeps {
  countdownMs: number;
  /** Players holding one of the room's seats (async: Redis/DB). Read first. */
  getSeated: (roomId: string) => Promise<readonly string[]>;
  /**
   * Players standing in the room zone right now. Synchronous on purpose: it is
   * sampled after `getSeated` resolves and immediately before the transition,
   * so no movement can slip between the sample and its use.
   */
  getOccupants: (roomId: string) => readonly string[];
  resolveName: (playerId: string) => string;
  broadcast: MeetingBroadcast;
  /** Per-participant delivery, so in-meeting chat never leaks to spectators. */
  sendToPlayer: MeetingSendToPlayer;
  /**
   * Whether an in-meeting chat line from `senderId` may reach `recipientId`
   * (PRD 25.13). Returns false for a blocked pair in either direction so the
   * line is silently withheld from that recipient. Defaults to always-deliver.
   */
  canDeliver?: (senderId: string, recipientId: string) => boolean;
  /**
   * Whether `playerId`'s current live session is in `roomId` right now, checked
   * at relay time for the sender and every recipient. Defaults to always-true.
   */
  inRoom?: (playerId: string, roomId: string) => boolean;
  log: Logger;
}

export interface MeetingManager {
  /** Feed a room-occupancy event; effects broadcast asynchronously. */
  dispatch: (roomId: string, event: MeetingEvent) => void;
  /**
   * Relay an in-meeting chat line (PRD 10). No-op unless the room's meeting is
   * live AND the sender is a current participant; delivered per-socket to the
   * participant set only (the sender included, so their own line echoes back).
   * Rides the room's serialized queue, so the gate always sees post-transition
   * state — a chat racing a queued stand/leave can never use a stale roster.
   */
  chat: (roomId: string, senderId: string, text: string, senderSessionCurrent?: () => boolean) => void;
  /**
   * Relay a reaction / raised-hand signal. Same gate, queue and per-participant
   * (block-filtered) fan-out as `chat`; stateless — nothing is stored.
   */
  signal: (
    roomId: string,
    senderId: string,
    signal: MeetingSignalPayload,
    senderSessionCurrent?: () => boolean,
  ) => void;
  /** Await all in-flight dispatches (test synchronization only). */
  settle: () => Promise<void>;
  /**
   * Room ids with a live (started) meeting right now — read by the social-arrival
   * read model (PRD 25.26) to distinguish "meeting" from a merely-occupied "room".
   */
  activeMeetingRooms: () => string[];
}

interface RoomMeeting {
  state: MeetingState;
  timer?: NodeJS.Timeout;
  queue: Promise<void>;
  /** Dispatches queued or running; the room entry may only be dropped at 0. */
  pending: number;
}

export function createMeetingManager(deps: MeetingManagerDeps): MeetingManager {
  const rooms = new Map<string, RoomMeeting>();

  const roster = (participantIds: readonly string[]): MeetingParticipant[] =>
    participantIds.map((id) => ({ id, name: deps.resolveName(id) }));

  const apply = async (roomId: string, room: RoomMeeting, event: MeetingEvent): Promise<void> => {
    const seated = await deps.getSeated(roomId);
    // Sample positions only now, after the last await, so the transition below
    // runs against the occupancy of this exact tick.
    const snapshot: RoomMeetingSnapshot = { occupants: deps.getOccupants(roomId), seated };
    const { state, effects } = meetingTransition(room.state, event, snapshot);
    room.state = state;
    for (const effect of effects) {
      switch (effect.type) {
        case "countdown-started":
          clearTimeout(room.timer);
          room.timer = setTimeout(() => dispatch(roomId, { type: "countdown-elapsed" }), deps.countdownMs);
          deps.broadcast(roomId, "meeting-countdown", {
            roomId,
            durationMs: deps.countdownMs,
            participants: roster(snapshot.seated),
          });
          break;
        case "countdown-canceled":
          clearTimeout(room.timer);
          delete room.timer;
          deps.broadcast(roomId, "meeting-countdown-canceled", { roomId, reason: effect.reason });
          break;
        case "meeting-started":
          clearTimeout(room.timer);
          delete room.timer;
          deps.log.info({ roomId, participants: effect.participants }, "meeting started");
          deps.broadcast(roomId, "meeting-started", { roomId, participants: roster(effect.participants) });
          break;
        case "participant-joined": {
          const participants = state.phase === "active" ? state.participants : [];
          deps.broadcast(roomId, "meeting-participant-joined", {
            roomId,
            participant: { id: effect.playerId, name: deps.resolveName(effect.playerId) },
            participants: roster(participants),
          });
          break;
        }
        case "participant-left":
          deps.broadcast(roomId, "meeting-participant-left", { roomId, playerId: effect.playerId });
          break;
        case "meeting-ended":
          deps.log.info({ roomId }, "meeting ended");
          deps.broadcast(roomId, "meeting-ended", { roomId });
          break;
      }
    }
  };

  /** Chain a task onto the room's serialized queue (shared by dispatch + chat). */
  const enqueue = (
    roomId: string,
    room: RoomMeeting,
    task: () => Promise<void> | void,
    onError: (error: unknown) => void,
  ): void => {
    room.pending += 1;
    room.queue = room.queue
      .then(task)
      .catch(onError)
      .finally(() => {
        room.pending -= 1;
        // Drop fully settled idle rooms so the map never leaks across a
        // long-lived process. Never drop mid-queue: a queued task still
        // holds this room object, and splitting state across two objects
        // would fork the machine.
        if (room.pending === 0 && room.state.phase === "idle" && !room.timer) {
          rooms.delete(roomId);
        }
      });
  };

  const dispatch = (roomId: string, event: MeetingEvent): void => {
    let room = rooms.get(roomId);
    if (!room) {
      room = { state: IDLE_MEETING, queue: Promise.resolve(), pending: 0 };
      rooms.set(roomId, room);
    }
    const current = room;
    enqueue(
      roomId,
      current,
      () => apply(roomId, current, event),
      (error) => deps.log.error({ err: error, roomId, event }, "meeting dispatch failed"),
    );
  };

  /**
   * Fan one message out to a live meeting's participants (sender included).
   * Rides the room's serialized queue so the gate always sees post-transition
   * state — a line racing a queued stand/leave can never use a stale roster.
   */
  const relay = <E extends "meeting-chat" | "meeting-signal">(
    roomId: string,
    senderId: string,
    event: E,
    build: (name: string) => Parameters<ServerToClientEvents[E]>[0],
    senderSessionCurrent: () => boolean = () => true,
  ): void => {
    const room = rooms.get(roomId);
    // No tracked room means no live meeting and no queued transition that
    // could still start one — drop the line without touching the queue.
    if (!room) return;
    enqueue(
      roomId,
      room,
      () => {
        // Gate on the authoritative live participant set AND each session's
        // current room, evaluated now (not when the line was sent): only a
        // participant still in the room, from its current session, may send,
        // and only participants still in the room receive it. Blocked pairs are
        // withheld; the sender still gets their own echo.
        const recipients = meetingRelayRecipients(
          room.state,
          senderId,
          senderSessionCurrent(),
          (playerId) => deps.inRoom?.(playerId, roomId) ?? true,
          (from, to) => deps.canDeliver?.(from, to) ?? true,
        );
        if (recipients.length === 0) return;
        const message = build(deps.resolveName(senderId));
        for (const participantId of recipients) {
          deps.sendToPlayer(participantId, event, ...([message] as Parameters<ServerToClientEvents[E]>));
        }
      },
      (error) => deps.log.error({ err: error, roomId, senderId, event }, "meeting relay failed"),
    );
  };

  const chat: MeetingManager["chat"] = (roomId, senderId, text, senderSessionCurrent) =>
    relay(roomId, senderId, "meeting-chat", (name) => ({ roomId, id: senderId, name, text }), senderSessionCurrent);

  const signal: MeetingManager["signal"] = (roomId, senderId, payload, senderSessionCurrent) =>
    relay(
      roomId,
      senderId,
      "meeting-signal",
      (name) => ({ roomId, id: senderId, name, signal: payload }),
      senderSessionCurrent,
    );

  const settle = async (): Promise<void> => {
    await Promise.all([...rooms.values()].map((room) => room.queue));
  };

  const activeMeetingRooms = (): string[] =>
    [...rooms.entries()].filter(([, room]) => room.state.phase === "active").map(([roomId]) => roomId);

  return { dispatch, chat, signal, settle, activeMeetingRooms };
}
