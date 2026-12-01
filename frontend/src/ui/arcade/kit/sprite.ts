/**
 * Tiny text-art sprite system for the canvas cabinets. A sprite is authored as
 * rows of characters (one char = one pixel, '.' = transparent) plus a palette;
 * it is rasterised ONCE into an offscreen canvas and then blitted with
 * `drawImage` every frame (cheap even for dozens of enemies). Where no 2D
 * context exists (jsdom tests) drawing falls back to per-pixel rects.
 *
 * All art authored this way in the cabinets is original to this project.
 */
export interface PixelArt {
  readonly rows: readonly string[];
  readonly palette: Readonly<Record<string, string>>;
}

export interface Sprite {
  readonly w: number;
  readonly h: number;
  readonly art: PixelArt;
  readonly canvas: HTMLCanvasElement | null;
}

function context2d(canvas: HTMLCanvasElement): CanvasRenderingContext2D | null {
  try {
    return canvas.getContext("2d");
  } catch {
    return null; // no canvas backend (jsdom)
  }
}

function raster(art: PixelArt, override?: string): HTMLCanvasElement | null {
  if (typeof document === "undefined") return null;
  const w = Math.max(0, ...art.rows.map((r) => r.length));
  const h = art.rows.length;
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const c = context2d(canvas);
  if (!c) return null;
  art.rows.forEach((row, y) => {
    for (let x = 0; x < row.length; x++) {
      const color = art.palette[row[x] ?? "."];
      if (!color) continue;
      c.fillStyle = override ?? color;
      c.fillRect(x, y, 1, 1);
    }
  });
  return canvas;
}

/** Rasterise a sprite (optionally as a flat single-colour silhouette). */
export function makeSprite(art: PixelArt, override?: string): Sprite {
  return {
    w: Math.max(0, ...art.rows.map((r) => r.length)),
    h: art.rows.length,
    art,
    canvas: raster(art, override),
  };
}

/** Draw a sprite centred on (cx, cy) at integer pixels. */
export function drawSprite(ctx: CanvasRenderingContext2D, sprite: Sprite, cx: number, cy: number): void {
  const x = Math.round(cx - sprite.w / 2);
  const y = Math.round(cy - sprite.h / 2);
  if (sprite.canvas) {
    ctx.drawImage(sprite.canvas, x, y);
    return;
  }
  sprite.art.rows.forEach((row, yy) => {
    for (let xx = 0; xx < row.length; xx++) {
      const color = sprite.art.palette[row[xx] ?? "."];
      if (!color) continue;
      ctx.fillStyle = color;
      ctx.fillRect(x + xx, y + yy, 1, 1);
    }
  });
}

/** Lazily-built sprite set (built on first use, inside the browser). */
export function lazySprites<T>(build: () => T): () => T {
  let cache: T | null = null;
  return () => {
    if (cache === null) cache = build();
    return cache;
  };
}
