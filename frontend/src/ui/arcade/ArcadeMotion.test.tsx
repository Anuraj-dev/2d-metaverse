import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup } from "@testing-library/react";
import { initReducedMotion } from "../reducedMotionBridge";
import { setSettings } from "../settings";
import { initFlappy } from "../../game/arcade/flappy";
import { createFx } from "./flappy/fx";
import { renderFlappy } from "./flappy/render";

function canvasContext(): CanvasRenderingContext2D {
  const gradient = { addColorStop: vi.fn() };
  return new Proxy(
    {
      createLinearGradient: vi.fn(() => gradient),
      createRadialGradient: vi.fn(() => gradient),
      translate: vi.fn(),
    },
    {
      get(target, key) {
        if (key in target) return target[key as keyof typeof target];
        return vi.fn();
      },
      set(target, key, value) {
        Object.assign(target, { [key]: value });
        return true;
      },
    }
  ) as unknown as CanvasRenderingContext2D;
}

describe("arcade canvas reduced motion", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    setSettings({ reducedMotion: "off" });
    initReducedMotion();
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("suppresses Flappy's renderer shake when the live preference is off", () => {
    const ctx = canvasContext();
    const translate = ctx.translate as ReturnType<typeof vi.fn>;
    const fx = createFx();
    fx.shake = 12;

    renderFlappy(ctx, initFlappy(1), fx, [], 1, false);
    expect(translate).toHaveBeenCalledWith(0, 0);

    translate.mockClear();
    renderFlappy(ctx, initFlappy(1), fx, [], 1, true);
    expect(translate.mock.calls[0]).not.toEqual([0, 0]);
  });
});
