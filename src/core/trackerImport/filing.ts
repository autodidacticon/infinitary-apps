import { type Fence, fenced } from "@shared/outsideData";
import type { TaskRecord } from "../storage/taskRecords";
import type { TaskService } from "../tasks/taskService";
import {
  type EntryRole,
  FINGERPRINT_MARKER,
  type FiledImport,
  type ImportPlan,
  importMarker,
  type PlanEntry,
  ROLE_MARKER,
} from "./plan";

/**
 * Writes an approved plan through the task owner (`TaskService`), the one
 * writer of tasks, links and markers (docs/tracker-import.md, "Filing"). It
 * never goes through a plan card's chain, which amends only parts that are
 * still unfiled. The captain's approval of the preview is the approval; this
 * runs only after it.
 */

export type FilingContext = {
  repoId: string | null;
  projectId?: string;
  parentId?: string | null;
  /** The fence the tracker's words in each task's goal sit under. */
  fence: Fence;
  newId: () => string;
};

export type Filed = {
  created: { sourceId: string; task: string }[];
  updated: { sourceId: string; task: string }[];
  /** Passive waits closed because the tracker shows the work done, or the captain proceeded anyway. */
  released: { sourceId: string; task: string }[];
};

const WAIT_REASON =
  // i18n-exempt: gate words saved on a task the import files
  "Waiting on tracker work outside the import. It is released only when the tracker shows it done or you proceed anyway.";

/** The tasks earlier imports filed for these source ids, found by their markers. */
export function findFiled(
  tasks: TaskService,
  sourceIds: readonly string[],
): Map<string, FiledImport> {
  const found = new Map<string, FiledImport>();
  for (const sourceId of sourceIds) {
    const hit = tasks.select({ marker: importMarker(sourceId), limit: 1, skip: 0 }).ids[0];
    const record = hit ? tasks.get(hit) : undefined;
    if (!record) continue;
    const markers = tasks.markersOf(record.id);
    const fingerprint = markers
      .find((m) => m.startsWith(FINGERPRINT_MARKER))
      ?.slice(FINGERPRINT_MARKER.length);
    const role = markers.find((m) => m.startsWith(ROLE_MARKER))?.slice(ROLE_MARKER.length) as
      | EntryRole
      | undefined;
    found.set(sourceId, {
      task: record.key,
      fingerprint: fingerprint ?? "",
      role: role ?? "work",
      closed: record.status === "done" || record.status === "dropped",
    });
  }
  return found;
}

function goalOf(entry: PlanEntry, fence: Fence): string {
  return `${entry.lead}\n\n${fenced(entry.external, fence)}`;
}

function markersOf(entry: PlanEntry): string[] {
  return [
    importMarker(entry.sourceId),
    `${FINGERPRINT_MARKER}${entry.fingerprint}`,
    `${ROLE_MARKER}${entry.role}`,
  ];
}

/**
 * Creates each new entry's task after the tasks it waits on, updates each
 * changed one in place, makes every wait a `blocks` link, and closes the
 * passive waits the plan releases. All in one write.
 */
export function fileImport(tasks: TaskService, plan: ImportPlan, ctx: FilingContext): Filed {
  const result: Filed = { created: [], updated: [], released: [] };
  tasks.atomic(
    () => {
      const taskOf = new Map<string, TaskRecord>();
      const resolve = (sourceId: string): TaskRecord | undefined => taskOf.get(sourceId);
      for (const entry of plan.entries) {
        const waits = entry.waitsOn.map(resolve).filter((t): t is TaskRecord => t !== undefined);
        if (entry.action === "create") {
          const passive = entry.role !== "work";
          const record = tasks.create({
            id: ctx.newId(),
            title: entry.title,
            prompt: goalOf(entry, ctx.fence),
            goal: goalOf(entry, ctx.fence),
            repoId: ctx.repoId,
            ...(ctx.projectId ? { projectId: ctx.projectId } : {}),
            ...(ctx.parentId ? { parentId: ctx.parentId } : {}),
            blockedBy: waits.filter((t) => t.status !== "done").map((t) => t.id),
            // A passive wait is never started: on request and held for the captain, so only
            // a re-import that sees the tracker finish it, or the captain's word, releases it.
            startPolicy: passive ? "on-request" : "when-ready",
            ...(passive ? { gate: { kind: "captain" as const, reason: WAIT_REASON } } : {}),
            actor: "host",
          });
          tasks.replaceMarkers(record.id, markersOf(entry), "host");
          taskOf.set(entry.sourceId, record);
          result.created.push({ sourceId: entry.sourceId, task: record.key });
          continue;
        }
        const have = tasks.resolve(entry.filed?.task ?? "") as TaskRecord;
        taskOf.set(entry.sourceId, have);
        if (entry.action !== "update" || entry.filed?.closed) continue;
        tasks.updateFields(have.id, { title: entry.title, goal: goalOf(entry, ctx.fence) }, "host");
        // Waits become exactly the plan's: new ones linked, ones the tracker dropped unlinked.
        const wanted = new Set(waits.map((t) => t.id));
        const current = tasks.graph.waitingOn(have.id);
        for (const blocker of current)
          if (!wanted.has(blocker.id) && isImportTask(tasks, blocker.id))
            tasks.graph.unlink(blocker.id, have.id, "blocks", "host");
        const held = new Set(current.map((t) => t.id));
        for (const blocker of waits)
          if (blocker.status !== "done" && !held.has(blocker.id))
            tasks.graph.link(blocker.id, have.id, "blocks", "host");
        tasks.replaceMarkers(have.id, markersOf(entry), "host");
        result.updated.push({ sourceId: entry.sourceId, task: have.key });
      }
      for (const { sourceId, task } of plan.release) {
        const record = tasks.resolve(task);
        if (record && record.status === "open")
          tasks.close(record.id, {
            status: "done",
            reason: "finished",
            actor: "host",
            // i18n-exempt: close line saved on a task the import files
            text: "The tracker shows this work done, or you chose to proceed anyway.",
          });
        if (record) result.released.push({ sourceId, task: record.key });
      }
    },
    () => {},
  );
  return result;
}

function isImportTask(tasks: TaskService, id: string): boolean {
  return tasks.markersOf(id).some((m) => m.startsWith(ROLE_MARKER));
}
