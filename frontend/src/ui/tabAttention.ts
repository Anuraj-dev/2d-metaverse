/**
 * The one owner of "you have things waiting" while the tab is hidden: the tab
 * title and desktop notifications (pure decisions in game/tabAttention). Every
 * source (chat, whispers, knocks, raised hands, meeting start) goes through
 * `notifyAttention`, so they share one counter and the most urgent item wins
 * the title, instead of each source overwriting `document.title`.
 * Respects the existing "Tab alerts" setting; notifications only fire when the
 * player granted permission in Settings (never prompted from here).
 */
import {
  NO_ATTENTION,
  addAttention,
  attentionTitle,
  wantsDesktopNotification,
  type AttentionItem,
  type AttentionState,
} from "../game/tabAttention";
import { getSettings } from "./settings";

let state: AttentionState = NO_ATTENTION;
let baseTitle = typeof document !== "undefined" ? document.title : "";
let installed = false;

function install(): void {
  if (installed || typeof document === "undefined") return;
  installed = true;
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) clearAttention();
  });
}

/** Back on the tab: drop the backlog and restore the title. */
export function clearAttention(): void {
  if (state.items.length === 0) return;
  state = NO_ATTENTION;
  document.title = baseTitle;
}

export function notifyAttention(item: AttentionItem & { body?: string; includeChat?: boolean }): void {
  install();
  if (!document.hidden || !getSettings().tabFlash) return;
  if (state.items.length === 0) baseTitle = document.title;
  state = addAttention(state, { kind: item.kind, text: item.text });
  document.title = attentionTitle(state, baseTitle);
  if (!wantsDesktopNotification(item.kind, item.includeChat ?? false)) return;
  if (typeof Notification === "undefined" || Notification.permission !== "granted") return;
  try {
    const n = new Notification(item.text, {
      ...(item.body ? { body: item.body } : {}),
      // One live notification per kind: a burst of knocks replaces, not stacks.
      tag: `hyprverse-${item.kind}`,
      silent: true,
    });
    n.onclick = () => {
      window.focus();
      n.close();
    };
  } catch {
    /* some browsers only allow notifications from a service worker */
  }
}

/** Test seam: the current pending items. */
export function pendingAttention(): AttentionState {
  return state;
}
