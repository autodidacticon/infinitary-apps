import * as m from "@shared/i18n/messages.generated";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, test } from "vitest";
import { KeyHintBox } from "../../src/renderer/src/app/KeyHintBox";
import { PROMPT_SHIFTED } from "../../src/renderer/src/app/promptFoot";
import { useShellStore } from "../../src/renderer/src/app/store";
import styles from "../../src/renderer/src/design/styles.css?inline";

/**
 * docs/keyboard.md, "Where a hint stands": with under 64 px free below the
 * message box, a key hint stands above the box, centred on it. Beside a left
 * rail that scrolls (outside request #2822) the narrowed box can stand aside
 * of the card's column (`--prompt-shifted`, docs/renderer.md, "Expanded
 * panels beside the input"), and the hint centres on it there too, where the
 * window's middle would put it over the other rail's headers.
 */

/** How far the box stood aside, toward the left rail, in a 1100 × 640 window at 150% Size. */
const ASIDE_PX = -85.33;
/** The floor that window left under the box, which leaves the hint no room below it. */
const FLOOR_PX = 24;
const PROPERTIES = ["--prompt-floor", "--prompt-notices", "--prompt-height", PROMPT_SHIFTED];

const drawn: { root: Root; nodes: HTMLElement[] }[] = [];
afterEach(() => {
  for (const { root, nodes } of drawn.splice(0)) {
    flushSync(() => root.unmount());
    for (const node of nodes) node.remove();
  }
  for (const name of PROPERTIES) document.documentElement.style.removeProperty(name);
  useShellStore.setState({ cardColumnShift: 0 });
});

function drawHint(cardShift: number): HTMLElement {
  const sheet = document.createElement("style");
  sheet.textContent = styles;
  // The box the hint reads its place from; the hint never measures it.
  const dock = document.createElement("div");
  dock.setAttribute("data-prompt-dock", "");
  const overlay = document.createElement("div");
  overlay.style.cssText = "position: fixed; inset: 0;";
  document.head.append(sheet);
  document.body.append(dock, overlay);
  const root = document.documentElement.style;
  root.setProperty("--prompt-floor", `${FLOOR_PX}px`);
  root.setProperty("--prompt-notices", "0px");
  root.setProperty("--prompt-height", "48px");
  root.setProperty(PROMPT_SHIFTED, `${ASIDE_PX}px`);
  useShellStore.setState({ view: "home", cardColumnShift: cardShift });
  const reactRoot = createRoot(overlay);
  flushSync(() => reactRoot.render(<KeyHintBox>{m.shellKeyReminderHint()}</KeyHintBox>));
  drawn.push({ root: reactRoot, nodes: [sheet, dock, overlay] });
  const hint = overlay.querySelector<HTMLElement>("[data-key-hint-place]");
  if (!hint) throw new Error("The key hint is not drawn");
  return hint;
}

const middle = (node: HTMLElement) => {
  const box = node.getBoundingClientRect();
  return (box.left + box.right) / 2;
};

test("a key hint above the message box centres on it where the box stands aside", async () => {
  const hint = drawHint(0);
  await expect.poll(() => hint.getAttribute("data-key-hint-place")).toBe("line");
  expect(middle(hint)).toBeCloseTo(innerWidth / 2 + ASIDE_PX, 0);
});

test("the hint adds the box's stand aside to the card's column", async () => {
  const hint = drawHint(40);
  await expect.poll(() => hint.getAttribute("data-key-hint-place")).toBe("line");
  expect(middle(hint)).toBeCloseTo(innerWidth / 2 + 40 + ASIDE_PX, 0);
});
