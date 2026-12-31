import * as m from "@shared/i18n/messages.generated";
import { type NextKey, nextKeys, type PanelCommand, panelCommandId } from "@shared/keyboard";
import { DEFAULT_KEYMAP_SNAPSHOT, presetKeymap, resolveBindings } from "@shared/keymap";
import { TMUX_PREFIX } from "@shared/keyPresets";
import { DEFAULT_KEY_REMINDERS } from "@shared/keyReminders";
import { type KeySystem, PLATFORM_ATTRIBUTE } from "@shared/platform";
import type React from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterAll, afterEach, beforeAll, expect, onTestFinished, test } from "vitest";
import { userEvent } from "vitest/browser";
import { KeyHintBox } from "../../src/renderer/src/app/KeyHintBox";
import { KeyReminder } from "../../src/renderer/src/app/KeyReminder";
import { NextKeysHint } from "../../src/renderer/src/app/NextKeysHint";
import { PROMPT_NARROWED, PROMPT_SHIFTED } from "../../src/renderer/src/app/promptFoot";
import { PROMPT_MIN_WIDTH } from "../../src/renderer/src/app/promptGeometry";
import { useShellStore } from "../../src/renderer/src/app/store";
import { setInstalledKeymap } from "../../src/renderer/src/design/core/installedKeys";
import styles from "../../src/renderer/src/design/styles.css?inline";
import effects from "../../src/renderer/src/design/tokens/effects.css?inline";
import fonts from "../../src/renderer/src/design/tokens/fonts.css?inline";
import spacing from "../../src/renderer/src/design/tokens/spacing.css?inline";
import typography from "../../src/renderer/src/design/tokens/typography.css?inline";
import { speakLanguage } from "../../src/shared/i18n/load";
import { fakeBridge } from "./bridge";

/**
 * docs/keyboard.md, "Where a hint stands": with under 64 px free below the
 * message box, a key hint stands above the box, centred on it. Beside a left
 * rail that scrolls (outside request #2822) the box can narrow to clear the
 * right rail's headers and stand aside of the card's column (docs/renderer.md,
 * "Expanded panels beside the input"). The hint centres on it there too, no
 * wider than it, its words wrapping inside it, where the window's middle and
 * its words' width would put it over those headers, and the next keys keep
 * under the left rail lifted over that box, the rest a Tab away.
 */

/** The page a 1100 × 640 window leaves at 150% Size, in px. */
const PAGE = { width: 1100 / 1.5, height: 640 / 1.5 };
/** How far the box stood aside there, toward the left rail. */
const ASIDE_PX = -85.33;
/** The floor that window left under the box, which leaves the hint no room below it. */
const FLOOR_PX = 24;
const PROPERTIES = [
  "--prompt-floor",
  "--prompt-notices",
  "--prompt-height",
  PROMPT_SHIFTED,
  PROMPT_NARROWED,
];

const bridge = fakeBridge({
  "inf:keyboard:reminders": DEFAULT_KEY_REMINDERS,
  "inf:keyboard:next-hidden": { ok: true },
});
const tokens = document.createElement("style");
beforeAll(async () => {
  Object.defineProperty(window, "infinitary", { configurable: true, value: bridge.api });
  tokens.textContent = [fonts, spacing, typography, effects].join("\n");
  document.head.append(tokens);
  // Every face a hint draws in, loaded before any hint measures its words.
  const faces = ['12.5px "Space Grotesk"', '11px "Space Grotesk"', '500 12.5px "JetBrains Mono"'];
  await Promise.all(faces.map((face) => document.fonts.load(face, "Aäü ⌃B")));
});
afterAll(() => tokens.remove());

const drawn: { root: Root; nodes: HTMLElement[] }[] = [];
afterEach(() => {
  for (const { root, nodes } of drawn.splice(0)) {
    flushSync(() => root.unmount());
    for (const node of nodes) node.remove();
  }
  for (const name of PROPERTIES) document.documentElement.style.removeProperty(name);
  document.documentElement.removeAttribute(PLATFORM_ATTRIBUTE);
  useShellStore.setState({ cardColumnShift: 0 });
  // A newer install of the catalog's own keys: an older one would be refused.
  setInstalledKeymap({ ...DEFAULT_KEYMAP_SNAPSHOT, version: ++installs });
});
let installs = 0;

