import { useRef } from "react";
import {
  BALL_R,
  BRICK_H,
  BRICK_STEP_MS,
  BRICK_W,
  PADDLE_H,
  PADDLE_Y,
  POWER_MS,
  brickRect,
  brickStep,
  comboMultiplier,
  initBrickBlitz,
  type Brick,
  type BrickEvent,
  type BrickState,
  type CapsuleKind,
} from "../../../game/arcade/brickblitz";
import { useCabinet, type CabinetFrame, type CabinetFx } from "../kit/useCabinet";
import { bevelBlock, drawJuice, glowRect, pixelText } from "../kit/draw";
import type { ArcadeGameProps } from "../gameTypes";

/** Neon row palette (base, light edge, dark edge). */
const ROWS: readonly (readonly [string, string, string])[] = [
  ["#ff4fa3", "#ffa3d1", "#a3195e"],
  ["#ff7a4f", "#ffc0a3", "#a83d1c"],
  ["#ffd23f", "#fff0a3", "#a6831a"],
  ["#5df2a0", "#c2ffe0", "#1f9459"],
  ["#4fd8ff", "#b5f0ff", "#1a7ea3"],
  ["#8f7bff", "#cfc4ff", "#4a37b8"],
];
const CAPSULE_STYLE: Readonly<Record<CapsuleKind, { color: string; glyph: string }>> = {
  wide: { color: "#4fd8ff", glyph: "W" },
  multi: { color: "#ff4fa3", glyph: "M" },
  slow: { color: "#5df2a0", glyph: "S" },
  laser: { color: "#ff5a4f", glyph: "L" },
  mega: { color: "#ffb84f", glyph: "X" },
  life: { color: "#ffffff", glyph: "+" },
};
const CAPSULE_NAME: Readonly<Record<CapsuleKind, string>> = {
  wide: "WIDE!",
  multi: "MULTI!",
  slow: "SLOW",
  laser: "LASER!",
  mega: "MEGA BALL!",
  life: "1UP!",
};

function rowColors(b: { row: number }): readonly [string, string, string] {
  return ROWS[b.row % ROWS.length] ?? ["#ffffff", "#ffffff", "#888888"];
}

function onEvent(e: BrickEvent, fx: CabinetFx, s: BrickState): void {
  switch (e.type) {
    case "launch":
      fx.sound("arcade-bounce");
      break;
    case "bounce":
      if (e.surface !== "wall") fx.sound("arcade-bounce");
      if (e.surface === "paddle") fx.burst({ x: e.x, y: e.y, count: 5, color: "#4fd8ff", speed: 1.4, life: 260, direction: -Math.PI / 2, spread: 0.9 });
      break;
    case "hit":
      fx.sound("arcade-bounce");
      fx.burst({ x: e.x, y: e.y, count: 4, color: "#ffffff", speed: 1.2, life: 220 });
      break;
    case "break": {
      const color = e.kind === "gold" ? "#ffd23f" : e.kind === "bomb" ? "#ff5a4f" : rowColors(e).at(0) ?? "#fff";
      fx.burst({ x: e.x, y: e.y, count: e.kind === "gold" ? 22 : 12, color, speed: 2.2, life: 520, size: 2 });
      fx.sound("arcade-chime", { step: e.combo - 1 });
      if (comboMultiplier(e.combo) > 1 || e.kind === "gold") {
        fx.popup({ x: e.x, y: e.y - 4, text: `${e.points}`, color: e.kind === "gold" ? "#ffd23f" : "#ffffff", life: 650 });
      }
      break;
    }
    case "explode":
      fx.sound("arcade-boom");
      fx.shake(0.55);
      fx.burst({ x: e.x, y: e.y, count: 40, color: "#ffb84f", speed: 3.4, life: 700, size: 2 });
      fx.burst({ x: e.x, y: e.y, count: 18, color: "#ff5a4f", speed: 2, life: 500, size: 3 });
      break;
    case "drop":
      break;
    case "catch":
      fx.sound("arcade-powerup");
      fx.popup({ x: e.x, y: PADDLE_Y - 14, text: CAPSULE_NAME[e.kind], color: CAPSULE_STYLE[e.kind].color, life: 900 });
      fx.burst({ x: e.x, y: PADDLE_Y, count: 14, color: CAPSULE_STYLE[e.kind].color, speed: 1.8, life: 420, direction: -Math.PI / 2, spread: 1.2 });
      break;
    case "laser":
      fx.sound("arcade-zap");
      break;
    case "ball-lost":
      break;
    case "life-lost":
      fx.sound(e.lives > 0 ? "arcade-hit" : "arcade-over");
      fx.shake(0.8);
      fx.burst({ x: s.paddleX, y: PADDLE_Y, count: 24, color: "#ff4fa3", speed: 2.6, life: 600 });
      break;
    case "clear":
      fx.sound("arcade-fanfare");
      fx.popup({ x: BRICK_W / 2, y: 196, text: `+${e.bonus}`, color: "#ffd23f", life: 1500 });
      break;
    case "over":
      break;
  }
}

