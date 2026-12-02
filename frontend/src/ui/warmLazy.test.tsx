import { Suspense } from "react";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { warmLazy } from "./warmLazy";

const Shown = () => <div data-testid="shown" />;
const fallback = <div data-testid="fallback" />;

afterEach(cleanup);

describe("warmLazy", () => {
  it("once warmed, the first mount lands in the same commit (no Suspense round)", async () => {
    const { load, Component } = warmLazy(() => Promise.resolve({ default: Shown }));
    await load();
    act(() => {
      render(
        <Suspense fallback={fallback}>
          <Component />
        </Suspense>,
      );
    });
    expect(screen.queryByTestId("shown")).not.toBeNull();
    expect(screen.queryByTestId("fallback")).toBeNull();
  });

  it("cold, it suspends like plain lazy and then resolves", async () => {
    const { Component } = warmLazy(() => Promise.resolve({ default: Shown }));
    act(() => {
      render(
        <Suspense fallback={fallback}>
          <Component />
        </Suspense>,
      );
    });
    expect(screen.queryByTestId("fallback")).not.toBeNull();
    expect(await screen.findByTestId("shown")).not.toBeNull();
  });

  it("load() imports once per call and resolves the module", async () => {
    let calls = 0;
    const { load } = warmLazy(() => {
      calls += 1;
      return Promise.resolve({ default: Shown });
    });
    expect((await load()).default).toBe(Shown);
    expect(calls).toBe(1);
  });
});
