import { useEffect, useState } from "react";
import { Keyboard } from "lucide-react";
import { bus } from "../game/eventBus";
import type { InteractableType } from "../game/interactables";

const INTERACT_VERB: Record<InteractableType, string> = {
  portal: "teleport",
  info: "view",
  whiteboard: "view",
  arcade: "play",
};

export default function InteractionHint() {
  const [hint, setHint] = useState<string | null>(null);

  useEffect(() => {
    const offNearSeat  = bus.on("near-seat", () => setHint("Press E to sit"));
    const offLeaveSeat = bus.on("leave-seat", () => setHint(null));
    const offSat       = bus.on("sat",  () => setHint("Press E to stand"));
    const offStood     = bus.on("stood", () => setHint(null));
    const offNearBoard  = bus.on("near-board-seat", (p: { label: string; occupied?: boolean }) =>
      setHint(p.occupied ? "Seat taken" : `Press E to play ${p.label}`),
    );
    const offLeaveBoard = bus.on("leave-board-seat", () => setHint(null));
    const offBoardSat   = bus.on("board-sat", () => setHint("Press E to leave"));
    const offBoardStood = bus.on("board-stood", () => setHint(null));
    const offNearIa    = bus.on(
      "near-interactable",
      (p: { label: string; type: InteractableType }) => {
        const verb = INTERACT_VERB[p.type] ?? "use";
        setHint(`Press E to ${verb}: ${p.label}`);
      }
    );
    const offLeaveIa = bus.on("leave-interactable", () => setHint(null));
    return () => {
      offNearSeat();
      offLeaveSeat();
      offSat();
      offStood();
      offNearBoard();
      offLeaveBoard();
      offBoardSat();
      offBoardStood();
      offNearIa();
      offLeaveIa();
    };
  }, []);

  if (!hint) return null;
  // "Press E to sit" renders as a keycap prompt: [E] to sit. The full sentence
  // stays the accessible name.
  const keyed = /^Press (\w) (.*)$/.exec(hint);
  return (
    <div className="interact-hint" role="status" aria-label={hint}>
      {keyed ? (
        <>
          <kbd className="interact-hint-key" aria-hidden="true">{keyed[1]}</kbd>
          <span aria-hidden="true">{keyed[2]}</span>
        </>
      ) : (
        <>
          <Keyboard className="interact-hint-icon" size={15} aria-hidden="true" />
          {hint}
        </>
      )}
    </div>
  );
}
