/**
 * The meeting's backdrop: Phase A's frozen frame blurred and dimmed ONCE at
 * 1/8 resolution, then upscaled by CSS — instead of a full-viewport CSS
 * `filter: blur()` that the compositor re-runs every frame the meeting is up.
 * Size: game/portalReveal.ts `portalBackdropSize`.
 */
import { portalBackdropSize } from "../game/portalReveal";

/**
 * The frozen frame, blurred and dimmed once into a small canvas (CSS upscales
 * it, which adds its own softness). Uses the 2D context's `filter` where
 * supported; elsewhere a plain dim scrim. Null when no 2D context is available.
 */
export function blurredBackdrop(frame: HTMLCanvasElement): HTMLCanvasElement | null {
  const { width, height } = portalBackdropSize(frame.width, frame.height);
  const out = document.createElement("canvas");
  out.width = width;
  out.height = height;
  let ctx: CanvasRenderingContext2D | null;
  try {
    ctx = out.getContext("2d", { alpha: false });
  } catch {
    return null;
  }
  if (!ctx) return null;
  const filtered = "filter" in ctx;
  if (filtered) ctx.filter = "blur(1.5px) brightness(0.42) sepia(0.35) saturate(0.9)";
  ctx.drawImage(frame, 0, 0, width, height);
  if (!filtered) {
    ctx.fillStyle = "rgba(34, 24, 16, 0.62)";
    ctx.fillRect(0, 0, width, height);
  }
  return out;
}
