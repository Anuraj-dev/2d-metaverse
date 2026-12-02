import { describe, expect, it } from "vitest";
import {
  PORTAL_BURST_MS,
  PORTAL_CHARGE_MS,
  PORTAL_CHARGE_RADIUS,
  PORTAL_EXIT_MS,
  PORTAL_OPEN_MS,
  clampOrigin,
  portalBackdropSize,
  portalCoverRadius,
  portalExitFlourish,
  portalSparks,
  portalWindow,
} from "./portalReveal";

describe("portalCoverRadius", () => {
  it("reaches the farthest corner from the seat, plus margin", () => {
    expect(portalCoverRadius({ x: 0, y: 0 }, 300, 400, 0)).toBe(500);
    expect(portalCoverRadius({ x: 150, y: 200 }, 300, 400, 0)).toBe(250);
    expect(portalCoverRadius({ x: 150, y: 200 }, 300, 400, 32)).toBe(282);
  });
  it("covers every corner for any origin", () => {
    for (const o of [{ x: 10, y: 700 }, { x: 1400, y: 20 }, { x: 720, y: 450 }]) {
      const r = portalCoverRadius(o, 1440, 900, 0);
      for (const [cx, cy] of [[0, 0], [1440, 0], [0, 900], [1440, 900]] as const) {
        expect(Math.hypot(cx - o.x, cy - o.y)).toBeLessThanOrEqual(r);
      }
    }
  });
});

describe("clampOrigin", () => {
  it.each([
    [{ x: 500, y: 400 }, { x: 500, y: 400 }],
    [{ x: -20, y: 5 }, { x: 60, y: 60 }],
    [{ x: 5000, y: 5000 }, { x: 940, y: 740 }],
  ])("%j → %j", (o, out) => {
    expect(clampOrigin(o, 1000, 800)).toEqual(out);
  });
});

describe("portalSparks", () => {
  it("is deterministic, spread around the circle and staggered", () => {
    const a = portalSparks(18);
    expect(a).toEqual(portalSparks(18));
    expect(a).toHaveLength(18);
    expect(new Set(a.map((s) => Math.floor(s.angle / 60))).size).toBe(6);
    for (const s of a) {
      expect(s.distance).toBeGreaterThanOrEqual(2.2);
      expect(s.distance).toBeLessThanOrEqual(3.8);
      expect(s.delay).toBeLessThan(PORTAL_CHARGE_MS); // every spark launches inside the charge
    }
  });
});

describe("portal timing budget", () => {
  it("opens in well under a second and keeps every exit flourish under 200 ms", () => {
    // Charge overlaps Phase A's zoom; the open follows the reveal.
    expect(PORTAL_CHARGE_MS + PORTAL_OPEN_MS).toBeGreaterThanOrEqual(600);
    expect(PORTAL_CHARGE_MS + PORTAL_OPEN_MS).toBeLessThanOrEqual(900);
    expect(PORTAL_BURST_MS).toBeLessThanOrEqual(PORTAL_OPEN_MS);
    expect(PORTAL_EXIT_MS).toBeGreaterThan(0);
    expect(PORTAL_EXIT_MS).toBeLessThanOrEqual(200);
  });
});

describe("portalWindow", () => {
  const corners = (w: number, h: number) => [[0, 0], [w, 0], [0, h], [w, h]] as const;

  it.each([
    [{ x: 735, y: 440 }, 1470, 879],
    [{ x: 10, y: 870 }, 1470, 879],
    [{ x: 200, y: 700 }, 390, 844],
    [{ x: 5000, y: -40 }, 844, 390],
  ])("from %j on %i×%i: centred on the clamped seat, its circle covers every corner", (seat, w, h) => {
    const win = portalWindow(seat, w, h);
    const c = clampOrigin(seat, w, h);
    const r = win.size / 2;
    // The window is centred on the (clamped) seat…
    expect(win.left + r).toBe(c.x);
    expect(win.top + r).toBe(c.y);
    // …and at scale 1 its inscribed circle covers the whole viewport.
    for (const [cx, cy] of corners(w, h)) {
      expect(Math.hypot(cx - c.x, cy - c.y)).toBeLessThanOrEqual(r);
    }
    // The inner content lands exactly on viewport (0, 0) when fully open.
    expect(win.left + win.innerX).toBe(0);
    expect(win.top + win.innerY).toBe(0);
  });

  it("starts at the charged ring's size and grows to full scale", () => {
    const win = portalWindow({ x: 735, y: 440 }, 1470, 879);
    expect(win.fromScale * (win.size / 2)).toBeCloseTo(PORTAL_CHARGE_RADIUS, 6);
    expect(win.fromScale).toBeGreaterThan(0);
    expect(win.fromScale).toBeLessThan(1);
  });

  it("never starts above scale 1 on a tiny viewport", () => {
    expect(portalWindow({ x: 1, y: 1 }, 2, 2).fromScale).toBeLessThanOrEqual(1);
  });
});

describe("portalBackdropSize", () => {
  it.each([
    [1470, 879, 8, { width: 184, height: 110 }],
    [390, 844, 8, { width: 49, height: 106 }],
    [3, 3, 8, { width: 1, height: 1 }],
    [0, 0, 8, { width: 1, height: 1 }],
  ])("%i×%i at 1/%i → %j", (w, h, n, out) => {
    expect(portalBackdropSize(w, h, n)).toEqual(out);
  });
});

describe("portalExitFlourish", () => {
  it("settles from just past rest back to rest, inside the exit budget", () => {
    const f = portalExitFlourish(2.2, false);
    expect(f).not.toBeNull();
    expect(f?.toZoom).toBe(2.2);
    expect(f?.fromZoom).toBeGreaterThan(2.2);
    expect(f?.fromZoom).toBeLessThan(2.2 * 1.2); // a nudge, not a pull-back
    expect(f?.durationMs).toBe(PORTAL_EXIT_MS);
  });
  it("is a hard cut under reduced motion", () => {
    expect(portalExitFlourish(2.2, true)).toBeNull();
  });
});
