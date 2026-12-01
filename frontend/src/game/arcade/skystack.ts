/**
 * Sky Stack — pure one-button stacking rules (Arcade 3.0).
 *
 * Plain values in/out, no Phaser/net/DOM imports, fixed `STACK_STEP_MS` tick,
 * randomness only through the serializable `rngSeed`. Same seed + same drop
 * timings ⇒ identical tower (skystack.test.ts).
 *
 * A slab slides back and forth above the tower; dropping it slices off any
 * overhang (which tumbles away as debris) and the tower narrows. Landing within
 * `PERFECT_TOLERANCE` px of the slab below is a PERFECT: no slice, the combo
 * climbs, and from the third perfect in a row the slab regrows. Missing the
 * tower entirely ends the run. The slide speeds up as the tower rises.
 *
 * Coordinates: x in logical px (0..STACK_W); tower levels count upward from
 * the base (level 0). Debris uses px with y measured UP from the base top.
 */
import { nextFloat } from "./prng";

export const STACK_W = 240;
export const STACK_H = 320;
export const STACK_STEP_MS = 1000 / 120;
export const SLAB_H = 12;
export const BASE_W = 110;
export const MIN_X_MARGIN = 34;
export const PERFECT_TOLERANCE = 3;
export const REGROW_FROM_COMBO = 3;
export const REGROW_PX = 6;
const BASE_SPEED = 78;
const SPEED_PER_LEVEL = 3.2;
const SPEED_CAP = 230;
const GRAVITY = 520; // px/s² for debris
const FALL_MS = 1100;
export const SLAB_POINTS = 10;
export const PERFECT_POINTS = 10;

export interface Slab {
  readonly x: number;
  readonly w: number;
}

export interface Debris {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly vx: number;
  readonly vy: number;
  readonly level: number;
  readonly spin: number;
}

export type StackPhase = "play" | "falling" | "over";

export interface StackState {
  readonly phase: StackPhase;
  /** tower[0] is the base; tower[i] sits on tower[i-1]. */
  readonly tower: readonly Slab[];
  /** The sliding slab (it will become tower[tower.length]). */
  readonly current: Slab;
  readonly dir: 1 | -1;
  readonly score: number;
  readonly combo: number;
  readonly bestCombo: number;
  readonly perfects: number;
  readonly debris: readonly Debris[];
  readonly fall: number;
  /** Starting hue for the tower's colour ramp (presentation hint, seeded). */
  readonly hue: number;
  readonly rngSeed: number;
}

export type StackEvent =
  | { readonly type: "place"; readonly level: number; readonly slab: Slab; readonly cut: number }
  | { readonly type: "perfect"; readonly level: number; readonly slab: Slab; readonly combo: number; readonly grew: boolean }
  | { readonly type: "miss"; readonly slab: Slab }
  | { readonly type: "milestone"; readonly level: number }
  | { readonly type: "over" };

export interface StackStep {
  readonly state: StackState;
  readonly events: readonly StackEvent[];
}

/** Height of the tower in placed slabs (the base doesn't count). */
export function stackHeight(state: StackState): number {
  return state.tower.length - 1;
}

export function slideSpeed(level: number): number {
  return Math.min(SPEED_CAP, BASE_SPEED + SPEED_PER_LEVEL * level);
}

function spawnSlab(top: Slab, fromLeft: boolean): { slab: Slab; dir: 1 | -1 } {
  return fromLeft
    ? { slab: { x: -MIN_X_MARGIN, w: top.w }, dir: 1 }
    : { slab: { x: STACK_W - top.w + MIN_X_MARGIN, w: top.w }, dir: -1 };
}

export function initSkyStack(seed: number): StackState {
  const r = nextFloat(seed >>> 0);
  const base: Slab = { x: (STACK_W - BASE_W) / 2, w: BASE_W };
  const first = spawnSlab(base, true);
  return {
    phase: "play",
    tower: [base],
    current: first.slab,
    dir: first.dir,
    score: 0,
    combo: 0,
    bestCombo: 0,
    perfects: 0,
    debris: [],
    fall: 0,
    hue: Math.floor(r.value * 360),
    rngSeed: r.seed,
  };
}

