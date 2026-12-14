import { createHash, randomUUID } from "node:crypto";
import type { IntegrationActionSpec } from "./binding";
import type { IntegrationSettingsStore } from "./store";
import { actionSignature } from "./yeses";

/**
 * What an MCP row's on actions were when a view drew them (`actionsRevision`):
 * a digest of the connection and of each on action's name and signature, so an Always allow of the
 * whole roster refuses once the server lists something the person did not see.
 */
export function rosterRevision(
  specs: readonly IntegrationActionSpec[],
  off: readonly string[],
  /** The connection the digest is for: replacing it, or signing in again, changes the digest. */
  bound: { ref: string; signInRevision?: string },
): string {
  const pairs = specs
    .filter((spec) => !off.includes(spec.name))
    .map((spec) => [spec.name, actionSignature(spec)])
    .sort(([a], [b]) => (a === b ? 0 : (a as string) < (b as string) ? -1 : 1));
  return createHash("sha256")
    .update(JSON.stringify([bound.ref, bound.signInRevision ?? null, pairs]))
    .digest("hex");
}

/** What each on action of a server becomes under a rule of Every action: allowed or asking. */
export function rosterMoves(
  specs: readonly IntegrationActionSpec[],
  off: readonly string[],
  rule: "allow" | "ask" | "reads",
): { spec: IntegrationActionSpec; allowed: boolean }[] {
  return specs
    .filter((spec) => !off.includes(spec.name))
    .map((spec) => ({
      spec,
      allowed: rule === "allow" || (rule === "reads" && spec.effect === "reads"),
    }));
}

/** Save or end Always allow for each of `moves` with one write of the approvals and one of the rule marks. */
export function writeGrants(
  store: IntegrationSettingsStore,
  row: { ref: string },
  moves: readonly { spec: IntegrationActionSpec; allowed: boolean }[],
  all = store.approvals(),
): void {
  const actions = all[row.ref] ?? {};
  for (const { spec, allowed } of moves) {
    if (allowed) actions[spec.name] = actionSignature(spec);
    else delete actions[spec.name];
  }
  if (Object.keys(actions).length) all[row.ref] = actions;
  else delete all[row.ref];
  store.writeApprovals(all);
  // Any change of the rule or the switch ends Allow for the rest of this task (INF-2993).
  const marks = store.ruleMarks();
  const renewed = { ...(marks[row.ref] ?? {}) };
  for (const { spec } of moves) renewed[spec.name] = randomUUID();
  marks[row.ref] = renewed;
  store.writeRuleMarks(marks);
}
