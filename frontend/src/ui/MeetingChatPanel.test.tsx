import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import MeetingChatPanel from "./MeetingChatPanel";
import type { MeetingChatLine } from "../game/meetingChat";

afterEach(cleanup);

function line(over: Partial<MeetingChatLine>): MeetingChatLine {
  return { key: 0, senderId: "p2", name: "Bob", text: "hi", self: false, ...over };
}

function renderPanel(over: Partial<React.ComponentProps<typeof MeetingChatPanel>> = {}) {
  const props = { lines: [], onSend: () => {}, ...over };
  return render(<MeetingChatPanel {...props} />);
}

describe("MeetingChatPanel", () => {
  it("shows an empty-state hint when there are no lines", () => {
    renderPanel();
    expect(screen.getByText(/say hi/i)).toBeTruthy();
  });

  it("renders each line, labelling own messages 'You'", () => {
    renderPanel({
      lines: [
        line({ key: 0, name: "Bob", text: "hello", self: false }),
        line({ key: 1, senderId: "me", name: "Me", text: "hey back", self: true }),
      ],
    });
    expect(screen.getByText("Bob")).toBeTruthy();
    expect(screen.getByText("hello")).toBeTruthy();
    expect(screen.getByText("You")).toBeTruthy();
    expect(screen.getByText("hey back")).toBeTruthy();
  });

  it("groups consecutive lines from one sender under a single name", () => {
    renderPanel({
      lines: [
        line({ key: 0, text: "one" }),
        line({ key: 1, text: "two" }),
        line({ key: 2, senderId: "p3", name: "Cy", text: "three" }),
      ],
    });
    expect(screen.getAllByText("Bob")).toHaveLength(1);
    expect(screen.getByText("Cy")).toBeTruthy();
  });

  it("renders system notices as centred lines without a sender", () => {
    renderPanel({ lines: [line({ key: 0, senderId: "", name: "", text: "Mei joined", system: true })] });
    const notice = screen.getByText("Mei joined");
    expect(notice.className).toBe("meeting-chat-system");
  });

  it("sends trimmed text and clears the input on submit", () => {
    const onSend = vi.fn();
    renderPanel({ onSend });
    const input = screen.getByTestId("meeting-chat-input") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "  hello team  " } });
    fireEvent.submit(input.closest("form") as HTMLFormElement);
    expect(onSend).toHaveBeenCalledWith("hello team");
    expect(input.value).toBe("");
  });

  it("does not send when the input is empty or whitespace-only", () => {
    const onSend = vi.fn();
    renderPanel({ onSend });
    const input = screen.getByTestId("meeting-chat-input") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "   " } });
    fireEvent.submit(input.closest("form") as HTMLFormElement);
    expect(onSend).not.toHaveBeenCalled();
    expect((screen.getByRole("button", { name: "Send" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("focuses the composer only when asked", () => {
    renderPanel({ autoFocus: true });
    expect(document.activeElement).toBe(screen.getByTestId("meeting-chat-input"));
    cleanup();
    renderPanel();
    expect(document.activeElement).not.toBe(screen.getByTestId("meeting-chat-input"));
  });
});
