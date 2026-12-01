import type { ControlHint } from "../registry";

/**
 * The cabinet's control panel strip under the screen: a stick, two buttons
 * and the per-game key legend from the registry. Decorative + informative;
 * it never handles input itself.
 */
export function ControlDeck({ controls }: { controls: readonly ControlHint[] }) {
  return (
    <div className="arcade-deck" aria-label="Controls">
      <div className="arcade-deck-hw" aria-hidden="true">
        <span className="arcade-stick">
          <span className="arcade-stick-ball" />
        </span>
        <span className="arcade-hwbtn arcade-hwbtn--a">A</span>
        <span className="arcade-hwbtn arcade-hwbtn--b">B</span>
      </div>
      <ul className="arcade-legend">
        {controls.map((c) => (
          <li key={`${c.keys.join("-")}-${c.action}`} className="arcade-legend-item">
            <span className="arcade-keys">
              {c.keys.map((k) => (
                <kbd key={k} className="arcade-key">
                  {k}
                </kbd>
              ))}
            </span>
            <span className="arcade-legend-action">{c.action}</span>
          </li>
        ))}
        <li className="arcade-legend-item arcade-legend-item--sys">
          <span className="arcade-keys">
            <kbd className="arcade-key">ESC</kbd>
          </span>
          <span className="arcade-legend-action">Pause</span>
        </li>
      </ul>
    </div>
  );
}
