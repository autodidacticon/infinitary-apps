import type { PlanChange, PlanNeed, PlanPart } from "@shared/planParts";
import { TASK_TITLE_MAX } from "@shared/taskTitle";
import { cutText } from "@shared/textCut";
import type { ImportPreview, PreviewNode } from "./preview";

/**
 * The filing plan an approved preview becomes (docs/tracker-import.md,
 * "Filing"): which tasks to create, which already filed ones to update, and
 * which waits each carries, from the preview and the tasks earlier imports
 * filed. It is typed facts and graph arithmetic; the captain's approval, which
 * issues to start anyway, is the only input that is not read from the tracker.
 */

/** A task an earlier import filed, found by its marker (`importMarker`). */
export type FiledImport = {
  /** The task key a need may name. */
  task: string;
  /** `entryFingerprint` of what it was filed or last updated with. */
  fingerprint: string;
};

export type ImportApproval = {
  /**
   * Issue ids whose unresolved standing the captain chose to proceed past:
   * work held by an incomplete branch or a cycle starts without waiting for
   * it, and a wait on an outside open blocker is not filed.
   */
  waive?: readonly string[];
};

export type EntryRole = "work" | "outside-wait" | "hold";

export type PlanEntry = {
  /** The source id kept on the task (`sourceId`); holds carry `hold:` and the cause's. */
  sourceId: string;
  role: EntryRole;
  partId: string;
  title: string;
  goal: string;
  /** Part ids or task keys this entry waits on. */
  needs: string[];
  /** The source ids those needs stand for, which the fingerprint reads. */
  waitsOn: string[];
  action: "create" | "update" | "unchanged";
  /** The filed task, when one exists. */
  filed?: FiledImport | undefined;
  fingerprint: string;
};

export type ImportPlan = {
  entries: PlanEntry[];
  /** Filed by an earlier import, finished upstream now: left for the captain to close, never dropped by the import. */
  finishedUpstream: string[];
  /** Filed by an earlier import, no longer reached by this selection: reported, never changed. */
  notReached: string[];
};

/** The marker a task filed by the import carries, so a re-import finds it by the tracker's stable id. */
export function importMarker(sourceId: string): string {
  return `tracker-import:${sourceId}`;
}

function slug(text: string): string {
  const base = text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return base.length > 0 ? base : "issue";
}

/** A short stable hash, so two ids that slug alike still get their own part. */
function shortHash(text: string): string {
  let h = 5381;
  for (let i = 0; i < text.length; i++) h = ((h * 33) ^ text.charCodeAt(i)) >>> 0;
  return h.toString(36);
}

/**
 * Over the wait's source ids, never its refs: the same wait is a part id the
 * first time and a task key once filed, and must read as unchanged.
 */
export function entryFingerprint(entry: {
  title: string;
  goal: string;
  waitsOn: readonly string[];
}): string {
  return shortHash(JSON.stringify([entry.title, entry.goal, [...entry.waitsOn].sort()]));
}

// i18n-exempt: task titles and goals the import files; a crewmate reads them with the tracker's own English text
const TRACKER_NAME = { linear: "Linear", jira: "Jira", "github-projects": "GitHub" } as const;

function workGoal(preview: ImportPreview, node: PreviewNode): string {
  return [
    `${TRACKER_NAME[preview.tracker]} ${node.key}: ${node.title}`,
    // i18n-exempt: task titles and goals the import files; a crewmate reads them with the tracker's own English text
    ...(node.url ? [`Source: ${node.url}`] : []),
    `Imported from the tracker; the tracker is never written to. Source id: ${node.sourceId}`,
  ].join("\n");
}

