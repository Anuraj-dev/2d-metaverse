/**
 * Pure state for "something happened while you were on another tab": what the
 * browser tab title should say and whether it's worth a desktop notification.
 * Plain values in, plain values out (the shell `ui/tabAttention.ts` owns
 * `document.title`, timers and the Notification API).
 */
export type AttentionKind = "knock" | "meeting" | "hand" | "whisper" | "chat";

export interface AttentionItem {
  kind: AttentionKind;
  /** Short headline, e.g. "Diego is knocking". */
  text: string;
}

export interface AttentionState {
  /** Unseen items since the tab was hidden, oldest first. */
  items: readonly AttentionItem[];
}

export const NO_ATTENTION: AttentionState = { items: [] };

/** Most urgent first: someone waiting on YOU beats general activity. */
export const ATTENTION_PRIORITY: Record<AttentionKind, number> = {
  knock: 0,
  meeting: 1,
  hand: 2,
  whisper: 3,
  chat: 4,
};

/** Cap so a busy chat can't grow the list without bound. */
const MAX_ITEMS = 50;

export function addAttention(state: AttentionState, item: AttentionItem): AttentionState {
  const items = [...state.items, item];
  return { items: items.length > MAX_ITEMS ? items.slice(items.length - MAX_ITEMS) : items };
}

/**
 * The tab title: "(3) Diego is knocking · Hyprverse". Shows the most urgent
 * unseen item (newest among equals); chat lines collapse to "New message".
 * With nothing pending, the base title.
 */
export function attentionTitle(state: AttentionState, base: string): string {
  if (state.items.length === 0) return base;
  let top: AttentionItem | undefined;
  for (const it of state.items) {
    if (!top || ATTENTION_PRIORITY[it.kind] <= ATTENTION_PRIORITY[top.kind]) top = it;
  }
  const headline = top?.kind === "chat" ? "New message" : (top?.text ?? "");
  return `(${state.items.length}) ${headline} · ${base}`;
}

/** Desktop notifications for things that need you (chat/whispers stay title-only unless asked). */
export function wantsDesktopNotification(kind: AttentionKind, includeChat: boolean): boolean {
  return includeChat || (kind !== "chat" && kind !== "whisper");
}
