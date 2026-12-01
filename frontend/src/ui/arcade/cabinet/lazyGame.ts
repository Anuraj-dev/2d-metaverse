import { lazy, type ComponentType, type LazyExoticComponent } from "react";
import { ARCADE_GAMES, type ArcadeGame } from "@metaverse/shared";
import { ARCADE_CABINETS } from "../registry";
import type { ArcadeGameProps } from "../gameTypes";

/**
 * One stable `React.lazy` component per cabinet, built once at module load
 * (never during render), so remounting a run never re-suspends and every game
 * stays its own chunk — fetched only when a player opens that cabinet.
 */
export const LAZY_GAMES = Object.fromEntries(
  ARCADE_GAMES.map((game) => [game, lazy(ARCADE_CABINETS[game].load)])
) as Readonly<Record<ArcadeGame, LazyExoticComponent<ComponentType<ArcadeGameProps>>>>;