function outsideGoal(preview: ImportPreview, node: PreviewNode): string {
  return [
    // i18n-exempt: task titles and goals the import files; a crewmate reads them with the tracker's own English text
    `Waiting on ${TRACKER_NAME[preview.tracker]} ${node.key}: ${node.title}`,
    // i18n-exempt: task titles and goals the import files; a crewmate reads them with the tracker's own English text
    ...(node.url ? [`Source: ${node.url}`] : []),
    // i18n-exempt: task titles and goals the import files; a crewmate reads them with the tracker's own English text
    "This work sits outside the import's selection and is not finished. Nothing to build: the work that needs it waits here until the tracker shows it done, then a re-import or the captain closes this.",
    // i18n-exempt: task titles and goals the import files; a crewmate reads them with the tracker's own English text
    `Source id: ${node.sourceId}`,
  ].join("\n");
}

function holdGoal(preview: ImportPreview, cause: PreviewNode): string {
  const why = cause.incomplete
    ? // i18n-exempt: task titles and goals the import files; a crewmate reads them with the tracker's own English text
      `its blockers could not be read in full (${cause.incomplete.reason}: ${cause.incomplete.detail})`
    : // i18n-exempt: task titles and goals the import files; a crewmate reads them with the tracker's own English text
      "it sits in a dependency cycle";
  // i18n-exempt: task titles and goals the import files; a crewmate reads them with the tracker's own English text
  return `Unresolved upstream of ${TRACKER_NAME[preview.tracker]} ${cause.key}: ${why}. Nothing to build: the work that needs this does not start until the captain proceeds anyway or the cause is fixed and the selection is imported again.`;
}

/**
 * The plan for an approved preview. Waits follow the directed links of the
 * preview: each open issue waits on its open blockers, a held issue also waits
 * on one hold entry for each cause, and a waived issue is waited on by nobody.
 * Entries are made for the selected open issues, every open outside blocker
 * that something filed waits on, and each hold.
 */
