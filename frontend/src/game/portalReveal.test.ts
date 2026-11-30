import { describe, expect, it } from "vitest";
import { clampOrigin, portalClipPath, portalCloseGeometry, portalCoverRadius, portalSparks } from "./portalReveal";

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
      expect(s.delay).toBeLessThan(420);
    }
  });
});

describe("portalClipPath", () => {
  it("clips to the circle while charging, opening or closing", () => {
    expect(portalClipPath({ radius: 46, x: 100, y: 120 }, false)).toBe("circle(46px at 100px 120px)");
  });
  it("removes the clip entirely once fully open (a resize can never cut off controls)", () => {
    expect(portalClipPath({ radius: 400, x: 100, y: 120 }, true)).toBe("none");
  });
});

describe("portalCloseGeometry", () => {
  it("starts covering the CURRENT viewport after a portrait → landscape rotation", () => {
    // Opened in portrait (390×844) from the seat; closed in landscape (844×390).
    const close = portalCloseGeometry({ x: 200, y: 700 }, 844, 390);
    // The centre is pulled back on screen and the radius covers every current corner.
    expect(close.from.x).toBe(200);
    expect(close.from.y).toBe(330);
    for (const [cx, cy] of [[0, 0], [844, 0], [0, 390], [844, 390]] as const) {
      expect(Math.hypot(cx - close.from.x, cy - close.from.y)).toBeLessThanOrEqual(close.from.radius);
    }
    // …and shrinks into the current screen centre.
    expect(close.to).toEqual({ x: 422, y: 195 });
  });
});
