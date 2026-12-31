import * as m from "@shared/i18n/messages.generated";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, test } from "vitest";
import { KeyHintBox } from "../../src/renderer/src/app/KeyHintBox";
import { PROMPT_NARROWED, PROMPT_SHIFTED } from "../../src/renderer/src/app/promptFoot";
import { PROMPT_MIN_WIDTH } from "../../src/renderer/src/app/promptGeometry";
import { useShellStore } from "../../src/renderer/src/app/store";
import styles from "../../src/renderer/src/design/styles.css?inline";

/**
 * docs/keyboard.md, "Where a hint stands": with under 64 px free below the
 * message box, a key hint stands above the box, centred on it. Beside a left
 * rail that scrolls (outside request #2822) the box can narrow to clear the
 * right rail's headers and stand aside of the card's column (docs/renderer.md,
 * "Expanded panels beside the input"). The hint centres on it there too, no
 * wider than it, where the window's middle and its words' width would put it
 * over those headers.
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

const drawn: { root: Root; nodes: HTMLElement[] }[] = [];
afterEach(() => {
  for (const { root, nodes } of drawn.splice(0)) {
    flushSync(() => root.unmount());
    for (const node of nodes) node.remove();
  }
  for (const name of PROPERTIES) document.documentElement.style.removeProperty(name);
  useShellStore.setState({ cardColumnShift: 0 });
});

/** The key reminder's words for the sound button, as it showed in that window. */
const REMINDER = `${m.commandAmbientToggle()} ${m.shellKeyReminderHint()}`;

async function drawHint(cardShift: number, narrowed?: number): Promise<HTMLElement> {
  const sheet = document.createElement("style");
  sheet.textContent = styles;
  // The box the hint reads its place from; the hint never measures it.
  const dock = document.createElement("div");
  dock.setAttribute("data-prompt-dock", "");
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
  flushSync(() => reactRoot.render(<KeyHintBox>{REMINDER}</KeyHintBox>));
  drawn.push({ root: reactRoot, nodes: [sheet, dock, overlay] });
  const hint = overlay.querySelector<HTMLElement>("[data-key-hint-place]");
  if (!hint) throw new Error("The key hint is not drawn");
  await expect.poll(() => hint.getAttribute("data-key-hint-place")).toBe("line");
  return hint;
}

const middle = (node: HTMLElement) => {
  const box = node.getBoundingClientRect();
  return (box.left + box.right) / 2;
};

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
  expect(box.right).toBeLessThanOrEqual(PAGE.width / 2 + ASIDE_PX + PROMPT_MIN_WIDTH / 2 + 0.5);
});