/** The key reminder's words for the sound button, as it showed in that window. */
const REMINDER = `${m.commandAmbientToggle()} ${m.shellKeyReminderHint()}`;

/**
 * Draws `hint` in that window's page, over a message box that stood aside and, with `narrowed`,
 * narrowed; with `reply`, the first mate's reply shows above the box.
 */
function draw(
  hint: React.ReactNode,
  cardShift: number,
  narrowed?: number,
  reply?: string,
): HTMLElement {
  const sheet = document.createElement("style");
  sheet.textContent = styles;
  // The box the hint reads its place from; the hint never measures it.
  const dock = document.createElement("div");
  dock.setAttribute("data-prompt-dock", "");
  if (reply !== undefined) {
    const pair = document.createElement("div");
    pair.setAttribute("data-last-turn-pair", "");
    const row = document.createElement("div");
    row.className = "row mate";
    row.textContent = reply;
    pair.append(row);
    dock.append(pair);
  }
  const overlay = document.createElement("div");
  overlay.style.cssText = `position: absolute; left: 0; top: 0; width: ${PAGE.width}px; height: ${PAGE.height}px;`;
  document.head.append(sheet);
  document.body.append(dock, overlay);
  const root = document.documentElement.style;
  root.setProperty("--prompt-floor", `${FLOOR_PX}px`);
  root.setProperty("--prompt-notices", "0px");
  root.setProperty("--prompt-height", "48px");
  root.setProperty(PROMPT_SHIFTED, `${ASIDE_PX}px`);
  if (narrowed !== undefined) root.setProperty(PROMPT_NARROWED, `${narrowed}px`);
  useShellStore.setState({ view: "home", cardColumnShift: cardShift });
  const reactRoot = createRoot(overlay);
  flushSync(() => reactRoot.render(hint));
  drawn.push({ root: reactRoot, nodes: [sheet, dock, overlay] });
  return overlay;
}

async function drawHint(cardShift: number, narrowed?: number): Promise<HTMLElement> {
  const overlay = draw(<KeyHintBox>{REMINDER}</KeyHintBox>, cardShift, narrowed);
  return above(overlay, "[data-key-hint-place]");
}

/** The hint `selector` finds once it stands above the box, in `place`. */
async function above(
  overlay: HTMLElement,
  selector: string,
  place: "line" | "words" = "line",
): Promise<HTMLElement> {
  await expect.poll(() => overlay.querySelector(selector)).not.toBeNull();
  const hint = overlay.querySelector<HTMLElement>(selector);
  if (!hint) throw new Error(`${selector} is not drawn`);
  await expect.poll(() => hint.getAttribute("data-key-hint-place")).toBe(place);
  return hint;
}

const middle = (node: HTMLElement) => {
  const box = node.getBoundingClientRect();
  return (box.left + box.right) / 2;
};

/** Where the narrowed box's columns run in that page. */
const NARROWED_BOX = {
  left: PAGE.width / 2 + ASIDE_PX - PROMPT_MIN_WIDTH / 2,
  right: PAGE.width / 2 + ASIDE_PX + PROMPT_MIN_WIDTH / 2,
};

/** The columns the hint's words are painted in: the outermost of their lines. */
function wordsSpan(hint: HTMLElement): { left: number; right: number } {
  const range = document.createRange();
  const walker = document.createTreeWalker(hint, NodeFilter.SHOW_TEXT);
  let left = Number.POSITIVE_INFINITY;
  let right = Number.NEGATIVE_INFINITY;
  for (let text = walker.nextNode(); text; text = walker.nextNode()) {
    range.selectNodeContents(text);
    for (const line of range.getClientRects()) {
      left = Math.min(left, line.left);
      right = Math.max(right, line.right);
    }
  }
  return { left, right };
}

/** The boxes `node`'s words and key caps are painted in, a line of words each. */
function paintedLines(node: HTMLElement): DOMRect[] {
  const range = document.createRange();
  range.selectNodeContents(node);
  return [...range.getClientRects()];
}

