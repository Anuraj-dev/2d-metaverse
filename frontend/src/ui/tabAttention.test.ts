import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearAttention, notifyAttention, pendingAttention } from "./tabAttention";
import { setSettings } from "./settings";

let hidden = true;
beforeEach(() => {
  hidden = true;
  Object.defineProperty(document, "hidden", { configurable: true, get: () => hidden });
  document.title = "Hyprverse";
  setSettings({ tabFlash: true });
});
afterEach(() => {
  clearAttention();
  vi.unstubAllGlobals();
});

describe("tabAttention shell", () => {
  it("only acts while the tab is hidden", () => {
    hidden = false;
    notifyAttention({ kind: "knock", text: "Diego is knocking" });
    expect(document.title).toBe("Hyprverse");
    expect(pendingAttention().items).toHaveLength(0);
  });

  it("titles the most urgent item and restores on return", () => {
    notifyAttention({ kind: "chat", text: "bo", body: "hi", includeChat: true });
    notifyAttention({ kind: "knock", text: "Diego is knocking" });
    expect(document.title).toBe("(2) Diego is knocking · Hyprverse");
    hidden = false;
    document.dispatchEvent(new Event("visibilitychange"));
    expect(document.title).toBe("Hyprverse");
  });

  it("respects the Tab alerts setting", () => {
    setSettings({ tabFlash: false });
    notifyAttention({ kind: "knock", text: "Diego is knocking" });
    expect(document.title).toBe("Hyprverse");
  });

  it("fires a desktop notification only with permission, tagged per kind", () => {
    const created: { title: string; tag?: string }[] = [];
    class FakeNotification {
      static permission = "granted";
      onclick: (() => void) | null = null;
      constructor(title: string, opts: { tag?: string }) {
        created.push({ title, ...(opts.tag ? { tag: opts.tag } : {}) });
      }
      close() {}
    }
    vi.stubGlobal("Notification", FakeNotification);
    notifyAttention({ kind: "hand", text: "Mei raised a hand" });
    notifyAttention({ kind: "chat", text: "bo" }); // chat without includeChat: title only
    expect(created).toEqual([{ title: "Mei raised a hand", tag: "hyprverse-hand" }]);
    FakeNotification.permission = "default";
    notifyAttention({ kind: "knock", text: "Zoe is knocking" });
    expect(created).toHaveLength(1);
  });
});
