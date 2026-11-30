/**
 * Pure helpers for the meeting overlay's roster surfaces (PRD 10/23): who just
 * joined or left (drives the toast + chat system lines), the People list order,
 * and a stable per-participant tile tint. Plain values in, plain values out —
 * no React, LiveKit or DOM (scene-as-glue + pure modules).
 */
import type { MeetingParticipant } from "@metaverse/shared";

export interface RosterChanges {
  joined: MeetingParticipant[];
  left: MeetingParticipant[];
}

/**
 * Diff two meeting rosters by id. The local player is excluded (their own
 * portal-in/out is the feedback), and order follows the roster it came from.
 */
export function rosterChanges(
  prev: readonly MeetingParticipant[],
  next: readonly MeetingParticipant[],
  selfId: string,
): RosterChanges {
  const before = new Set(prev.map((p) => p.id));
  const after = new Set(next.map((p) => p.id));
  return {
    joined: next.filter((p) => p.id !== selfId && !before.has(p.id)),
    left: prev.filter((p) => p.id !== selfId && !after.has(p.id)),
  };
}

/** One human sentence for a roster change, or null when nothing changed. */
export function rosterChangeText(changes: RosterChanges): string | null {
  const parts: string[] = [];
  const names = (list: MeetingParticipant[]) =>
    list.length <= 2 ? list.map((p) => p.name).join(" and ") : `${list[0]?.name ?? ""} and ${list.length - 1} others`;
  if (changes.joined.length > 0) parts.push(`${names(changes.joined)} joined`);
  if (changes.left.length > 0) parts.push(`${names(changes.left)} left`);
  return parts.length > 0 ? parts.join(", ") : null;
}

/**
 * People-panel order: you first, then raised hands in the order they went up
 * (the order to call on them), then the room admin, then everyone else
 * alphabetically (case-insensitive) — stable and easy to scan.
 */
export function peopleOrder(
  participants: readonly MeetingParticipant[],
  selfId: string,
  adminId: string | null,
  handOrder: readonly string[] = [],
): MeetingParticipant[] {
  const handRank = new Map(handOrder.map((id, i) => [id, i]));
  const rank = (p: MeetingParticipant) =>
    p.id === selfId ? 0 : handRank.has(p.id) ? 1 : p.id === adminId ? 2 : 3;
  return [...participants].sort(
    (a, b) =>
      rank(a) - rank(b) ||
      (handRank.get(a.id) ?? 0) - (handRank.get(b.id) ?? 0) ||
      a.name.localeCompare(b.name, undefined, { sensitivity: "base" }) ||
      (a.id < b.id ? -1 : 1),
  );
}

/** Warm, muted palette for camera-off tiles (cohesive with the pixel-paper HUD). */
export const TILE_TINTS = [
  "#7d9a5b", // moss
  "#b9814f", // terracotta
  "#6f8fa6", // slate blue
  "#a3769b", // plum
  "#c2a14d", // ochre
  "#5f9a8c", // teal
  "#9a6c5b", // clay
  "#7b7fb0", // periwinkle
] as const;

/** Stable tint for a participant id (FNV-1a hash → palette index). */
export function tileTint(playerId: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < playerId.length; i += 1) {
    h ^= playerId.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return TILE_TINTS[h % TILE_TINTS.length] ?? TILE_TINTS[0];
}

/**
 * Pixel-avatar scale for a camera-off tile: integer (crisp nearest-neighbour),
 * roughly half the tile height for a 32px frame, clamped to [2, 8].
 */
export function avatarScaleFor(tileHeight: number): number {
  if (!(tileHeight > 0)) return 3;
  return Math.max(2, Math.min(8, Math.floor((tileHeight * 0.5) / 32)));
}
