import type { GraphNode, ImportGraph, IncompleteReason } from "./model";
import { sourceId } from "./model";

/**
 * How one open issue stands in the preview.
 * - runnable: nothing open blocks it and every branch above it was read.
 * - waiting: an open blocker, in scope or outside it, holds it; every branch above is whole.
 * - held: a branch above it is incomplete or in a cycle, so it never reads as runnable.
 * - done: finished upstream or in the selection; nothing to run.
 */
export type NodeStanding = "runnable" | "waiting" | "held" | "done";

export type PreviewNode = {
  id: string;
  sourceId: string;
  key: string;
  title: string;
  url?: string | undefined;
  selected: boolean;
  standing: NodeStanding;
  /** Open blockers that are not in the selection: waits on outside work. */
  externalBlockers: string[];
  /** Open blockers in the selection. */
  inScopeBlockers: string[];
  incomplete?: { reason: IncompleteReason; detail: string } | undefined;
  /** Member of a dependency cycle. */
  inCycle: boolean;
  /** Why it is held, as ids of the incomplete or cyclic issues above it (itself included). */
  heldBy: string[];
};

export type ImportPreview = {
  tracker: ImportGraph["tracker"];
  nodes: PreviewNode[];
  /** Directed links: `id` is blocked by `on`. Edges to or from finished issues and inside a cycle are left out. */
  links: Array<{ id: string; on: string }>;
  /** Each cycle's issue ids; the work in one is never a runnable chain. */
  cycles: string[][];
  incomplete: Array<{ id: string; reason: IncompleteReason; detail: string }>;
};

/** Strongly connected components with more than one member, or one that blocks itself. */
export function findCycles(graph: ImportGraph): string[][] {
  const index = new Map<string, number>();
  const low = new Map<string, number>();
  const onStack = new Set<string>();
  const stack: string[] = [];
  const cycles: string[][] = [];
  let counter = 0;
  const edges = (id: string): string[] =>
    (graph.nodes.get(id)?.blockedBy ?? []).filter((to) => graph.nodes.has(to));
  // Iterative Tarjan: a chain of thousands of issues must not overflow the call stack.
  for (const root of graph.nodes.keys()) {
    if (index.has(root)) continue;
    const work: Array<{ id: string; next: number }> = [{ id: root, next: 0 }];
    index.set(root, counter);
    low.set(root, counter);
    counter++;
    stack.push(root);
    onStack.add(root);
    while (work.length > 0) {
      const frame = work[work.length - 1] as { id: string; next: number };
      const out = edges(frame.id);
      if (frame.next < out.length) {
        const to = out[frame.next++] as string;
        if (!index.has(to)) {
          index.set(to, counter);
          low.set(to, counter);
          counter++;
          stack.push(to);
          onStack.add(to);
          work.push({ id: to, next: 0 });
        } else if (onStack.has(to)) {
          low.set(frame.id, Math.min(low.get(frame.id) as number, index.get(to) as number));
        }
        continue;
      }
      work.pop();
      const parent = work[work.length - 1];
      if (parent)
        low.set(parent.id, Math.min(low.get(parent.id) as number, low.get(frame.id) as number));
      if (low.get(frame.id) === index.get(frame.id)) {
        const members: string[] = [];
        let member: string;
        do {
          member = stack.pop() as string;
          onStack.delete(member);
          members.push(member);
        } while (member !== frame.id);
        if (members.length > 1 || edges(frame.id).includes(frame.id)) cycles.push(members.sort());
      }
    }
  }
  return cycles.sort((a, b) => (a[0] as string).localeCompare(b[0] as string));
}

function open(node: GraphNode | undefined): node is GraphNode {
  return node !== undefined && !node.issue.done;
}