/** The tops of the lines `node`'s words are painted on. */
function lineTops(node: HTMLElement): number[] {
  return [...new Set(paintedLines(node).map((line) => Math.round(line.top)))];
}

/** The hint and every word it paints lie inside the narrowed box's columns. */
function expectInsideNarrowedBox(hint: HTMLElement): void {
  const box = hint.getBoundingClientRect();
  const words = wordsSpan(hint);
  expect(box.left).toBeGreaterThanOrEqual(NARROWED_BOX.left - 0.5);
  expect(box.right).toBeLessThanOrEqual(NARROWED_BOX.right + 0.5);
  expect(words.left).toBeGreaterThanOrEqual(NARROWED_BOX.left - 0.5);
  expect(words.right).toBeLessThanOrEqual(NARROWED_BOX.right + 0.5);
}

test("a key hint above the message box centres on it where the box stands aside", async () => {
  const hint = await drawHint(0);
  expect(middle(hint)).toBeCloseTo(PAGE.width / 2 + ASIDE_PX, 0);
});

test("the hint adds the box's stand aside to the card's column", async () => {
  const hint = await drawHint(40);
  expect(middle(hint)).toBeCloseTo(PAGE.width / 2 + 40 + ASIDE_PX, 0);
});

test("over a narrowed box the hint is no wider than the box, so it ends where the box does", async () => {
  const hint = await drawHint(0, PROMPT_MIN_WIDTH);
  const box = hint.getBoundingClientRect();
  expect(box.width).toBeLessThanOrEqual(PROMPT_MIN_WIDTH);
  expect(box.right).toBeLessThanOrEqual(NARROWED_BOX.right + 0.5);
});

test("a click's key reminder for a long command wraps its words inside a narrowed box", async () => {
  // The card view switch's command, whose words are among the longest a click reminds of.
  const overlay = draw(
    <>
      <button type="button" data-key-command="cards.view">
        {m.commandCardsView()}
      </button>
      <KeyReminder />
    </>,
    0,
    PROMPT_MIN_WIDTH,
  );
  const control = overlay.querySelector("button");
  if (!control) throw new Error("The control is not drawn");
  await userEvent.click(control);
  const hint = await above(overlay, "[data-key-reminder]");
  expect(hint.textContent).toContain(m.commandCardsView());
  expect(hint.textContent).toContain(m.shellKeyReminderHint());
  expectInsideNarrowedBox(hint);
});

/** The keys that may follow tmux's prefix on `system`, with `panels` installed beside the preset. */
function tmuxNextKeys(panels: readonly PanelCommand[] = [], system: KeySystem = "mac"): NextKey[] {
  const bindings = resolveBindings(presetKeymap("tmux"), panels, system);
  const prefix = { ...TMUX_PREFIX, code: "KeyB", meta: false, alt: false, shift: false };
  const press = { ...prefix, ctrl: true, composing: false, repeat: false };
  return nextKeys(press, {}, bindings, panels);
}

let waits = 0;
/** The main process starts a wait for `next`, numbered as it numbers each wait. */
function startWait(next: NextKey[]): number {
  const wait = ++waits;
  bridge.push("inf:keyboard:next", { next, wait });
  return wait;
}

test("the next keys after tmux's prefix wrap their words inside a narrowed box", async () => {
  const next = tmuxNextKeys();
  expect(next.length).toBeGreaterThan(1);
  const overlay = draw(<NextKeysHint />, 0, PROMPT_MIN_WIDTH);
  startWait(next);
  const hint = await above(overlay, "[data-next-keys]");
  expectInsideNarrowedBox(hint);
});

/** Where a left rail lifted over the box ends in that page, by the stylesheet's own rule. */
function liftedRailEnd(): number {
  const rail = document.createElement("div");
  rail.setAttribute("data-rail", "left");
  rail.setAttribute("data-rail-lifted", "");
  // A rail with no panel shown keeps no bands at all.
  const panel = document.createElement("section");
  panel.setAttribute("data-side-panel", "");
  rail.append(panel);
  document.body.append(rail);
  const end = PAGE.height - Number.parseFloat(getComputedStyle(rail).marginBottom);
  rail.remove();
  return end;
}

