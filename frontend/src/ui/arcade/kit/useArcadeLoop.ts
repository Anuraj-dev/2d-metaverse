import { useEffect, useRef } from "react";

/** Never simulate more than this much wall time in one animation frame. */
const MAX_FRAME_MS = 250;
/** Hard cap on fixed steps per frame (a long stall must not spiral). */
const MAX_STEPS_PER_FRAME = 40;

export interface ArcadeLoopOptions {
  /** When true the loop halts entirely (no steps, no draws). */
  readonly paused: boolean;
  /** Fixed simulation step in ms (the pure module's tick size). */
  readonly stepMs: number;
  /** Advance the simulation by exactly one fixed step. */
  readonly step: () => void;
  /** Paint the current state. Called once per animation frame. */
  readonly draw: () => void;
}

/**
 * Fixed-timestep RAF loop shared by every Arcade 3.0 cabinet.
 *
 * The simulation always advances in `stepMs` increments (so a pure reducer is
 * frame-rate independent and deterministic), while drawing happens once per
 * display frame. `step`/`draw` are read through refs, so a renderer may pass
 * fresh closures every render without restarting the loop; only `paused` and
 * `stepMs` restart it. One paint is issued immediately when the loop stops, so
 * a paused cabinet still shows its last frame.
 */
export function useArcadeLoop({ paused, stepMs, step, draw }: ArcadeLoopOptions): void {
  const stepRef = useRef(step);
  const drawRef = useRef(draw);
  useEffect(() => {
    stepRef.current = step;
    drawRef.current = draw;
  });

  useEffect(() => {
    if (paused) {
      drawRef.current();
      return;
    }
    let raf = 0;
    let last = 0;
    let acc = 0;
    const frame = (now: number) => {
      raf = requestAnimationFrame(frame);
      if (!last) last = now;
      acc += Math.min(MAX_FRAME_MS, Math.max(0, now - last));
      last = now;
      let steps = 0;
      while (acc >= stepMs && steps < MAX_STEPS_PER_FRAME) {
        stepRef.current();
        acc -= stepMs;
        steps += 1;
      }
      if (steps >= MAX_STEPS_PER_FRAME) acc = 0;
      drawRef.current();
    };
    raf = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(raf);
  }, [paused, stepMs]);
}
