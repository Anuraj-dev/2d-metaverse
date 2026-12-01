import { describe, expect, it } from "vitest";
import { createTicTacToe, type BoardState } from "@metaverse/shared";
import {
  GAUNTLET_STEP_MS,
  RESULT_HOLD_MS,
  START_HEARTS,
  STREAK_BONUS,
  WIN_POINTS,
  gauntletStep,
  humanForRound,
  initGauntlet,
  levelForRound,
  type GauntletEvent,
  type GauntletInput,
  type GauntletState,
} from "./cpuGauntlet";

const IDLE: GauntletInput = { dx: 0, dy: 0, confirm: false, pick: null, hover: null };

function run(state: GauntletState, steps: number, input: GauntletInput = IDLE) {
  let s = state;
  const events: GauntletEvent[] = [];
  for (let i = 0; i < steps; i++) {
    const r = gauntletStep(s, input);
    s = r.state;
    events.push(...r.events);
  }
  return { state: s, events };
}

/** X (human, player 1) on 0 and 1; O on 3 and 4; human to move — 2 wins. */
function oneFromWin(extra: Partial<GauntletState> = {}): GauntletState {
  const board: BoardState = {
    board: [1, 1, 0, 2, 2, 0, 0, 0, 0],
    turn: 1,
    result: { status: "in_progress" },
  };
  return { ...initGauntlet("tictactoe", 4), board, ...extra };
}

describe("cpu gauntlet — ladder", () => {
  it.each([
    [1, 1],
    [2, 1],
    [3, 2],
    [5, 2],
    [6, 3],
    [40, 3],
  ] as const)("round %i plays CPU level %i", (round, level) => {
    expect(levelForRound(round)).toBe(level);
  });

  it("alternates who moves first", () => {
    expect(humanForRound(1)).toBe(1);
    expect(humanForRound(2)).toBe(2);
    const r1 = initGauntlet("connect4", 1);
    expect(r1.phase).toBe("human");
    expect(r1.hearts).toBe(START_HEARTS);
  });
});

describe("cpu gauntlet — human turn", () => {
  it("moves the TTT cursor on a 3x3 grid, clamped", () => {
    const s = initGauntlet("tictactoe", 1);
    expect(s.cursor).toBe(4);
    expect(gauntletStep(s, { ...IDLE, dx: 1 }).state.cursor).toBe(5);
    expect(gauntletStep(s, { ...IDLE, dy: -1 }).state.cursor).toBe(1);
    expect(gauntletStep({ ...s, cursor: 8 }, { ...IDLE, dx: 1, dy: 1 }).state.cursor).toBe(8);
  });

  it("moves the Connect-4 cursor along the columns, clamped", () => {
    const s = initGauntlet("connect4", 1);
    expect(gauntletStep(s, { ...IDLE, dx: 1 }).state.cursor).toBe(4);
    expect(gauntletStep({ ...s, cursor: 0 }, { ...IDLE, dx: -1 }).state.cursor).toBe(0);
  });

  it("places at the cursor on confirm and hands the turn to the CPU", () => {
    const r = gauntletStep(initGauntlet("tictactoe", 1), { ...IDLE, confirm: true });
    expect(r.state.board.board[4]).toBe(1);
    expect(r.state.phase).toBe("cpu");
    expect(r.events).toContainEqual({ type: "move", by: "human", cell: 4, player: 1 });
  });

  it("lands a Connect-4 disc at the bottom of the picked column", () => {
    const r = gauntletStep(initGauntlet("connect4", 1), { ...IDLE, pick: 2 });
    expect(r.events).toContainEqual({ type: "move", by: "human", cell: 5 * 7 + 2, player: 1 });
  });

  it("rejects an occupied cell without changing the turn", () => {
    const s = { ...initGauntlet("tictactoe", 1), board: { ...createTicTacToe(), board: [1, 0, 0, 0, 2, 0, 0, 0, 0] as BoardState["board"] } };
    const r = gauntletStep(s, { ...IDLE, pick: 4 });
    expect(r.events).toContainEqual({ type: "invalid" });
    expect(r.state.phase).toBe("human");
  });

  it("ignores input while the CPU is thinking", () => {
    const thinking = gauntletStep(initGauntlet("tictactoe", 1), { ...IDLE, confirm: true }).state;
    const r = gauntletStep(thinking, { ...IDLE, pick: 0 });
    expect(r.state.board.board[0]).toBe(0);
  });
});

describe("cpu gauntlet — CPU + rounds", () => {
  it("the CPU answers after its think time", () => {
    const thinking = gauntletStep(initGauntlet("tictactoe", 1), { ...IDLE, confirm: true }).state;
    const r = run(thinking, Math.ceil(900 / GAUNTLET_STEP_MS));
    expect(r.events.filter((e) => e.type === "move" && e.by === "cpu")).toHaveLength(1);
    expect(r.state.phase).toBe("human");
  });

  it("a win scores by level, then the next round starts with the CPU moving first", () => {
    const r = gauntletStep(oneFromWin(), { ...IDLE, pick: 2 });
    expect(r.state.outcome).toBe("win");
    expect(r.state.score).toBe(WIN_POINTS[1]);
    expect(r.events).toContainEqual({ type: "round-end", outcome: "win", points: WIN_POINTS[1], hearts: START_HEARTS });
    const next = run(r.state, Math.ceil((RESULT_HOLD_MS + 20) / GAUNTLET_STEP_MS));
    expect(next.state.round).toBe(2);
    expect(next.events).toContainEqual({ type: "round-start", round: 2, level: 1 });
  });

  it("stacks a streak bonus on consecutive wins", () => {
    const r = gauntletStep(oneFromWin({ streak: 2, round: 3 }), { ...IDLE, pick: 2 });
    expect(r.state.score).toBe(WIN_POINTS[2] + STREAK_BONUS * 2);
  });

  it("a loss costs a heart; the last heart ends the run", () => {
    // O (CPU) to complete 3-4-5 after the human blunders into 8.
    const board: BoardState = { board: [1, 1, 0, 2, 2, 0, 0, 0, 0], turn: 1, result: { status: "in_progress" } };
    const s = { ...initGauntlet("tictactoe", 4), board, hearts: 1 };
    const afterBlunder = gauntletStep(s, { ...IDLE, pick: 8 }).state;
    const lost = run(afterBlunder, Math.ceil(900 / GAUNTLET_STEP_MS));
    expect(lost.state.outcome).toBe("loss");
    expect(lost.state.hearts).toBe(0);
    const done = run(lost.state, Math.ceil((RESULT_HOLD_MS + 20) / GAUNTLET_STEP_MS));
    expect(done.state.phase).toBe("over");
    expect(done.events).toContainEqual({ type: "over" });
    expect(gauntletStep(done.state, { ...IDLE, pick: 0 }).state).toBe(done.state);
  });
});

describe("cpu gauntlet — determinism", () => {
  it("replays identically from the same seed and inputs", () => {
    const play = (seed: number) => {
      let s = initGauntlet("connect4", seed);
      for (let i = 0; i < 4000 && s.phase !== "over"; i++) {
        s = gauntletStep(s, { ...IDLE, pick: s.phase === "human" && i % 30 === 0 ? i % 7 : null }).state;
      }
      return s;
    };
    expect(play(8)).toEqual(play(8));
  });
});
