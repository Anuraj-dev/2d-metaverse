/**
 * Arcade 3.0 cabinet registry — the ONE place a game is declared on the
 * frontend. Keyed by the shared `ARCADE_GAMES` tuple, so adding an id there
 * without an entry here is a compile error (and vice versa).
 *
 * Each entry is plain data (marquee art direction, how-to copy, control legend,
 * terminal hold) plus a lazy `load()` so every game ships as its own chunk and
 * only downloads when a player walks up to that cabinet. The overlay, the
 * attract screen, the control deck and the tests all read from here.
 *
 * Adding a cabinet: rules module under game/arcade/ (+ vitest) → renderer under
 * ui/arcade/games/ → entry here → id in shared ARCADE_GAMES → cabinet sprite +
 * placement via scripts/gen_arcade_sprites.py + gen_campus.py.
 */
import type { ComponentType } from "react";
import type { ArcadeGame } from "@metaverse/shared";
import type { ArcadeGameProps } from "./gameTypes";

export interface ControlHint {
  /** Key caps shown on the control deck, e.g. ["←", "→"]. */
  readonly keys: readonly string[];
  readonly action: string;
}

export interface CabinetTheme {
  /** Main neon colour (marquee title, screen frame glow). */
  readonly primary: string;
  /** Secondary neon (subtitle, accents). */
  readonly secondary: string;
  /** Deep backdrop colour behind the marquee art. */
  readonly deep: string;
}

export interface ArcadeCabinetInfo {
  readonly id: ArcadeGame;
  /** Marquee title (rendered in the pixel face, uppercase). */
  readonly title: string;
  /** Genre chip on the attract screen. */
  readonly genre: string;
  /** One-line pitch under the title. */
  readonly tagline: string;
  /** Two or three short how-to-play lines. */
  readonly howTo: readonly string[];
  readonly controls: readonly ControlHint[];
  readonly theme: CabinetTheme;
  /** Death-freeze hold before the game-over card (ms, full motion). */
  readonly terminalHoldMs: number;
  /** Lazy renderer chunk. */
  readonly load: () => Promise<{ default: ComponentType<ArcadeGameProps> }>;
}

export const ARCADE_CABINETS: Readonly<Record<ArcadeGame, ArcadeCabinetInfo>> = {
  snake: {
    id: "snake",
    title: "Snake",
    genre: "Classic",
    tagline: "Eat, grow, and never bite your own tail.",
    howTo: ["Steer to the food — every bite grows you.", "Grab golden bonus food before it fades."],
    controls: [
      { keys: ["←", "↑", "↓", "→"], action: "Steer" },
      { keys: ["WASD"], action: "Steer" },
    ],
    theme: { primary: "#5df2a0", secondary: "#c7ff6b", deep: "#062118" },
    terminalHoldMs: 830,
    load: () => import("./SnakeGame"),
  },
  flappy: {
    id: "flappy",
    title: "Flappy",
    genre: "One button",
    tagline: "Flap through the pipes. Don't touch anything.",
    howTo: ["Tap to flap — gravity does the rest.", "Every pipe you clear scores 10."],
    controls: [
      { keys: ["SPACE"], action: "Flap" },
      { keys: ["CLICK"], action: "Flap" },
    ],
    theme: { primary: "#ffd23f", secondary: "#7fdcff", deep: "#1b1500" },
    terminalHoldMs: 450,
    load: () => import("./FlappyGame"),
  },
  "brick-blitz": {
    id: "brick-blitz",
    title: "Brick Blitz",
    genre: "Breakout",
    tagline: "Smash every brick. Chain combos. Catch the drops.",
    howTo: [
      "Keep the ball alive with your paddle.",
      "Chain bricks without touching the paddle for combos.",
      "Catch capsules: WIDE, MULTI, SLOW, LASER, +1UP.",
    ],
    controls: [
      { keys: ["←", "→"], action: "Move" },
      { keys: ["MOUSE"], action: "Move" },
      { keys: ["SPACE"], action: "Launch / fire" },
    ],
    theme: { primary: "#ff4fa3", secondary: "#4fd8ff", deep: "#1a0412" },
    terminalHoldMs: 700,
    load: () => import("./games/BrickBlitzGame"),
  },
  "star-sentry": {
    id: "star-sentry",
    title: "Star Sentry",
    genre: "Shoot 'em up",
    tagline: "Hold the line against endless alien waves.",
    howTo: [
      "Your cannon fires on its own — dodge and aim.",
      "Grab P to power up. Chain kills for a multiplier.",
      "B fires a NOVA bomb that clears the screen.",
    ],
    controls: [
      { keys: ["←", "↑", "↓", "→"], action: "Fly" },
      { keys: ["MOUSE"], action: "Fly" },
      { keys: ["X"], action: "Nova bomb" },
    ],
    theme: { primary: "#4fd8ff", secondary: "#ff6b4f", deep: "#020a1c" },
    terminalHoldMs: 900,
    load: () => import("./games/StarSentryGame"),
  },
  "sky-stack": {
    id: "sky-stack",
    title: "Sky Stack",
    genre: "Timing",
    tagline: "Drop each slab dead-on. Build to the clouds.",
    howTo: [
      "Tap to drop the sliding slab onto the tower.",
      "Overhang gets sliced off — the tower narrows.",
      "Perfect drops chain a combo and regrow the slab.",
    ],
    controls: [
      { keys: ["SPACE"], action: "Drop" },
      { keys: ["CLICK"], action: "Drop" },
    ],
    theme: { primary: "#ffb84f", secondary: "#b98cff", deep: "#170c02" },
    terminalHoldMs: 800,
    load: () => import("./games/SkyStackGame"),
  },
  "ttt-cpu": {
    id: "ttt-cpu",
    title: "Tic-Tac-Toe",
    genre: "vs CPU",
    tagline: "Beat the machine. It gets smarter every round.",
    howTo: [
      "Three in a row wins the round.",
      "Wins score more as the CPU levels up.",
      "Three hearts — a loss costs one.",
    ],
    controls: [
      { keys: ["←", "↑", "↓", "→"], action: "Cursor" },
      { keys: ["SPACE"], action: "Place" },
      { keys: ["CLICK"], action: "Place" },
    ],
    theme: { primary: "#7cf7ff", secondary: "#ff5ad1", deep: "#04121a" },
    terminalHoldMs: 600,
    load: () => import("./games/TicTacToeCpuGame"),
  },
  "c4-cpu": {
    id: "c4-cpu",
    title: "Connect Four",
    genre: "vs CPU",
    tagline: "Four in a row. Outthink a CPU that plans ahead.",
    howTo: [
      "Drop discs — first to connect four wins.",
      "The CPU looks further ahead every level.",
      "Three hearts — a loss costs one.",
    ],
    controls: [
      { keys: ["←", "→"], action: "Column" },
      { keys: ["SPACE"], action: "Drop" },
      { keys: ["CLICK"], action: "Drop" },
    ],
    theme: { primary: "#ffe14f", secondary: "#ff4f6b", deep: "#160d02" },
    terminalHoldMs: 600,
    load: () => import("./games/ConnectFourCpuGame"),
  },
};

/** The registry entry for a cabinet id. */
export function cabinetFor(game: ArcadeGame): ArcadeCabinetInfo {
  return ARCADE_CABINETS[game];
}

/** Terminal presentation hold; reduced motion removes the decorative delay. */
export function terminalHoldMs(game: ArcadeGame, reducedMotion: boolean): number {
  return reducedMotion ? 0 : ARCADE_CABINETS[game].terminalHoldMs;
}