function drawBrick(ctx: CanvasRenderingContext2D, b: Brick, t: number): void {
  const r = brickRect(b);
  if (b.kind === "steel") {
    bevelBlock(ctx, r.x, r.y, r.w, r.h, "#8a93a8", "#d6dbe6", "#4a5266");
    ctx.fillStyle = "#4a5266";
    ctx.fillRect(r.x + 2, r.y + 2, 1, 1);
    ctx.fillRect(r.x + r.w - 3, r.y + 2, 1, 1);
    ctx.fillRect(r.x + 2, r.y + r.h - 3, 1, 1);
    ctx.fillRect(r.x + r.w - 3, r.y + r.h - 3, 1, 1);
    return;
  }
  if (b.kind === "gold") {
    bevelBlock(ctx, r.x, r.y, r.w, r.h, "#e8b52a", "#fff3b0", "#8a6510");
    // A glint sweeps across gold bricks.
    const sweep = ((t / 6 + b.col * 9 + b.row * 5) % 60) - 10;
    if (sweep >= 0 && sweep < r.w) {
      ctx.fillStyle = "rgba(255,255,255,0.75)";
      ctx.fillRect(r.x + sweep, r.y + 1, 2, r.h - 2);
    }
    return;
  }
  if (b.kind === "bomb") {
    bevelBlock(ctx, r.x, r.y, r.w, r.h, "#c22a2a", "#ff8a7a", "#5e0f0f");
    const blink = Math.floor(t / 220) % 2 === 0;
    ctx.fillStyle = blink ? "#ffd23f" : "#1a0a0a";
    ctx.fillRect(r.x + r.w / 2 - 1, r.y + 2, 2, 3);
    ctx.fillRect(r.x + r.w / 2 - 1, r.y + 6, 2, 1);
    return;
  }
  const [base, light, dark] = rowColors(b);
  bevelBlock(ctx, r.x, r.y, r.w, r.h, base, light, dark);
  if (b.maxHp > 1) {
    // Tough bricks show their remaining armour as pips, and cracks once hit.
    ctx.fillStyle = dark;
    for (let i = 0; i < b.hp; i++) ctx.fillRect(r.x + 3 + i * 3, r.y + r.h - 3, 2, 1);
    if (b.hp < b.maxHp) {
      ctx.fillStyle = "rgba(0,0,0,0.45)";
      ctx.fillRect(r.x + 6, r.y + 2, 1, 2);
      ctx.fillRect(r.x + 7, r.y + 4, 1, 2);
      ctx.fillRect(r.x + 13, r.y + 3, 1, 3);
    }
  }
}

