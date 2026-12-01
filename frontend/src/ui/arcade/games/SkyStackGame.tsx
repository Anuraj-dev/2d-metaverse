import { useRef } from "react";
import {
  SLAB_H,
  STACK_H,
  STACK_STEP_MS,
  STACK_W,
  initSkyStack,
  stackHeight,
  stackStep,
  type Slab,
  type StackEvent,
  type StackState,
} from "../../../game/arcade/skystack";
import { useCabinet, type CabinetFrame, type CabinetFx } from "../kit/useCabinet";
import { drawJuice, hsl, pixelText } from "../kit/draw";
import type { ArcadeGameProps } from "../gameTypes";

/** Screen y of the base top before the camera rises. */
const GROUND_Y = 250;
/** Where the camera keeps the active slab (screen y). */
const FOCUS_Y = 120;

interface Ripple {
  readonly x: number;
  readonly w: number;
  readonly level: number;
  readonly born: number;
}

/** Sky colours keyed by tower height: day → sunset → dusk → space. */
const SKY: readonly (readonly [number, string, string])[] = [
  [0, "#5ec8ff", "#c9f1ff"],
  [25, "#ff8a5c", "#ffd29e"],
  [50, "#6a3fa0", "#ff7a8a"],
  [80, "#14123a", "#4a2f7a"],
  [120, "#02030c", "#0f1530"],
];

function lerpColor(a: string, b: string, t: number): string {
  const pa = [1, 3, 5].map((i) => parseInt(a.slice(i, i + 2), 16));
  const pb = [1, 3, 5].map((i) => parseInt(b.slice(i, i + 2), 16));
  const c = pa.map((v, i) => Math.round(v + ((pb[i] ?? v) - v) * t));
  return `rgb(${c[0]},${c[1]},${c[2]})`;
}

function skyAt(height: number): [string, string] {
  for (let i = 0; i < SKY.length - 1; i++) {
    const a = SKY[i];
    const b = SKY[i + 1];
    if (!a || !b) break;
    if (height <= b[0]) {
      const t = (height - a[0]) / (b[0] - a[0]);
      return [lerpColor(a[1], b[1], t), lerpColor(a[2], b[2], t)];
    }
  }
  const last = SKY[SKY.length - 1];
  return last ? [last[1], last[2]] : ["#000", "#000"];
}

const STARS = (() => {
  let s = 99;
  const r = () => ((s = (s * 1103515245 + 12345) >>> 0) / 0xffffffff);
  return Array.from({ length: 60 }, () => ({ x: r() * STACK_W, y: r() * STACK_H }));
})();
const CLOUDS = [
  { x: 20, h: 150, w: 46 },
  { x: 150, h: 260, w: 60 },
  { x: 70, h: 420, w: 52 },
  { x: 180, h: 560, w: 40 },
  { x: 30, h: 700, w: 58 },
];

function slabColor(state: StackState, level: number): { top: string; front: string; side: string } {
  const h = state.hue + level * 7;
  return { top: hsl(h, 75, 72), front: hsl(h, 65, 55), side: hsl(h, 60, 40) };
}

function drawSlab(ctx: CanvasRenderingContext2D, s: StackState, slab: Slab, level: number, sy: number): void {
  const c = slabColor(s, level);
  const x = Math.round(slab.x);
  const w = Math.max(1, Math.round(slab.w));
  const y = Math.round(sy);
  ctx.fillStyle = c.front;
  ctx.fillRect(x, y, w, SLAB_H);
  ctx.fillStyle = c.top;
  ctx.fillRect(x, y, w, 3);
  ctx.fillStyle = c.side;
  ctx.fillRect(x, y + SLAB_H - 2, w, 2);
  ctx.fillStyle = "rgba(255,255,255,0.35)";
  ctx.fillRect(x, y, 1, SLAB_H - 2);
}

/**
 * Sky Stack cabinet — thin canvas renderer over the pure `skystack` module.
 * One button: SPACE / Enter / click drops the slab.
 */
