/**
 * "Why hasn't the meeting started?" — the client-side explanation of the
 * server's meeting trigger (backend/src/meeting.ts: everyone inside the room
 * is seated AND at least two are). This module never decides whether a meeting
 * starts; it only tells a seated player what the room is waiting for, from
 * state the client already has (broadcast positions → zone, seat-update →
 * seats). Pure: plain values in, plain values out.
 */

export interface ReadinessPlayer {
  id: string;
  name: string;
  self: boolean;
  /** Audio/room zone at the foot point — the roomId when inside a room. */
  zone: string;
}

export interface ReadinessInput {
  /** The room the local player is seated in, or null when not seated in one. */
  roomId: string | null;
  players: readonly ReadinessPlayer[];
  /** Occupied seats of that room: player ids currently holding a seat. */
  seatedIds: ReadonlySet<string>;
}

export type Readiness =
  | { kind: "hidden" }
  /** You're the only one seated: someone else needs to sit. */
  | { kind: "alone"; standing: string[] }
  /** At least two seated, but these people inside the room are still standing. */
  | { kind: "waiting"; seated: number; total: number; standing: string[] }
  /** Everyone inside is seated and there are two or more: the countdown is due. */
  | { kind: "ready"; seated: number };

export function meetingReadiness(input: ReadinessInput): Readiness {
  const { roomId, players, seatedIds } = input;
  if (roomId === null) return { kind: "hidden" };
  const inside = players.filter((p) => p.zone === roomId || p.self);
  const isSeated = (p: ReadinessPlayer) => p.self || seatedIds.has(p.id);
  const seated = inside.filter(isSeated).length;
  const standing = inside
    .filter((p) => !isSeated(p))
    .map((p) => p.name)
    .sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" }));
  if (seated < 2) return { kind: "alone", standing };
  if (standing.length > 0) return { kind: "waiting", seated, total: inside.length, standing };
  return { kind: "ready", seated };
}

/** Stable identity for re-render skipping (positions tick ~15 Hz). */
export function readinessKey(r: Readiness): string {
  switch (r.kind) {
    case "hidden":
      return "h";
    case "ready":
      return `r${r.seated}`;
    case "alone":
      return `a|${r.standing.join(",")}`;
    case "waiting":
      return `w${r.seated}/${r.total}|${r.standing.join(",")}`;
  }
}

/** "Diego", "Diego and Mei", "Diego, Mei and 2 others". */
export function nameList(names: readonly string[]): string {
  if (names.length <= 1) return names[0] ?? "";
  if (names.length === 2) return `${names[0] ?? ""} and ${names[1] ?? ""}`;
  if (names.length === 3) return `${names[0] ?? ""}, ${names[1] ?? ""} and ${names[2] ?? ""}`;
  return `${names[0] ?? ""}, ${names[1] ?? ""} and ${names.length - 2} others`;
}
