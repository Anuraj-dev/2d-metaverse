/**
 * The vs-CPU gauntlet — pure run state machine for the single-player board
 * cabinets (Arcade 3.0). Game-agnostic: works for any shared `BoardGame`.
 *
 * A run is a ladder of rounds against an ever-smarter CPU (ROOKIE for rounds
 * 1-2, PRO for 3-5, MASTER from 6). The human moves first in odd rounds and
 * second in even ones. Wins score by CPU level plus a streak bonus; draws are
 * free; each loss costs one of three hearts, and the run ends at zero.
 *
 * Plain values in/out, fixed `GAUNTLET_STEP_MS` tick, all randomness through
 * the carried seed (CPU think time + its seeded choices in ./boardCpu).
 */
import {
  CONNECT4_COLS,
  createConnect4,
  createTicTacToe,
  otherPlayer,
  TICTACTOE_SIZE,
  type BoardGame,
  type BoardPlayer,
  type BoardState,
} from "@metaverse/shared";
import { apply, cpuMove, type CpuLevel } from "./boardCpu";
import { nextFloat } from "./prng";

export const GAUNTLET_STEP_MS = 1000 / 60;
export const START_HEARTS = 3;
export const RESULT_HOLD_MS = 1700;
export const WIN_POINTS: Readonly<Record<CpuLevel, number>> = { 1: 100, 2: 250, 3: 500 };
export const STREAK_BONUS = 50;
const THINK_MIN_MS = 420;
const THINK_SPREAD_MS = 380;

export type GauntletPhase = "human" | "cpu" | "result" | "over";
export type RoundOutcome = "win" | "loss" | "draw";

export interface GauntletState {
  readonly game: BoardGame;
  readonly round: number;
  readonly hearts: number;
  readonly score: number;
  readonly streak: number;
  readonly wins: number;
  readonly draws: number;
  readonly losses: number;
  readonly board: BoardState;
  /** Which mark the human plays this round (1 moves first). */
  readonly human: BoardPlayer;
  readonly phase: GauntletPhase;
  /** CPU think countdown, or the result hold, in ms. */
  readonly timer: number;
  readonly outcome: RoundOutcome | null;
  /** TTT: cell 0-8. Connect-4: column 0-6. */
  readonly cursor: number;
  /** Board cell index of the latest move (for drop/place animation). */
  readonly lastMove: number | null;
  readonly rngSeed: number;
}

export interface GauntletInput {
  /** Cursor nudge edges this step (-1/0/1 per axis). */
  readonly dx: number;
  readonly dy: number;
  /** Confirm (place at cursor). */
  readonly confirm: boolean;
  /** Direct pick (click/tap): TTT cell or C4 column; null when none. */
  readonly pick: number | null;
  /** Pointer hover target (moves the cursor without placing); null when none. */
  readonly hover: number | null;
}

export type GauntletEvent =
  | { readonly type: "move"; readonly by: "human" | "cpu"; readonly cell: number; readonly player: BoardPlayer }
  | { readonly type: "cursor" }
  | { readonly type: "invalid" }
  | { readonly type: "round-end"; readonly outcome: RoundOutcome; readonly points: number; readonly hearts: number }
  | { readonly type: "round-start"; readonly round: number; readonly level: CpuLevel }
  | { readonly type: "over" };

export interface GauntletStep {
  readonly state: GauntletState;
  readonly events: readonly GauntletEvent[];
}

export function levelForRound(round: number): CpuLevel {
  if (round <= 2) return 1;
  if (round <= 5) return 2;
  return 3;
}

export function humanForRound(round: number): BoardPlayer {
  return round % 2 === 1 ? 1 : 2;
}

function freshBoard(game: BoardGame): BoardState {
  return game === "tictactoe" ? createTicTacToe() : createConnect4();
}

function centreCursor(game: BoardGame): number {
  return game === "tictactoe" ? 4 : Math.floor(CONNECT4_COLS / 2);
}

function thinkTime(seed: number): { ms: number; seed: number } {
  const r = nextFloat(seed);
  return { ms: THINK_MIN_MS + r.value * THINK_SPREAD_MS, seed: r.seed };
}

function startRound(prev: GauntletState, round: number): GauntletState {
  const human = humanForRound(round);
  const board = freshBoard(prev.game);
  const cpuFirst = board.turn !== human;
  const think = thinkTime(prev.rngSeed);
  return {
    ...prev,
    round,
    board,
    human,
    phase: cpuFirst ? "cpu" : "human",
    timer: cpuFirst ? think.ms : 0,
    outcome: null,
    cursor: centreCursor(prev.game),
    lastMove: null,
    rngSeed: think.seed,
  };
}

