import { DoorOpen, Lock } from "lucide-react";
import type { Requester } from "../game/roomAccess";
import { sharedNet } from "../net/shared";
import PixelAvatar from "./PixelAvatar";

/**
 * Admin-only room-access controls (PRD 14), shared by the in-world admin card and
 * the meeting overlay's People panel / knock toasts so both read identically.
 * Pure presentation over the room admin store; the server decides everything.
 */

/** Google-Meet-style approve/deny rows for pending knockers. */
export function KnockRequestList({
  roomId,
  requests,
  variant = "card",
}: {
  roomId: string;
  requests: readonly Requester[];
  variant?: "card" | "toast" | "row";
}) {
  if (requests.length === 0) return null;
  const net = sharedNet();
  return (
    <div className={`knock-requests knock-requests-${variant}`} role="list" aria-label="Waiting to join">
      {requests.map((r) => (
        <div key={r.id} className="knock-request" role="listitem">
          <span className="knock-avatar" aria-hidden="true">
            <PixelAvatar playerId={r.id} scale={1} />
          </span>
          <span className="knock-who">
            <strong>{r.name}</strong>
            <span className="knock-who-sub">wants to join</span>
          </span>
          <div className="knock-request-actions">
            <button type="button" className="ghost" onClick={() => net.denyKnock(roomId, r.id)}>
              Deny
            </button>
            <button type="button" onClick={() => net.approveKnock(roomId, r.id)}>
              Approve
            </button>
          </div>
        </div>
      ))}
    </div>
  );
}

/**
 * The door policy switch: closed = visitors knock and wait for the admin;
 * open = anyone walks straight in (until the room is full).
 */
export function DoorSwitch({ roomId, allowAll }: { roomId: string; allowAll: boolean }) {
  return (
    <label
      className={`allow-all${allowAll ? " is-open" : ""}`}
      title={allowAll ? "Anyone can walk in. Turn off to make visitors knock." : "Visitors knock and wait for you. Turn on to let anyone in."}
    >
      <input
        type="checkbox"
        role="switch"
        checked={allowAll}
        aria-label="Allow all: let anyone in without knocking"
        onChange={(e) => sharedNet().toggleAllowAll(roomId, e.target.checked)}
      />
      <span className="allow-all-track" aria-hidden="true">
        <span className="allow-all-thumb">{allowAll ? <DoorOpen size={11} /> : <Lock size={11} />}</span>
      </span>
      <span className="allow-all-label">{allowAll ? "Door open" : "Knock to enter"}</span>
    </label>
  );
}