const shownKeys = (hint: HTMLElement) =>
  [...hint.querySelectorAll("[data-next-key]")].map((key) => key.getAttribute("data-next-key"));

/** Tab in wait `wait`, which the main process took for the next keys: the strip shows its next page. */
async function showMore(hint: HTMLElement, wait: number): Promise<void> {
  const page = shownKeys(hint);
  bridge.push("inf:keyboard:next-more", { wait });
  await expect.poll(() => shownKeys(hint)).not.toEqual(page);
}

// The captain's choice on the review of outside request #2822: the narrowed list
// keeps to the room above the box, and every key stays reachable by the keyboard.
test("the next keys after tmux's prefix stay under a left rail lifted over a narrowed box, Tab showing the rest", async () => {
  const next = tmuxNextKeys();
  const overlay = draw(<NextKeysHint />, 0, PROMPT_MIN_WIDTH);
  const wait = startWait(next);
  const hint = await above(overlay, "[data-next-keys]");
  // A Tab the main process took in an earlier wait shows nothing in this one.
  const first = shownKeys(hint);
  flushSync(() => bridge.push("inf:keyboard:next-more", { wait: wait - 1 }));
  expect(shownKeys(hint)).toEqual(first);
  const railEnd = liftedRailEnd();
  const pages: (string | null)[][] = [];
  for (let page = shownKeys(hint); pages.length <= next.length; page = shownKeys(hint)) {
    expect(hint.getBoundingClientRect().top).toBeGreaterThanOrEqual(railEnd - 0.5);
    expect(hint.scrollHeight).toBeLessThanOrEqual(hint.clientHeight);
    expectInsideNarrowedBox(hint);
    expect(hint.querySelector("[data-next-keys-more]")).not.toBeNull();
    pages.push(page);
    if (pages.flat().length >= next.length) break;
    await showMore(hint, wait);
  }
  expect(pages.length).toBeGreaterThan(1);
  expect(pages.flat()).toEqual(next.map(({ id }) => id));
  // The main process takes Tab for them only while the strip says it leaves keys out.
  expect(bridge.requests("inf:keyboard:next-hidden").at(-1)).toEqual([wait, true]);
  // After the last page, the first again.
  await showMore(hint, wait);
  expect(shownKeys(hint)).toEqual(pages[0]);
});

/** A panel's command whose name, within the 60 letters a manifest allows, has no break of its own. */
const UNBROKEN: PanelCommand = {
  id: panelCommandId("umfragen", "aktualisieren"),
  label: "Kundenzufriedenheitsumfrageergebnisübersichtsaktualisierung",
  panel: "Umfragen",
  keys: [{ key: "b", ctrl: true, second: { key: "u" } }],
};

/**
 * A panel's command with the longest name a manifest allows, in full-width letters, and a
 * second key holding every modifier a Ctrl desktop lets a shortcut hold. A manifest writes
 * keys as a Mac does: on a Ctrl desktop ⌘B is the tmux prefix, Ctrl+B.
 */
const WIDE: PanelCommand = {
  id: panelCommandId("umfragen", "houkoku"),
  label:
    "顧客満足度調査の回答結果一覧を最新の集計値で更新し担当者全員へ通知したうえで週次報告書の下書きを自動的に作成する処理です",
  panel: "Umfragen",
  keys: [{ key: "b", meta: true, second: { key: "F12", meta: true, alt: true, shift: true } }],
};

function install(command: PanelCommand, system: KeySystem = "mac"): void {
  const panels = [command];
  const saved = presetKeymap("tmux");
  setInstalledKeymap({
    ...DEFAULT_KEYMAP_SNAPSHOT,
    version: ++installs,
    saved,
    bindings: resolveBindings(saved, panels, system),
    panels,
  });
}

