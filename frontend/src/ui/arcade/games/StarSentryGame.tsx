import { useRef } from "react";
import {
  CHAIN_WINDOW_MS,
  ENEMY_STATS,
  MAX_WEAPON,
  SENTRY_H,
  SENTRY_STEP_MS,
  SENTRY_W,
  chainMultiplier,
  initStarSentry,
  isBossWave,
  sentryStep,
  type EnemyKind,
  type ItemKind,
  type SentryEvent,
  type SentryState,
} from "../../../game/arcade/starsentry";
import { useCabinet, type CabinetFrame, type CabinetFx } from "../kit/useCabinet";
import { drawJuice, glowRect, pixelText } from "../kit/draw";
import { drawSprite, lazySprites, makeSprite, type PixelArt, type Sprite } from "../kit/sprite";
import type { ArcadeGameProps } from "../gameTypes";

// ── Original pixel art ──────────────────────────────────────────────────────
const SHIP: PixelArt = {
  rows: [
    ".....W.....",
    "....WCW....",
    "....WCW....",
    "...WWCWW...",
    "..WBWCWBW..",
    ".WBBWWWBBW.",
    "WBBBWRWBBBW",
    "WWWWWRWWWWW",
    ".W..WWW..W.",
  ],
  palette: { W: "#e8ecf5", C: "#4fd8ff", B: "#3a6bff", R: "#ff4f6b" },
};
const ENEMY_ART: Readonly<Record<EnemyKind, PixelArt>> = {
  drone: {
    rows: ["...GGG...", ".GGGGGGG.", "GG.Y.Y.GG", "GGGGGGGGG", ".G.G.G.G.", "G.......G"],
    palette: { G: "#5df2a0", Y: "#0b2a1a" },
  },
  dart: {
    rows: ["O.....O", "OO...OO", ".OOYOO.", ".OOOOO.", "..OOO..", "..OYO..", "...O..."],
    palette: { O: "#ff7a4f", Y: "#ffd23f" },
  },
  tank: {
    rows: [
      "..PPPPPPPPPPP..",
      ".PPLLLLLLLLLPP.",
      "PPLPPPPPPPPPLPP",
      "PPLPRRP.PRRPLPP",
      "PPLPPPPPPPPPLPP",
      ".PPPPPPPPPPPPP.",
      "..PP.PPPPP.PP..",
      "..PP..PPP..PP..",
      "......PPP......",
      ".......P.......",
    ],
    palette: { P: "#8f7bff", L: "#cfc4ff", R: "#ff4f6b" },
  },
  spinner: {
    rows: [
      ".....M.....",
      "....MMM....",
      ".M..MMM..M.",
      "..MMMWMMM..",
      "...MWWWM...",
      "MMMMWWWMMMM",
      "...MWWWM...",
      "..MMMWMMM..",
      ".M..MMM..M.",
      "....MMM....",
      ".....M.....",
    ],
    palette: { M: "#ff4fa3", W: "#ffe0f0" },
  },
  boss: {
    rows: [
      "........RRRRRRRRRRRRRRRRRRRRRRRR........",
      ".....RRRRDDDDDDDDDDDDDDDDDDDDDDRRRR.....",
      "...RRRDDDDDDDDDDDDDDDDDDDDDDDDDDDDRRR...",
      "..RRDDDDDLLLLLLLLLLLLLLLLLLLLLDDDDDRR...",
      ".RRDDDDDLLLLLLLLLLLLLLLLLLLLLLLDDDDDRR..",
      "RRDDDDDLLLYYYLLLLLLLLLLLLLLYYYLLLDDDDDRR",
      "RRDDDDLLLYYWYYLLLLLLLLLLLLYYWYYLLLDDDDRR",
      "RRDDDDLLLLYYYLLLLLLLLLLLLLLYYYLLLLDDDDRR",
      "RRDDDDDLLLLLLLLLLLRRRRLLLLLLLLLLLDDDDDRR",
      ".RRDDDDDDLLLLLLLRRWWWWRRLLLLLLLDDDDDDRR.",
      "..RRDDDDDDDDDDDDRRWWWWRRDDDDDDDDDDDDRR..",
      "...RRRRDDDDDDDDDDRRRRRRDDDDDDDDDDRRRR...",
      ".....RR.RRDDDDDDDDDDDDDDDDDDDDRR.RR.....",
      "....RR...RRDDD.DDDDDDDD.DDDRR...RR......",
      "...RR.....RRD...DDDDDD...DRR.....RR.....",
      "..RR.......RR....DDDD....RR.......RR....",
      "..R.........R.....DD.....R.........R....",
    ],
    palette: { R: "#ff4f6b", D: "#7a1430", L: "#b52a4a", Y: "#ffd23f", W: "#ffffff" },
  },
};
const ITEM_STYLE: Readonly<Record<ItemKind, { color: string; glyph: string }>> = {
  power: { color: "#4fd8ff", glyph: "P" },
  bomb: { color: "#ff7a4f", glyph: "B" },
  life: { color: "#5df2a0", glyph: "+" },
};
const KILL_COLOR: Readonly<Record<EnemyKind, string>> = {
  drone: "#5df2a0",
  dart: "#ff7a4f",
  tank: "#8f7bff",
  spinner: "#ff4fa3",
  boss: "#ffd23f",
};

