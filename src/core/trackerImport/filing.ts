import { type Fence, fenced } from "@shared/outsideData";
import { renderIntentBrief } from "../orchestrator/intentBrief";
import type { TaskRecord } from "../storage/taskRecords";
import type { TaskService } from "../tasks/taskService";
import {
  type EntryRole,
  FINGERPRINT_MARKER,
  type FiledImport,
  IDENTITY_MARKER,
  type ImportPlan,
  importMarker,
  OWNED_MARKER,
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

/**
 * Thrown inside the write, which rolls back whole, when the tasks a plan was
 * made against are no longer what it saw: a second approval or another
 * import filed or changed them since. The plan is read again, never forced.
 */
export class StaleImportPlan extends Error {
  constructor(readonly sourceId: string) {
    // i18n-exempt: refusal served to the agent that shows the preview
    super(`The tasks for ${sourceId} changed since this plan was made; preview the import again.`);
    this.name = "StaleImportPlan";
  }
}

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

/** The structured brief a worker starts from, so a later goal edit reaches the saved prompt. */
function briefOf(goal: string): { intent: { goal: string; userWords: string }; prompt: string } {
  const intent = { goal, userWords: "" };
  return { intent, prompt: renderIntentBrief(intent, undefined) };
}

const IDENTITY = [IDENTITY_MARKER, FINGERPRINT_MARKER, ROLE_MARKER, OWNED_MARKER];
const PACK = 7;

/** A wait's short token: the first eight hex digits of its identity marker's hash. */
function tokenOf(tasks: TaskService, id: string): string | undefined {
  return tasks
    .markersOf(id)
    .find((m) => m.startsWith("ti:"))
    ?.slice(3, 11);
}

function ownedTokens(tasks: TaskService, id: string): Set<string> {
  const out = new Set<string>();
  for (const m of tasks.markersOf(id))
    if (m.startsWith(OWNED_MARKER)) {
      const body = m.slice(OWNED_MARKER.length);
      for (let at = 0; at + 8 <= body.length; at += 8) out.add(body.slice(at, at + 8));
    }
  return out;
}

/**
 * The task's markers after an import: its own three and the waits it linked,
 * packed seven to a marker, beside every marker the import does not own. Waits
 * past the room left on the task stay linked but unowned, so a re-import
 * never unlinks one it cannot show it made.
 */
function markersFor(
  tasks: TaskService,
  id: string | undefined,
  entry: PlanEntry,
  owned: readonly string[],
): string[] {
  const keep = id ? tasks.markersOf(id).filter((m) => !IDENTITY.some((p) => m.startsWith(p))) : [];
  const own = [
    importMarker(entry.sourceId),
    `${FINGERPRINT_MARKER}${entry.fingerprint}`,
    `${ROLE_MARKER}${entry.role}`,
  ];
  const room = Math.max(0, 20 - keep.length - own.length);
  const packed: string[] = [];
  for (let at = 0; at < owned.length && packed.length < room; at += PACK)
    packed.push(`${OWNED_MARKER}${owned.slice(at, at + PACK).join("")}`);
  return [...keep, ...own, ...packed];
}

/**
 * Creates each new entry's task after the tasks it waits on, updates each
 * changed one in place, makes every wait a `blocks` link, and closes the
 * passive waits the plan releases. All in one write.
 */
export function fileImport(tasks: TaskService, plan: ImportPlan, ctx: FilingContext): Filed {
  const result: Filed = { created: [], updated: [], released: [] };
  const markerHolders = (sourceId: string): string[] =>
    tasks.select({ marker: importMarker(sourceId), limit: 2, skip: 0 }).ids;
  tasks.atomic(
    () => {
      const taskOf = new Map<string, TaskRecord>();
      for (const entry of plan.entries) {
        const waits = entry.waitsOn
          .map((on) => taskOf.get(on))
          .filter((t): t is TaskRecord => t !== undefined);
        const passive = entry.role !== "work";
        if (entry.action === "create") {
          // What the plan saw must still hold, or it would file a second task for the issue.
          const holders = markerHolders(entry.sourceId);
          const old = entry.supersedes ? tasks.resolve(entry.supersedes.task) : undefined;
          if (
            entry.supersedes ? holders.length !== 1 || holders[0] !== old?.id : holders.length > 0
          )
            throw new StaleImportPlan(entry.sourceId);
          if (old) retire(tasks, old);
          const live = waits.filter((t) => t.status !== "done");
          const goal = goalOf(entry, ctx.fence);
          const record = tasks.create({
            id: ctx.newId(),
            // A passive wait is an operation: no crewmate can be started on it, so only the
            // tracker's finish or the captain's waiver ends it, never an ordinary Start.
            kind: passive ? "operation" : "work",
            title: entry.title,
            ...briefOf(goal),
            repoId: ctx.repoId,
            ...(ctx.projectId ? { projectId: ctx.projectId } : {}),
            ...(ctx.parentId ? { parentId: ctx.parentId } : {}),
            blockedBy: live.map((t) => t.id),
            startPolicy: passive ? "on-request" : "when-ready",
            ...(passive ? { gate: { kind: "captain" as const, reason: WAIT_REASON } } : {}),
            actor: "host",
          });
          tasks.replaceMarkers(
            record.id,
            markersFor(
              tasks,
              record.id,
              entry,
              live.flatMap((t) => tokenOf(tasks, t.id) ?? []),
            ),
            "host",
          );
          taskOf.set(entry.sourceId, record);
          result.created.push({ sourceId: entry.sourceId, task: record.key });
          continue;
        }
        const have = tasks.resolve(entry.filed?.task ?? "") as TaskRecord;
        const current = tasks.markersOf(have.id).find((m) => m.startsWith(FINGERPRINT_MARKER));
        if (current !== `${FINGERPRINT_MARKER}${entry.filed?.fingerprint}`)
          throw new StaleImportPlan(entry.sourceId);
        taskOf.set(entry.sourceId, have);
        if (entry.action !== "update" || entry.filed?.closed) continue;
        // An operation takes no field edit; its words stay as filed and its markers carry the new state.
        if (!passive)
          tasks.updateFields(
            have.id,
            { title: entry.title, goal: goalOf(entry, ctx.fence) },
            "host",
          );
        // Waits the import linked change to exactly the plan's; a wait someone else added stays.
        const wanted = new Set(waits.map((t) => t.id));
        const mine = ownedTokens(tasks, have.id);
        const owned = new Set<string>();
        const linked = new Set<string>();
        for (const blocker of tasks.graph.waitingOn(have.id)) {
          linked.add(blocker.id);
          const token = tokenOf(tasks, blocker.id);
          if (!token || !mine.has(token)) continue;
          if (wanted.has(blocker.id)) owned.add(token);
          else tasks.graph.unlink(blocker.id, have.id, "blocks", "host");
        }
        for (const blocker of waits) {
          if (blocker.status === "done" || linked.has(blocker.id)) continue;
          tasks.graph.link(blocker.id, have.id, "blocks", "host");
          const token = tokenOf(tasks, blocker.id);
          if (token) owned.add(token);
        }
        tasks.replaceMarkers(have.id, markersFor(tasks, have.id, entry, [...owned]), "host");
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

/** Takes an older task out of the import: it keeps its history, loses its identity and its waiters. */
function retire(tasks: TaskService, old: TaskRecord): void {
  for (const waiter of tasks.graph.blocking(old.id))
    tasks.graph.unlink(old.id, waiter.id, "blocks", "host");
  tasks.replaceMarkers(
    old.id,
    tasks.markersOf(old.id).filter((m) => !IDENTITY.some((p) => m.startsWith(p))),
    "host",
  );
  if (old.status === "open")
    tasks.close(old.id, {
      status: "dropped",
      reason: "discarded",
      actor: "host",
      // i18n-exempt: close line saved on a task the import files
      text: "A re-import replaced this task with a new one for the same tracker issue.",
    });
}
