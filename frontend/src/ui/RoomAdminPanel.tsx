import { useEffect, useSyncExternalStore } from "react";
import { DoorOpen, Star } from "lucide-react";
import { roomDisplayName } from "@metaverse/shared";
import { adminPanelView } from "../game/roomAccess";
import { roomAdminStore } from "./roomAdminStore";
import { DoorSwitch, KnockRequestList } from "./KnockRequests";

/**
 * In-room HUD card (PRD 14): one compact pixel-paper strip naming the room and
 * its admin, plus — to the admin only — the door switch and Google-Meet-style
 * approve/deny rows for pending knockers. It sits in the top-centre HUD stack
 * (App), so it never overlaps the room toast or the meeting countdown.
 *
 * While this client's meeting grid is up, the card steps aside: the meeting
 * overlay docks the same controls into its top bar / People panel instead of
 * floating them over the tiles. This component holds the shared store live for
 * the world's lifetime so the overlay (mounted mid-room) sees the admin seed.
 */
export default function RoomAdminPanel() {
  useEffect(() => roomAdminStore.start(), []);
  const s = useSyncExternalStore(roomAdminStore.subscribe, roomAdminStore.getSnapshot);

  const { roomId } = s;
  if (!roomId || s.inMeeting) return null;
  const view = adminPanelView(s);
  if (!view.badge && !view.showToggle) return null;

  return (
    <div className="room-admin" data-dialog-keep-live>
      <div className="room-admin-bar">
        <span className="room-admin-name">
          <DoorOpen size={14} aria-hidden="true" />
          {roomDisplayName(roomId)}
        </span>
        {view.badge && (
          <span className={`admin-badge ${view.isAdmin ? "is-you" : ""}`}>
            <Star className="admin-badge-star" size={12} fill="currentColor" aria-hidden="true" />
            {view.badge}
          </span>
        )}
        {view.showToggle && <DoorSwitch roomId={roomId} allowAll={view.allowAll} />}
      </div>
      {view.atCapacity && view.allowAll && (
        <div className="room-admin-note">Room is full. The door stays shut until a seat frees up.</div>
      )}
      <KnockRequestList roomId={roomId} requests={view.requests} />
    </div>
  );
}
