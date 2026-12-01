import { useEffect, useRef, type RefObject } from "react";
import { buttonForKey, type ArcadeButton } from "./keymap";

/**
 * Live input snapshot a cabinet reads once per fixed step. `held` is level
 * state; `pressed` and `taps` are edges accumulated since the last `drain()`.
 * Pointer coordinates are in the game's LOGICAL pixels (letterbox removed).
 */
export interface ArcadeInputState {
  readonly held: Set<ArcadeButton>;
  readonly pressed: Set<ArcadeButton>;
  pointer: { x: number; y: number; inside: boolean; down: boolean };
  taps: number;
  /**
   * Logical position of the latest tap/click since the last drain, captured AT
   * pointerdown: a touch pointer fires `pointerleave` right after it lifts, so
   * `pointer.inside` can already be false by the next fixed step.
   */
  tap: { x: number; y: number } | null;
}

export interface ArcadeInput {
  readonly state: ArcadeInputState;
  /** Take (and clear) the edge-triggered presses + taps since the last drain. */
  drain(): { pressed: ReadonlySet<ArcadeButton>; taps: number; tap: { x: number; y: number } | null };
}

/**
 * Map a client-space point onto a canvas drawn with `object-fit: contain` at a
 * fixed logical size. Pure helper (exported for tests).
 */
export function clientToLogical(
  clientX: number,
  clientY: number,
  rect: { left: number; top: number; width: number; height: number },
  logicalW: number,
  logicalH: number
): { x: number; y: number; inside: boolean } {
  const scale = Math.min(rect.width / logicalW, rect.height / logicalH) || 1;
  const offX = (rect.width - logicalW * scale) / 2;
  const offY = (rect.height - logicalH * scale) / 2;
  const x = (clientX - rect.left - offX) / scale;
  const y = (clientY - rect.top - offY) / scale;
  return { x, y, inside: x >= 0 && y >= 0 && x <= logicalW && y <= logicalH };
}

/** A fresh, empty input controller (exported for tests and non-hook callers). */
export function createArcadeInput(logicalW: number, logicalH: number): ArcadeInput {
  const state: ArcadeInputState = {
    held: new Set(),
    pressed: new Set(),
    pointer: { x: logicalW / 2, y: logicalH / 2, inside: false, down: false },
    taps: 0,
    tap: null,
  };
  return {
    state,
    drain() {
      const pressed = new Set(state.pressed);
      const { taps, tap } = state;
      state.pressed.clear();
      state.taps = 0;
      state.tap = null;
      return { pressed, taps, tap };
    },
  };
}

/**
 * Keyboard + pointer input for one cabinet. Listens on `window` for keys (the
 * overlay holds focus and swallows its own keys in the capture phase) and on
 * the canvas for pointer events. While `paused`, input is dropped and held
 * buttons are released so nothing "sticks" across the pause menu.
 */
export function useArcadeInput(
  canvasRef: RefObject<HTMLCanvasElement | null>,
  logicalW: number,
  logicalH: number,
  paused: boolean
): RefObject<ArcadeInput> {
  const inputRef = useRef<ArcadeInput>(createArcadeInput(logicalW, logicalH));
  const pausedRef = useRef(paused);

  useEffect(() => {
    pausedRef.current = paused;
    if (paused) {
      const { state } = inputRef.current;
      state.held.clear();
      state.pressed.clear();
      state.taps = 0;
      state.tap = null;
      state.pointer.down = false;
    }
  }, [paused]);

  useEffect(() => {
    const { state } = inputRef.current;
    const onDown = (e: KeyboardEvent) => {
      const button = buttonForKey(e.key);
      if (button === null) return;
      e.preventDefault();
      if (pausedRef.current) return;
      if (!e.repeat) state.pressed.add(button);
      state.held.add(button);
    };
    const onUp = (e: KeyboardEvent) => {
      const button = buttonForKey(e.key);
      if (button !== null) state.held.delete(button);
    };
    const onBlur = () => state.held.clear();
    window.addEventListener("keydown", onDown);
    window.addEventListener("keyup", onUp);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("keydown", onDown);
      window.removeEventListener("keyup", onUp);
      window.removeEventListener("blur", onBlur);
    };
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const { state } = inputRef.current;
    const locate = (e: PointerEvent) => {
      const p = clientToLogical(e.clientX, e.clientY, canvas.getBoundingClientRect(), logicalW, logicalH);
      state.pointer.x = p.x;
      state.pointer.y = p.y;
      state.pointer.inside = p.inside;
    };
    const onMove = (e: PointerEvent) => locate(e);
    const onDown = (e: PointerEvent) => {
      locate(e);
      if (pausedRef.current) return;
      e.preventDefault();
      // Right button is the cabinet's B button (bombs etc.), not a tap.
      if (e.button === 2) {
        state.pressed.add("b");
        return;
      }
      state.pointer.down = true;
      state.taps += 1;
      if (state.pointer.inside) state.tap = { x: state.pointer.x, y: state.pointer.y };
      try {
        canvas.setPointerCapture(e.pointerId);
      } catch {
        /* capture unsupported (jsdom) — move events still arrive */
      }
    };
    const onUp = () => {
      state.pointer.down = false;
    };
    const onLeave = () => {
      state.pointer.inside = false;
    };
    const onContext = (e: Event) => e.preventDefault();
    canvas.addEventListener("pointermove", onMove);
    canvas.addEventListener("pointerdown", onDown);
    canvas.addEventListener("pointerup", onUp);
    canvas.addEventListener("pointercancel", onUp);
    canvas.addEventListener("pointerleave", onLeave);
    canvas.addEventListener("contextmenu", onContext);
    return () => {
      canvas.removeEventListener("contextmenu", onContext);
      canvas.removeEventListener("pointermove", onMove);
      canvas.removeEventListener("pointerdown", onDown);
      canvas.removeEventListener("pointerup", onUp);
      canvas.removeEventListener("pointercancel", onUp);
      canvas.removeEventListener("pointerleave", onLeave);
    };
  }, [canvasRef, logicalW, logicalH]);

  return inputRef;
}
