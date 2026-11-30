import { useEffect, useRef } from "react";
import type { ChatMessage } from "@metaverse/shared";
import { sharedNet } from "../net/shared";
import { bus } from "../game/eventBus";
import { playSfx, preloadSfx } from "../media/sfx";
import { clearAttention, notifyAttention } from "./tabAttention";

/**
 * Audio + attention cues for incoming chat you'd otherwise miss. The visible
 * transcript is owned by ChatBox's faded log; this only plays a chime when the
 * input is closed or the tab is hidden; the tab title / desktop alert goes
 * through the shared `ui/tabAttention` owner (with knocks, hands, whispers).
 */
export default function ChatToast() {
  const chatOpenRef = useRef(false);

  useEffect(() => {
    preloadSfx();
    const offVis = bus.on("chat-visibility", (p: { open: boolean }) => {
      chatOpenRef.current = p.open;
    });
    const offChat = sharedNet().on("chat", (m: ChatMessage) => {
      if (m.id === sharedNet().selfId) return;
      if (!chatOpenRef.current || document.hidden) playSfx("message", { notify: true });
      // Tab title + desktop alert while hidden (one shared owner for all alerts).
      notifyAttention({ kind: "chat", text: m.name, body: m.text, includeChat: true });
    });
    return () => {
      offVis();
      offChat();
      clearAttention();
    };
  }, []);

  return null;
}