function stepDebris(list: readonly Debris[]): Debris[] {
  const dt = STACK_STEP_MS / 1000;
  const out: Debris[] = [];
  for (const d of list) {
    const vy = d.vy - GRAVITY * dt;
    const y = d.y + vy * dt;
    if (y < -900) continue;
    out.push({ ...d, x: d.x + d.vx * dt, y, vy, spin: d.spin + d.vx * dt * 0.05 });
  }
  return out;
}

/** Advance one fixed step; `drop` is the button/tap edge. */
export function stackStep(state: StackState, drop: boolean): StackStep {
  if (state.phase === "over") return { state, events: [] };
  const events: StackEvent[] = [];
  const debris = stepDebris(state.debris);

  if (state.phase === "falling") {
    const fall = state.fall - STACK_STEP_MS;
    if (fall <= 0) {
      events.push({ type: "over" });
      return { state: { ...state, phase: "over", fall: 0, debris }, events };
    }
    return { state: { ...state, fall, debris }, events };
  }

  const level = state.tower.length;
  const top = state.tower[level - 1] ?? { x: 0, w: BASE_W };

  if (!drop) {
    // Slide.
    const speed = slideSpeed(level);
    let x = state.current.x + state.dir * speed * (STACK_STEP_MS / 1000);
    let dir = state.dir;
    const minX = -MIN_X_MARGIN;
    const maxX = STACK_W - state.current.w + MIN_X_MARGIN;
    if (x > maxX) {
      x = maxX - (x - maxX);
      dir = -1;
    } else if (x < minX) {
      x = minX + (minX - x);
      dir = 1;
    }
    return { state: { ...state, current: { ...state.current, x }, dir, debris }, events };
  }

  const cur = state.current;
  const y = level * SLAB_H; // the dropped slab's bottom, measured up from the base top
  const left = Math.max(cur.x, top.x);
  const right = Math.min(cur.x + cur.w, top.x + top.w);

  // Missed the tower entirely: the slab tumbles and the run ends.
  if (right - left <= 0) {
    events.push({ type: "miss", slab: cur });
    return {
      state: {
        ...state,
        phase: "falling",
        fall: FALL_MS,
        combo: 0,
        debris: [...debris, { x: cur.x, y, w: cur.w, vx: state.dir * 40, vy: 30, level, spin: 0 }],
      },
      events,
    };
  }

  let placed: Slab;
  let combo = state.combo;
  let score = state.score + SLAB_POINTS;
  let perfects = state.perfects;
  const newDebris = [...debris];
  if (Math.abs(cur.x - top.x) <= PERFECT_TOLERANCE) {
    combo += 1;
    perfects += 1;
    const grew = combo >= REGROW_FROM_COMBO && top.w < BASE_W;
    const w = grew ? Math.min(BASE_W, top.w + REGROW_PX) : top.w;
    // Regrowth spreads evenly around the slab below.
    placed = { x: grew ? top.x - (w - top.w) / 2 : top.x, w };
    score += PERFECT_POINTS * Math.min(10, combo);
    events.push({ type: "perfect", level, slab: placed, combo, grew });
  } else {
    combo = 0;
    placed = { x: left, w: right - left };
    // The overhang (one side only) becomes debris.
    const cutLeft = cur.x < top.x;
    const cutX = cutLeft ? cur.x : right;
    const cutW = cur.w - placed.w;
    newDebris.push({ x: cutX, y, w: cutW, vx: (cutLeft ? -1 : 1) * 35, vy: 40, level, spin: 0 });
    events.push({ type: "place", level, slab: placed, cut: cutW });
  }
  if (level % 25 === 0) events.push({ type: "milestone", level });

  const r = nextFloat(state.rngSeed);
  const next = spawnSlab(placed, r.value < 0.5);
  return {
    state: {
      ...state,
      tower: [...state.tower, placed],
      current: next.slab,
      dir: next.dir,
      score,
      combo,
      bestCombo: Math.max(state.bestCombo, combo),
      perfects,
      debris: newDebris,
      rngSeed: r.seed,
    },
    events,
  };
}
