import { useEffect } from "react";
import { roomDisplayName, type MeetingParticipant } from "@metaverse/shared";
import { bus } from "../game/eventBus";
import { sharedNet } from "../net/shared";
import { notifyAttention } from "./tabAttention";

/**
 * Headless: turns the moments that need you into tab-title / desktop alerts
 * while you're on another tab — someone knocking on your room (admin), a hand
 * raised in your meeting, your meeting starting, a whisper. Chat is handled by
 * ChatToast through the same `notifyAttention` owner.
 */
export default function AttentionBridge() {
  useEffect(() => {
    const net = sharedNet();
    const offs = [
      bus.on("knock-received", (p?: { name?: string | null; roomId?: string }) =>
        notifyAttention({
          kind: "knock",
          text: p?.name ? `${p.name} is knocking` : "Someone is knocking",
          ...(p?.roomId ? { body: `At ${roomDisplayName(p.roomId)}. Approve or deny in the game.` } : {}),
        }),
      ),
      bus.on("meeting-hand-raised", (p: { name: string }) =>
        notifyAttention({ kind: "hand", text: `${p.name} raised a hand` }),
      ),
      bus.on("meeting-started", (p: { roomId: string; participants: MeetingParticipant[] }) => {
        if (!p.participants.some((x) => x.id === net.selfId)) return;
        notifyAttention({ kind: "meeting", text: "Your meeting started", body: roomDisplayName(p.roomId) });
      }),
      net.on("whisper", (w: { from: string; fromName: string; text: string }) => {
        if (w.from === net.selfId) return;
        notifyAttention({ kind: "whisper", text: `Whisper from ${w.fromName}`, body: w.text, includeChat: true });
      }),
    ];
    return () => offs.forEach((off) => off());
  }, []);
  return null;
}
