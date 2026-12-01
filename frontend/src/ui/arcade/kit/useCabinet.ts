import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { bus } from "../../../game/eventBus";
import {
  burst,
  initJuice,
  popup,
  shake as addShake,
  shakeOffset,
  stepJuice,
  type BurstOptions,
  type JuiceState,
} from "../../../game/arcade/juice";
import { useReducedMotion } from "../../reducedMotionBridge";
import { useArcadeInput, type ArcadeInputState } from "./useArcadeInput";
import { useArcadeLoop } from "./useArcadeLoop";
import type { ArcadeButton } from "./keymap";
import { snapOffset } from "./draw";

/** The juice + sound effects a renderer may fire in reaction to a game event. */
export interface CabinetFx {
  burst(opts: BurstOptions): void;
  popup(p: { x: number; y: number; text: string; life?: number; color?: string }): void;
  /** Adds shake energy — silently ignored when shake is off / reduced motion. */
  shake(amount: number): void;
  /** Emit a domain sound event on the bus (the mixer picks the clip). */
  sound(event: string, payload?: unknown): void;
  /** Whether decorative motion is allowed (false under reduced motion). */
  readonly motion: boolean;
}

export interface CabinetFrame<S> {
  readonly state: S;
  readonly juice: JuiceState;
  /** Integer-snapped shake offset in logical px (0,0 when shake is off). */
  readonly offset: { x: number; y: number };
  /** Wall-clock ms since mount (for idle animation only, never rules). */
  readonly time: number;
  readonly motion: boolean;
}

export interface CabinetOptions<S, E> {
  readonly canvasRef: RefObject<HTMLCanvasElement | null>;
  readonly width: number;
  readonly height: number;
  readonly seed: number;
  readonly paused: boolean;
  readonly shake: boolean;
  readonly stepMs: number;
  readonly init: (seed: number) => S;
  /** One fixed step of the PURE reducer: returns the next state + its events. */
  readonly step: (
    state: S,
    input: ArcadeInputState,
    edges: { pressed: ReadonlySet<ArcadeButton>; taps: number; tap: { x: number; y: number } | null }
  ) => { state: S; events: readonly E[] };
  readonly onEvent: (event: E, fx: CabinetFx, state: S) => void;
  readonly score: (state: S) => number;
  readonly isOver: (state: S) => boolean;
  readonly render: (ctx: CanvasRenderingContext2D, frame: CabinetFrame<S>) => void;
  readonly onScore: (score: number) => void;
  readonly onGameOver: (score: number) => void;
}

/**
 * The shared runtime every canvas cabinet is built on: fixed-step loop, input,
 * juice (particles/pop-ups/shake via the pure juice module), score + game-over
 * reporting and bus sound events. A cabinet supplies only its PURE reducer
 * (`init`/`step`), an event→feedback mapping and a `render` function — which
 * is what keeps each renderer thin and each game easy to add.
 */
export function useCabinet<S, E>(opts: CabinetOptions<S, E>): { stateRef: RefObject<S> } {
  const { canvasRef, width, height, seed, paused, stepMs } = opts;
  const [initial] = useState(() => opts.init(seed));
  const stateRef = useRef<S>(initial);
  const juiceRef = useRef<JuiceState>(initJuice((seed ^ 0x9e3779b9) >>> 0));
  const scoreRef = useRef(opts.score(initial));
  const overRef = useRef(false);
  const startRef = useRef(0);
  const reducedMotion = useReducedMotion();
  const motion = !reducedMotion;
  const shakeOn = opts.shake && motion;
  const inputRef = useArcadeInput(canvasRef, width, height, paused);

  const optsRef = useRef(opts);
  useEffect(() => {
    optsRef.current = opts;
  });

  const fxRef = useRef<CabinetFx | null>(null);
  const shakeOnRef = useRef(shakeOn);
  const motionRef = useRef(motion);
  useEffect(() => {
    shakeOnRef.current = shakeOn;
    motionRef.current = motion;
    // Turning shake off mid-run zeroes any residual energy immediately.
    if (!shakeOn) juiceRef.current = { ...juiceRef.current, shake: 0 };
  }, [shakeOn, motion]);

  useEffect(() => {
    fxRef.current = {
      burst: (b) => {
        if (!motionRef.current) return;
        juiceRef.current = burst(juiceRef.current, b);
      },
      popup: (p) => {
        juiceRef.current = popup(juiceRef.current, p);
      },
      shake: (amount) => {
        if (!shakeOnRef.current) return;
        juiceRef.current = addShake(juiceRef.current, amount);
      },
      sound: (event, payload) => bus.emit(event, payload),
      get motion() {
        return motionRef.current;
      },
    };
  }, []);

  const step = useCallback(() => {
    const o = optsRef.current;
    const fx = fxRef.current;
    if (!fx) return;
    const input = inputRef.current;
    const edges = input.drain();
    const result = o.step(stateRef.current, input.state, edges);
    stateRef.current = result.state;
    for (const event of result.events) o.onEvent(event, fx, result.state);
    juiceRef.current = stepJuice(juiceRef.current, o.stepMs);
    const score = o.score(result.state);
    if (score !== scoreRef.current) {
      scoreRef.current = score;
      o.onScore(score);
    }
    if (!overRef.current && o.isOver(result.state)) {
      overRef.current = true;
      o.onGameOver(score);
    }
  }, [inputRef]);

  const draw = useCallback(() => {
    const ctx = canvasRef.current?.getContext("2d");
    if (!ctx) return;
    const now = typeof performance !== "undefined" ? performance.now() : 0;
    if (!startRef.current) startRef.current = now;
    ctx.imageSmoothingEnabled = false;
    const juice = juiceRef.current;
    optsRef.current.render(ctx, {
      state: stateRef.current,
      juice,
      offset: shakeOnRef.current ? snapOffset(shakeOffset(juice, 4)) : { x: 0, y: 0 },
      time: now - startRef.current,
      motion: motionRef.current,
    });
  }, [canvasRef]);

  useArcadeLoop({ paused, stepMs, step, draw });

  // Repaint once the pixel font is ready so the first frame's text is crisp.
  useEffect(() => {
    if (typeof document === "undefined" || !("fonts" in document)) return;
    let alive = true;
    void document.fonts.ready.then(() => {
      if (alive) draw();
    });
    return () => {
      alive = false;
    };
  }, [draw]);

  return { stateRef };
}