export function planImport(
  preview: ImportPreview,
  filed: ReadonlyMap<string, FiledImport>,
  approval: ImportApproval = {},
): ImportPlan {
  const waived = new Set(approval.waive ?? []);
  const byId = new Map(preview.nodes.map((n) => [n.id, n]));

  const used = new Set<string>();
  const partId = (id: string, prefix: string): string => {
    let candidate = cutText(`${prefix}${slug(byId.get(id)?.key ?? id)}`, 64).replace(/-+$/, "");
    if (used.has(candidate)) {
      candidate = `${cutText(candidate, 64 - 9).replace(/-+$/, "")}-${shortHash(id)}`.slice(0, 64);
    }
    used.add(candidate);
    return candidate;
  };
  // Issue part ids are assigned in a stable order so a re-import names the same parts the same way.
  const ordered = [...preview.nodes].sort(
    (a, b) => a.key.localeCompare(b.key) || a.id.localeCompare(b.id),
  );
  const parts = new Map<string, string>();
  for (const n of ordered) parts.set(n.id, partId(n.id, "import-"));
  const holdParts = new Map<string, string>();
  for (const n of ordered) holdParts.set(n.id, partId(n.id, "hold-"));

  const links = new Map<string, string[]>();
  for (const { id, on } of preview.links) links.set(id, [...(links.get(id) ?? []), on]);

  const ref = (id: string): string => {
    const have = filed.get(byId.get(id)?.sourceId ?? "");
    return have ? have.task : (parts.get(id) as string);
  };

  // Which issues get a task: the selected open ones, plus open outside blockers that some such issue reaches.
  const wanted = new Set<string>();
  const reach = (id: string): void => {
    if (wanted.has(id)) return;
    const node = byId.get(id) as PreviewNode;
    if (node.standing === "done") return;
    wanted.add(id);
    for (const on of links.get(id) ?? []) if (!waived.has(on)) reach(on);
  };
  for (const n of preview.nodes) if (n.selected) reach(n.id);

  const holdsWanted = new Set<string>();
  const entries: PlanEntry[] = [];
  for (const n of ordered) {
    if (!wanted.has(n.id)) continue;
    const upstream = (links.get(n.id) ?? []).filter((on) => !waived.has(on) && wanted.has(on));
    const needs: string[] = upstream.map(ref);
    const waitsOn: string[] = upstream.map((on) => (byId.get(on) as PreviewNode).sourceId);
    // An outside issue is already a wait, and work upstream of a gap waits on that work;
    // only work that is itself the gap needs a hold.
    if (n.selected && (n.incomplete || n.inCycle) && !waived.has(n.id)) {
      holdsWanted.add(n.id);
      needs.push(holdParts.get(n.id) as string);
      waitsOn.push(`hold:${n.sourceId}`);
    }
    const role: EntryRole = n.selected ? "work" : "outside-wait";
    const title = cutText(
      // i18n-exempt: task titles and goals the import files; a crewmate reads them with the tracker's own English text
      n.selected ? `${n.key}: ${n.title}` : `Waiting on ${n.key}: ${n.title}`,
      TASK_TITLE_MAX,
    );
    const goal = role === "work" ? workGoal(preview, n) : outsideGoal(preview, n);
    entries.push(
      entry(n.sourceId, role, parts.get(n.id) as string, title, goal, needs, waitsOn, filed),
    );
  }
  for (const cause of [...holdsWanted].sort()) {
    const node = byId.get(cause) as PreviewNode;
    const id = `hold:${node.sourceId}`;
    entries.push(
      entry(
        id,
        "hold",
        holdParts.get(cause) as string,
        // i18n-exempt: task titles and goals the import files; a crewmate reads them with the tracker's own English text
        cutText(`Unresolved: ${node.key}`, TASK_TITLE_MAX),
        holdGoal(preview, node),
        [],
        [],
        filed,
      ),
    );
  }

  const planned = new Set(entries.map((e) => e.sourceId));
  const finishedUpstream: string[] = [];
  const notReached: string[] = [];
  const previewSources = new Map(preview.nodes.map((n) => [n.sourceId, n]));
  for (const key of [...filed.keys()].sort()) {
    if (planned.has(key)) continue;
    const seen = previewSources.get(key);
    if (seen?.standing === "done") finishedUpstream.push(key);
    else if (!seen) notReached.push(key);
  }
  return { entries, finishedUpstream, notReached };
}

function entry(
  sourceId: string,
  role: EntryRole,
  partId: string,
  title: string,
  goal: string,
  needs: string[],
  waitsOn: string[],
  filed: ReadonlyMap<string, FiledImport>,
): PlanEntry {
  const fingerprint = entryFingerprint({ title, goal, waitsOn });
  const have = filed.get(sourceId);
  return {
    sourceId,
    role,
    partId,
    title,
    goal,
    needs,
    waitsOn,
    action: !have ? "create" : have.fingerprint === fingerprint ? "unchanged" : "update",
    filed: have,
    fingerprint,
  };
}

function kindOf(role: EntryRole): PlanPart["kind"] {
  return role === "work" ? "implement" : "retrieval";
}

/**
 * The plan card's chain for the entries to create (`start_plan` parts) and the
 * typed changes for the entries to update (`PlanChange`, which names the task
 * key). An unchanged entry appears in neither, so a second import of an
 * unchanged selection files nothing.
 */
export function toPlanChain(plan: ImportPlan): { parts: PlanPart[]; updates: PlanChange[] } {
  const parts: PlanPart[] = [];
  const updates: PlanChange[] = [];
  for (const e of plan.entries) {
    const needs: PlanNeed[] = e.needs.map((on) => ({ on, moment: "approved" }));
    if (e.action === "create") {
      parts.push({ id: e.partId, title: e.title, goal: e.goal, kind: kindOf(e.role), needs });
    } else if (e.action === "update" && e.filed) {
      updates.push({ id: e.filed.task, title: e.title, goal: e.goal, needs });
    }
  }
  return { parts, updates };
}
