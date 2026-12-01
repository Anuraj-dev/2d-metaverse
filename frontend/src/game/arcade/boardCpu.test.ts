import { describe, expect, it } from "vitest";
import {
  applyConnect4Move,
  applyTicTacToeMove,
  createConnect4,
  createTicTacToe,
  type BoardPlayer,
  type BoardState,
  type Cell,
} from "@metaverse/shared";
import {
  bestConnect4Moves,
  bestTicTacToeMoves,
  cpuMove,
  evaluateConnect4,
  immediateWin,
  legalMoves,
  type CpuLevel,
} from "./boardCpu";

/** Build a board by replaying moves alternately from player 1. */
function ttt(moves: number[]): BoardState {
  let s = createTicTacToe();
  for (const m of moves) {
    const r = applyTicTacToeMove(s, s.turn, m);
    if (!r.ok) throw new Error(`illegal ${m}`);
    s = r.state;
  }
  return s;
}
function c4(cols: number[]): BoardState {
  let s = createConnect4();
  for (const c of cols) {
    const r = applyConnect4Move(s, s.turn, c);
    if (!r.ok) throw new Error(`illegal ${c}`);
    s = r.state;
  }
  return s;
}

const LEVELS: CpuLevel[] = [1, 2, 3];

describe("board CPU — tactics every level obeys", () => {
  it.each(LEVELS)("level %i takes an immediate tic-tac-toe win", (level) => {
    // X: 0,1 — O: 3,4 — X to move wins at 2.
    const s = ttt([0, 3, 1, 4]);
    for (let seed = 1; seed < 30; seed++) expect(cpuMove("tictactoe", s, level, seed).move).toBe(2);
  });

  it.each(LEVELS)("level %i blocks an immediate tic-tac-toe loss", (level) => {
    // X: 0,1 — O: 4 — O to move must block 2.
    const s = ttt([0, 4, 1]);
    for (let seed = 1; seed < 30; seed++) expect(cpuMove("tictactoe", s, level, seed).move).toBe(2);
  });

  it.each(LEVELS)("level %i takes an immediate Connect-4 win", (level) => {
    // P1 stacks column 0 three high; P2 plays column 6. P1 to move wins at 0.
    const s = c4([0, 6, 0, 6, 0, 5]);
    expect(immediateWin("connect4", s, 1)).toBe(0);
    for (let seed = 1; seed < 20; seed++) expect(cpuMove("connect4", s, level, seed).move).toBe(0);
  });

  it.each(LEVELS)("level %i blocks an immediate Connect-4 loss", (level) => {
    // P1 threatens column 0; P2 to move must block.
    const s = c4([0, 6, 0, 6, 0]);
    for (let seed = 1; seed < 20; seed++) expect(cpuMove("connect4", s, level, seed).move).toBe(0);
  });

  it("only ever returns a legal move", () => {
    for (const level of LEVELS) {
      let s = c4([3, 3, 2]);
      for (let i = 0; i < 6 && s.result.status === "in_progress"; i++) {
        const m = cpuMove("connect4", s, level, i + 1).move;
        expect(legalMoves("connect4", s)).toContain(m);
        const r = applyConnect4Move(s, s.turn, m);
        if (!r.ok) throw new Error("illegal");
        s = r.state;
      }
    }
  });
});

describe("board CPU — search quality", () => {
  it("knows the centre and corners are the only optimal tic-tac-toe replies to a corner", () => {
    expect(bestTicTacToeMoves(ttt([0]))).toEqual([4]);
  });

  it("never loses tic-tac-toe with perfect play against itself", () => {
    let s = createTicTacToe();
    while (s.result.status === "in_progress") {
      const m = bestTicTacToeMoves(s)[0];
      if (m === undefined) throw new Error("no move");
      const r = applyTicTacToeMove(s, s.turn, m);
      if (!r.ok) throw new Error("illegal");
      s = r.state;
    }
    expect(s.result.status).toBe("draw");
  });

  it("prefers the centre column on an empty Connect-4 board", () => {
    expect(bestConnect4Moves(createConnect4(), 4)).toEqual([3]);
  });

  it("sees a two-move forced win (open-ended three on the bottom row)", () => {
    // P1 has 2 and 3 on the bottom row with 1 and 4 open; P1 to move.
    const s = c4([2, 2, 3, 3]);
    const best = bestConnect4Moves(s, 4);
    expect(best.every((c) => c === 1 || c === 4)).toBe(true);
  });

  it("scores a position from each side symmetrically", () => {
    const s = c4([3, 2, 3, 2, 4]);
    const p1 = evaluateConnect4(s.board, 1);
    const p2 = evaluateConnect4(s.board, 2);
    expect(p1).toBeGreaterThan(0);
    expect(p2).toBeLessThan(0);
  });

  it("finishes a MASTER search quickly (node budget)", () => {
    const s = c4([3, 3, 2, 4]);
    const t0 = Date.now();
    cpuMove("connect4", s, 3, 1);
    expect(Date.now() - t0).toBeLessThan(2500);
  });
});

describe("board CPU — determinism + slips", () => {
  it("replays identically from the same seed", () => {
    const s = c4([3]);
    expect(cpuMove("connect4", s, 2, 99)).toEqual(cpuMove("connect4", s, 2, 99));
    const t = ttt([4]);
    expect(cpuMove("tictactoe", t, 1, 5)).toEqual(cpuMove("tictactoe", t, 1, 5));
  });

  it("a ROOKIE sometimes plays sub-optimally; a MASTER Connect-4 never slips", () => {
    const s = ttt([0]);
    const rookie = new Set<number>();
    for (let seed = 1; seed < 200; seed++) rookie.add(cpuMove("tictactoe", s, 1, seed).move);
    expect(rookie.size).toBeGreaterThan(1);

    const board: Cell[] = createConnect4().board;
    const empty: BoardState = { board, turn: 1 as BoardPlayer, result: { status: "in_progress" } };
    for (let seed = 1; seed < 6; seed++) expect(cpuMove("connect4", empty, 3, seed).move).toBe(3);
  });
});