function render(ctx: CanvasRenderingContext2D, f: CabinetFrame<BrickState>): void {
  const s = f.state;
  const t = f.time;
  ctx.save();
  ctx.translate(f.offset.x, f.offset.y);

  // Synthwave backdrop: gradient + perspective floor grid.
  const g = ctx.createLinearGradient(0, 0, 0, BRICK_H);
  g.addColorStop(0, "#12021e");
  g.addColorStop(0.65, "#2a0530");
  g.addColorStop(1, "#3d0a2c");
  ctx.fillStyle = g;
  ctx.fillRect(-8, -8, BRICK_W + 16, BRICK_H + 16);
  ctx.strokeStyle = "rgba(255,79,163,0.16)";
  ctx.lineWidth = 1;
  const scroll = f.motion ? (t / 40) % 16 : 0;
  for (let y = 200 + scroll; y < BRICK_H; y += 16) {
    ctx.beginPath();
    ctx.moveTo(0, Math.round(y) + 0.5);
    ctx.lineTo(BRICK_W, Math.round(y) + 0.5);
    ctx.stroke();
  }
  for (let x = -120; x <= BRICK_W + 120; x += 24) {
    ctx.beginPath();
    ctx.moveTo(BRICK_W / 2 + (x - BRICK_W / 2) * 0.25, 200);
    ctx.lineTo(x, BRICK_H);
    ctx.stroke();
  }

  for (const b of s.bricks) drawBrick(ctx, b, t);

  // Capsules.
  for (const c of s.capsules) {
    const st = CAPSULE_STYLE[c.kind];
    const x = Math.round(c.x - 8);
    const y = Math.round(c.y - 3);
    glowRect(ctx, x + 1, y, 14, 7, st.color, 6);
    ctx.fillStyle = "#0b0410";
    ctx.fillRect(x + 4, y + 1, 8, 5);
    pixelText(ctx, st.glyph, x + 8, y + 1, { size: 5, color: st.color, align: "center" });
  }

  // Laser bolts.
  for (const bolt of s.bolts) glowRect(ctx, Math.round(bolt.x), Math.round(bolt.y) - 4, 1, 5, "#ff8a7a", 4);

  // Paddle.
  const half = s.paddleW / 2;
  const px = Math.round(s.paddleX - half);
  const paddleColor = s.timers.laser > 0 ? "#ff5a4f" : "#4fd8ff";
  if (s.phase !== "over") {
    glowRect(ctx, px, PADDLE_Y, Math.round(s.paddleW), PADDLE_H, paddleColor, 10);
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(px + 3, PADDLE_Y + 1, Math.round(s.paddleW) - 6, 1);
    ctx.fillStyle = "#d6dbe6";
    ctx.fillRect(px, PADDLE_Y, 3, PADDLE_H);
    ctx.fillRect(px + Math.round(s.paddleW) - 3, PADDLE_Y, 3, PADDLE_H);
    if (s.timers.laser > 0) {
      ctx.fillStyle = "#ff5a4f";
      ctx.fillRect(px + 2, PADDLE_Y - 3, 2, 3);
      ctx.fillRect(px + Math.round(s.paddleW) - 4, PADDLE_Y - 3, 2, 3);
    }
  }

  // Balls with a short motion trail.
  const mega = s.timers.mega > 0;
  for (const b of s.balls) {
    const speed = Math.hypot(b.vx, b.vy) || 1;
    for (let i = 3; i >= 1; i--) {
      ctx.globalAlpha = 0.12 * (4 - i);
      ctx.fillStyle = mega ? "#ffb84f" : "#4fd8ff";
      const k = (i * 5) / speed;
      ctx.fillRect(Math.round(b.x - b.vx * k) - BALL_R, Math.round(b.y - b.vy * k) - BALL_R, BALL_R * 2, BALL_R * 2);
    }
    ctx.globalAlpha = 1;
    glowRect(ctx, Math.round(b.x) - BALL_R, Math.round(b.y) - BALL_R, BALL_R * 2, BALL_R * 2, mega ? "#ffd23f" : "#ffffff", mega ? 10 : 6);
  }

  drawJuice(ctx, f.juice);
  ctx.restore();

  // HUD (not shaken).
  ctx.fillStyle = "rgba(10,2,16,0.85)";
  ctx.fillRect(0, 0, BRICK_W, 15);
  ctx.fillStyle = "#ff4fa3";
  ctx.fillRect(0, 15, BRICK_W, 1);
  pixelText(ctx, `${s.score}`.padStart(7, "0"), 4, 4, { size: 8, color: "#ffffff" });
  pixelText(ctx, `STAGE ${s.level}`, BRICK_W / 2 + 6, 4, { size: 8, color: "#ffd23f", align: "center" });
  for (let i = 0; i < s.lives; i++) glowRect(ctx, BRICK_W - 12 - i * 11, 6, 9, 3, "#4fd8ff", 3);

  const mult = comboMultiplier(s.combo);
  if (mult > 1 && s.phase === "play") {
    pixelText(ctx, `x${mult}`, BRICK_W - 6, 20, { size: 8, color: "#ffd23f", align: "right", glow: "#ffd23f" });
  }
  // Active power timers as thin bars above the paddle row.
  let bar = 0;
  for (const k of ["wide", "slow", "laser", "mega"] as const) {
    const left = s.timers[k];
    if (left <= 0) continue;
    const w = Math.round((left / POWER_MS[k]) * 40);
    ctx.fillStyle = CAPSULE_STYLE[k].color;
    ctx.fillRect(4, BRICK_H - 6 - bar * 3, w, 2);
    bar += 1;
  }

  const blink = !f.motion || Math.floor(t / 450) % 2 === 0;
  if (s.phase === "serve" && blink) {
    pixelText(ctx, "PRESS SPACE", BRICK_W / 2, 250, { size: 8, color: "#ffffff", align: "center", shadow: "#000" });
  }
  if (s.phase === "serve" && s.level > 1 && s.timers.serve < 1600) {
    pixelText(ctx, `STAGE ${s.level}`, BRICK_W / 2, 170, { size: 12, color: "#ffd23f", align: "center", glow: "#ff7a4f" });
  }
  if (s.phase === "clear") {
    pixelText(ctx, "STAGE", BRICK_W / 2, 150, { size: 16, color: "#ffffff", align: "center", glow: "#ff4fa3" });
    pixelText(ctx, "CLEAR!", BRICK_W / 2, 172, { size: 16, color: "#ffd23f", align: "center", glow: "#ff7a4f" });
  }
}

