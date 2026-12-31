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

/**
 * The next-keys hint (design skill `components/core/NextKeysHint.prompt.md`,
 * docs/keyboard.md "Two-key shortcuts"): while the window waits for a
 * two-key shortcut's second key, a quiet strip (./KeyHintBox)
 * lists each key that may follow and what the pair does. The main process
 * says which pairs; the strip only draws them, and takes no pointer. Above
 * a narrowed message box the strip keeps to the last turn's lane: the keys it
 * has no room for wait behind Tab, which shows them a page at a time.
 */
export function NextKeysHint() {
  const [wait, setWait] = useState<{ next: readonly NextKey[]; id: number } | null>(null);
  const visual = useCardVisual((s) => s.frame !== null);
  const box = useRef<HTMLDivElement>(null);
  useEffect(
    () => window.infinitary.keyboard.onNext((next, id) => setWait(next ? { next, id } : null)),
    [],
  );
  const first = wait?.next[0];
  if (!wait || !first) return visual ? <VisualStrip /> : null;
  return (
    <Strip label={m.shellNextKeysLabel()} bounded boxRef={box} data-next-keys="">
      {(place, cap) => (
        // A new wait, another place or another cap starts again from the first key.
        <NextKeysPage
          key={`${wait.id} ${place} ${cap}`}
          wait={wait.id}
          next={wait.next}
          capped={cap !== null}
          box={box}
        />
      )}
    </Strip>
  );
}

/**
 * How a page above a narrowed box packs a key that does not fit as rows:
 * `rows` as every page, `lines` as one paragraph in the same order, each line
 * filled from the drawn widths, and `more-first` with More beside the first
 * key, so Tab stays in sight where even that paragraph does not fit; there the
 * paragraph keeps the lines the box holds and its name ends in an ellipsis.
 */
type Packing = "rows" | "lines" | "more-first";
const TIGHTER: Record<Packing, Packing | null> = {
  rows: "lines",
  lines: "more-first",
  "more-first": null,
};

/**
 * The keys one page of wait `wait`'s strip shows, from `start`: all of them,
 * or while `capped`, as many as fit (`fit`, null until measured).
 */
function NextKeysPage({
  wait,
  next,
  capped,
  box,
}: {
  wait: number;
  next: readonly NextKey[];
  capped: boolean;
  box: RefObject<HTMLDivElement | null>;
}) {
  const { panels } = useInstalledKeymap();
  const system = thisDesktop().keys;
  const [start, setStart] = useState(0);
  const [fit, setFit] = useState<number | null>(null);
  const [packing, setPacking] = useState<Packing>("rows");
  const [kept, setKept] = useState<number | null>(null);
  const paragraph = useRef<HTMLSpanElement>(null);
  const shown = next.slice(start, fit === null ? undefined : start + fit);
  const hidden = shown.length < next.length;
  const told = useRef<boolean | null>(null);

  // Before paint, while capped and until the keys fit: keep those whose row ends inside the
  // box, one less for the More keys entry the cut brings, and measure again. A page with room
  // for one key alone, such as a name wrapped over lines, leaves out the Esc line and packs
  // tighter at each measure, then keeps the lines that end inside the box. Only the page as it
  // stays tells the main process whether Tab has keys to show: a measuring draw in between
  // would hand Tab over and back.
  useLayoutEffect(() => {
    const el = box.current;
    if (capped && el && el.scrollHeight > el.clientHeight) {
      const keys = [...el.querySelectorAll<HTMLElement>("[data-next-key]")];
      if (keys.length > 1) {
        const fits = keys.filter((key) => key.offsetTop + key.offsetHeight <= el.clientHeight);
        setFit(Math.max(1, fits.length - 1));
        return;
      }
      const tighter = TIGHTER[packing];
      if (tighter) {
        setPacking(tighter);
        return;
      }
      const lines = paragraph.current;
      const fewer = kept !== null ? kept - 1 : lines ? linesInside(lines, el) : 0;
      if (fewer >= 1) {
        setKept(fewer);
        return;
      }
    }
    if (told.current === hidden) return;
    told.current = hidden;
    void window.infinitary.keyboard.nextHidden(wait, hidden);
  });

  useEffect(
    () =>
      window.infinitary.keyboard.onNextMore((more) => {
        if (more !== wait) return;
        const after = start + shown.length;
        setStart(after >= next.length ? 0 : after);
        setFit(null);
        setPacking("rows");
        setKept(null);
      }),
    [wait, start, shown.length, next.length],
  );

  const lead = next[0];
  if (!lead) return null;
  const lines = packing !== "rows";
  // In rows a key and its words are a row's part; in lines they are words of the paragraph.
  const part: React.CSSProperties = lines
    ? { marginInlineEnd: "var(--space-4)" }
    : { display: "inline-flex", alignItems: "baseline", gap: "var(--space-2)" };
  const words = (color: string): React.CSSProperties =>
    lines ? { color, marginInlineStart: "var(--space-2)" } : { color };
  const more = hidden && (
    <span data-next-keys-more="" style={part}>
      <KeyCap>{chordLabel({ key: "Tab" }, system)}</KeyCap>
      <span style={words("var(--fg-3)")}>{m.shellNextKeysMore()}</span>
    </span>
  );
  const keys = (
    <>
      <span style={part}>
        <KeyCap lit>{chordLabel(lead.binding, system)}</KeyCap>
        <span style={words("var(--fg-3)")}>{m.shellNextKeysThen()}</span>
      </span>
      {packing === "more-first" && more}
      {shown.map(({ id, binding }) => (
        <span key={`${id} ${chordLabel(binding.second, system)}`} data-next-key={id} style={part}>
          <KeyCap>{chordLabel(binding.second, system)}</KeyCap>
          <span style={words("var(--fg-2)")}>{commandEntry(id, panels, system)?.label ?? id}</span>
        </span>
      ))}
      {packing !== "more-first" && more}
    </>
  );
  if (lines) {
    const clamped: React.CSSProperties =
      kept === null
        ? {}
        : {
            display: "-webkit-box",
            WebkitBoxOrient: "vertical",
            WebkitLineClamp: kept,
            overflow: "hidden",
          };
    return (
      <span ref={paragraph} style={{ flex: "1 1 100%", ...clamped }}>
        {keys}
      </span>
    );
  }
  return (
    <>
      {keys}
      <span style={{ marginInlineStart: "auto", fontSize: "var(--text-xs)", color: "var(--fg-3)" }}>
        {m.shellNextKeysHint()}
      </span>
    </>
  );
}

/** How many of `paragraph`'s lines end inside `box`, whose overflow it hides. */
function linesInside(paragraph: HTMLElement, box: HTMLElement): number {
  const end = box.getBoundingClientRect().top + box.clientTop + box.clientHeight;
  const range = document.createRange();
  range.selectNodeContents(paragraph);
  // A key cap's words sit higher than the words beside them: a line spans every box overlapping it.
  const lines: { bottom: number }[] = [];
  for (const rect of [...range.getClientRects()].sort((a, b) => a.top - b.top)) {
    const line = lines.at(-1);
    if (line && rect.top < line.bottom - 0.5) line.bottom = Math.max(line.bottom, rect.bottom);
    else lines.push({ bottom: rect.bottom });
  }
  return lines.filter((line) => line.bottom <= end + 0.5).length;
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
  children: React.ReactNode | ((place: HintPlace, cap: string | null) => React.ReactNode);
} & Record<`data-${string}`, string>) {
  return (
    <KeyHintBox wide bounded={bounded} boxRef={boxRef} role="status" aria-label={label} {...data}>
      {children}
    </KeyHintBox>
  );
}
