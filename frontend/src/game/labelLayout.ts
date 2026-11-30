/**
 * Keep world nameplates readable when players stand close: labels that would
 * overlap are stacked upward instead of printing on top of each other. Plain
 * values in, plain values out — the scene feeds anchor points + measured
 * widths each frame and applies the returned y offsets.
 *
 * Greedy and stable: the player nearest the camera (largest y, i.e. drawn in
 * front) keeps their label at its natural spot; each label behind is lifted in
 * whole label-heights until it clears every label already placed.
 */
export interface LabelBox {
  id: string;
  /** Anchor: horizontal centre and bottom edge of the label at its natural spot. */
  x: number;
  y: number;
  width: number;
}

/** Natural label height in world px, plus the gap kept between stacked labels. */
export const LABEL_HEIGHT = 11;
const GAP = 1;
/** Never lift a label more than this many rows (a crowd is a crowd). */
const MAX_ROWS = 4;

function overlaps(a: { l: number; r: number; t: number; b: number }, b: { l: number; r: number; t: number; b: number }) {
  return a.l < b.r && b.l < a.r && a.t < b.b && b.t < a.b;
}

export function layoutLabels(labels: readonly LabelBox[]): Map<string, number> {
  const out = new Map<string, number>();
  const placed: { l: number; r: number; t: number; b: number }[] = [];
  const order = [...labels].sort((a, b) => b.y - a.y || (a.id < b.id ? -1 : 1));
  for (const lab of order) {
    let lift = 0;
    for (let row = 0; row <= MAX_ROWS; row += 1) {
      lift = row * (LABEL_HEIGHT + GAP);
      const box = { l: lab.x - lab.width / 2, r: lab.x + lab.width / 2, t: lab.y - lift - LABEL_HEIGHT, b: lab.y - lift };
      if (!placed.some((p) => overlaps(p, box)) || row === MAX_ROWS) {
        placed.push(box);
        break;
      }
    }
    out.set(lab.id, -lift);
  }
  return out;
}
