import { describe, expect, it } from "vitest";
import { meetingMediaBadge, type MeetingMediaStatus } from "./mediaStatus";

describe("meetingMediaBadge", () => {
  it.each<[MeetingMediaStatus, string | null, string | null, boolean]>([
    ["idle", null, null, false],
    ["connected", null, null, false],
    ["connecting", "Connecting audio & video…", "info", false],
    ["reconnecting", "Connection hiccup, reconnecting…", "warn", false],
    ["failed", "Audio & video unavailable. Chat still works.", "error", true],
  ])("%s", (status, text, tone, retry) => {
    const badge = meetingMediaBadge(status);
    expect(badge?.text ?? null).toBe(text);
    expect(badge?.tone ?? null).toBe(tone);
    expect(badge?.retry ?? false).toBe(retry);
  });
});
