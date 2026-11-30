import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { planWipe } from "../game/portalWipe";

/**
 * The pixel-dissolve wipe of the room → meeting portal (Phase B). "cover" fills
 * the viewport with warm paper pixels spreading out from the seat; "uncover"
 * clears them outward from the centre, opening onto the meeting underneath.
 * Timing is the pure `planWipe`; this only renders the cells as CSS-animated
 * squares (transform/opacity only — GPU-cheap) and reports when it is done.
 * Reduced motion: no animation, `onDone` fires on the next tick.
 */
export default function PixelWipe({
  mode,
  origin,
  reduced,
  onDone,
  children,
}: {
  mode: "cover" | "uncover";
  origin: { sx: number; sy: number };
  reduced: boolean;
  onDone: () => void;
  children?: ReactNode;
}) {
  const [viewport] = useState(() => ({ w: window.innerWidth, h: window.innerHeight }));
  const plan = useMemo(
    () =>
      mode === "cover"
        ? planWipe(viewport.w, viewport.h, { x: origin.sx, y: origin.sy }, 380)
        : planWipe(viewport.w, viewport.h, { x: viewport.w / 2, y: viewport.h / 2 }, 340),
    [mode, origin.sx, origin.sy, viewport],
  );
  const done = useRef(onDone);
  useEffect(() => {
    done.current = onDone;
  }, [onDone]);
  useEffect(() => {
    const id = window.setTimeout(() => done.current(), reduced ? 0 : plan.totalMs);
    return () => window.clearTimeout(id);
  }, [mode, reduced, plan.totalMs]);

  return (
    <div
      className={`pixel-wipe pixel-wipe-${mode}${reduced ? " reduced" : ""}`}
      data-testid="portal-wipe"
      data-mode={mode}
      aria-hidden={mode === "uncover"}
    >
      <div
        className="pixel-wipe-grid"
        style={{
          gridTemplateColumns: `repeat(${plan.cols}, ${plan.cell}px)`,
          gridAutoRows: `${plan.cell}px`,
        }}
      >
        {plan.cells.map((c, i) => (
          <i key={i} className={c.alt ? "alt" : undefined} style={{ animationDelay: `${c.delay}ms` }} />
        ))}
      </div>
      {children}
    </div>
  );
}