export function initGauntlet(game: BoardGame, seed: number): GauntletState {
  const blank: GauntletState = {
    game,
    round: 1,
    hearts: START_HEARTS,
    score: 0,
    streak: 0,
    wins: 0,
    draws: 0,
    losses: 0,
    board: freshBoard(game),
    human: 1,
    phase: "human",
    timer: 0,
    outcome: null,
    cursor: centreCursor(game),
    lastMove: null,
    rngSeed: seed >>> 0,
  };
  return startRound(blank, 1);
}

/** The board cell that changed between two states (the landed disc / mark). */
function changedCell(a: BoardState, b: BoardState): number {
  for (let i = 0; i < b.board.length; i++) if (a.board[i] !== b.board[i]) return i;
  return -1;
}

function moveCursor(state: GauntletState, dx: number, dy: number): number {
  if (state.game === "connect4") return Math.max(0, Math.min(CONNECT4_COLS - 1, state.cursor + dx));
  const n = TICTACTOE_SIZE;
  const row = Math.max(0, Math.min(n - 1, Math.floor(state.cursor / n) + dy));
  const col = Math.max(0, Math.min(n - 1, (state.cursor % n) + dx));
  return row * n + col;
}

/** Resolve a placed move: next state + round end bookkeeping. */
function afterMove(
  state: GauntletState,
  next: BoardState,
  by: "human" | "cpu",
  events: GauntletEvent[]
): GauntletState {
  const cell = changedCell(state.board, next);
  const player = by === "human" ? state.human : otherPlayer(state.human);
  events.push({ type: "move", by, cell, player });
  const moved: GauntletState = { ...state, board: next, lastMove: cell };
  if (next.result.status === "in_progress") {
    if (by === "human") {
      const think = thinkTime(state.rngSeed);
      return { ...moved, phase: "cpu", timer: think.ms, rngSeed: think.seed };
    }
    return { ...moved, phase: "human", timer: 0 };
  }
  // Round over.
  const level = levelForRound(state.round);
  let outcome: RoundOutcome;
  let points = 0;
  let { hearts, streak, wins, draws, losses } = state;
  if (next.result.status === "draw") {
    outcome = "draw";
    draws += 1;
  } else if (next.result.winner === state.human) {
    outcome = "win";
    streak += 1;
    wins += 1;
    points = WIN_POINTS[level] + STREAK_BONUS * (streak - 1);
  } else {
    outcome = "loss";
    streak = 0;
    losses += 1;
    hearts -= 1;
  }
  events.push({ type: "round-end", outcome, points, hearts });
  return {
    ...moved,
    phase: "result",
    timer: RESULT_HOLD_MS,
    outcome,
    score: state.score + points,
    hearts,
    streak,
    wins,
    draws,
    losses,
  };
}

export function gauntletStep(state: GauntletState, input: GauntletInput): GauntletStep {
  if (state.phase === "over") return { state, events: [] };
  const events: GauntletEvent[] = [];

  if (state.phase === "result") {
    const timer = state.timer - GAUNTLET_STEP_MS;
    if (timer > 0) return { state: { ...state, timer }, events };
    if (state.hearts <= 0) {
      events.push({ type: "over" });
      return { state: { ...state, phase: "over", timer: 0 }, events };
    }
    const next = startRound(state, state.round + 1);
    events.push({ type: "round-start", round: next.round, level: levelForRound(next.round) });
    return { state: next, events };
  }

  if (state.phase === "cpu") {
    const timer = state.timer - GAUNTLET_STEP_MS;
    if (timer > 0) return { state: { ...state, timer }, events };
    const cpu = otherPlayer(state.human);
    const choice = cpuMove(state.game, state.board, levelForRound(state.round), state.rngSeed);
    const next = apply(state.game, state.board, cpu, choice.move);
    const seeded = { ...state, rngSeed: choice.seed, timer: 0 };
    if (!next) return { state: { ...seeded, phase: "human" }, events };
    return { state: afterMove(seeded, next, "cpu", events), events };
  }

  // Human's turn: cursor, hover and placement.
  let cursor = state.cursor;
  if (input.hover !== null && input.hover !== cursor) cursor = input.hover;
  if (input.dx !== 0 || input.dy !== 0) {
    const moved = moveCursor({ ...state, cursor }, input.dx, input.dy);
    if (moved !== cursor) events.push({ type: "cursor" });
    cursor = moved;
  }
  const target = input.pick ?? (input.confirm ? cursor : null);
  if (input.pick !== null) cursor = input.pick;
  const withCursor = { ...state, cursor };
  if (target === null) return { state: withCursor, events };
  const next = apply(state.game, state.board, state.human, target);
  if (!next) {
    events.push({ type: "invalid" });
    return { state: withCursor, events };
  }
  return { state: afterMove(withCursor, next, "human", events), events };
}
