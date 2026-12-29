import {
  BranchUnreadable,
  type GraphNode,
  type ImportGraph,
  type IncompleteReason,
  type IssuePage,
  type SourceIssue,
  type TrackerReader,
} from "./model";

export const DEFAULT_MAX_ISSUES = 500;
export const MAX_PAGES_PER_READ = 200;

export type TraverseOptions = {
  /** Most issues recorded in all; the rest of the frontier is marked incomplete. */
  maxIssues?: number;
};

type Read<T> = { ok: true; value: T } | { ok: false; reason: IncompleteReason; detail: string };

/**
 * Every page of one list, or why it stopped. A repeated cursor, a page cap
 * and a changed revision between pages each end the read as incomplete, never
 * as a short list read as whole.
 */
async function allPages(
  fetchPage: (cursor?: string) => Promise<IssuePage>,
): Promise<Read<SourceIssue[]> & { partial: SourceIssue[] }> {
  const issues: SourceIssue[] = [];
  const seen = new Set<string>();
  let revision: string | undefined;
  let cursor: string | undefined;
  for (let page = 0; page < MAX_PAGES_PER_READ; page++) {
    let got: IssuePage;
    try {
      got = await fetchPage(cursor);
    } catch (error) {
      if (error instanceof BranchUnreadable)
        return { ok: false, reason: error.reason, detail: error.message, partial: issues };
      return {
        ok: false,
        reason: "unreadable",
        detail: error instanceof Error ? error.message : String(error),
        partial: issues,
      };
    }
    if (page > 0 && got.revision !== revision)
      return {
        ok: false,
        reason: "changed-mid-read",
        // i18n-exempt: reason served to the agent that shows the preview
        detail: "the issue changed while its blockers were being read",
        partial: issues,
      };
    revision = got.revision;
    issues.push(...got.issues);
    if (got.next === undefined) return { ok: true, value: issues, partial: issues };
    if (seen.has(got.next))
      return {
        ok: false,
        reason: "unreadable",
        // i18n-exempt: reason served to the agent that shows the preview
        detail: "the tracker repeated a page cursor",
        partial: issues,
      };
    seen.add(got.next);
    cursor = got.next;
  }
  return {
    ok: false,
    reason: "cap-reached",
    // i18n-exempt: reason served to the agent that shows the preview
    detail: `more than ${MAX_PAGES_PER_READ} pages`,
    partial: issues,
  };
}

/**
 * Reads the selection, then follows blocked-by links upstream breadth first
 * across every reachable open issue, once each however many paths reach it.
 * A finished issue is recorded but its own blockers are not read: it blocks
 * nothing, so what is upstream of it cannot hold work. A branch the reader
 * could not read, or that the issue cap cut, keeps its node marked
 * `incomplete`. A selection that cannot be read throws what the reader threw.
 */
export async function traverse(
  reader: TrackerReader,
  options: TraverseOptions = {},
): Promise<ImportGraph> {
  const max = options.maxIssues ?? DEFAULT_MAX_ISSUES;
  const nodes = new Map<string, GraphNode>();
  const selected = await allPages((cursor) => reader.select(cursor));
  if (!selected.ok) throw new BranchUnreadable(selected.reason, selected.detail);
  const selection: string[] = [];
  const queue: string[] = [];
  for (const issue of selected.value) {
    if (nodes.has(issue.id)) continue;
    nodes.set(issue.id, { issue, selected: true, blockedBy: [] });
    selection.push(issue.id);
    queue.push(issue.id);
  }
  for (let at = 0; at < queue.length; at++) {
    const id = queue[at] as string;
    const node = nodes.get(id) as GraphNode;
    if (node.issue.done) continue;
    const read = await allPages((cursor) => reader.blockedBy(id, cursor));
    const blockers = read.ok ? read.value : read.partial;
    if (!read.ok) node.incomplete = { reason: read.reason, detail: read.detail };
    for (const blocker of blockers) {
      if (!node.blockedBy.includes(blocker.id)) node.blockedBy.push(blocker.id);
      if (nodes.has(blocker.id)) continue;
      if (nodes.size >= max && !blocker.done) {
        // The frontier is cut here: this issue is known but its own blockers are not read.
        nodes.set(blocker.id, {
          issue: blocker,
          selected: false,
          blockedBy: [],
          // i18n-exempt: reason served to the agent that shows the preview
          incomplete: { reason: "cap-reached", detail: `the ${max} issue limit was reached` },
        });
        continue;
      }
      nodes.set(blocker.id, { issue: blocker, selected: false, blockedBy: [] });
      if (nodes.size <= max || blocker.done) queue.push(blocker.id);
    }
  }
  return { tracker: reader.tracker, nodes, selection };
}
