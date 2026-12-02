import { describe, expect, it } from "vitest";
import { NO_ATTENTION, addAttention, attentionTitle, wantsDesktopNotification, type AttentionItem } from "./tabAttention";

const fold = (items: AttentionItem[]) => items.reduce(addAttention, NO_ATTENTION);

describe("attentionTitle", () => {
  it("is the base title with nothing pending", () => {
    expect(attentionTitle(NO_ATTENTION, "Hyprverse")).toBe("Hyprverse");
  });
  it("collapses chat into 'New message' with a count", () => {
    const s = fold([
      { kind: "chat", text: "a: hi" },
      { kind: "chat", text: "b: yo" },
    ]);
    expect(attentionTitle(s, "Hyprverse")).toBe("(2) New message · Hyprverse");
  });
  it("shows the most urgent item, newest among equals", () => {
    const s = fold([
      { kind: "chat", text: "x" },
      { kind: "hand", text: "Mei raised a hand" },
      { kind: "knock", text: "Diego is knocking" },
      { kind: "hand", text: "Rohan raised a hand" },
      { kind: "knock", text: "Zoe is knocking" },
    ]);
    expect(attentionTitle(s, "Hyprverse")).toBe("(5) Zoe is knocking · Hyprverse");
  });
  it("prefers a meeting start over hands and chat", () => {
    const s = fold([
      { kind: "hand", text: "Mei raised a hand" },
      { kind: "meeting", text: "Your meeting started" },
      { kind: "whisper", text: "Whisper from Bo" },
    ]);
    expect(attentionTitle(s, "H")).toBe("(3) Your meeting started · H");
  });
});

describe("addAttention", () => {
  it("caps the backlog", () => {
    const s = fold(Array.from({ length: 80 }, (_, i) => ({ kind: "chat" as const, text: `${i}` })));
    expect(s.items).toHaveLength(50);
    expect(s.items[0]?.text).toBe("30");
  });
});

describe("wantsDesktopNotification", () => {
  it.each([
    ["knock", false, true],
    ["meeting", false, true],
    ["hand", false, true],
    ["whisper", false, false],
    ["chat", false, false],
    ["chat", true, true],
  ] as const)("%s (chat=%s) → %s", (kind, chat, out) => {
    expect(wantsDesktopNotification(kind, chat)).toBe(out);
  });
});
