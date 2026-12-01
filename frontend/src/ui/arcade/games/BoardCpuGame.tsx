import { useRef } from "react";
import {
  CONNECT4_COLS,
  CONNECT4_ROWS,
  TICTACTOE_SIZE,
  otherPlayer,
  type BoardGame,
  type BoardPlayer,
} from "@metaverse/shared";
import {
  GAUNTLET_STEP_MS,
  START_HEARTS,
  gauntletStep,
  initGauntlet,
  levelForRound,
  type GauntletEvent,
  type GauntletState,
} from "../../../game/arcade/cpuGauntlet";
import { CPU_LEVEL_NAMES } from "../../../game/arcade/boardCpu";
import { useCabinet, type CabinetFrame, type CabinetFx } from "../kit/useCabinet";
import { drawJuice, glowRect, pixelText } from "../kit/draw";
import type { ArcadeGameProps } from "../gameTypes";

export const BOARD_W = 240;
export const BOARD_H = 320;

/** Per-game layout + palette. */
interface Layout {
  readonly cols: number;
  readonly rows: number;
  readonly cell: number;
  readonly x: number;
  readonly y: number;
  readonly you: string;
  readonly cpu: string;
  readonly frame: string;
}
const LAYOUT: Readonly<Record<BoardGame, Layout>> = {
  tictactoe: { cols: 3, rows: 3, cell: 58, x: 33, y: 82, you: "#7cf7ff", cpu: "#ff5ad1", frame: "#2b6f8f" },
  connect4: { cols: 7, rows: 6, cell: 30, x: 15, y: 96, you: "#ffe14f", cpu: "#ff4f6b", frame: "#2a4dd6" },
};

function ownerColor(l: Layout, s: GauntletState, p: BoardPlayer): string {
  return p === s.human ? l.you : l.cpu;
}

function cellCentre(l: Layout, index: number): { x: number; y: number } {
  const col = index % l.cols;
  const row = Math.floor(index / l.cols);
  return { x: l.x + col * l.cell + l.cell / 2, y: l.y + row * l.cell + l.cell / 2 };
}

/** Pointer → TTT cell or C4 column (null outside the board). */
function pickAt(game: BoardGame, l: Layout, x: number, y: number): number | null {
  const col = Math.floor((x - l.x) / l.cell);
  if (col < 0 || col >= l.cols) return null;
  if (game === "connect4") return y >= l.y - 34 && y <= l.y + l.rows * l.cell ? col : null;
  const row = Math.floor((y - l.y) / l.cell);
  if (row < 0 || row >= l.rows) return null;
  return row * l.cols + col;
}

function drawX(ctx: CanvasRenderingContext2D, cx: number, cy: number, r: number, color: string, t = 1): void {
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = 6;
  ctx.lineCap = "square";
  ctx.shadowColor = color;
  ctx.shadowBlur = 8;
  ctx.beginPath();
  const a = Math.min(1, t * 2);
  const b = Math.max(0, Math.min(1, t * 2 - 1));
  ctx.moveTo(cx - r, cy - r);
  ctx.lineTo(cx - r + 2 * r * a, cy - r + 2 * r * a);
  if (b > 0) {
    ctx.moveTo(cx + r, cy - r);
    ctx.lineTo(cx + r - 2 * r * b, cy - r + 2 * r * b);
  }
  ctx.stroke();
  ctx.restore();
}

function drawO(ctx: CanvasRenderingContext2D, cx: number, cy: number, r: number, color: string, t = 1): void {
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = 6;
  ctx.shadowColor = color;
  ctx.shadowBlur = 8;
  ctx.beginPath();
  ctx.arc(cx, cy, r, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * Math.min(1, t));
  ctx.stroke();
  ctx.restore();
}

