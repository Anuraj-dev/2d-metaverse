import type { ArcadeGameProps } from "../gameTypes";
import { BoardCpuGame } from "./BoardCpuGame";

/** Connect Four vs CPU cabinet (the shared board renderer, Connect-4 rules). */
export default function ConnectFourCpuGame(props: ArcadeGameProps) {
  return <BoardCpuGame {...props} game="connect4" />;
}
