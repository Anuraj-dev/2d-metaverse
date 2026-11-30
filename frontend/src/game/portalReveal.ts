/**
 * Pure geometry + timing for the room → meeting portal (Phase B). The portal
 * charges as a small spinning ring at your seat, then OPENS: a circular window
 * onto the meeting grows from the seat until it covers the screen, the ring
 * riding its edge. Leaving closes it back down. Plain values in, plain values
 * out — the overlay animates them.
 */

/** Radius (px) of the charged portal ring before it opens. */
export const PORTAL_CHARGE_RADIUS = 46;
/** How long the ring charges before Phase B reports ready (ms). */
export const PORTAL_CHARGE_MS = 560;
/** How long the portal takes to open across the screen (ms). */
export const PORTAL_OPEN_MS = 820;
/** How long it takes to close on the way out (ms). */
export const PORTAL_CLOSE_MS = 640;
/** Opening easing: slow start (the portal "gives"), fast sweep, soft landing. */
export const PORTAL_OPEN_EASE: [number, number, number, number] = [0.7, 0, 0.15, 1];

/** Radius that fully covers the viewport from `origin` (farthest corner + margin). */
export function portalCoverRadius(origin: { x: number; y: number }, width: number, height: number, margin = 32): number {
  const corners = [
    [0, 0],
    [width, 0],
    [0, height],
    [width, height],
  ] as const;
  return Math.ceil(Math.max(...corners.map(([cx, cy]) => Math.hypot(cx - origin.x, cy - origin.y))) + margin);
}

/** Keep the portal's centre on screen (a seat at the very edge still opens visibly). */
export function clampOrigin(origin: { x: number; y: number }, width: number, height: number, pad = 60) {
  const cx = Math.min(Math.max(origin.x, pad), Math.max(pad, width - pad));
  const cy = Math.min(Math.max(origin.y, pad), Math.max(pad, height - pad));
  return { x: cx, y: cy };
}

/**
 * The portal window's CSS clip. Once the portal is fully open (and not closing)
 * there is no clip at all: a circle sized to the viewport at mount would cut
 * off controls after a resize or rotation (portrait → landscape moves the
 * right-hand controls, Leave included, outside it).
 */
export function portalClipPath(view: { radius: number; x: number; y: number }, fullyOpen: boolean): string {
  return fullyOpen ? "none" : `circle(${view.radius}px at ${view.x}px ${view.y}px)`;
}

/**
 * Where the close animation starts and ends, from the viewport as it is NOW:
 * the window starts covering the current screen from the (re-clamped) portal
 * centre and shrinks into the current screen centre.
 */
export function portalCloseGeometry(origin: { x: number; y: number }, width: number, height: number) {
  const from = clampOrigin(origin, width, height);
  return {
    from: { ...from, radius: portalCoverRadius(from, width, height) },
    to: { x: width / 2, y: height / 2 },
  };
}

export interface PortalSpark {
  /** Start angle (deg) of the spark's inward spiral. */
  angle: number;
  /** Start distance from the centre, as a multiple of the ring radius. */
  distance: number;
  /** Animation delay (ms) and size (px). */
  delay: number;
  size: number;
}

/** Deterministic sparks that spiral into the charging ring (no Math.random). */
export function portalSparks(count: number): PortalSpark[] {
  const out: PortalSpark[] = [];
  for (let i = 0; i < count; i += 1) {
    // Golden-angle spread so sparks never bunch up.
    const angle = (i * 137.508) % 360;
    const t = ((i * 7919) % 97) / 97;
    out.push({ angle, distance: 2.2 + t * 1.6, delay: Math.round((i / count) * 420), size: 3 + (i % 3) });
  }
  return out;
}
