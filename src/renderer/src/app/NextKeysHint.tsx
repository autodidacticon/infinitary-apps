import * as m from "@shared/i18n/messages.generated";
import { chordLabel, commandEntry, type NextKey } from "@shared/keyboard";
import type React from "react";
import { type RefObject, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useCardVisual } from "../cards/cardVisual";
import { thisDesktop } from "../design/core/desktop";
import { useInstalledKeymap } from "../design/core/installedKeys";
import { KeyCap } from "../design/core/KeyCap";
import { type HintPlace, KeyHintBox } from "./KeyHintBox";
import { useCommandKeys } from "./keyHints";
import { PROMPT_NARROWED } from "./promptFoot";

/**
 * The next-keys hint (design skill `components/core/NextKeysHint.prompt.md`,
 * docs/keyboard.md "Two-key shortcuts"): while the window waits for a
 * two-key shortcut's second key, a quiet strip (./KeyHintBox)
 * lists each key that may follow and what the pair does. The main process
 * says which pairs; the strip only draws them, and takes no pointer. Above
 * the message box the strip keeps to the last turn's lane: the keys it has
 * no room for wait behind Tab, which shows them a page at a time.
 */
export function NextKeysHint() {
  const [wait, setWait] = useState<{ next: readonly NextKey[]; count: number } | null>(null);
  const visual = useCardVisual((s) => s.frame !== null);
  const box = useRef<HTMLDivElement>(null);
  useEffect(
    () =>
      window.infinitary.keyboard.onNext((next) =>
        setWait((was) => (next ? { next, count: (was?.count ?? 0) + 1 } : null)),
      ),
    [],
  );
  const first = wait?.next[0];
  if (!wait || !first) return visual ? <VisualStrip /> : null;
  return (
    <Strip label={m.shellNextKeysLabel()} bounded boxRef={box} data-next-keys="">
      {(place) => (
        // A new wait or another place starts again from the first key.
        <NextKeysPage key={`${wait.count} ${place}`} next={wait.next} place={place} box={box} />
      )}
    </Strip>
  );
}

/** The keys one page of the strip shows, from `start`, as many as fit (`fit`, null until measured). */
function NextKeysPage({
  next,
  place,
  box,
}: {
  next: readonly NextKey[];
  place: HintPlace;
  box: RefObject<HTMLDivElement | null>;
}) {
  const { panels } = useInstalledKeymap();
  const system = thisDesktop().keys;
  const [start, setStart] = useState(0);
  const [fit, setFit] = useState<number | null>(null);
  const [tight, setTight] = useState(false);
  const shown = next.slice(start, fit === null ? undefined : start + fit);
  const hidden = shown.length < next.length;

  // Before paint, until the keys fit: keep those whose row ends inside the box, one
  // less for the More keys entry the cut brings, and measure again. A page with room
  // for one key and More, such as a name wrapped to two lines, leaves out the Esc line.
  useLayoutEffect(() => {
    const el = box.current;
    if (place === "bottom" || !el || el.scrollHeight <= el.clientHeight) return;
    const keys = [...el.querySelectorAll<HTMLElement>("[data-next-key]")];
    if (keys.length <= 1) {
      setTight(true);
      return;
    }
    const fits = keys.filter((key) => key.offsetTop + key.offsetHeight <= el.clientHeight);
    setFit(Math.max(1, fits.length - 1));
  });

  // The window's width and the message box's narrowing bound the strip: measure afresh.
  useEffect(() => {
    if (place === "bottom") return;
    const root = document.documentElement;
    let narrowed = root.style.getPropertyValue(PROMPT_NARROWED);
    const remeasure = () => {
      setFit(null);
      setTight(false);
    };
    const watch = new MutationObserver(() => {
      const now = root.style.getPropertyValue(PROMPT_NARROWED);
      if (now === narrowed) return;
      narrowed = now;
      remeasure();
    });
    watch.observe(root, { attributes: true, attributeFilter: ["style"] });
    window.addEventListener("resize", remeasure);
    return () => {
      watch.disconnect();
      window.removeEventListener("resize", remeasure);
    };
  }, [place]);

  // The main process takes Tab for the next page only while the strip says keys wait behind it.
  useEffect(() => {
    void window.infinitary.keyboard.nextHidden(hidden);
  }, [hidden]);
  useEffect(
    () =>
      window.infinitary.keyboard.onNextMore(() => {
        const after = start + shown.length;
        setStart(after >= next.length ? 0 : after);
        setFit(null);
        setTight(false);
      }),
    [start, shown.length, next.length],
  );

  const lead = next[0];
  if (!lead) return null;
  return (
    <>
      <span style={{ display: "inline-flex", alignItems: "baseline", gap: "var(--space-2)" }}>
        <KeyCap lit>{chordLabel(lead.binding, system)}</KeyCap>
        <span style={{ color: "var(--fg-3)" }}>{m.shellNextKeysThen()}</span>
      </span>
      {shown.map(({ id, binding }) => (
        <span
          key={`${id} ${chordLabel(binding.second, system)}`}
          data-next-key={id}
          style={{ display: "inline-flex", alignItems: "baseline", gap: "var(--space-2)" }}
        >
          <KeyCap>{chordLabel(binding.second, system)}</KeyCap>
          {/* `anywhere`, unlike `break-word`, lets the entry shrink to the box, so a name
              with no break of its own breaks inside the box rather than leave it. */}
          <span style={{ color: "var(--fg-2)", overflowWrap: "anywhere" }}>
            {commandEntry(id, panels, system)?.label ?? id}
          </span>
        </span>
      ))}
      {hidden && (
        <span
          data-next-keys-more=""
          style={{ display: "inline-flex", alignItems: "baseline", gap: "var(--space-2)" }}
        >
          <KeyCap>{chordLabel({ key: "Tab" }, system)}</KeyCap>
          <span style={{ color: "var(--fg-3)" }}>{m.shellNextKeysMore()}</span>
        </span>
      )}
      {!tight && (
        <span
          style={{ marginInlineStart: "auto", fontSize: "var(--text-xs)", color: "var(--fg-3)" }}
        >
          {m.shellNextKeysHint()}
        </span>
      )}
    </>
  );
}

