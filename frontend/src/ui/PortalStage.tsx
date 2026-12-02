/**
 * The portal's visual pieces (Phase B), kept GPU-light on purpose:
 *
 *  - `PortalRing`: the charging ring at your seat. Static position; its
 *    charge-in, spin, sparks and burst are CSS keyframes on transform/opacity
 *    only, so they run on the compositor (and keep running smoothly through
 *    the main-thread work of mounting the meeting). No CSS/SVG filters, no
 *    box-shadows, no non-scaling strokes — each layer rasterizes once.
 *  - `CanvasSlot`: hosts a canvas element (the frozen frame Phaser copied at
 *    the portal peak) without re-encoding it to an image.
 *  (The blurred meeting backdrop is derived in ui/portalBackdrop.ts.)
 *
 * Geometry and timing: game/portalReveal.ts.
 */
import { useLayoutEffect, useRef } from "react";
import { PORTAL_CHARGE_RADIUS, portalSparks } from "../game/portalReveal";

const SPARKS = portalSparks(10);

export function PortalRing({ x, y, bursting }: { x: number; y: number; bursting: boolean }) {
  const size = PORTAL_CHARGE_RADIUS * 2;
  return (
    <div
      className={`portal-ring-wrap ${bursting ? "is-bursting" : "charging"}`}
      data-testid="portal-ring"
      style={{ left: x - PORTAL_CHARGE_RADIUS, top: y - PORTAL_CHARGE_RADIUS, width: size, height: size }}
      aria-hidden="true"
    >
      <span className="portal-glow" />
      <span className="portal-surface" />
      {!bursting &&
        SPARKS.map((sp, i) => (
          <span
            key={i}
            className="portal-spark"
            style={
              {
                "--a": `${sp.angle}deg`,
                "--d": `${sp.distance * PORTAL_CHARGE_RADIUS}px`,
                width: sp.size + 3,
                height: sp.size + 3,
                animationDelay: `${sp.delay}ms`,
              } as React.CSSProperties
            }
          />
        ))}
      <svg className="portal-ring-base" viewBox="0 0 100 100">
        <defs>
          <linearGradient id="portal-trace" x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stopColor="#38d0ff" />
            <stop offset="45%" stopColor="#7c5cff" />
            <stop offset="100%" stopColor="#f0b4ff" />
          </linearGradient>
        </defs>
        <circle cx="50" cy="50" r="46" fill="none" stroke="url(#portal-trace)" strokeWidth="9" opacity="0.32" />
      </svg>
      {/* Each arc is an HTML box rotated by a CSS keyframe — a compositor
          transform, not a per-frame SVG repaint. */}
      <span className="portal-arc portal-arc-outer">
        <svg viewBox="0 0 100 100">
          <circle
            cx="50"
            cy="50"
            r="46"
            fill="none"
            stroke="url(#portal-trace)"
            strokeWidth="4"
            strokeLinecap="round"
            pathLength={1}
            strokeDasharray="0.62 0.38"
          />
        </svg>
      </span>
      <span className="portal-arc portal-arc-inner">
        <svg viewBox="0 0 100 100">
          <circle
            cx="50"
            cy="50"
            r="39"
            fill="none"
            stroke="url(#portal-trace)"
            strokeWidth="2"
            pathLength={1}
            strokeDasharray="0.16 0.09"
            opacity="0.85"
          />
        </svg>
      </span>
    </div>
  );
}

/** Mounts `canvas` (owned by the caller) inside a div; detaches it on change/unmount. */
export function CanvasSlot({ canvas, className }: { canvas: HTMLCanvasElement | null; className: string }) {
  const host = useRef<HTMLDivElement | null>(null);
  useLayoutEffect(() => {
    const el = host.current;
    if (!el || !canvas) return;
    el.appendChild(canvas);
    return () => {
      if (canvas.parentNode === el) el.removeChild(canvas);
    };
  }, [canvas]);
  return <div className={className} ref={host} />;
}
