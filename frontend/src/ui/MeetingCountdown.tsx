import { useEffect, useState, useSyncExternalStore } from "react";
import { Camera, CameraOff, Mic, MicOff, Settings2 } from "lucide-react";
import { bus } from "../game/eventBus";
import { getMediaPrefs, subscribeMediaPrefs } from "../media/mediaPrefs";
import { setCam, setMic } from "../media/mediaControls";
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
 * progress bar over the server-provided duration, plus a pre-join check: your
 * mic/camera state with one-tap toggles and a link to the device check. Kept
 * light (no motion) so it ships in the entry chunk; the meeting overlay is lazy.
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
  // Pre-join check: you walk into the meeting with these — fix them now.
  const media = useSyncExternalStore(subscribeMediaPrefs, getMediaPrefs);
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
      <div className="meeting-countdown-media">
        <button
          type="button"
          className={media.micOn ? "on" : "off"}
          onClick={() => void setMic(!media.micOn)}
          aria-pressed={media.micOn}
        >
          {media.micOn ? <Mic size={14} aria-hidden="true" /> : <MicOff size={14} aria-hidden="true" />}
          {media.micOn ? "Mic on" : "Mic off"}
        </button>
        <button
          type="button"
          className={media.camOn ? "on" : "off"}
          onClick={() => void setCam(!media.camOn)}
          aria-pressed={media.camOn}
        >
          {media.camOn ? <Camera size={14} aria-hidden="true" /> : <CameraOff size={14} aria-hidden="true" />}
          {media.camOn ? "Camera on" : "Camera off"}
        </button>
        <button type="button" className="link" onClick={() => bus.emit("open-device-check")}>
          <Settings2 size={14} aria-hidden="true" /> Check devices
        </button>
      </div>
      <div className="meeting-countdown-bar">
        <div className="meeting-countdown-fill" style={{ animationDuration: `${durationMs}ms` }} />
      </div>
    </div>
  );
}
