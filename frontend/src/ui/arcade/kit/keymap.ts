/**
 * Cabinet control map — pure (no DOM). Every Arcade 3.0 game reads the same
 * six logical buttons, so the control deck legend, keyboard and pointer input
 * all agree: a stick (left/right/up/down) plus two buttons (A = primary,
 * B = secondary). Games never look at raw `KeyboardEvent.key` values.
 */
export type ArcadeButton = "left" | "right" | "up" | "down" | "a" | "b";

export const ARCADE_BUTTONS: readonly ArcadeButton[] = ["left", "right", "up", "down", "a", "b"];

const KEYMAP: Readonly<Record<string, ArcadeButton>> = {
  ArrowLeft: "left",
  a: "left",
  A: "left",
  ArrowRight: "right",
  d: "right",
  D: "right",
  ArrowUp: "up",
  w: "up",
  W: "up",
  ArrowDown: "down",
  s: "down",
  S: "down",
  " ": "a",
  Enter: "a",
  z: "a",
  Z: "a",
  j: "a",
  J: "a",
  x: "b",
  X: "b",
  k: "b",
  K: "b",
  Shift: "b",
};

/** The cabinet button a key drives, or null for keys the games ignore. */
export function buttonForKey(key: string): ArcadeButton | null {
  return KEYMAP[key] ?? null;
}
