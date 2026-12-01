import type { ArcadeGameProps } from "../gameTypes";
import { BoardCpuGame } from "./BoardCpuGame";

/** Tic-Tac-Toe vs CPU cabinet (the shared board renderer, tic-tac-toe rules). */
export default function TicTacToeCpuGame(props: ArcadeGameProps) {
  return <BoardCpuGame {...props} game="tictactoe" />;
}
