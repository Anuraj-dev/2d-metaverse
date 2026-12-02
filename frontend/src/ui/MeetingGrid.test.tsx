import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { charForPlayer } from "../game/chars";

/**
 * Meeting-grid tiles from N mock participants (PRD 10 RTL coverage): tiles,
 * nameplates, and pixel-avatar camera-off fallbacks. The LiveKit room is
 * mocked to null so the grid takes the roster path — the same tiles the
 * connected path renders for camera-off participants (TileBody is shared);
 * the LiveKit-connected arrangement itself comes from @livekit/components-react.
 */
const media = vi.hoisted(() => ({
  roomVideo: {
    lkRoom: null as unknown,
    onRoomChanged: vi.fn(() => () => {}),
    setMicEnabled: vi.fn(),
    setCamEnabled: vi.fn(),
  },
}));
vi.mock("../media/livekit", () => media);

import MeetingGrid from "./MeetingGrid";
import { act } from "@testing-library/react";
import { speakingState } from "../media/speakingState";

const roster = [
  { id: "me", name: "raja" },
  { id: "p2", name: "bob" },
  { id: "p3", name: "carol" },
];

afterEach(() => cleanup());

describe("MeetingGrid (roster fallback — media unavailable)", () => {
  it("renders one tile per participant with username nameplates", () => {
    render(<MeetingGrid participants={roster} selfId="me" />);
    const tiles = screen.getAllByTestId("meet-tile");
    expect(tiles).toHaveLength(3);
    expect(screen.getByText("raja (you)")).toBeTruthy();
    expect(screen.getByText("bob")).toBeTruthy();
    expect(screen.getByText("carol")).toBeTruthy();
  });

  it("shows every camera-less participant as their in-game pixel sprite", () => {
    render(<MeetingGrid participants={roster} selfId="me" />);
    const avatars = screen.getAllByTestId("meet-tile-avatar");
    expect(avatars).toHaveLength(3);
    // Remotes use the deterministic world mapping — the same character the
    // Phaser scene draws for that playerId.
    const bobTile = screen
      .getAllByTestId("meet-tile")
      .find((tile) => tile.getAttribute("data-player") === "p2");
    const bobSprite = bobTile?.querySelector(".pixel-avatar");
    expect(bobSprite?.getAttribute("data-char")).toBe(charForPlayer("p2"));
  });

  it("uses the local player's chosen avatar for their own tile", () => {
    // char7 is a legacy alias of char4 (deduped picker)
    render(<MeetingGrid participants={roster} selfId="me" selfChar="char7" />);
    const selfTile = screen
      .getAllByTestId("meet-tile")
      .find((tile) => tile.getAttribute("data-player") === "me");
    expect(selfTile?.querySelector(".pixel-avatar")?.getAttribute("data-char")).toBe("char4");
  });

  it("marks the grid container for hook-based e2e assertions", () => {
    render(<MeetingGrid participants={roster} selfId="me" />);
    expect(screen.getByTestId("meeting-grid")).toBeTruthy();
  });

  it("renders a solo grid for a single remaining participant", () => {
    render(<MeetingGrid participants={[{ id: "me", name: "raja" }]} selfId="me" />);
    expect(screen.getAllByTestId("meet-tile")).toHaveLength(1);
    expect(screen.getByText("raja (you)")).toBeTruthy();
  });

  // PRD 25.16: tiles expose button semantics, activation, and focus state.
  it("exposes each tile as a labelled button reflecting its focus state", () => {
    render(<MeetingGrid participants={roster} selfId="me" />);
    const bobTile = screen
      .getAllByTestId("meet-tile")
      .find((tile) => tile.getAttribute("data-player") === "p2");
    if (!bobTile) throw new Error("bob tile not rendered");
    expect(bobTile.getAttribute("role")).toBe("button");
    expect(bobTile.getAttribute("tabindex")).toBe("0");
    expect(bobTile.getAttribute("aria-pressed")).toBe("false");
    expect(bobTile.getAttribute("aria-label")).toBe("Focus bob");

    fireEvent.click(bobTile);
    const focused = screen
      .getAllByTestId("meet-tile")
      .find((tile) => tile.getAttribute("data-focused") === "true");
    expect(focused?.getAttribute("aria-pressed")).toBe("true");
    expect(focused?.getAttribute("aria-label")).toBe("Unfocus bob");
  });

  it("activates focus toggle via Enter and Space", () => {
    render(<MeetingGrid participants={roster} selfId="me" />);
    const carolTile = () =>
      screen.getAllByTestId("meet-tile").find((t) => t.getAttribute("data-player") === "p3");
    const tile = carolTile();
    if (!tile) throw new Error("carol tile not rendered");
    fireEvent.keyDown(tile, { key: "Enter" });
    expect(screen.getByTestId("meeting-stage").getAttribute("data-mode")).toBe("focus");
    expect(
      screen.getAllByTestId("meet-tile").find((t) => t.getAttribute("data-focused") === "true")
        ?.getAttribute("data-player"),
    ).toBe("p3");
    // Space on the focused tile toggles back to the symmetric grid.
    const focusedTile = screen
      .getAllByTestId("meet-tile")
      .find((t) => t.getAttribute("data-focused") === "true");
    if (!focusedTile) throw new Error("focused tile missing");
    fireEvent.keyDown(focusedTile, { key: " " });
    expect(screen.getByTestId("meeting-stage").getAttribute("data-mode")).toBe("grid");
  });

  it("labels the self tile distinctly", () => {
    render(<MeetingGrid participants={roster} selfId="me" />);
    const selfTile = screen
      .getAllByTestId("meet-tile")
      .find((tile) => tile.getAttribute("data-player") === "me");
    expect(selfTile?.getAttribute("aria-label")).toBe("Focus raja (you)");
  });

  it("starts in symmetric-grid mode and focuses a tile on click (PRD 23)", () => {
    render(<MeetingGrid participants={roster} selfId="me" />);
    expect(screen.getByTestId("meeting-stage").getAttribute("data-mode")).toBe("grid");

    const bobTile = screen
      .getAllByTestId("meet-tile")
      .find((tile) => tile.getAttribute("data-player") === "p2");
    if (!bobTile) throw new Error("bob tile not rendered");
    fireEvent.click(bobTile);

    // Now in focus mode: bob is the focus tile, the others form the filmstrip.
    expect(screen.getByTestId("meeting-stage").getAttribute("data-mode")).toBe("focus");
    const focused = screen
      .getAllByTestId("meet-tile")
      .find((tile) => tile.getAttribute("data-focused") === "true");
    expect(focused?.getAttribute("data-player")).toBe("p2");
    expect(screen.getByTestId("meeting-filmstrip")).toBeTruthy();
  });
});

