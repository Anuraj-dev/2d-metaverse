/**
 * CPU opponents for the single-player board cabinets (Arcade 3.0) — pure.
 *
 * The rules are NOT re-derived here: every candidate move is generated and
 * applied through the shared `@metaverse/shared` board modules (the same ones
 * the server-authoritative plaza tables use). This module only *searches*
 * them. Randomness (deliberate mistakes on lower levels, tie-breaks) is drawn
 * from a carried mulberry32 seed, so a seed reproduces the CPU's play exactly.
 *
 * Levels: 1 ROOKIE (takes wins/blocks, otherwise loose), 2 PRO (real search,
 * occasional slip), 3 MASTER (deep search; TTT keeps a rare slip so a perfect
 * human can still win).
 */
import {
  applyConnect4Move,
  applyTicTacToeMove,
  CONNECT4_COLS,
  CONNECT4_ROWS,
  connect4LegalMoves,
  otherPlayer,
  ticTacToeLegalMoves,
  type BoardGame,
  type BoardPlayer,
  type BoardState,
  type Cell,
} from "@metaverse/shared";
import { nextFloat } from "./prng";

export type CpuLevel = 1 | 2 | 3;

export const CPU_LEVEL_NAMES: Readonly<Record<CpuLevel, string>> = { 1: "ROOKIE", 2: "PRO", 3: "MASTER" };

/** Probability the CPU plays a random legal move instead of its best one. */
export const SLIP_CHANCE: Readonly<Record<BoardGame, Readonly<Record<CpuLevel, number>>>> = {
  tictactoe: { 1: 0.55, 2: 0.18, 3: 0.06 },
  connect4: { 1: 0.3, 2: 0.08, 3: 0 },
};
/** Connect-4 search depth per level. */
export const C4_DEPTH: Readonly<Record<CpuLevel, number>> = { 1: 2, 2: 4, 3: 7 };
/** Hard cap on searched nodes per move so a deep search can never stall a frame. */
export const NODE_BUDGET = 45_000;

const WIN = 1_000_000;

export function legalMoves(game: BoardGame, state: BoardState): number[] {
  return game === "tictactoe" ? ticTacToeLegalMoves(state) : connect4LegalMoves(state);
}

export function apply(game: BoardGame, state: BoardState, player: BoardPlayer, move: number): BoardState | null {
  const out = game === "tictactoe" ? applyTicTacToeMove(state, player, move) : applyConnect4Move(state, player, move);
  return out.ok ? out.state : null;
}

/** A move that wins on the spot for `player`, or null. */
export function immediateWin(game: BoardGame, state: BoardState, player: BoardPlayer): number | null {
  if (state.turn !== player) return null;
  for (const m of legalMoves(game, state)) {
    const next = apply(game, state, player, m);
    if (next?.result.status === "won") return m;
  }
  return null;
}

/** A move that blocks `player`'s opponent's immediate win, or null. */
function blockingMove(game: BoardGame, state: BoardState, player: BoardPlayer): number | null {
  const opp = otherPlayer(player);
  const asOpp: BoardState = { ...state, turn: opp };
  return immediateWin(game, asOpp, opp);
}

// ── Tic-tac-toe: full minimax (tiny tree, memoised per search) ─────────────
function tttScore(state: BoardState, me: BoardPlayer, depth: number, memo: Map<string, number>): number {
  if (state.result.status === "won") return state.result.winner === me ? 10 - depth : depth - 10;
  if (state.result.status === "draw") return 0;
  // Within one search a board is always reached at the same depth, so the
  // board + side to move fully keys the score.
  const key = `${state.board.join("")}${state.turn}`;
  const hit = memo.get(key);
  if (hit !== undefined) return hit;
  let best = state.turn === me ? -Infinity : Infinity;
  for (const m of ticTacToeLegalMoves(state)) {
    const next = apply("tictactoe", state, state.turn, m);
    if (!next) continue;
    const v = tttScore(next, me, depth + 1, memo);
    best = state.turn === me ? Math.max(best, v) : Math.min(best, v);
  }
  memo.set(key, best);
  return best;
}

/** Every optimal tic-tac-toe move for the player to move (ascending). */
export function bestTicTacToeMoves(state: BoardState): number[] {
  const me = state.turn;
  const memo = new Map<string, number>();
  let best = -Infinity;
  let out: number[] = [];
  for (const m of ticTacToeLegalMoves(state)) {
    const next = apply("tictactoe", state, me, m);
    if (!next) continue;
    const s = tttScore(next, me, 1, memo);
    if (s > best) {
      best = s;
      out = [m];
    } else if (s === best) out.push(m);
  }
  return out;
}

// ── Connect-4: negamax + alpha-beta, iterative deepening, node budget ───────
const ORDER = [3, 2, 4, 1, 5, 0, 6];