/**
 * The mode strip while the cursor or visual selection is active in a card
 * (docs/keyboard.md, "Selecting words by keys"): Cursor or Visual lit, then
 * each key the mode hears and what it does, Vim's own keys where the preset
 * has them. On a decision option, Cursor leads with Space Pick, ⏎ Pick and
 * next, and the option numbers.
 */
function VisualStrip() {
  const { mode, vim, defaultCursor, annotate, options } = useCardVisual();
  const nextQuestionKeys = useCommandKeys("cards.next-question").keys;
  if (mode === "cursor") {
    const questionsCap = vim ? "{ }" : nextQuestionKeys;
    // i18n-exempt: key names stay as the keyboard writes them
    const keys: { id: string; cap: string; words: string }[] = [
      ...(options > 0
        ? [
            { id: "pick", cap: "Space", words: m.shellCursorPick() },
            { id: "pick-next", cap: "⏎", words: m.shellCursorPickNext() },
            ...(options > 1
              ? [{ id: "option", cap: `1–${options}`, words: m.shellCursorOption() }]
              : []),
            ...(questionsCap
              ? [{ id: "questions", cap: questionsCap, words: m.shellCursorQuestions() }]
              : []),
            { id: "move", cap: vim ? "h j k l" : "← ↓ ↑ →", words: m.shellVisualMove() },
          ]
        : [
            { id: "move", cap: vim ? "h j k l" : "← ↓ ↑ →", words: m.shellVisualMove() },
            ...(vim
              ? [
                  { id: "words", cap: "w b e", words: m.shellVisualWords() },
                  { id: "line", cap: "0 $", words: m.shellVisualLine() },
                  { id: "questions", cap: "{ }", words: m.shellCursorQuestions() },
                ]
              : [{ id: "ends", cap: "Home End", words: m.shellVisualEnds() }]),
          ]),
      { id: "select", cap: vim ? "v" : "⇧← →", words: m.shellCursorSelect() },
      ...(options === 0 && vim && annotate
        ? [{ id: "part", cap: "V", words: m.shellVisualWholePart() }]
        : []),
      ...(options === 0 && vim
        ? [{ id: "matches", cap: "n N", words: m.shellCursorMatches() }]
        : []),
      {
        id: "leave",
        cap: "Esc",
        words: defaultCursor ? m.shellCursorHide() : m.shellVisualLeave(),
      },
    ];
    return (
      <Strip label={m.shellCursorLabel()} data-visual-keys="cursor">
        <KeyCap lit>{m.shellCursorMode()}</KeyCap>
        {keys.map(({ id, cap, words }) => (
          <span
            key={id}
            data-visual-key={id}
            style={{ display: "inline-flex", alignItems: "baseline", gap: "var(--space-2)" }}
          >
            <KeyCap>{cap}</KeyCap>
            <span style={{ color: "var(--fg-2)" }}>{words}</span>
          </span>
        ))}
      </Strip>
    );
  }
  // i18n-exempt: key names stay as the keyboard writes them
  const keys: { id: string; cap: string; words: string }[] = [
    { id: "move", cap: vim ? "h j k l" : "← ↓ ↑ →", words: m.shellVisualMove() },
    ...(vim
      ? [
          { id: "words", cap: "w b e", words: m.shellVisualWords() },
          { id: "line", cap: "0 $", words: m.shellVisualLine() },
          { id: "parts", cap: "{ }", words: m.shellVisualParts() },
          { id: "other-end", cap: "o", words: m.shellVisualOtherEnd() },
        ]
      : [{ id: "ends", cap: "Home End", words: m.shellVisualEnds() }]),
    { id: "copy", cap: "y", words: m.cardNoteCopy() },
    ...(annotate ? [{ id: "annotate", cap: "⏎", words: m.cardNoteAnnotate() }] : []),
    ...(vim && annotate ? [{ id: "part", cap: "V", words: m.shellVisualWholePart() }] : []),
    { id: "leave", cap: "Esc", words: m.shellVisualBackToCursor() },
  ];
  return (
    <Strip label={m.shellVisualLabel()} data-visual-keys="visual">
      <KeyCap lit>{m.shellVisualMode()}</KeyCap>
      {keys.map(({ id, cap, words }) => (
        <span
          key={id}
          data-visual-key={id}
          style={{ display: "inline-flex", alignItems: "baseline", gap: "var(--space-2)" }}
        >
          <KeyCap>{cap}</KeyCap>
          <span style={{ color: "var(--fg-2)" }}>{words}</span>
        </span>
      ))}
    </Strip>
  );
}

/** A quiet strip that takes no pointer (./KeyHintBox). */
function Strip({
  label,
  bounded,
  boxRef,
  children,
  ...data
}: {
  label: string;
  bounded?: boolean;
  boxRef?: RefObject<HTMLDivElement | null>;
  children: React.ReactNode | ((place: HintPlace) => React.ReactNode);
} & Record<`data-${string}`, string>) {
  return (
    <KeyHintBox wide bounded={bounded} boxRef={boxRef} role="status" aria-label={label} {...data}>
      {children}
    </KeyHintBox>
  );
}
