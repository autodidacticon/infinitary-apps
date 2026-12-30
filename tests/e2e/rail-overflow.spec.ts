import { expect, type Locator, type Page, test } from "@playwright/test";
import { panelSlot } from "@shared/panelArrangement";
import type { PanelMountState } from "@shared/personal/mounts";
import { surfaceWord } from "../../src/core/personal/panelMounts";
import { scratchDir } from "../helpers/scratchDirs";
import { askFirstmate } from "./lastTurn";
import { type LaunchedApp, launchApp } from "./launch";
import { expectClearOf, resizeWindow } from "./layout";
import { movePanelTo } from "./panelLayout";
import { seedClockPanels } from "./personalFixtures";
import { promptInput } from "./prompt";
import { latestContext } from "./providerRequest";
import { focusOn, pressKey, pressWindowKey } from "./windowKeys";

const cities = [
  { title: "Tokyo", zone: "Asia/Tokyo" },
  { title: "London", zone: "Europe/London" },
  { title: "Paris", zone: "Europe/Paris" },
  { title: "Sydney", zone: "Australia/Sydney" },
  { title: "New York", zone: "America/New_York" },
];

/**
 * A rail folds its panels for room only where the message box reaches into
 * its columns (outside request #2822): a window under 1,192px wide at 100%
 * (docs/renderer.md, "Expanded panels beside the input"). Any other rail
 * scrolls, as the last journey here shows.
 */
const BESIDE = 1100;

/** Whether `panel` lies whole in the room its rail shows, between its padding bands. */
function inView(panel: Locator): Promise<boolean> {
  return panel.evaluate((node) => {
    const rail = node.parentElement;
    if (!rail) return false;
    const style = getComputedStyle(rail);
    const box = rail.getBoundingClientRect();
    const at = node.getBoundingClientRect();
    return (
      at.top >= box.top + Number.parseFloat(style.paddingTop) - 1 &&
      at.bottom <= box.bottom - Number.parseFloat(style.paddingBottom) + 1
    );
  });
}

/** What the rail draws each clock as: gathered into More, folded to its header, or drawn. */
async function drawnAs(page: Page): Promise<Record<string, PanelMountState>> {
  return Object.fromEntries(
    await page
      .locator('[data-side-panel^="clock-"]')
      .evaluateAll((nodes) =>
        nodes.map((node) => [
          node.getAttribute("data-side-panel") ?? "",
          (node as HTMLElement).hidden
            ? "gathered"
            : node.hasAttribute("data-side-panel-folded")
              ? "folded"
              : "drawn",
        ]),
      ),
  ) as Record<string, PanelMountState>;
}

/**
 * INF-609, accepted direction B and write-move: five genuine personal clock
 * fixtures dock, fold beside the message box, remain reachable by keys
 * through More, and restore.
 * Data: the existing clock skill fixture with five real cities/time zones.
 * Completion: body/header reachability, the More count, saved order after a
 * relaunch and a taller window showing every body. Platform: hermetic hidden
 * Electron with resizable content, no external account or native focus.
 * Shared resources: none beyond the default serial desktop lane.
 */
