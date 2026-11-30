/**
 * Meeting signals end to end: raised hands, reactions, speaker view, chat and
 * the People panel, across two live contexts in one meeting.
 *
 * Two players enter Room 1 and sit; the server starts the meeting. Then A
 * raises a hand (H key, then the button) and B sees it in the People badge
 * and the hand queue; A lowers it. A reacts from the R tray and B sees the
 * chip. L toggles speaker view, C opens chat and delivers a line, P lists both
 * players.
 *
 * All waits are bus-hook or DOM conditions (zero sleeps). LiveKit tokens are
 * refused in both contexts, as in meeting.spec.ts.
 */
import { test, expect, type Page } from "@playwright/test";
import { enterRoom, knockAtDoor, respondToKnock, selfId, signUpAndJoin, sitAtSeat, uniqueUser } from "./helpers";

interface SignalMsg {
  id: string;
  name: string;
  signal: { kind: "hand"; raised: boolean } | { kind: "reaction"; reaction: string };
}

async function waitForGrid(page: Page): Promise<void> {
  await page.waitForFunction(() => window.__testHook?.state.meetingGridVisible === true, undefined, {
    timeout: 30_000,
  });
}

/** Arm a wait for the next meeting-signal from `fromId` matching kind/value. */
function nextSignal(page: Page, fromId: string, kind: "hand" | "reaction", value: boolean | string): Promise<unknown> {
  return page.evaluate(
    ([from, k, v]) => {
      const hook = window.__testHook;
      if (!hook) throw new Error("E2E test hook missing on window (build with VITE_E2E_HOOK=1)");
      return hook.waitForEvent("meeting-signal", (p) => {
        const m = p as SignalMsg;
        if (m.id !== from || m.signal.kind !== k) return false;
        return m.signal.kind === "hand" ? m.signal.raised === v : m.signal.reaction === v;
      });
    },
    [fromId, kind, value] as const,
  );
}

test("hands, reactions, speaker view, chat and people work across two players", async ({ browser }) => {
  test.setTimeout(120_000);
  const contextA = await browser.newContext();
  const contextB = await browser.newContext();
  for (const context of [contextA, contextB]) {
    await context.route("**/api/v1/livekit/token", (route) =>
      route.fulfill({ status: 403, json: { error: "e2e-media-disabled" } }),
    );
  }
  const pageA = await contextA.newPage();
  const pageB = await contextB.newPage();
  try {
    const userA = uniqueUser();
    const userB = uniqueUser();
    await signUpAndJoin(pageA, { map: "campus", user: userA });
    await signUpAndJoin(pageB, { map: "campus", user: userB });
    const idA = await selfId(pageA);
    await selfId(pageB);

    await enterRoom(pageA, "campus", "1");
    await sitAtSeat(pageA, "campus", "1");
    await knockAtDoor(pageB, "campus", "1");
    await respondToKnock(pageA, "Approve");
    await pageB.waitForFunction(() => window.__testHook?.state.currentRoomId === "1");
    await sitAtSeat(pageB, "campus", "1", { seat: 1 });
    await waitForGrid(pageA);
    await waitForGrid(pageB);

    const handA = pageA.getByTestId("meeting-hand-toggle");

    // Raise with H (keyboard while the overlay has focus): B gets the signal,
    // A's button flips on the server echo.
    let seenByB = nextSignal(pageB, idA, "hand", true);
    await pageA.keyboard.press("h");
    await seenByB;
    await expect(handA).toHaveAttribute("aria-pressed", "true");
    await expect(pageB.getByTestId("meeting-people-toggle")).toHaveAttribute("aria-label", "People, 1 hands raised");
    await pageB.getByTestId("meeting-people-toggle").click();
    await expect(pageB.locator(".meeting-hand-queue")).toContainText(userA.username);

    // Lower with the mouse.
    seenByB = nextSignal(pageB, idA, "hand", false);
    await handA.click();
    await seenByB;
    await expect(handA).toHaveAttribute("aria-pressed", "false");
    await expect(pageB.locator(".meeting-hand-queue")).toHaveCount(0);

    // Raise with the button, lower with H.
    seenByB = nextSignal(pageB, idA, "hand", true);
    await handA.click();
    await seenByB;
    await expect(handA).toHaveAttribute("aria-pressed", "true");
    seenByB = nextSignal(pageB, idA, "hand", false);
    await pageA.locator("body").press("h");
    await seenByB;
    await expect(handA).toHaveAttribute("aria-pressed", "false");

    // Reaction from the tray opened with R.
    seenByB = nextSignal(pageB, idA, "reaction", "heart");
    await pageA.keyboard.press("r");
    await pageA.getByRole("menuitem", { name: "Love it" }).click();
    await seenByB;
    await expect(pageB.locator(".meeting-reaction-chip").filter({ hasText: userA.username })).toBeVisible();

    // Reaction from the tray opened with the mouse.
    seenByB = nextSignal(pageB, idA, "reaction", "party");
    await pageA.getByTestId("meeting-react-toggle").click();
    await pageA.locator(".meeting-react-btn").nth(3).click();
    await seenByB;

    // Speaker view: L toggles, the button toggles back.
    const layoutA = pageA.getByTestId("meeting-layout-toggle");
    await expect(layoutA).toHaveAttribute("aria-label", "Switch to speaker view");
    await pageA.keyboard.press("l");
    await expect(layoutA).toHaveAttribute("aria-label", "Switch to grid view");
    await expect(pageA.getByTestId("meeting-stage")).toHaveAttribute("data-mode", "focus");
    await layoutA.click();
    await expect(layoutA).toHaveAttribute("aria-label", "Switch to speaker view");

    // People (P) lists both players.
    await pageA.keyboard.press("p");
    await expect(pageA.locator(".meeting-body")).toHaveAttribute("data-panel", "people");
    await expect(pageA.getByTestId("meeting-people")).toContainText(userA.username);
    await expect(pageA.getByTestId("meeting-people")).toContainText(userB.username);

    // Chat (C) focuses the input and delivers a line to B.
    await pageA.keyboard.press("c");
    await expect(pageA.locator(".meeting-body")).toHaveAttribute("data-panel", "chat");
    await expect(pageA.getByTestId("meeting-chat-input")).toBeFocused();
    const chatSeenByB = pageB.evaluate(() => {
      const hook = window.__testHook;
      if (!hook) throw new Error("E2E test hook missing on window (build with VITE_E2E_HOOK=1)");
      return hook.waitForEvent("meeting-chat", (p) => (p as { text: string }).text === "signals ok");
    });
    await pageA.keyboard.type("signals ok");
    await pageA.keyboard.press("Enter");
    await chatSeenByB;
    await pageB.getByTestId("meeting-chat-toggle").click();
    await expect(pageB.getByTestId("meeting-chat-list")).toContainText("signals ok");
  } finally {
    await contextA.close();
    await contextB.close();
  }
});
