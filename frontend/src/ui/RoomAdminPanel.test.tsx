import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { bus } from "../game/eventBus";

/**
 * The in-room admin card (PRD 14) and its meeting docking (PRD 23 overlap fix).
 * Outside a meeting the card names the room + admin and, for the admin, shows
 * the door switch and approve/deny rows. While the meeting grid is up the card
 * steps aside and the SAME store-backed controls render inside the overlay's
 * top bar / knock toasts — nothing floats over the tiles any more.
 */
type Handler = (payload: unknown) => void;
const net = vi.hoisted(() => {
  const handlers = new Map<string, Set<Handler>>();
  return {
    handlers,
    selfId: "me",
    on: vi.fn((event: string, cb: Handler) => {
      const set = handlers.get(event) ?? new Set<Handler>();
      set.add(cb);
      handlers.set(event, set);
      return () => set.delete(cb);
    }),
    toggleAllowAll: vi.fn(),
    approveKnock: vi.fn(),
    denyKnock: vi.fn(),
    meetingChat: vi.fn(),
  };
});
vi.mock("../net/shared", () => ({ sharedNet: () => net }));
vi.mock("./MeetingGrid", () => ({ default: () => <div data-testid="grid-stub" /> }));

import RoomAdminPanel from "./RoomAdminPanel";
import MeetingOverlay from "./MeetingOverlay";

function fire(event: string, payload: unknown) {
  act(() => net.handlers.get(event)?.forEach((cb) => cb(payload)));
}

/** Enter room 1 as its admin with one pending knocker. */
function seedAdminWithKnock() {
  act(() => bus.emit("room-entered", { roomId: "1" }));
  fire("admin-changed", { roomId: "1", admin: { id: "me", name: "raja" }, reason: "initial" });
  fire("room-open-state", { roomId: "1", allowAll: false, atCapacity: false });
  fire("knock-pending", { roomId: "1", knocks: [{ id: "k1", name: "Zoe" }] });
}

beforeEach(() => {
  net.handlers.clear();
  net.on.mockClear();
  net.approveKnock.mockClear();
  net.denyKnock.mockClear();
  net.toggleAllowAll.mockClear();
});
afterEach(() => {
  act(() => bus.emit("room-left"));
  act(() => bus.emit("meeting-grid-hidden"));
  cleanup();
});

describe("RoomAdminPanel (in world)", () => {
  it("names the room, badges you as admin and lists the knocker", () => {
    render(<RoomAdminPanel />);
    seedAdminWithKnock();
    expect(screen.getByText("Mandakini Hostel · Room 1")).toBeTruthy();
    expect(screen.getByText("You're the room admin")).toBeTruthy();
    expect(screen.getByText("Zoe")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Approve" }));
    expect(net.approveKnock).toHaveBeenCalledWith("1", "k1");
    fireEvent.click(screen.getByRole("button", { name: "Deny" }));
    expect(net.denyKnock).toHaveBeenCalledWith("1", "k1");
  });

  it("flips the door policy through the switch", () => {
    render(<RoomAdminPanel />);
    seedAdminWithKnock();
    fireEvent.click(screen.getByRole("switch"));
    expect(net.toggleAllowAll).toHaveBeenCalledWith("1", true);
  });

  it("shows a non-admin who the admin is, with no controls", () => {
    render(<RoomAdminPanel />);
    act(() => bus.emit("room-entered", { roomId: "1" }));
    fire("admin-changed", { roomId: "1", admin: { id: "a1", name: "aanya" }, reason: "initial" });
    fire("knock-pending", { roomId: "1", knocks: [{ id: "k1", name: "Zoe" }] });
    expect(screen.getByText("Admin: aanya")).toBeTruthy();
    expect(screen.queryByRole("switch")).toBeNull();
    expect(screen.queryByRole("button", { name: "Approve" })).toBeNull();
  });

  it("ignores another room's space-wide door broadcast", () => {
    render(<RoomAdminPanel />);
    seedAdminWithKnock();
    fire("room-open-state", { roomId: "2", allowAll: true, atCapacity: false });
    expect((screen.getByRole("switch") as HTMLInputElement).checked).toBe(false);
  });
});

describe("RoomAdminPanel docked into the meeting overlay (no overlap)", () => {
  const overlay = (
    <MeetingOverlay
      roomId="1"
      backdrop={null}
      revealed
      participants={[
        { id: "me", name: "raja" },
        { id: "p2", name: "bob" },
      ]}
      selfId="me"
      seat={null}
      onBurstCovered={() => {}}
    />
  );

  it("steps aside while the grid is up; the overlay carries the controls", () => {
    render(
      <>
        <RoomAdminPanel />
        {overlay}
      </>,
    );
    seedAdminWithKnock();
    act(() => bus.emit("meeting-grid-visible"));

    // The floating world card is gone…
    expect(document.querySelector(".room-admin")).toBeNull();
    // …and the approve/deny prompt lives INSIDE the overlay (a toast over the
    // grid while the People panel is closed), plus the door switch in the bar.
    const meeting = screen.getByTestId("meeting-overlay");
    const approve = within(meeting).getByRole("button", { name: "Approve" });
    expect(within(meeting).getByRole("switch")).toBeTruthy();
    expect(within(meeting).getByTestId("meeting-people-toggle").getAttribute("aria-label")).toBe(
      "People, 1 waiting to join",
    );
    fireEvent.click(approve);
    expect(net.approveKnock).toHaveBeenCalledWith("1", "k1");

    // Opening People moves the request into the panel (no duplicate toast).
    fireEvent.click(within(meeting).getByTestId("meeting-people-toggle"));
    expect(within(meeting).getAllByRole("button", { name: "Approve" })).toHaveLength(1);
    expect(within(screen.getByTestId("meeting-people")).getByText("Zoe")).toBeTruthy();

    // Grid hidden again → the world card returns.
    act(() => bus.emit("meeting-grid-hidden"));
    expect(document.querySelector(".room-admin")).toBeTruthy();
  });
});