test("crowded rails beside the message box fold, own expand pins, and a More pick survives relaunch on either rail", async () => {
  const userDataDir = scratchDir("infinitary-rail-room-");
  seedClockPanels(userDataDir, cities);
  let launched: LaunchedApp = await launchApp({ userDataDir, withMockProvider: true });
  try {
    const { page, app } = launched;
    await expect(page.locator('[data-side-panel^="clock-"]')).toHaveCount(cities.length, {
      timeout: 30_000,
    });
    await page.evaluate(() =>
      window.infinitary.settings.setLayout({
        collapsedPanels: {},
        hiddenPanels: { activity: true, now: true },
        placements: {},
      }),
    );
    // The five-panel rule needs a window below the desktop's normal minimum.
    // Only this disposable window changes its minimum; production is untouched.
    await app.evaluate(({ BrowserWindow }) => {
      for (const win of BrowserWindow.getAllWindows()) win.setMinimumSize(0, 0);
    });
    await resizeWindow(app, page, { width: BESIDE, height: 700 });
    const sydney = page.locator('[data-side-panel="clock-3"]');
    await expect(sydney.locator("[data-side-panel-body]")).toBeHidden();
    await pressKey(sydney.getByRole("button", { name: /Expand/ }), "Enter");
    await expect(sydney.locator("[data-side-panel-body]")).toBeVisible();
    const pinned = await page.evaluate(() => window.infinitary.settings.getLayout());
    expect(pinned.collapsedPanels["clock-3"]).toBe(false);
    await resizeWindow(app, page, { width: BESIDE, height: 320 });
    const more = page.locator('[data-rail="left"] [data-rail-more]');
    await expect(more).toBeVisible();
    // The rail ended above the message box at the taller size and passes
    // through drawing headers only. Here every panel folds even down to the
    // window's bottom, so nothing holds either, and the rail's padding eases
    // back to its foot, gathering fewer headers as it goes. Its count is read
    // once that has ended and the rail measured the room it rests in, a
    // ResizeObserver callback and then the frame its measure waits for.
    await expect
      .poll(() =>
        page.locator('[data-rail="left"]').evaluate((rail) => ({
          lifted: rail.hasAttribute("data-rail-lifted"),
          headersOnly: rail.hasAttribute("data-rail-headers-only"),
          easing: rail.getAnimations().length > 0,
        })),
      )
      .toEqual({ lifted: false, headersOnly: false, easing: false });
    await page.evaluate(
      () =>
        new Promise<void>((done) =>
          requestAnimationFrame(() => requestAnimationFrame(() => done())),
        ),
    );
    const hiddenIds = await page
      .locator('[data-side-panel^="clock-"][hidden]')
      .evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-side-panel")));
    expect(hiddenIds.length).toBeGreaterThanOrEqual(2);
    await expect(more.getByRole("button")).toContainText(String(hiddenIds.length));
    await focusOn(more.getByRole("button"));
    await pressWindowKey(app, "F6");
    await expect(promptInput(page)).toBeFocused();
    await pressWindowKey(app, "F6", ["shift"]);
    await expect(more.getByRole("button")).toBeFocused();
    await pressKey(more.getByRole("button"), "Enter");
    await pressKey(page.getByRole("menu").getByRole("menuitem").first(), "ArrowDown");
    await expect(page.getByRole("menu").getByRole("menuitem").nth(1)).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(more.getByRole("button")).toBeFocused();
    const beforePick = await page.evaluate(() => window.infinitary.settings.getLayout());
    expect(beforePick).toEqual(pinned); // Room never writes personal collapse/hide.
    await pressKey(more.getByRole("button"), "Enter");
    const menu = page.getByRole("menu");
    await expectClearOf(page, menu);
    await expect(menu.getByRole("menuitem")).toHaveCount(hiddenIds.length);
    const chosen = hiddenIds[0];
    if (!chosen) throw new Error("No hidden clock to choose");
    const chosenIndex = Number(chosen.slice("clock-".length));
    const city = cities[chosenIndex];
    if (!city) throw new Error("Unknown fixture clock");
    await pressKey(menu.getByRole("menuitem", { name: city.title, exact: true }), "Enter");
    await expect(page.locator(`[data-side-panel="${chosen}"]`)).toBeVisible();
    // INF-2344, captain: "Yes, to the end of its slot, saved in the layout
    // where you can see it." The pick is saved, and the panel sits at its
    // slot's end at the window's edge.
    const picked = async (on: typeof page) => {
      const layout = await on.evaluate(() => window.infinitary.settings.getLayout());
      const at = layout.arrangement && panelSlot(layout.arrangement, chosen);
      const ids = at && layout.arrangement ? layout.arrangement[at.slot.x][at.slot.y] : [];
      return {
        morePick: layout.morePick,
        atEdge: at?.slot.y === "top" ? ids[0] === chosen : ids[ids.length - 1] === chosen,
      };
    };
    await expect.poll(() => picked(page)).toEqual({ morePick: chosen, atEdge: true });
    await launched.close();
    launched = await launchApp({ userDataDir, withMockProvider: true });
    const restarted = launched.page;
    expect(await picked(restarted)).toEqual({ morePick: chosen, atEdge: true });
    await resizeWindow(launched.app, restarted, { width: BESIDE, height: 1000 });
    await expect(restarted.locator("[data-rail-more]")).toHaveCount(0);
    for (const index of cities.keys())
      await expect(
        restarted.locator(`[data-side-panel="clock-${index}"] [data-side-panel-body]`),
      ).toBeVisible();
    // Move the same panels to the opposite rail through its real layout owner.
    for (const index of cities.keys())
      await movePanelTo(restarted, `clock-${index}`, {
        x: "right",
        y: index === 4 ? "bottom" : "top",
      });
    await launched.app.evaluate(({ BrowserWindow }) => {
      for (const win of BrowserWindow.getAllWindows()) win.setMinimumSize(0, 0);
    });
    await resizeWindow(launched.app, restarted, { width: BESIDE, height: 320 });
    await expect(restarted.locator('[data-rail="right"] [data-rail-more]')).toBeVisible();
    await resizeWindow(launched.app, restarted, { width: BESIDE, height: 1000 });
    for (const index of cities.keys())
      await expect(
        restarted.locator(
          `[data-rail="right"] [data-side-panel="clock-${index}"] [data-side-panel-body]`,
        ),
      ).toBeVisible();
  } finally {
    await launched.close();
  }
});

