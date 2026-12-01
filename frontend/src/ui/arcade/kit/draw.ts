/**
 * Retro canvas drawing helpers shared by the Arcade 3.0 cabinets. Presentation
 * only — no game rules. Everything draws in the game's logical pixel space; the
 * canvas backing store IS that space and CSS scales it up pixel-crisp.
 */
import { fadeAlpha, type JuiceState } from "../../../game/arcade/juice";

/** The cabinet type face (self-hosted Press Start 2P, loaded by arcade.css). */
export const PIXEL_FONT = '"Press Start 2P", ui-monospace, monospace';

export interface TextOptions {
  readonly size?: number;
  readonly color?: string;
  readonly align?: CanvasTextAlign;
  readonly baseline?: CanvasTextBaseline;
  /** Neon glow colour (shadowBlur); omit for flat text. */
  readonly glow?: string | undefined;
  /** Hard 1px drop shadow colour for legibility over busy art. */
  readonly shadow?: string | undefined;
  readonly alpha?: number;
}

/** Draw pixel-font text at integer coordinates. */
export function pixelText(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  opts: TextOptions = {}
): void {
  const size = opts.size ?? 8;
  ctx.save();
  ctx.globalAlpha = opts.alpha ?? 1;
  ctx.font = `${size}px ${PIXEL_FONT}`;
  ctx.textAlign = opts.align ?? "left";
  ctx.textBaseline = opts.baseline ?? "top";
  const px = Math.round(x);
  const py = Math.round(y);
  if (opts.shadow) {
    ctx.fillStyle = opts.shadow;
    ctx.fillText(text, px + 1, py + 1);
  }
  if (opts.glow) {
    ctx.shadowColor = opts.glow;
    ctx.shadowBlur = Math.max(2, size * 0.6);
  }
  ctx.fillStyle = opts.color ?? "#ffffff";
  ctx.fillText(text, px, py);
  ctx.restore();
}

/** A filled rect with an optional neon glow. */
export function glowRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  color: string,
  glow = 0
): void {
  ctx.save();
  if (glow > 0) {
    ctx.shadowColor = color;
    ctx.shadowBlur = glow;
  }
  ctx.fillStyle = color;
  ctx.fillRect(x, y, w, h);
  ctx.restore();
}

/**
 * A chunky pixel "bevel" block: base colour with a 1px light top/left edge and
 * a dark bottom/right edge — the classic arcade brick/tile look.
 */
export function bevelBlock(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  base: string,
  light: string,
  dark: string
): void {
  ctx.fillStyle = base;
  ctx.fillRect(x, y, w, h);
  ctx.fillStyle = light;
  ctx.fillRect(x, y, w, 1);
  ctx.fillRect(x, y, 1, h);
  ctx.fillStyle = dark;
  ctx.fillRect(x, y + h - 1, w, 1);
  ctx.fillRect(x + w - 1, y, 1, h);
}

/** Paint juice particles (square pixels) and floating score pop-ups. */
export function drawJuice(ctx: CanvasRenderingContext2D, juice: JuiceState): void {
  ctx.save();
  for (const p of juice.particles) {
    ctx.globalAlpha = fadeAlpha(p.life, p.maxLife);
    ctx.fillStyle = p.color;
    const s = Math.max(1, Math.round(p.size));
    ctx.fillRect(Math.round(p.x - s / 2), Math.round(p.y - s / 2), s, s);
  }
  ctx.restore();
  for (const u of juice.popups) {
    pixelText(ctx, u.text, u.x, u.y, {
      size: 8,
      color: u.color,
      align: "center",
      baseline: "middle",
      shadow: "#000000",
      alpha: fadeAlpha(u.life, u.maxLife),
    });
  }
}

/** Integer-snap a shake offset so pixels never smear. */
export function snapOffset(o: { x: number; y: number }): { x: number; y: number } {
  return { x: Math.round(o.x), y: Math.round(o.y) };
}

/** HSL colour string helper. */
export function hsl(h: number, s: number, l: number, a = 1): string {
  const hh = ((h % 360) + 360) % 360;
  return a >= 1 ? `hsl(${hh} ${s}% ${l}%)` : `hsl(${hh} ${s}% ${l}% / ${a})`;
}
