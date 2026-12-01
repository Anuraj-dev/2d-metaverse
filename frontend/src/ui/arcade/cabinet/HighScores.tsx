import type { CSSProperties } from "react";
import type { ArcadeLeaderboard } from "@metaverse/shared";
import { ordinal } from "./ordinal";

/**
 * The cabinet's HIGH SCORES board: arcade-style ranked rows (rank colours
 * cycle like an attract-mode table), the caller's own best, plus loading /
 * empty / error states. Presentation only — the overlay owns the fetches.
 */
export function HighScores({ board, error }: { board: ArcadeLeaderboard | null; error: boolean }) {
  const rows = board?.top ?? [];
  const best = board?.best ?? null;
  /**
   * Own-row highlight. The payload carries no username for the caller, so the
   * first row whose score equals the caller's personal best is (very likely)
   * them.
   */
  const meIndex = best === null ? -1 : rows.findIndex((r) => r.score === best);
  return (
    <aside className="arcade-leaderboard" aria-label="Leaderboard">
      <h3 className="arcade-lb-title">High scores</h3>
      <div className="arcade-yourbest">
        <span className="arcade-yourbest-label">Your best</span>
        <span className="arcade-yourbest-num">{best ?? "-"}</span>
      </div>
      {error ? (
        <p className="arcade-lb-note">Scores unavailable</p>
      ) : board === null ? (
        <div className="arcade-lb-skeleton" aria-hidden="true">
          <span className="arcade-skel" />
          <span className="arcade-skel" />
          <span className="arcade-skel" />
        </div>
      ) : rows.length === 0 ? (
        <p className="arcade-lb-note">No scores yet. Set the pace.</p>
      ) : (
        <ol className="arcade-rows">
          {rows.map((row, i) => (
            <li
              key={`${row.username}-${i}`}
              className={`arcade-row arcade-row--r${i < 3 ? i + 1 : "n"}${i === meIndex ? " arcade-row--me" : ""}`}
              style={{ "--i": i } as CSSProperties}
            >
              <span className="arcade-rank">{ordinal(i + 1)}</span>
              <span className="arcade-name">
                {row.username}
                {i === meIndex && <span className="arcade-you">you</span>}
              </span>
              <span className="arcade-pts">{row.score}</span>
            </li>
          ))}
        </ol>
      )}
    </aside>
  );
}