/**
 * INF-21578: with every panel of a full rail beside the message box already
 * expanded by hand, the expand press on a folded one opens it and another
 * folds in its place, and a relaunch keeps that. Data: the same five clock fixtures, one of them
 * collapsed by hand. Completion: which bodies the rail draws after each press
 * and after the relaunch. Platform: hermetic hidden Electron with resizable
 * content. Shared resources: none beyond the default serial desktop lane.
 */
test("expanding a panel on a full rail opens it when every other one was expanded by hand", async () => {
  const userDataDir = scratchDir("infinitary-rail-room-expand-");
  seedClockPanels(userDataDir, cities);
  let launched: LaunchedApp = await launchApp({ userDataDir, withMockProvider: true });
  const body = (id: string) =>
    launched.page.locator(`[data-side-panel="${id}"] [data-side-panel-body]`);
  const expand = (id: string) =>
    pressKey(
      launched.page.locator(`[data-side-panel="${id}"]`).getByRole("button", { name: /Expand/ }),
      "Enter",
    );
  const shorten = async () => {
    // As in the journey above, only this disposable window drops its minimum.
    await launched.app.evaluate(({ BrowserWindow }) => {
      for (const win of BrowserWindow.getAllWindows()) win.setMinimumSize(0, 0);
    });
    await resizeWindow(launched.app, launched.page, { width: BESIDE, height: 700 });
  };
  try {
    await expect(launched.page.locator('[data-side-panel^="clock-"]')).toHaveCount(cities.length, {
      timeout: 30_000,
    });
    await launched.page.evaluate(() =>
      window.infinitary.settings.setLayout({
        collapsedPanels: {
          "clock-3": false,
          "clock-2": true,
          "clock-1": false,
          "clock-0": false,
          "clock-4": false,
        },
        hiddenPanels: { activity: true, now: true },
        placements: {},
      }),
    );
    await shorten();
    await expect(body("clock-0")).toBeVisible();
    await expect(body("clock-3")).toBeHidden();
    // Folded for room, its saved choice already "expanded".
    await expand("clock-3");
    await expect(body("clock-3")).toBeVisible();
    await expect(launched.page.locator("[data-side-panel-folded]")).not.toHaveCount(0);
    // Collapsed by hand: its press is the newer one.
    await expand("clock-2");
    await expect(body("clock-2")).toBeVisible();
    await expand("clock-3");
    await expect(body("clock-3")).toBeVisible();
    await launched.close();
    launched = await launchApp({ userDataDir, withMockProvider: true });
    await shorten();
    await expect(launched.page.locator("[data-side-panel-folded]")).not.toHaveCount(0);
    await expect(body("clock-3")).toBeVisible();
  } finally {
    await launched.close();
  }
});