test("a click's key reminder breaks a panel command's unbroken name inside a narrowed box", async () => {
  install(UNBROKEN);
  const overlay = draw(
    <>
      <button type="button" data-key-command={UNBROKEN.id}>
        {UNBROKEN.label}
      </button>
      <KeyReminder />
    </>,
    0,
    PROMPT_MIN_WIDTH,
  );
  const control = overlay.querySelector("button");
  if (!control) throw new Error("The control is not drawn");
  await userEvent.click(control);
  const hint = await above(overlay, "[data-key-reminder]");
  expect(hint.textContent).toContain(UNBROKEN.label);
  expectInsideNarrowedBox(hint);
  // Only the name that cannot fit breaks: its two-step key keeps to one line.
  const key = hint.querySelector("kbd");
  if (!key) throw new Error("The key is not drawn");
  expect(key.textContent).toContain(" ");
  expect(lineTops(key)).toHaveLength(1);
});

/** Tab in wait `wait` until its strip shows command `id`, one of `total` keys. */
async function showUntil(hint: HTMLElement, wait: number, id: string, total: number) {
  for (let shown = 0; !hint.querySelector(`[data-next-key="${id}"]`); shown++) {
    expect(shown).toBeLessThan(total);
    await showMore(hint, wait);
  }
}

// Outside request #2822, on review: with the first mate's reply showing, the strip stands
// higher over the box and has the least room, yet a page holding one long name keeps it whole.
test.each([
  { desktop: "a Mac", platform: "darwin", system: "mac" as const, command: UNBROKEN, key: "U" },
  {
    desktop: "a Ctrl desktop",
    platform: "linux",
    system: "ctrl" as const,
    command: WIDE,
    key: "Ctrl+Alt+Shift+F12",
  },
])(
  "with a reply showing on $desktop, a page holding one long name keeps the first key, the name, its key and More inside the strip under the left rail",
  async ({ platform, system, command, key: drawn }) => {
    document.documentElement.setAttribute(PLATFORM_ATTRIBUTE, platform);
    install(command, system);
    const next = tmuxNextKeys([command], system);
    expect(next.map(({ id }) => id)).toContain(command.id);
    const overlay = draw(<NextKeysHint />, 0, PROMPT_MIN_WIDTH, "The rail scrolls now.");
    const wait = startWait(next);
    const hint = await above(overlay, "[data-next-keys]", "words");
    await showUntil(hint, wait, command.id, next.length);
    expect(shownKeys(hint)).toEqual([command.id]);
    expect(hint.textContent).toContain(command.label);
    expect(hint.querySelector("[data-next-keys-more]")).not.toBeNull();
    expect(hint.getBoundingClientRect().top).toBeGreaterThanOrEqual(liftedRailEnd() - 0.5);
    expectInsideNarrowedBox(hint);
    // Every line the page paints, keys and words alike, lies inside the strip's edges, none cut
    // by them, and each key stays whole on one line.
    const inside = hint.getBoundingClientRect().top + hint.clientTop;
    for (const line of paintedLines(hint)) {
      expect(line.top).toBeGreaterThanOrEqual(inside - 0.5);
      expect(line.bottom).toBeLessThanOrEqual(inside + hint.clientHeight + 0.5);
    }
    const keys = [...hint.querySelectorAll<HTMLElement>("kbd")];
    expect(keys.map((key) => key.textContent)).toContain(drawn);
    for (const key of keys) expect(lineTops(key)).toHaveLength(1);
    // The page tells the main process it leaves keys out, so Tab shows the next of them.
    expect(bridge.requests("inf:keyboard:next-hidden").at(-1)).toEqual([wait, true]);
    await showMore(hint, wait);
    expect(shownKeys(hint)).not.toContain(command.id);
  },
);

// Outside request #2822, on review: the bound and its pages are for a narrowed box alone.
test("over a box that is not narrowed the next keys show whole, with no More, and leave Tab alone", async () => {
  const next = tmuxNextKeys();
  const overlay = draw(<NextKeysHint />, 0);
  const wait = startWait(next);
  const hint = await above(overlay, "[data-next-keys]");
  await expect
    .poll(() => bridge.requests("inf:keyboard:next-hidden").at(-1))
    .toEqual([wait, false]);
  expect(shownKeys(hint)).toEqual(next.map(({ id }) => id));
  expect(hint.querySelector("[data-next-keys-more]")).toBeNull();
  expect(hint.scrollHeight).toBeLessThanOrEqual(hint.clientHeight);
});

