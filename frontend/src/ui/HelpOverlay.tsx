import { useEffect, useState } from "react";
import { bus } from "../game/eventBus";
import Dialog from "./Dialog";

const CONTROLS: [string, string][] = [
  ["Move", "WASD / Arrow keys"],
  ["Run", "Hold Shift"],
  ["Interact", "E: sit, stand, doors, tables, arcade"],
  ["Enter a room", "Walk to its door, type the key"],
  ["Fullscreen map", "M (Esc to close)"],
  ["Chat", "Enter or T, / for a command"],
  ["Find someone", "Open Around (top-right), click a name"],
  ["Arcade games", "Enter to start; stick = arrows / WASD, A = Space, B = X"],
  ["In a meeting", "H hand, R react, L speaker view, C chat, P people"],
  ["Close overlay", "Escape"],
  ["Help", "Press ?"],
];

/** Controls cheat-sheet. Toggle with the ? button or the ? key. */
export default function HelpOverlay() {
  const [open, setOpen] = useState(false);

  // `?` toggles the sheet. Escape-to-close, focus, and containment are owned by
  // the Dialog primitive while it is open.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = document.activeElement as HTMLElement | null;
      const typing =
        !!el &&
        (el.tagName === "INPUT" ||
          el.tagName === "TEXTAREA" ||
          el.isContentEditable);
      if (typing) return;
      if (e.key === "?") setOpen((o) => !o);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  useEffect(() => bus.on("show-controls-help", () => setOpen(true)), []);

  return (
    <>
      {open && (
        <Dialog
          onClose={() => setOpen(false)}
          labelledBy="help-title"
          backdropClassName="modal-backdrop help-backdrop"
          className="help-modal"
        >
          <h3 id="help-title">Controls</h3>
          <ul className="help-list">
            {CONTROLS.map(([k, v]) => (
              <li key={k}>
                <b>{k}</b>
                <span>{v}</span>
              </li>
            ))}
          </ul>
          <button className="help-close" onClick={() => setOpen(false)}>
            Got it
          </button>
        </Dialog>
      )}
    </>
  );
}