interface SpriteSet {
  ship: Sprite;
  enemies: Record<EnemyKind, { normal: Sprite; flash: Sprite }>;
}
const sprites = lazySprites<SpriteSet>(() => {
  const enemies = {} as Record<EnemyKind, { normal: Sprite; flash: Sprite }>;
  for (const kind of Object.keys(ENEMY_ART) as EnemyKind[]) {
    enemies[kind] = { normal: makeSprite(ENEMY_ART[kind]), flash: makeSprite(ENEMY_ART[kind], "#ffffff") };
  }
  return { ship: makeSprite(SHIP), enemies };
});

/** Fixed starfield (renderer-only decoration; deterministic LCG). */
const STARS = (() => {
  let s = 1234567;
  const r = () => ((s = (s * 1103515245 + 12345) >>> 0) / 0xffffffff);
  return Array.from({ length: 90 }, (_, i) => ({ x: r() * SENTRY_W, y: r() * SENTRY_H, layer: i % 3 }));
})();

function render(ctx: CanvasRenderingContext2D, f: CabinetFrame<SentryState>, flashUntil: number): void {
  const s = f.state;
  const t = f.time;
  const sp = sprites();
  ctx.save();
  ctx.translate(f.offset.x, f.offset.y);

  // Deep space + nebula + parallax stars.
  ctx.fillStyle = "#03040f";
  ctx.fillRect(-8, -8, SENTRY_W + 16, SENTRY_H + 16);
  const neb = ctx.createRadialGradient(170, 110, 10, 170, 110, 180);
  neb.addColorStop(0, "rgba(79,64,180,0.32)");
  neb.addColorStop(1, "rgba(79,64,180,0)");
  ctx.fillStyle = neb;
  ctx.fillRect(0, 0, SENTRY_W, SENTRY_H);
  const neb2 = ctx.createRadialGradient(50, 250, 6, 50, 250, 140);
  neb2.addColorStop(0, "rgba(255,79,163,0.18)");
  neb2.addColorStop(1, "rgba(255,79,163,0)");
  ctx.fillStyle = neb2;
  ctx.fillRect(0, 0, SENTRY_W, SENTRY_H);
  for (const star of STARS) {
    const speed = [8, 20, 46][star.layer] ?? 8;
    const y = f.motion ? (star.y + (t / 1000) * speed) % SENTRY_H : star.y;
    ctx.fillStyle = ["#3a4767", "#8a93a8", "#e8ecf5"][star.layer] ?? "#fff";
    ctx.fillRect(Math.round(star.x), Math.round(y), 1, star.layer === 2 ? 2 : 1);
  }

  // Items.
  for (const it of s.items) {
    const st = ITEM_STYLE[it.kind];
    const pulse = Math.floor(t / 160) % 2 === 0;
    glowRect(ctx, Math.round(it.x) - 5, Math.round(it.y) - 5, 10, 10, pulse ? st.color : "#ffffff", 6);
    ctx.fillStyle = "#03040f";
    ctx.fillRect(Math.round(it.x) - 4, Math.round(it.y) - 4, 8, 8);
    pixelText(ctx, st.glyph, it.x, it.y - 3, { size: 6, color: st.color, align: "center" });
  }

  // Enemies.
  for (const e of s.enemies) {
    const set = sp.enemies[e.kind];
    drawSprite(ctx, e.flash < 70 ? set.flash : set.normal, e.x, e.y);
    if (e.kind === "dart" && e.mode > 1 && e.mode < 600 && Math.floor(t / 80) % 2 === 0) {
      ctx.fillStyle = "#ffd23f";
      ctx.fillRect(Math.round(e.x) - 1, Math.round(e.y) + 5, 2, 2);
    }
  }

  // Player shots.
  for (const shot of s.shots) glowRect(ctx, Math.round(shot.x), Math.round(shot.y) - 3, 1, 5, "#7cf7ff", 4);
  // Enemy shots: bright cores with a hot rim so they read over anything.
  for (const b of s.enemyShots) {
    ctx.fillStyle = "#ff4f6b";
    ctx.fillRect(Math.round(b.x) - 2, Math.round(b.y) - 2, 4, 4);
    ctx.fillStyle = "#ffe0a3";
    ctx.fillRect(Math.round(b.x) - 1, Math.round(b.y) - 1, 2, 2);
  }

  // Player ship (blinks while invulnerable) + engine flame.
  if (s.phase === "play") {
    const visible = s.invuln <= 0 || Math.floor(t / 70) % 2 === 0;
    if (visible) {
      const flame = 2 + (Math.floor(t / 60) % 3);
      ctx.fillStyle = "#ffb84f";
      ctx.fillRect(Math.round(s.x) - 1, Math.round(s.y) + 5, 3, flame);
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(Math.round(s.x), Math.round(s.y) + 5, 1, flame - 1);
      drawSprite(ctx, sp.ship, s.x, s.y);
    }
  }

  drawJuice(ctx, f.juice);
  ctx.restore();

  // NOVA flash.
  if (t < flashUntil) {
    ctx.fillStyle = `rgba(255,255,255,${Math.min(0.85, (flashUntil - t) / 400)})`;
    ctx.fillRect(0, 0, SENTRY_W, SENTRY_H);
  }

  // HUD.
  ctx.fillStyle = "rgba(3,4,15,0.85)";
  ctx.fillRect(0, 0, SENTRY_W, 15);
  ctx.fillStyle = "#4fd8ff";
  ctx.fillRect(0, 15, SENTRY_W, 1);
  pixelText(ctx, `${s.score}`.padStart(8, "0"), 4, 4, { size: 8, color: "#ffffff" });
  pixelText(ctx, `WAVE ${s.wave}`, SENTRY_W - 4, 4, { size: 8, color: "#ffd23f", align: "right" });
  for (let i = 0; i < s.lives; i++) {
    ctx.fillStyle = "#e8ecf5";
    ctx.fillRect(4 + i * 8, SENTRY_H - 9, 5, 5);
    ctx.fillStyle = "#3a6bff";
    ctx.fillRect(5 + i * 8, SENTRY_H - 7, 3, 2);
  }
  for (let i = 0; i < s.bombs; i++) {
    pixelText(ctx, "B", SENTRY_W - 10 - i * 10, SENTRY_H - 10, { size: 7, color: "#ff7a4f", glow: "#ff7a4f" });
  }
  for (let i = 0; i < MAX_WEAPON; i++) {
    ctx.fillStyle = i < s.weapon ? "#4fd8ff" : "#1c2440";
    ctx.fillRect(SENTRY_W / 2 - 14 + i * 7, SENTRY_H - 7, 5, 3);
  }
  const mult = chainMultiplier(s.chain);
  if (s.chain > 1) {
    pixelText(ctx, `${s.chain} CHAIN`, 4, 20, { size: 7, color: mult > 1 ? "#ffd23f" : "#8a93a8" });
    if (mult > 1) pixelText(ctx, `x${mult}`, 80, 20, { size: 7, color: "#ffd23f", glow: "#ff7a4f" });
    ctx.fillStyle = "#ffd23f";
    ctx.fillRect(4, 29, Math.round((s.chainTimer / CHAIN_WINDOW_MS) * 50), 1);
  }

  // Boss health bar.
  const boss = s.enemies.find((e) => e.kind === "boss");
  if (boss) {
    ctx.fillStyle = "#2a0812";
    ctx.fillRect(40, 20, SENTRY_W - 80, 4);
    glowRect(ctx, 40, 20, Math.round(((SENTRY_W - 80) * boss.hp) / boss.maxHp), 4, "#ff4f6b", 4);
  }

  // Wave banners.
  const blink = !f.motion || Math.floor(t / 300) % 2 === 0;
  if (s.phase === "play" && s.waveBreak === 0 && s.waveTime < 1700) {
    if (isBossWave(s.wave)) {
      if (blink) pixelText(ctx, "WARNING", SENTRY_W / 2, 130, { size: 16, color: "#ff4f6b", align: "center", glow: "#ff4f6b" });
      pixelText(ctx, "BOSS APPROACHING", SENTRY_W / 2, 156, { size: 7, color: "#ffd23f", align: "center" });
    } else {
      pixelText(ctx, `WAVE ${s.wave}`, SENTRY_W / 2, 140, { size: 14, color: "#4fd8ff", align: "center", glow: "#3a6bff" });
    }
  }
  if (s.waveBreak > 0) {
    pixelText(ctx, "WAVE CLEAR", SENTRY_W / 2, 136, { size: 12, color: "#ffd23f", align: "center", glow: "#ff7a4f" });
  }
}

