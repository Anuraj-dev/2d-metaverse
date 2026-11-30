/**
 * Meeting media connection status (the LiveKit room behind the meeting grid)
 * and what the meeting bar shows for it. The transport (`livekit.ts` RoomVideo)
 * reports the raw status; `meetingMediaBadge` decides the copy — pure, so the
 * wording/tone/retry rules are table-tested.
 */
export type MeetingMediaStatus = "idle" | "connecting" | "connected" | "reconnecting" | "failed";

export interface MeetingMediaBadge {
  text: string;
  tone: "info" | "warn" | "error";
  /** Offer a Retry button (the connection gave up). */
  retry: boolean;
}

/**
 * Nothing when all is well (or no media was ever attempted — mock/dev mode);
 * a calm note while connecting, an amber one while LiveKit reconnects on its
 * own, and a red one with Retry once it has given up — the meeting still
 * works for chat, hands and reactions, so say so.
 */
export function meetingMediaBadge(status: MeetingMediaStatus): MeetingMediaBadge | null {
  switch (status) {
    case "idle":
    case "connected":
      return null;
    case "connecting":
      return { text: "Connecting audio & video…", tone: "info", retry: false };
    case "reconnecting":
      return { text: "Connection hiccup, reconnecting…", tone: "warn", retry: false };
    case "failed":
      return { text: "Audio & video unavailable. Chat still works.", tone: "error", retry: true };
  }
}