/** The read-only preview of a traversed graph: every issue, its standing, the directed links, the cycles and the gaps. */
export function buildPreview(graph: ImportGraph): ImportPreview {
  const cycles = findCycles(graph);
  const cyclic = new Set(cycles.flat());
  const cycleOf = new Map<string, string[]>();
  for (const cycle of cycles) for (const id of cycle) cycleOf.set(id, cycle);

  // An edge inside one cycle is dropped from the links: a cycle is reported, never drawn as a chain.
  const keep = (from: string, to: string): boolean => {
    const a = graph.nodes.get(from);
    const b = graph.nodes.get(to);
    const sameCycle = cycleOf.has(from) && cycleOf.get(from) === cycleOf.get(to);
    return open(a) && open(b) && !sameCycle;
  };
  const links: ImportPreview["links"] = [];
  for (const [id, node] of graph.nodes)
    for (const on of node.blockedBy) if (keep(id, on)) links.push({ id, on });

  // What holds an issue: itself incomplete or cyclic, or the same of any open issue above it.
  const heldBy = new Map<string, Set<string>>();
  const holdsOf = (id: string, trail: Set<string>): Set<string> => {
    const known = heldBy.get(id);
    if (known) return known;
    const own = new Set<string>();
    const node = graph.nodes.get(id) as GraphNode;
    if (node.incomplete || cyclic.has(id)) own.add(id);
    const next = new Set(trail).add(id);
    for (const on of node.blockedBy)
      if (keep(id, on) && !trail.has(on)) for (const cause of holdsOf(on, next)) own.add(cause);
    // A node inside a cycle is memoised only once whole: its trail cut hides members still being read.
    if (!cyclic.has(id)) heldBy.set(id, own);
    return own;
  };

  const nodes: PreviewNode[] = [];
  for (const [id, node] of graph.nodes) {
    const blockers = node.blockedBy.filter((on) => open(graph.nodes.get(on)));
    const external = blockers.filter((on) => !graph.nodes.get(on)?.selected);
    const inScope = blockers.filter((on) => graph.nodes.get(on)?.selected);
    const causes = node.issue.done ? new Set<string>() : holdsOf(id, new Set());
    const standing: NodeStanding = node.issue.done
      ? "done"
      : causes.size > 0
        ? "held"
        : blockers.length > 0
          ? "waiting"
          : "runnable";
    nodes.push({
      id,
      sourceId: sourceId(graph.tracker, id),
      key: node.issue.key,
      title: node.issue.title,
      url: node.issue.url,
      selected: node.selected,
      standing,
      externalBlockers: external,
      inScopeBlockers: inScope,
      incomplete: node.incomplete,
      inCycle: cyclic.has(id),
      heldBy: [...causes].sort(),
    });
  }
  return {
    tracker: graph.tracker,
    nodes,
    links,
    cycles,
    incomplete: nodes.flatMap((n) =>
      n.incomplete ? [{ id: n.id, reason: n.incomplete.reason, detail: n.incomplete.detail }] : [],
    ),
  };
}

const STANDING_LABEL: Record<NodeStanding, string> = {
  // i18n-exempt: preview text served to the agent that shows the card
  runnable: "Can run now",
  // i18n-exempt: preview text served to the agent that shows the card
  waiting: "Waits on a blocker",
  // i18n-exempt: preview text served to the agent that shows the card
  held: "Held: a branch above is incomplete or in a cycle",
  // i18n-exempt: preview text served to the agent that shows the card
  done: "Done",
};

/** The preview as plain text for the card and the crewmate's report; English, served to agents. */
// i18n-exempt: served only to the model that shows the preview
export function renderPreview(preview: ImportPreview): string {
  const byId = new Map(preview.nodes.map((n) => [n.id, n]));
  const label = (id: string) => byId.get(id)?.key ?? id;
  const lines: string[] = [];
  for (const standing of ["runnable", "waiting", "held", "done"] as const) {
    const group = preview.nodes.filter((n) => n.standing === standing);
    if (group.length === 0) continue;
    lines.push(`${STANDING_LABEL[standing]} (${group.length}):`);
    for (const n of group) {
      // i18n-exempt: preview text served to the agent that shows the card
      const where = n.selected ? "selected" : "outside the selection";
      const waits = [...n.inScopeBlockers, ...n.externalBlockers].map(label);
      lines.push(
        // i18n-exempt: preview text served to the agent that shows the card
        `- ${n.key} ${n.title} [${where}]${waits.length ? ` blocked by ${waits.join(", ")}` : ""}${
          n.incomplete ? ` (incomplete: ${n.incomplete.reason}, ${n.incomplete.detail})` : ""
        }`,
      );
    }
  }
  // i18n-exempt: preview text served to the agent that shows the card
  for (const cycle of preview.cycles) lines.push(`Cycle: ${cycle.map(label).join(" -> ")}`);
  return lines.join("\n");
}
