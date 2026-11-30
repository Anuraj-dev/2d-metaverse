/**
 * Pure view-model for the fullscreen campus map (PRD 20). Plain values in / out —
 * no Phaser, DOM, or net. It resolves map-derived area rects to labeled anchors via
 * the shared AREA_NAMES registry, and hit-tests a click against live player dots for
 * the roster's camera-locate seam. The canvas component is a thin surface that draws
 * terrain/rooms/dots and calls these.
 */
import { AREA_NAMES } from "@metaverse/shared";

/** A map-derived rectangle for a named area (world-space pixels). */
export interface AreaRect {
  readonly id: string;
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

export interface AreaLabel {
  readonly id: string;
  readonly name: string;
  /** Center of the area, where the label is drawn. */
  readonly cx: number;
  readonly cy: number;
}

export interface MapDot {
  readonly id: string;
  readonly x: number;
  readonly y: number;
}

/** Resolve each area rect to a centered, named label; drop rects with no name. */
export function areaLabels(areas: readonly AreaRect[]): AreaLabel[] {
  return areas.flatMap((a) => {
    const name = AREA_NAMES.find((n) => n.id === a.id)?.name;
    return name
      ? [{ id: a.id, name, cx: a.x + a.w / 2, cy: a.y + a.h / 2 }]
      : [];
  });
}

/**
 * Area labels for the maps, kept OFF the rooms they name: a building made of
 * private rooms (a hostel) gets its plaque just outside the building — above
 * it when there is room, otherwise below — so the room footprints (and their
 * number badges) stay readable. Open areas (Stage, Arcade) stay centred.
 * `gap` is the label's half-height plus a margin, in world units.
 */
export function placedAreaLabels(areas: readonly AreaRect[], gap: number): AreaLabel[] {
  return areas.flatMap((a) => {
    const area = AREA_NAMES.find((n) => n.id === a.id);
    if (!area) return [];
    const cx = a.x + a.w / 2;
    if (!area.rooms || area.rooms.length === 0) return [{ id: a.id, name: area.name, cx, cy: a.y + a.h / 2 }];
    const cy = a.y - gap >= gap ? a.y - gap : a.y + a.h + gap;
    return [{ id: a.id, name: area.name, cx, cy }];
  });
}

/** Number badges for private rooms on the maps: the room id at the room's centre. */
export function roomBadges(rooms: readonly { id: string; x: number; y: number; w: number; h: number }[]) {
  return rooms.map((r) => ({ id: r.id, label: r.id, cx: r.x + r.w / 2, cy: r.y + r.h / 2 }));
}

/**
 * Id of the dot nearest a world-space point within `radius` (world units), or null
 * if none is in range. Ties resolve to the first-seen dot.
 */
export function nearestDot(
  dots: readonly MapDot[],
  x: number,
  y: number,
  radius: number,
): string | null {
  let best: string | null = null;
  let bestSq = radius * radius;
  for (const d of dots) {
    const dx = d.x - x;
    const dy = d.y - y;
    const sq = dx * dx + dy * dy;
    if (sq < bestSq) {
      bestSq = sq;
      best = d.id;
    }
  }
  return best;
}
