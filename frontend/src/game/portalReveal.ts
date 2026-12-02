/**
 * Pure geometry + timing for the room → meeting portal (Phase B) and its exit.
 *
 * In: the ring charges at your seat over the frozen world frame, then a round
 * window onto the meeting opens from the seat and grows past every corner of
 * the screen. Everything that moves is a compositor-only transform or opacity:
 * the window is a circle (`border-radius: 50%` + `overflow: hidden`) sized to
 * its FINAL cover radius and scaled up from the ring's size, so no clip path,
 * filter or canvas is repainted per frame.
 *
 * Out: instant. The overlay unmounts on the frame Leave is pressed and the
 * world wakes at once; the only flourish is a short, non-blocking camera
 * settle in the world (`portalExitFlourish`).
 *
 * Plain values in, plain values out — the overlay and the scene animate them.
 */

/** Radius (px) of the charged portal ring before it opens. */
export const PORTAL_CHARGE_RADIUS = 46;
/**
 * How long the ring charges before Phase B reports ready (ms), measured from
 * the overlay mounting. It overlaps Phase A's camera punch-in (WorldScene), so
 * the reveal lands right after the frozen frame is captured.
 */
export const PORTAL_CHARGE_MS = 360;
/** How long the window takes to open across the screen (ms). */
export const PORTAL_OPEN_MS = 440;
/** Opening easing: the portal "gives", sweeps fast, lands softly. */
export const PORTAL_OPEN_EASING = "cubic-bezier(0.6, 0, 0.15, 1)";
/** The ring's burst (scale out + fade) as the window opens (ms). */
export const PORTAL_BURST_MS = 320;
/** Upper bound on the world-side exit flourish (ms); it never gates anything. */
export const PORTAL_EXIT_MS = 180;
/** The exit flourish starts this much zoomed in past the resting zoom. */
export const PORTAL_EXIT_ZOOM_FACTOR = 1.08;
/** The frozen world is blurred at 1/N resolution, then upscaled by CSS. */
export const PORTAL_BACKDROP_DOWNSCALE = 8;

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

export interface PortalWindow {
  /** The round window's box in viewport px (a square of side 2·cover). */
  left: number;
  top: number;
  size: number;
  /** Offset of the viewport-sized meeting content inside the window. */
  innerX: number;
  innerY: number;
  /** Window scale at the start of the open: the charged ring's size. */
  fromScale: number;
}

/**
 * The opening window, centred on the (clamped) seat and big enough that at
 * scale 1 its circle covers every corner of the viewport. Its content is
 * offset so viewport coordinates line up exactly when fully open — at which
 * point the overlay drops the window styling altogether (no clip once open,
 * so a resize or rotation can never cut off controls).
 */
export function portalWindow(origin: { x: number; y: number }, width: number, height: number): PortalWindow {
  const c = clampOrigin(origin, width, height);
  const cover = portalCoverRadius(c, width, height);
  return {
    left: c.x - cover,
    top: c.y - cover,
    size: cover * 2,
    innerX: cover - c.x,
    innerY: cover - c.y,
    fromScale: Math.min(1, PORTAL_CHARGE_RADIUS / cover),
  };
}

/** Pixel size of the low-resolution blurred backdrop for a `width`×`height` frame. */
export function portalBackdropSize(width: number, height: number, downscale = PORTAL_BACKDROP_DOWNSCALE) {
  return {
    width: Math.max(1, Math.round(width / downscale)),
    height: Math.max(1, Math.round(height / downscale)),
  };
}

/**
 * The world-side exit flourish: a brief camera settle from slightly zoomed in
 * back to rest. Reduced motion (or a zero budget) is a hard cut — `null`.
 */
export function portalExitFlourish(
  restZoom: number,
  reduced: boolean,
): { fromZoom: number; toZoom: number; durationMs: number } | null {
  if (reduced || PORTAL_EXIT_MS <= 0) return null;
  return { fromZoom: restZoom * PORTAL_EXIT_ZOOM_FACTOR, toZoom: restZoom, durationMs: PORTAL_EXIT_MS };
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
    out.push({ angle, distance: 2.2 + t * 1.6, delay: Math.round((i / count) * 260), size: 3 + (i % 3) });
  }
  return out;
}