/**
 * Brick Blitz cabinet — thin canvas renderer over the pure `brickblitz` module.
 * Keyboard (←/→ + SPACE) or mouse (paddle follows the pointer, click launches).
 */
export default function BrickBlitzGame({ seed, paused, shake, onScore, onGameOver }: ArcadeGameProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const pointerSteerRef = useRef(false);
  const lastPointerRef = useRef<number | null>(null);
  useCabinet<BrickState, BrickEvent>({
    canvasRef,
    width: BRICK_W,
    height: BRICK_H,
    seed,
    paused,
    shake,
    stepMs: BRICK_STEP_MS,
    init: initBrickBlitz,
    step: (state, input, edges) => {
      // The pointer steers once it moves over the screen; a key press hands
      // control back to the keyboard until the pointer moves again.
      const px = input.pointer.inside ? input.pointer.x : null;
      if (px !== null && px !== lastPointerRef.current) pointerSteerRef.current = true;
      lastPointerRef.current = px;
      if (input.held.has("left") || input.held.has("right")) pointerSteerRef.current = false;
      return brickStep(state, {
        left: input.held.has("left"),
        right: input.held.has("right"),
        pointerX: pointerSteerRef.current ? px : null,
        fire: input.held.has("a") || input.pointer.down,
        launch: edges.pressed.has("a") || edges.taps > 0,
      });
    },
    onEvent,
    score: (s) => s.score,
    isOver: (s) => s.phase === "over",
    render,
    onScore,
    onGameOver,
  });
  return <canvas ref={canvasRef} width={BRICK_W} height={BRICK_H} className="arcade-canvas arcade-pixel" />;
}