test("once the box stops being narrowed, a strip on a later page shows every key again and gives Tab back", async () => {
  const next = tmuxNextKeys();
  const overlay = draw(<NextKeysHint />, 0, PROMPT_MIN_WIDTH);
  const wait = startWait(next);
  const hint = await above(overlay, "[data-next-keys]");
  await showMore(hint, wait);
  expect(shownKeys(hint)).not.toContain(next[0]?.id);
  expect(bridge.requests("inf:keyboard:next-hidden").at(-1)).toEqual([wait, true]);
  document.documentElement.style.removeProperty(PROMPT_NARROWED);
  await expect.poll(() => shownKeys(hint)).toEqual(next.map(({ id }) => id));
  expect(hint.querySelector("[data-next-keys-more]")).toBeNull();
  expect(bridge.requests("inf:keyboard:next-hidden").at(-1)).toEqual([wait, false]);
});

/**
 * WIDE's name after a longer second key: in French, whose words for the first key and More run
 * long, the name takes more lines than the strip holds there even with More beside the first key.
 */
const WIDEST: PanelCommand = {
  ...WIDE,
  id: panelCommandId("umfragen", "entwurf"),
  keys: [{ key: "b", meta: true, second: { key: "-", meta: true, alt: true, shift: true } }],
};

// The captain's choice on the review of outside request #2822: where a page cannot hold a name
// whole, its end gives way to an ellipsis, and Tab still goes straight on to the next key.
test("with a reply showing in French on a Ctrl desktop, a name the page cannot hold ends in an ellipsis inside the strip, its key and More whole", async () => {
  await speakLanguage("fr");
  onTestFinished(() => speakLanguage("en"));
  document.documentElement.setAttribute(PLATFORM_ATTRIBUTE, "linux");
  install(WIDEST, "ctrl");
  const next = tmuxNextKeys([WIDEST], "ctrl");
  const overlay = draw(<NextKeysHint />, 0, PROMPT_MIN_WIDTH, "The rail scrolls now.");
  const wait = startWait(next);
  const hint = await above(overlay, "[data-next-keys]", "words");
  await showUntil(hint, wait, WIDEST.id, next.length);
  expect(shownKeys(hint)).toEqual([WIDEST.id]);
  const paragraph = hint.querySelector(`[data-next-key="${WIDEST.id}"]`)?.parentElement;
  if (!paragraph) throw new Error("The page's paragraph is not drawn");
  // The paragraph keeps the lines the strip holds and cuts its name short at their end, where
  // the ellipsis stands, so the strip itself cuts nothing; the words keep the whole name.
  await expect.poll(() => hint.scrollHeight).toBeLessThanOrEqual(hint.clientHeight);
  expect(paragraph.scrollHeight).toBeGreaterThan(paragraph.clientHeight);
  const end = paragraph.getBoundingClientRect().bottom;
  expect(end).toBeLessThanOrEqual(
    hint.getBoundingClientRect().top + hint.clientTop + hint.clientHeight + 0.5,
  );
  for (const line of paintedLines(paragraph)) {
    if (line.top < end) expect(line.bottom).toBeLessThanOrEqual(end + 0.5);
  }
  expect(hint.textContent).toContain(WIDEST.label);
  // The first key, More and the command's whole key stand on those lines, each on one line.
  const keys = [...hint.querySelectorAll<HTMLElement>("kbd")];
  expect(keys.map((key) => key.textContent)).toEqual(["Ctrl+B", "Tab", "Ctrl+Alt+Shift+Minus"]);
  for (const key of keys) {
    expect(lineTops(key)).toHaveLength(1);
    expect(key.getBoundingClientRect().bottom).toBeLessThanOrEqual(end + 0.5);
  }
  expect(hint.getBoundingClientRect().top).toBeGreaterThanOrEqual(liftedRailEnd() - 0.5);
  expectInsideNarrowedBox(hint);
  expect(bridge.requests("inf:keyboard:next-hidden").at(-1)).toEqual([wait, true]);
  await showMore(hint, wait);
  expect(shownKeys(hint)).not.toContain(WIDEST.id);
});