function burstFor(fx: CabinetFx, x: number, y: number, kind: EnemyKind): void {
  const big = kind === "tank" || kind === "spinner";
  const huge = kind === "boss";
  fx.burst({ x, y, count: huge ? 80 : big ? 34 : 16, color: KILL_COLOR[kind], speed: huge ? 4 : big ? 2.8 : 2, life: huge ? 1100 : 600, size: 2 });
  fx.burst({ x, y, count: huge ? 40 : big ? 14 : 6, color: "#ffffff", speed: huge ? 3 : 1.6, life: 380 });
}

/**
 * Star Sentry cabinet — thin canvas renderer over the pure `starsentry` module.
 * Arrows/WASD fly (or the ship chases the mouse while it is over the screen);
 * X / Shift / right-click fires the NOVA bomb (right-click is the input kit's B). The cannon auto-fires.
 */
export default function StarSentryGame({ seed, paused, shake, onScore, onGameOver }: ArcadeGameProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const lastZapRef = useRef(0);
  const flashRef = useRef(0);
  const clockRef = useRef(0);
  const pointerSteerRef = useRef(false);
  const lastPointerRef = useRef({ x: -1, y: -1 });

  const onEvent = (e: SentryEvent, fx: CabinetFx): void => {
    switch (e.type) {
      case "shot":
        if (clockRef.current - lastZapRef.current > 230) {
          lastZapRef.current = clockRef.current;
          fx.sound("arcade-zap");
        }
        break;
      case "hit":
        fx.burst({ x: e.x, y: e.y, count: 3, color: "#ffffff", speed: 1.2, life: 180 });
        break;
      case "kill":
        burstFor(fx, e.x, e.y, e.kind);
        if (e.kind === "drone" || e.kind === "dart") fx.sound("arcade-chime", { step: Math.min(14, e.chain - 1) });
        else fx.sound("arcade-boom");
        if (e.kind === "boss") fx.shake(1);
        else if (e.kind !== "drone") fx.shake(0.25);
        if (chainMultiplier(e.chain) > 1 || ENEMY_STATS[e.kind].points >= 300) {
          fx.popup({ x: e.x, y: e.y - 6, text: `${e.points}`, color: "#ffd23f", life: 700 });
        }
        break;
      case "player-hit":
        fx.sound(e.lives > 0 ? "arcade-hit" : "arcade-boom");
        fx.shake(1);
        fx.burst({ x: e.x, y: e.y, count: 40, color: "#ff4f6b", speed: 3, life: 800, size: 2 });
        fx.burst({ x: e.x, y: e.y, count: 20, color: "#4fd8ff", speed: 2, life: 600 });
        break;
      case "bomb":
        fx.sound("arcade-boom");
        fx.shake(0.9);
        flashRef.current = clockRef.current + 420;
        fx.burst({ x: e.x, y: e.y, count: 60, color: "#ffd23f", speed: 4.5, life: 900, size: 2 });
        break;
      case "pickup":
        fx.sound("arcade-powerup");
        fx.popup({
          x: e.x,
          y: e.y - 10,
          text: e.maxed ? "BONUS!" : e.kind === "power" ? "POWER UP" : e.kind === "bomb" ? "NOVA +1" : "1UP!",
          color: ITEM_STYLE[e.kind].color,
          life: 850,
        });
        break;
      case "wave":
        fx.sound(e.boss ? "arcade-near" : "arcade-select");
        break;
      case "wave-clear":
        fx.sound("arcade-fanfare");
        fx.popup({ x: SENTRY_W / 2, y: 160, text: `+${e.bonus}`, color: "#ffd23f", life: 1400 });
        break;
      case "over":
        fx.sound("arcade-over");
        break;
      case "enemy-fire":
        break;
    }
  };

  useCabinet<SentryState, SentryEvent>({
    canvasRef,
    width: SENTRY_W,
    height: SENTRY_H,
    seed,
    paused,
    shake,
    stepMs: SENTRY_STEP_MS,
    init: initStarSentry,
    step: (state, input, edges) => {
      clockRef.current += SENTRY_STEP_MS;
      const p = input.pointer;
      if (p.inside && (p.x !== lastPointerRef.current.x || p.y !== lastPointerRef.current.y)) {
        pointerSteerRef.current = true;
      }
      lastPointerRef.current = { x: p.x, y: p.y };
      const dx = (input.held.has("right") ? 1 : 0) - (input.held.has("left") ? 1 : 0);
      const dy = (input.held.has("down") ? 1 : 0) - (input.held.has("up") ? 1 : 0);
      if (dx !== 0 || dy !== 0) pointerSteerRef.current = false;
      return sentryStep(state, {
        dx,
        dy,
        // Fly the ship a little above the cursor so a finger never hides it.
        target: pointerSteerRef.current && p.inside ? { x: p.x, y: p.y - 14 } : null,
        bomb: edges.pressed.has("b"),
      });
    },
    onEvent,
    score: (s) => s.score,
    isOver: (s) => s.phase === "over",
    render: (ctx, frame) => render(ctx, frame, flashRef.current - clockRef.current + frame.time),
    onScore,
    onGameOver,
  });

  return <canvas ref={canvasRef} width={SENTRY_W} height={SENTRY_H} className="arcade-canvas arcade-pixel" />;
}
