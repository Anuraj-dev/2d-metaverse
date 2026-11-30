/**
 * Room admin / knock state (PRD 14) as one shared external store, so two
 * surfaces can render the same authoritative state without double-subscribing:
 *  - the in-world `RoomAdminPanel` (top-centre HUD stack), and
 *  - the meeting overlay's docked admin controls (People panel + knock toasts),
 *    which mounts mid-room and would otherwise miss the initial admin seed.
 *
 * The store attaches to the net + bus while at least one `start()` holder is
 * live (ref-counted; `RoomAdminPanel` holds it for the world's lifetime). All
 * state comes from server events; `adminPanelView` (game/roomAccess) decides
 * what to show. Audio cues (`knock-received`, `admin-promoted`) fire here once,
 * never per surface.
 */
import type { PlayerState } from "@metaverse/shared";
import { bus } from "../game/eventBus";
import { sharedNet } from "../net/shared";
import type { AdminRef, Requester, RoomOpenState } from "../game/roomAccess";

export interface RoomAdminSnapshot {
  selfId: string | null;
  /** Room this client is inside, or null outside every room. */
  roomId: string | null;
  admin: AdminRef | null;
  open: RoomOpenState | undefined;
  pending: Requester[];
  /** True while this client's meeting grid is on screen (admin UI docks into it). */
  inMeeting: boolean;
}

type Listener = () => void;

const EMPTY_ROOM = { roomId: null, admin: null, open: undefined, pending: [] } as const;

let snapshot: RoomAdminSnapshot = { selfId: null, ...EMPTY_ROOM, pending: [], inMeeting: false };
const listeners = new Set<Listener>();
let holders = 0;
let detach: (() => void) | null = null;

function set(patch: Partial<RoomAdminSnapshot>): void {
  snapshot = { ...snapshot, ...patch };
  for (const l of listeners) l();
}

function attach(): () => void {
  const net = sharedNet();
  if (net.selfId) set({ selfId: net.selfId });
  // `room-open-state` is a SPACE-WIDE broadcast (door visuals for every client),
  // so events for other rooms are ignored or a neighbouring room's toggle would
  // corrupt this admin's controls.
  const offs = [
    net.on("init", (p: { selfId: string; players: PlayerState[] }) => set({ selfId: p.selfId })),
    bus.on("room-entered", (p: { roomId: string }) => {
      if (p.roomId !== snapshot.roomId) set({ ...EMPTY_ROOM, pending: [], roomId: p.roomId });
    }),
    bus.on("room-left", () => set({ ...EMPTY_ROOM, pending: [] })),
    bus.on("meeting-grid-visible", () => set({ inMeeting: true })),
    bus.on("meeting-grid-hidden", () => set({ inMeeting: false })),
    net.on(
      "admin-changed",
      (p: { roomId: string; admin: AdminRef | null; reason: "initial" | "succession" }) => {
        if (p.roomId !== snapshot.roomId) return;
        set({ admin: p.admin });
        // "You are now the admin" cue on a hand-off (not the initial self-grant).
        if (p.reason === "succession" && p.admin && p.admin.id === net.selfId) bus.emit("admin-promoted");
      },
    ),
    net.on("room-open-state", (p: { roomId: string; allowAll: boolean; atCapacity: boolean }) => {
      if (p.roomId !== snapshot.roomId) return;
      set({ open: { allowAll: p.allowAll, atCapacity: p.atCapacity } });
    }),
    net.on("knock-pending", (p: { roomId: string; knocks: Requester[] }) => {
      if (p.roomId !== snapshot.roomId) return;
      // A newly-arrived knocker rings the admin's incoming-knock cue.
      if (p.knocks.length > snapshot.pending.length) {
        const known = new Set(snapshot.pending.map((k) => k.id));
        const newest = p.knocks.find((k) => !known.has(k.id));
        bus.emit("knock-received", { roomId: p.roomId, name: newest?.name ?? null });
      }
      set({ pending: p.knocks });
    }),
  ];
  return () => offs.forEach((off) => off());
}

export const roomAdminStore = {
  /** Hold the store live; returns the release. Safe to call from effects. */
  start(): () => void {
    holders += 1;
    if (holders === 1) detach = attach();
    let released = false;
    return () => {
      if (released) return;
      released = true;
      holders -= 1;
      if (holders === 0) {
        detach?.();
        detach = null;
        snapshot = { selfId: snapshot.selfId, ...EMPTY_ROOM, pending: [], inMeeting: false };
      }
    };
  },
  subscribe(listener: Listener): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
  getSnapshot(): RoomAdminSnapshot {
    return snapshot;
  },
};