/** Every 4-cell line on the board, precomputed once (69 windows). */
const WINDOWS: readonly (readonly [number, number, number, number])[] = (() => {
  const out: [number, number, number, number][] = [];
  const dirs: readonly (readonly [number, number])[] = [
    [0, 1],
    [1, 0],
    [1, 1],
    [1, -1],
  ];
  for (let r = 0; r < CONNECT4_ROWS; r++) {
    for (let c = 0; c < CONNECT4_COLS; c++) {
      for (const [dr, dc] of dirs) {
        const er = r + dr * 3;
        const ec = c + dc * 3;
        if (er < 0 || er >= CONNECT4_ROWS || ec < 0 || ec >= CONNECT4_COLS) continue;
        const idx = (k: number) => (r + dr * k) * CONNECT4_COLS + (c + dc * k);
        out.push([idx(0), idx(1), idx(2), idx(3)]);
      }
    }
  }
  return out;
})();

/** Static evaluation from `me`'s point of view (allocation-free: it runs at every leaf). */
export function evaluateConnect4(board: readonly Cell[], me: BoardPlayer): number {
  let score = 0;
  for (let r = 0; r < CONNECT4_ROWS; r++) {
    const c = board[r * CONNECT4_COLS + 3] ?? 0;
    if (c === me) score += 3;
    else if (c !== 0) score -= 3;
  }
  for (const w of WINDOWS) {
    let mine = 0;
    let theirs = 0;
    for (const i of w) {
      const c = board[i] ?? 0;
      if (c === me) mine += 1;
      else if (c !== 0) theirs += 1;
    }
    if (mine > 0 && theirs > 0) continue;
    if (mine === 3) score += 6;
    else if (mine === 2) score += 2;
    else if (theirs === 3) score -= 7;
    else if (theirs === 2) score -= 2;
  }
  return score;
}

interface Search {
  nodes: number;
  aborted: boolean;
}

function negamax(state: BoardState, depth: number, alpha: number, beta: number, ply: number, s: Search): number {
  s.nodes += 1;
  if (s.nodes > NODE_BUDGET) {
    s.aborted = true;
    return 0;
  }
  const me = state.turn;
  if (state.result.status === "won") return -(WIN - ply); // the previous mover won
  if (state.result.status === "draw") return 0;
  if (depth === 0) return evaluateConnect4(state.board, me);
  let best = -Infinity;
  for (const col of ORDER) {
    const next = apply("connect4", state, me, col);
    if (!next) continue;
    // A won `next` keeps `turn` on the winner; negate from the mover's side.
    const v = next.result.status === "won" ? WIN - ply - 1 : -negamax(next, depth - 1, -beta, -alpha, ply + 1, s);
    if (s.aborted) return 0;
    if (v > best) best = v;
    if (v > alpha) alpha = v;
    if (alpha >= beta) break;
  }
  return best === -Infinity ? 0 : best;
}

/** Best Connect-4 columns at `depth` (iterative deepening within the node budget). */
export function bestConnect4Moves(state: BoardState, depth: number): number[] {
  let result: number[] = connect4LegalMoves(state);
  for (let d = 1; d <= depth; d++) {
    const s: Search = { nodes: 0, aborted: false };
    let best = -Infinity;
    let moves: number[] = [];
    for (const col of ORDER) {
      const next = apply("connect4", state, state.turn, col);
      if (!next) continue;
      // Root alpha = best - 1: strictly worse moves are cut, but moves EQUAL to
      // the best still come back exact, so tie-breaks stay seeded + fair.
      const alpha = best === -Infinity ? -Infinity : best - 1;
      const v = next.result.status === "won" ? WIN : -negamax(next, d - 1, -Infinity, -alpha, 1, s);
      if (s.aborted) break;
      if (v > best) {
        best = v;
        moves = [col];
      } else if (v === best) moves.push(col);
    }
    if (s.aborted) break;
    result = moves.sort((a, b) => a - b);
    if (best >= WIN - 50) break; // a forced win found — no need to look deeper
  }
  return result;
}

/**
 * Choose the CPU's move. Always takes an immediate win and blocks an immediate
 * loss; otherwise plays its best search move, except for a seeded "slip" (a
 * random legal move) at the level's slip rate.
 */
export function cpuMove(
  game: BoardGame,
  state: BoardState,
  level: CpuLevel,
  seed: number
): { move: number; seed: number } {
  const legal = legalMoves(game, state);
  let s = seed >>> 0;
  const draw = () => {
    const r = nextFloat(s);
    s = r.seed;
    return r.value;
  };
  const pick = (from: readonly number[]): number => from[Math.floor(draw() * from.length)] ?? legal[0] ?? 0;
  if (legal.length === 0) return { move: -1, seed: s };

  const win = immediateWin(game, state, state.turn);
  if (win !== null) return { move: win, seed: s };
  const block = blockingMove(game, state, state.turn);
  if (block !== null) return { move: block, seed: s };

  if (draw() < SLIP_CHANCE[game][level]) return { move: pick(legal), seed: s };
  const best = game === "tictactoe" ? bestTicTacToeMoves(state) : bestConnect4Moves(state, C4_DEPTH[level]);
  return { move: pick(best.length > 0 ? best : legal), seed: s };
}