/**
 * INF-711: the first mate's surfaces list says which panels a short rail
 * beside the message box folded to their headers and which it gathered into
 * its More row, read from the window's own measure, so it never calls a
 * panel drawn whose body is out of sight; on a rail that scrolls instead
 * (outside request #2822) every panel is drawn. Data: the same five clock
 * fixtures. Completion: the first mate's next turn carries the window's
 * answer for each clock, set against what the rail draws at that moment. Platform: hermetic hidden
 * Electron with resizable content and the mock provider. Shared resources:
 * none beyond the default serial desktop lane.
 */
test("the first mate hears which panels a short rail folded for room, gathered into More or drew while scrolling", async () => {
  const userDataDir = scratchDir("infinitary-rail-room-said-");
  seedClockPanels(userDataDir, cities);
  const launched = await launchApp({ userDataDir, withMockProvider: true });
  try {
    const { page, app, mockProvider } = launched;
    if (!mockProvider) throw new Error("The journey needs the mock provider");
    await expect(page.locator('[data-side-panel^="clock-"]')).toHaveCount(cities.length, {
      timeout: 30_000,
    });
    await page.evaluate(() =>
      window.infinitary.settings.setLayout({
        collapsedPanels: {},
        hiddenPanels: { activity: true, now: true },
        placements: {},
      }),
    );
    // As in the journey above, only this disposable window drops its minimum.
    await app.evaluate(({ BrowserWindow }) => {
      for (const win of BrowserWindow.getAllWindows()) win.setMinimumSize(0, 0);
    });
    // What the first mate hears of each clock, beside what the rail drew
    // just before and while it was asked.
    const hears = async (question: string) => {
      const onRail = await drawnAs(page);
      const before = mockProvider.requestBodies().length;
      await askFirstmate(page, question);
      const context = latestContext(mockProvider.requestBodies()[before] ?? "") as
        | { surfaces?: { panels?: { id: string; state: string }[] } }
        | undefined;
      const said = Object.fromEntries(
        (context?.surfaces?.panels ?? [])
          .filter((panel) => panel.id.startsWith("clock-"))
          .map((panel) => [panel.id, panel.state]),
      );
      expect(await drawnAs(page)).toEqual(onRail);
      expect(said).toEqual(
        Object.fromEntries(
          Object.entries(onRail).map(([id, state]) => [
            id,
            surfaceWord({ id, kind: "personal", version: null, state, rail: "left", why: null }),
          ]),
        ),
      );
      return onRail;
    };
    await resizeWindow(app, page, { width: BESIDE, height: 320 });
    await expect(page.locator('[data-rail="left"] [data-rail-more]')).toBeVisible();
    const beside = await hears("Where are my clocks?");
    expect(Object.values(beside)).toContain("gathered");
    expect(Object.values(beside)).toContain("folded");

    await resizeWindow(app, page, { width: 1280, height: 320 });
    await expect(page.locator('[data-rail="left"]')).toHaveAttribute("data-rail-scrolls", "");
    const scrolling = await hears("And now?");
    expect(Object.values(scrolling)).toEqual(cities.map(() => "drawn"));
  } finally {
    await launched.close();
  }
});

