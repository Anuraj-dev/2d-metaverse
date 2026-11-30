/**
 * Pure timing for the meeting portal's pixel-dissolve wipe (Phase B of the
 * room → meeting transition). The viewport is cut into square "pixels"; each
 * cell fills (cover) or clears (uncover) after a delay that grows with its
 * distance from an origin — the seat you sat in when covering, the screen centre
 * when opening onto the meeting — plus a small deterministic jitter so the edge
 * reads as a crunchy pixel dissolve rather than a smooth circle. Plain values in,
 * plain values out: the renderer just applies the delays as CSS.
 */

export interface WipeCell {
  /** Column/row in the cell grid. */
  col: number;
  row: number;
  /** Start delay in ms. */
  delay: number;
  /** Alternating two-tone paper texture (checkerboard parity). */
  alt: boolean;
}

export interface WipePlan {
  cols: number;
  rows: number;
  cell: number;
  cells: WipeCell[];
  /** When the LAST cell finishes (spread + one cell's own animation), ms. */
  totalMs: number;
}

/** Per-cell pop animation length (ms). */
export const WIPE_CELL_MS = 200;

/** Deterministic 0..1 jitter per cell (integer hash; no Math.random). */
export function cellJitter(col: number, row: number): number {
  let h = (Math.imul(col + 1, 73856093) ^ Math.imul(row + 1, 19349663)) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 0x5bd1e995) >>> 0;
  return ((h ^ (h >>> 15)) >>> 0) / 0xffffffff;
}

/**
 * Plan a wipe across a `width`×`height` viewport. `cell` is clamped so the grid
 * never exceeds ~1200 cells (DOM cost) and never drops below 24px.
 */
export function planWipe(
  width: number,
  height: number,
  origin: { x: number; y: number },
  spreadMs: number,
  cell = 40,
  jitterMs = 90,
): WipePlan {
  const w = Math.max(1, width);
  const h = Math.max(1, height);
  let size = Math.max(24, Math.round(cell));
  while (Math.ceil(w / size) * Math.ceil(h / size) > 1200) size += 4;
  const cols = Math.ceil(w / size);
  const rows = Math.ceil(h / size);
  // Farthest corner from the origin normalises distance to 0..1.
  const corners = [
    [0, 0],
    [w, 0],
    [0, h],
    [w, h],
  ] as const;
  const maxDist = Math.max(1, ...corners.map(([cx, cy]) => Math.hypot(cx - origin.x, cy - origin.y)));
  const cells: WipeCell[] = [];
  let latest = 0;
  for (let row = 0; row < rows; row += 1) {
    for (let col = 0; col < cols; col += 1) {
      const cx = (col + 0.5) * size;
      const cy = (row + 0.5) * size;
      const d = Math.hypot(cx - origin.x, cy - origin.y) / maxDist;
      const delay = Math.round(d * spreadMs + cellJitter(col, row) * jitterMs);
      latest = Math.max(latest, delay);
      cells.push({ col, row, delay, alt: (col + row) % 2 === 1 });
    }
  }
  return { cols, rows, cell: size, cells, totalMs: latest + WIPE_CELL_MS };
}
