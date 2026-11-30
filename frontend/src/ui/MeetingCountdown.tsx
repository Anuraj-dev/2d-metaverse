import { useEffect, useState } from "react";
import type { MeetingParticipant } from "@metaverse/shared";
import PixelAvatar from "./PixelAvatar";

function readSelfChar(): string | undefined {
  try {
    return localStorage.getItem("avatar") ?? undefined;
  } catch {
    return undefined;
  }
}

/**
 * The cancelable "Meeting starting…" card (PRD 10). Purely presentational —
 * App mounts it while the meeting reducer is in "countdown" and unmounts it on
 * cancel/start. Shows who is about to meet, a whole-second countdown and a
 * progress bar over the server-provided duration. Kept light (no motion) so it
 * ships in the entry chunk; the heavy meeting overlay is lazy-loaded.
 */
export default function MeetingCountdown({
  durationMs,
  participants = [],
  selfId = null,
}: {
  durationMs: number;
  participants?: readonly MeetingParticipant[];
  selfId?: string | null;
}) {
  const selfChar = readSelfChar();
  const [left, setLeft] = useState(() => Math.ceil(durationMs / 1000));
  useEffect(() => {
    const end = Date.now() + durationMs;
    const id = window.setInterval(() => setLeft(Math.max(0, Math.ceil((end - Date.now()) / 1000))), 250);
    return () => window.clearInterval(id);
  }, [durationMs]);

  const shown = participants.slice(0, 5);
  return (
    <div className="meeting-countdown" role="status" data-testid="meeting-countdown">
      {shown.length > 0 && (
        <span className="meeting-countdown-faces" aria-hidden="true">
          {shown.map((p) => (
            <span key={p.id} className="meeting-countdown-face">
              <PixelAvatar playerId={p.id} char={p.id === selfId ? selfChar : undefined} scale={1} />
            </span>
          ))}
        </span>
      )}
      <span className="meeting-countdown-text">
        <span className="meeting-countdown-label">
          Meeting starting{left > 0 ? ` in ${left}` : "…"}
        </span>
        <span className="meeting-countdown-hint">Everyone's seated. Stand up to cancel.</span>
      </span>
      <div className="meeting-countdown-bar">
        <div className="meeting-countdown-fill" style={{ animationDuration: `${durationMs}ms` }} />
      </div>
    </div>
  );
}