export default function SkyStackGame({ seed, paused, shake, onScore, onGameOver }: ArcadeGameProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const camRef = useRef(0);
  const zoomRef = useRef(1);
  const ripplesRef = useRef<Ripple[]>([]);
  const clockRef = useRef(0);

  const onEvent = (e: StackEvent, fx: CabinetFx): void => {
    const screenY = (level: number) => GROUND_Y - (level * SLAB_H - camRef.current);
    switch (e.type) {
      case "place":
        fx.sound("arcade-bounce");
        fx.shake(0.12);
        break;
      case "perfect": {
        fx.sound(e.grew ? "arcade-powerup" : "arcade-chime", { step: e.combo - 1 });
        ripplesRef.current = [
          ...ripplesRef.current.slice(-3),
          { x: e.slab.x, w: e.slab.w, level: e.level, born: clockRef.current },
        ];
        const y = screenY(e.level) - SLAB_H;
        fx.burst({ x: e.slab.x + e.slab.w / 2, y, count: 10 + Math.min(20, e.combo * 3), color: "#ffffff", speed: 1.8, life: 500, spread: 1.2, direction: -Math.PI / 2 });
        fx.popup({
          x: STACK_W / 2,
          y: FOCUS_Y - 34,
          text: e.combo > 1 ? `PERFECT x${e.combo}` : "PERFECT",
          color: e.grew ? "#5df2a0" : "#ffffff",
          life: 750,
        });
        break;
      }
      case "miss":
        fx.sound("arcade-hit");
        fx.shake(0.6);
        break;
      case "milestone":
        fx.sound("arcade-milestone");
        fx.popup({ x: STACK_W / 2, y: FOCUS_Y - 50, text: `${e.level} FLOORS!`, color: "#ffd23f", life: 1200 });
        break;
      case "over":
        fx.sound("arcade-over");
        break;
    }
  };

  const render = (ctx: CanvasRenderingContext2D, f: CabinetFrame<StackState>): void => {
    const s = f.state;
    const height = stackHeight(s);
    // Camera eases so the active slab sits near FOCUS_Y.
    const targetCam = Math.max(0, (height + 1) * SLAB_H - (GROUND_Y - FOCUS_Y));
    camRef.current += (targetCam - camRef.current) * (f.motion ? 0.12 : 1);
    // On game over the camera pulls back to reveal the whole tower.
    const towerPx = (height + 2) * SLAB_H;
    const targetZoom = s.phase === "play" ? 1 : Math.min(1, (GROUND_Y - 40) / Math.max(1, towerPx));
    zoomRef.current += (targetZoom - zoomRef.current) * (f.motion ? 0.06 : 1);
    const zoom = zoomRef.current;
    const cam = s.phase === "play" ? camRef.current : camRef.current * Math.max(0, (zoom - targetZoom) / Math.max(0.0001, 1 - targetZoom));

    const [skyTop, skyBottom] = skyAt(cam / SLAB_H);
    const g = ctx.createLinearGradient(0, 0, 0, STACK_H);
    g.addColorStop(0, skyTop);
    g.addColorStop(1, skyBottom);
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, STACK_W, STACK_H);
    // Stars fade in as the tower reaches space.
    const starAlpha = Math.max(0, Math.min(1, (cam / SLAB_H - 60) / 40));
    if (starAlpha > 0) {
      ctx.fillStyle = `rgba(255,255,255,${starAlpha})`;
      for (const st of STARS) ctx.fillRect(Math.round(st.x), Math.round((st.y + cam * 0.05) % STACK_H), 1, 1);
    }
    // Parallax clouds.
    for (const c of CLOUDS) {
      const y = GROUND_Y - (c.h - cam * 0.6);
      if (y < -20 || y > STACK_H + 20) continue;
      const x = (c.x + (f.motion ? f.time / 120 : 0)) % (STACK_W + 80) - 40;
      ctx.fillStyle = "rgba(255,255,255,0.55)";
      ctx.fillRect(Math.round(x), Math.round(y), c.w, 6);
      ctx.fillRect(Math.round(x) + 8, Math.round(y) - 4, c.w - 18, 5);
    }

    ctx.save();
    ctx.translate(f.offset.x, f.offset.y);
    // Zoom around the ground centre.
    ctx.translate(STACK_W / 2, GROUND_Y);
    ctx.scale(zoom, zoom);
    ctx.translate(-STACK_W / 2, -GROUND_Y);
    const sy = (level: number) => GROUND_Y - ((level + 1) * SLAB_H - cam);

    // Ground.
    ctx.fillStyle = "#2b3550";
    ctx.fillRect(-400, sy(-1), STACK_W + 800, 400);
    ctx.fillStyle = "#3a4767";
    ctx.fillRect(-400, sy(-1), STACK_W + 800, 2);

    s.tower.forEach((slab, level) => {
      const y = sy(level);
      if (y > STACK_H / zoom + 40 || y < -SLAB_H - 600) return;
      drawSlab(ctx, s, slab, level, y);
    });
    for (const d of s.debris) {
      const y = GROUND_Y - (d.y + SLAB_H - cam);
      ctx.save();
      ctx.translate(Math.round(d.x + d.w / 2), Math.round(y + SLAB_H / 2));
      ctx.rotate(d.spin);
      const c = slabColor(s, d.level);
      ctx.fillStyle = c.front;
      ctx.fillRect(-Math.round(d.w / 2), -SLAB_H / 2, Math.max(1, Math.round(d.w)), SLAB_H);
      ctx.fillStyle = c.top;
      ctx.fillRect(-Math.round(d.w / 2), -SLAB_H / 2, Math.max(1, Math.round(d.w)), 3);
      ctx.restore();
    }
    if (s.phase === "play") drawSlab(ctx, s, s.current, s.tower.length, sy(s.tower.length));

    // Perfect ripples: an outline that swells and fades.
    ripplesRef.current = ripplesRef.current.filter((r) => clockRef.current - r.born < 500);
    for (const r of ripplesRef.current) {
      const age = (clockRef.current - r.born) / 500;
      const grow = 2 + age * 10;
      ctx.strokeStyle = `rgba(255,255,255,${1 - age})`;
      ctx.lineWidth = 1;
      ctx.strokeRect(Math.round(r.x - grow) + 0.5, Math.round(sy(r.level) - grow) + 0.5, Math.round(r.w + grow * 2), Math.round(SLAB_H + grow * 2));
    }
    ctx.restore();

    drawJuice(ctx, f.juice);

    // HUD: big floor count like a building directory.
    pixelText(ctx, `${height}`, STACK_W / 2, 22, { size: 24, color: "#ffffff", align: "center", shadow: "rgba(0,0,0,0.45)" });
    pixelText(ctx, "FLOORS", STACK_W / 2, 50, { size: 7, color: "rgba(255,255,255,0.8)", align: "center" });
    pixelText(ctx, `${s.score}`, 6, 6, { size: 7, color: "#ffffff", shadow: "rgba(0,0,0,0.45)" });
    if (s.combo > 1 && s.phase === "play") {
      pixelText(ctx, `COMBO ${s.combo}`, STACK_W - 6, 6, { size: 7, color: "#ffd23f", align: "right", shadow: "rgba(0,0,0,0.5)" });
    }
    if (s.phase === "play" && height === 0 && (!f.motion || Math.floor(f.time / 450) % 2 === 0)) {
      pixelText(ctx, "TAP TO DROP", STACK_W / 2, GROUND_Y + 30, { size: 8, color: "#ffffff", align: "center", shadow: "#000" });
    }
  };

  useCabinet<StackState, StackEvent>({
    canvasRef,
    width: STACK_W,
    height: STACK_H,
    seed,
    paused,
    shake,
    stepMs: STACK_STEP_MS,
    init: initSkyStack,
    step: (state, _input, edges) => {
      clockRef.current += STACK_STEP_MS;
      return stackStep(state, edges.pressed.has("a") || edges.taps > 0);
    },
    onEvent,
    score: (s) => s.score,
    isOver: (s) => s.phase === "over",
    render,
    onScore,
    onGameOver,
  });

  return <canvas ref={canvasRef} width={STACK_W} height={STACK_H} className="arcade-canvas arcade-pixel" />;
}