describe("MeetingGrid speaking, hands and speaker view", () => {
  afterEach(() => speakingState.clear("room"));
  const tile = (id: string) =>
    screen.getAllByTestId("meet-tile").find((t) => t.getAttribute("data-player") === id);

  it("frames the active speaker's tile and only theirs", () => {
    render(<MeetingGrid participants={roster} selfId="me" />);
    act(() => speakingState.setSpeakers("room", ["p2"]));
    expect(tile("p2")?.getAttribute("data-speaking")).toBe("true");
    expect(tile("p2")?.className).toContain("is-speaking");
    expect(tile("p3")?.getAttribute("data-speaking")).toBe("false");
    act(() => speakingState.setSpeakers("room", []));
    expect(tile("p2")?.getAttribute("data-speaking")).toBe("false");
  });

  it("badges raised hands with their queue position", () => {
    render(<MeetingGrid participants={roster} selfId="me" hands={new Map([["p3", 1], ["me", 2]])} />);
    expect(tile("p3")?.querySelector(".meet-hand")?.textContent).toContain("1");
    expect(tile("me")?.querySelector(".meet-hand")?.textContent).toContain("2");
    expect(tile("p2")?.querySelector(".meet-hand")).toBeNull();
  });

  it("spotlights the speaker-view focus with everyone else in the filmstrip", () => {
    render(<MeetingGrid participants={roster} selfId="me" speakerFocusId="p3" />);
    expect(screen.getByTestId("meeting-stage").getAttribute("data-mode")).toBe("focus");
    expect(tile("p3")?.getAttribute("data-focused")).toBe("true");
    expect(screen.getByTestId("meeting-filmstrip").querySelectorAll("[data-testid=meet-tile]")).toHaveLength(2);
  });
});
