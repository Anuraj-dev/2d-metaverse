/**
 * What the floor plate outside each private-room door says (PRD 22 signage,
 * made live). Plain values in, plain values out — the scene only paints it.
 *
 * Inputs are all already on the client: the room's seat count (capacity), the
 * server's presence snapshot (occupants + whether a meeting is running), and
 * the space-wide `room-open-state` (allow-all / at capacity).
 */
import type { RoomOpenState } from "./roomAccess";

export type DoorPlateTone = "idle" | "knock" | "open" | "full" | "meeting";

export interface DoorPlateInput {
  roomId: string;
  capacity: number;
  /** People inside right now (presence snapshot), 0 when unknown. */
  count: number;
  meeting: boolean;
  open: RoomOpenState | undefined;
}

export interface DoorPlateView {
  /** The big number on the badge ("1"…"6"). */
  number: string;
  /** Short status line beside it. */
  text: string;
  tone: DoorPlateTone;
}

export function doorPlateView(input: DoorPlateInput): DoorPlateView {
  const { roomId, capacity, meeting, open } = input;
  const count = Math.max(0, Math.min(input.count, capacity > 0 ? capacity : input.count));
  const seats = capacity > 0 ? `${count}/${capacity}` : `${count}`;
  if (meeting) return { number: roomId, text: `Meeting · ${seats}`, tone: "meeting" };
  if (open?.atCapacity || (capacity > 0 && count >= capacity)) return { number: roomId, text: `Full · ${seats}`, tone: "full" };
  if (count === 0) {
    return { number: roomId, text: capacity > 0 ? `Empty · ${capacity} seats` : "Empty", tone: "idle" };
  }
  if (open?.allowAll) return { number: roomId, text: `Open · ${seats}`, tone: "open" };
  return { number: roomId, text: `Knock · ${seats}`, tone: "knock" };
}

/** Badge fill per tone (pixel-paper HUD palette). */
export const DOOR_PLATE_COLORS: Record<DoorPlateTone, number> = {
  idle: 0x8a7a5c,
  knock: 0xc9862b,
  open: 0x557f32,
  full: 0xa7473f,
  meeting: 0x3f7a26,
};

/**
 * Where the plate sits, always on the OUTSIDE floor and never on the doorway:
 *  - a door in a NORTH wall (interior below) has its closed door sprite rising
 *    above the opening, so the plate goes BESIDE it — right-aligned just left
 *    of the door frame, on the paving at the wall's foot (`align: "right"`);
 *  - a door in a SOUTH wall (interior above) is clear below, so the plate is
 *    centred under the opening, `gap` px off the edge (`align: "center"`).
 */
export function doorPlateAnchor(
  door: { x: number; y: number; width: number; height: number },
  room: { y: number; height: number } | undefined,
  gap = 10,
): { x: number; y: number; align: "center" | "right" } {
  const doorMid = door.y + door.height / 2;
  const roomMid = room ? room.y + room.height / 2 : doorMid + 1;
  // Sit one row up on the open paving: the tile row right at the wall foot
  // carries wall-hung props (whiteboards, maps) drawn above ground signage.
  if (doorMid <= roomMid) return { x: door.x - 6, y: door.y - gap - 8, align: "right" };
  return { x: door.x + door.width / 2, y: door.y + door.height + gap, align: "center" };
}
