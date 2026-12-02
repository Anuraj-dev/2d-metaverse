/**
 * In-meeting text chat (PRD 10 + 23): the Chat tab of the meeting side panel.
 * Renders the relayed transcript (see game/meetingChat.ts) — consecutive lines
 * from one sender are grouped under a single name, your own lines sit on the
 * right, join/leave notices are centred system lines — and an input that hands
 * typed text to `onSend` (the overlay calls net.meetingChat). All scoping/relay
 * authority is server-side — this component holds no rules.
 *
 * Keyboard events are kept local (stopPropagation): while an input is focused
 * the global ChatBox opener already stands down, and the world scene is asleep,
 * so meeting typing never leaks to game controls. Escape blurs the field.
 */
import { useEffect, useRef, useState } from "react";
import { SendHorizontal } from "lucide-react";
import { LIMITS } from "@metaverse/shared";
import { continuesRun, type MeetingChatLine } from "../game/meetingChat";
import PixelAvatar from "./PixelAvatar";

export interface MeetingChatPanelProps {
  lines: readonly MeetingChatLine[];
  onSend: (text: string) => void;
  /** Transient anti-spam cooldown notice (PRD 25.11); null when none. */
  notice?: string | null;
  /** Focus the composer on mount (when the user opened the tab themselves). */
  autoFocus?: boolean;
  selfChar?: string | undefined;
}

export default function MeetingChatPanel({
  lines,
  onSend,
  notice = null,
  autoFocus = false,
  selfChar,
}: MeetingChatPanelProps) {
  const [text, setText] = useState("");
  const listRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  // Keep the newest line in view as the transcript grows.
  useEffect(() => {
    const el = listRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [lines.length]);

  useEffect(() => {
    if (autoFocus) inputRef.current?.focus({ preventScroll: true });
  }, [autoFocus]);

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = text.trim();
    if (!trimmed) return;
    onSend(trimmed);
    setText("");
  };

  const remaining = LIMITS.chatTextMax - text.length;

  return (
    <section className="meeting-chat" data-testid="meeting-chat" aria-label="Meeting chat">
      <div className="meeting-chat-list" data-testid="meeting-chat-list" ref={listRef} aria-live="polite">
        {lines.length === 0 ? (
          <div className="meeting-chat-empty">
            <strong>No messages yet. Say hi!</strong>
            <span>Only people in this meeting can see the chat, and it's gone when the meeting ends.</span>
          </div>
        ) : (
          lines.map((line, i) => {
            if (line.system) {
              return (
                <p key={line.key} className="meeting-chat-system">
                  {line.text}
                </p>
              );
            }
            const cont = continuesRun(lines[i - 1], line);
            return (
              <div
                key={line.key}
                className={`meeting-chat-line${line.self ? " self" : ""}${cont ? " cont" : ""}`}
              >
                {!cont && (
                  <span className="meeting-chat-meta">
                    <span className="meeting-chat-face" aria-hidden="true">
                      <PixelAvatar playerId={line.senderId} char={line.self ? selfChar : undefined} scale={1} />
                    </span>
                    <span className="meeting-chat-name">{line.self ? "You" : line.name}</span>
                  </span>
                )}
                <span className="meeting-chat-text">{line.text}</span>
              </div>
            );
          })
        )}
      </div>
      {notice && (
        <p className="meeting-chat-notice" role="status" data-testid="meeting-chat-notice">
          {notice}
        </p>
      )}
      <form className="meeting-chat-input" onSubmit={submit}>
        <input
          ref={inputRef}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === "Escape") e.currentTarget.blur();
          }}
          maxLength={LIMITS.chatTextMax}
          placeholder="Message everyone here…"
          aria-label="Message the meeting"
          data-testid="meeting-chat-input"
        />
        {remaining <= 20 && (
          <span className="meeting-chat-left" aria-hidden="true">
            {remaining}
          </span>
        )}
        <button type="submit" disabled={!text.trim()} aria-label="Send">
          <SendHorizontal size={16} aria-hidden="true" />
        </button>
      </form>
    </section>
  );
}