function drawDisc(ctx: CanvasRenderingContext2D, cx: number, cy: number, r: number, color: string): void {
  ctx.save();
  ctx.fillStyle = color;
  ctx.shadowColor = color;
  ctx.shadowBlur = 6;
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.fill();
  ctx.shadowBlur = 0;
  ctx.fillStyle = "rgba(255,255,255,0.35)";
  ctx.beginPath();
  ctx.arc(cx - r * 0.3, cy - r * 0.3, r * 0.35, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = "rgba(0,0,0,0.18)";
  ctx.beginPath();
  ctx.arc(cx, cy, r * 0.62, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

/** Shared renderer for both vs-CPU board cabinets. */
export function BoardCpuGame({
  game,
  seed,
  paused,
  shake,
  onScore,
  onGameOver,
}: ArcadeGameProps & { game: BoardGame }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const clockRef = useRef(0);
  /** When the latest move landed (sim clock) — drives place/drop animation. */
  const movedAtRef = useRef(-9999);
  const lastPointerRef = useRef({ x: -1, y: -1 });
  const l = LAYOUT[game];

  const onEvent = (e: GauntletEvent, fx: CabinetFx, s: GauntletState): void => {
    switch (e.type) {
      case "move": {
        movedAtRef.current = clockRef.current;
        fx.sound(game === "connect4" ? "arcade-bounce" : "arcade-select");
        const c = cellCentre(l, e.cell);
        if (game === "tictactoe") {
          fx.burst({ x: c.x, y: c.y, count: 10, color: ownerColor(l, s, e.player), speed: 1.6, life: 380 });
        }
        break;
      }
      case "cursor":
        fx.sound("arcade-select");
        break;
      case "invalid":
        fx.sound("arcade-near");
        fx.shake(0.15);
        break;
      case "round-end":
        if (e.outcome === "win") {
          fx.sound("arcade-fanfare");
          fx.popup({ x: BOARD_W / 2, y: 64, text: `+${e.points}`, color: "#ffd23f", life: 1300 });
          for (const color of [l.you, "#ffd23f", "#ffffff"]) {
            fx.burst({ x: BOARD_W / 2, y: 150, count: 26, color, speed: 3.4, life: 1100, size: 2 });
          }
        } else if (e.outcome === "loss") {
          fx.sound(e.hearts > 0 ? "arcade-hit" : "arcade-over");
          fx.shake(0.7);
        } else {
          fx.sound("arcade-point");
        }
        break;
      case "round-start":
        fx.sound("arcade-coin");
        break;
      case "over":
        break;
    }
  };

  const render = (ctx: CanvasRenderingContext2D, f: CabinetFrame<GauntletState>): void => {
    const s = f.state;
    const t = f.time;
    const anim = f.motion ? Math.min(1, (clockRef.current - movedAtRef.current) / 260) : 1;
    ctx.save();
    ctx.translate(f.offset.x, f.offset.y);

    // Backdrop.
    const g = ctx.createLinearGradient(0, 0, 0, BOARD_H);
    g.addColorStop(0, game === "connect4" ? "#0d0a24" : "#041620");
    g.addColorStop(1, game === "connect4" ? "#1d0f2e" : "#0a0624");
    ctx.fillStyle = g;
    ctx.fillRect(-8, -8, BOARD_W + 16, BOARD_H + 16);
    ctx.fillStyle = "rgba(255,255,255,0.03)";
    for (let y = 0; y < BOARD_H; y += 8) ctx.fillRect(0, y, BOARD_W, 1);

    const won = s.board.result.status === "won" ? s.board.result : null;
    const blinkOn = !f.motion || Math.floor(t / 180) % 2 === 0;
    const line = new Set(won?.line ?? []);

    if (game === "tictactoe") {
      // Neon grid.
      for (let i = 1; i < TICTACTOE_SIZE; i++) {
        glowRect(ctx, l.x + i * l.cell - 1, l.y + 4, 3, l.rows * l.cell - 8, l.frame, 8);
        glowRect(ctx, l.x + 4, l.y + i * l.cell - 1, l.cols * l.cell - 8, 3, l.frame, 8);
      }
      // Cursor.
      if (s.phase === "human") {
        const c = cellCentre(l, s.cursor);
        const pulse = f.motion ? 0.25 + 0.15 * Math.sin(t / 160) : 0.3;
        ctx.fillStyle = `rgba(124,247,255,${pulse})`;
        ctx.fillRect(Math.round(c.x - l.cell / 2 + 6), Math.round(c.y - l.cell / 2 + 6), l.cell - 12, l.cell - 12);
        if ((s.board.board[s.cursor] ?? 0) === 0) {
          ctx.globalAlpha = 0.35;
          if (s.human === 1) drawX(ctx, c.x, c.y, 14, l.you);
          else drawO(ctx, c.x, c.y, 15, l.you);
          ctx.globalAlpha = 1;
        }
      }
      s.board.board.forEach((cell, i) => {
        if (cell === 0) return;
        if (line.has(i) && !blinkOn) return;
        const c = cellCentre(l, i);
        const progress = i === s.lastMove ? anim : 1;
        const color = ownerColor(l, s, cell);
        if (cell === 1) drawX(ctx, c.x, c.y, 15, color, progress);
        else drawO(ctx, c.x, c.y, 16, color, progress);
      });
      if (won) {
        const a = cellCentre(l, won.line[0] ?? 0);
        const b = cellCentre(l, won.line[won.line.length - 1] ?? 0);
        ctx.save();
        ctx.strokeStyle = "#ffffff";
        ctx.lineWidth = 3;
        ctx.shadowColor = ownerColor(l, s, won.winner);
        ctx.shadowBlur = 10;
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
        ctx.stroke();
        ctx.restore();
      }
    } else {
      const bw = l.cols * l.cell;
      const bh = l.rows * l.cell;
      // Hover disc above the column.
      if (s.phase === "human") {
        const cx = l.x + s.cursor * l.cell + l.cell / 2;
        const bob = f.motion ? Math.sin(t / 180) * 2 : 0;
        drawDisc(ctx, cx, l.y - 16 + bob, 11, l.you);
        ctx.fillStyle = "rgba(255,225,79,0.08)";
        ctx.fillRect(l.x + s.cursor * l.cell, l.y, l.cell, bh);
      }
      // Discs (behind the frame holes).
      s.board.board.forEach((cell, i) => {
        if (cell === 0) return;
        if (line.has(i) && !blinkOn) return;
        const c = cellCentre(l, i);
        let y = c.y;
        if (i === s.lastMove && anim < 1) {
          // Fall from above the board with a little bounce at the end.
          const fromY = l.y - 16;
          const e = anim < 0.8 ? (anim / 0.8) ** 2 : 1 - Math.sin(((anim - 0.8) / 0.2) * Math.PI) * 0.04;
          y = fromY + (c.y - fromY) * e;
        }
        drawDisc(ctx, c.x, y, 11, ownerColor(l, s, cell));
      });
      // Board frame with punched holes (even-odd fill).
      ctx.save();
      ctx.beginPath();
      ctx.rect(l.x - 5, l.y - 4, bw + 10, bh + 8);
      for (let r = 0; r < CONNECT4_ROWS; r++) {
        for (let c = 0; c < CONNECT4_COLS; c++) {
          const cx = l.x + c * l.cell + l.cell / 2;
          const cy = l.y + r * l.cell + l.cell / 2;
          ctx.moveTo(cx + 12, cy);
          ctx.arc(cx, cy, 12, 0, Math.PI * 2);
        }
      }
      ctx.fillStyle = l.frame;
      ctx.shadowColor = "#4f7bff";
      ctx.shadowBlur = 10;
      ctx.fill("evenodd");
      ctx.restore();
      ctx.fillStyle = "#1a2f99";
      ctx.fillRect(l.x - 5, l.y + bh + 4, bw + 10, 4);
      ctx.fillRect(l.x - 9, l.y + bh + 8, 8, 14);
      ctx.fillRect(l.x + bw + 1, l.y + bh + 8, 8, 14);
    }

    drawJuice(ctx, f.juice);
    ctx.restore();

    // HUD.
    const level = levelForRound(s.round);
    pixelText(ctx, `${s.score}`.padStart(6, "0"), 6, 6, { size: 8, color: "#ffffff" });
    pixelText(ctx, `ROUND ${s.round}`, BOARD_W - 6, 6, { size: 8, color: "#ffd23f", align: "right" });
    pixelText(ctx, `CPU: ${CPU_LEVEL_NAMES[level]}`, BOARD_W / 2, 24, {
      size: 8,
      color: level === 3 ? "#ff4f6b" : level === 2 ? "#ffb84f" : "#5df2a0",
      align: "center",
      glow: level === 3 ? "#ff4f6b" : undefined,
    });
    for (let i = 0; i < START_HEARTS; i++) {
      const full = i < s.hearts;
      const hx = 6 + i * 12;
      ctx.fillStyle = full ? "#ff4f6b" : "#3a2030";
      ctx.fillRect(hx + 1, 20, 3, 2);
      ctx.fillRect(hx + 5, 20, 3, 2);
      ctx.fillRect(hx, 22, 9, 3);
      ctx.fillRect(hx + 1, 25, 7, 1);
      ctx.fillRect(hx + 2, 26, 5, 1);
      ctx.fillRect(hx + 3, 27, 3, 1);
      ctx.fillRect(hx + 4, 28, 1, 1);
    }
    if (s.streak > 1) {
      pixelText(ctx, `STREAK ${s.streak}`, BOARD_W - 6, 22, { size: 7, color: "#ffd23f", align: "right" });
    }
    const youMark = game === "tictactoe" ? (s.human === 1 ? "X" : "O") : "";
    pixelText(ctx, `YOU ${youMark}`.trim(), 8, BOARD_H - 28, { size: 7, color: l.you });
    pixelText(ctx, `CPU ${game === "tictactoe" ? (otherPlayer(s.human) === 1 ? "X" : "O") : ""}`.trim(), BOARD_W - 8, BOARD_H - 28, {
      size: 7,
      color: l.cpu,
      align: "right",
    });

    let status = "";
    let statusColor = "#ffffff";
    if (s.phase === "human") status = "YOUR MOVE";
    else if (s.phase === "cpu") status = `CPU THINKING${".".repeat(1 + (Math.floor(t / 300) % 3))}`;
    else if (s.phase === "result" || s.phase === "over") {
      status = s.outcome === "win" ? "YOU WIN!" : s.outcome === "loss" ? "CPU WINS" : "DRAW";
      statusColor = s.outcome === "win" ? "#ffd23f" : s.outcome === "loss" ? "#ff4f6b" : "#8a93a8";
    }
    if (status) {
      const big = s.phase === "result" || s.phase === "over";
      pixelText(ctx, status, BOARD_W / 2, big ? BOARD_H - 58 : BOARD_H - 48, {
        size: big ? 14 : 8,
        color: statusColor,
        align: "center",
        glow: big ? statusColor : undefined,
      });
    }
  };

  useCabinet<GauntletState, GauntletEvent>({
    canvasRef,
    width: BOARD_W,
    height: BOARD_H,
    seed,
    paused,
    shake,
    stepMs: GAUNTLET_STEP_MS,
    init: (sd) => initGauntlet(game, sd),
    step: (state, input, edges) => {
      clockRef.current += GAUNTLET_STEP_MS;
      const p = input.pointer;
      const moved = p.x !== lastPointerRef.current.x || p.y !== lastPointerRef.current.y;
      lastPointerRef.current = { x: p.x, y: p.y };
      const at = p.inside ? pickAt(game, l, p.x, p.y) : null;
      const dx = (edges.pressed.has("right") ? 1 : 0) - (edges.pressed.has("left") ? 1 : 0);
      const dy = (edges.pressed.has("down") ? 1 : 0) - (edges.pressed.has("up") ? 1 : 0);
      return gauntletStep(state, {
        dx,
        dy,
        confirm: edges.pressed.has("a") || (game === "connect4" && edges.pressed.has("down")),
        pick: edges.tap ? pickAt(game, l, edges.tap.x, edges.tap.y) : null,
        hover: moved ? at : null,
      });
    },
    onEvent,
    score: (s) => s.score,
    isOver: (s) => s.phase === "over",
    render,
    onScore,
    onGameOver,
  });

  return <canvas ref={canvasRef} width={BOARD_W} height={BOARD_H} className="arcade-canvas arcade-pixel" />;
}