/**
 * Outside request #2822: a rail the message box does not reach scrolls to
 * the panels it cannot fit, each open one keeping its four-row minimum or
 * all of its page when that is shorter, instead of folding them to their
 * headers. Data: the same five clock fixtures. Completion: no clock folded
 * or gathered, each showing its whole page; the lowest clock brought into
 * the rail's room by ⇧F6 from the message box and by the wheel; and the
 * rail no longer scrolling once a taller window fits every panel, and
 * scrolling again when it is short. Platform: hermetic hidden Electron with
 * resizable content. Shared resources: none beyond the default serial
 * desktop lane.
 */
test("a rail the message box does not reach scrolls to every open panel instead of folding them", async () => {
  const userDataDir = scratchDir("infinitary-rail-room-scrolls-");
  seedClockPanels(userDataDir, cities);
  const launched = await launchApp({ userDataDir, withMockProvider: true });
  try {
    const { page, app } = launched;
    await expect(page.locator('[data-side-panel^="clock-"]')).toHaveCount(cities.length, {
      timeout: 30_000,
    });
    await page.evaluate(() =>
      window.infinitary.settings.setLayout({
        collapsedPanels: {},
        hiddenPanels: { activity: true, now: true },
        placements: {},
      }),
    );
    // As in the first journey, only this disposable window drops its minimum.
    await app.evaluate(({ BrowserWindow }) => {
      for (const win of BrowserWindow.getAllWindows()) win.setMinimumSize(0, 0);
    });
    await resizeWindow(app, page, { width: 1280, height: 500 });
    const rail = page.locator('[data-rail="left"]');
    await expect(rail).toHaveAttribute("data-rail-scrolls", "");
    expect(Object.values(await drawnAs(page))).toEqual(cities.map(() => "drawn"));
    await expect(rail.locator("[data-rail-more]")).toHaveCount(0);
    for (const body of await rail.locator("[data-side-panel-body]").all())
      expect(await body.evaluate((node) => node.scrollHeight - node.clientHeight)).toBe(0);

    const tokyo = page.locator('[data-side-panel="clock-0"]');
    const newYork = page.locator('[data-side-panel="clock-4"]');
    expect(await inView(tokyo)).toBe(true);
    expect(await inView(newYork)).toBe(false);
    // ⇧F6 from the message box goes to the rail's last panel and shows it.
    await focusOn(promptInput(page));
    await pressWindowKey(app, "F6", ["shift"]);
    await expect
      .poll(() => newYork.evaluate((node) => node.contains(document.activeElement)))
      .toBe(true);
    await expect.poll(() => inView(newYork)).toBe(true);
    // F6 on round to the first panel shows it again, and the wheel over a
    // panel scrolls back down to the last.
    await pressWindowKey(app, "F6");
    await pressWindowKey(app, "F6");
    await expect
      .poll(() => tokyo.evaluate((node) => node.contains(document.activeElement)))
      .toBe(true);
    await expect.poll(() => inView(tokyo)).toBe(true);
    expect(await inView(newYork)).toBe(false);
    const header = await tokyo.locator("header").boundingBox();
    if (!header) throw new Error("Tokyo's header is not drawn");
    await page.mouse.move(header.x + header.width / 2, header.y + header.height / 2);
    await page.mouse.wheel(0, 2000);
    await expect.poll(() => inView(newYork)).toBe(true);

    // Room for every panel's four rows: nothing scrolls, and all of it shows.
    await resizeWindow(app, page, { width: 1280, height: 1000 });
    await expect(rail).not.toHaveAttribute("data-rail-scrolls", "");
    for (const index of cities.keys())
      expect(await inView(page.locator(`[data-side-panel="clock-${index}"]`))).toBe(true);
    await resizeWindow(app, page, { width: 1280, height: 500 });
    await expect(rail).toHaveAttribute("data-rail-scrolls", "");
  } finally {
    await launched.close();
  }
});
