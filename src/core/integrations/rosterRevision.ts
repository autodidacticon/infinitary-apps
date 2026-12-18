import { createHash, randomUUID } from "node:crypto";
import * as m from "@shared/i18n/messages.generated";
import { actionSignature } from "../yeses/integrationYeses";
import type { IntegrationActionSpec, IntegrationConnection } from "./binding";
import { checkGrant } from "./connectionRows";
import { IntegrationRefusal } from "./serviceTypes";
import type { IntegrationSettingsStore } from "./store";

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
  rule: EveryRule,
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

/** The approvals the store keeps: the signature each allowed action had, by connection. */
export type Grants = Record<string, Record<string, string>>;

export type EveryRule = "allow" | "ask" | "reads";

type EveryRow = {
  ref: string;
  binding: { kind: string };
  connection: IntegrationConnection;
  settings: { off?: string[] };
};

/** The digest of an MCP row's on actions, connection and sign-in, as a view draws it. */
export function rosterOf(row: EveryRow): string {
  const { actions, signInRevision } = row.connection;
  return rosterRevision(actions, row.settings.off ?? [], { ref: row.ref, signInRevision });
}

/**
 * Every on action of an MCP server at once (issue 496): Always allow, Asks you, or Always allow for
 * reads and Asks you for the rest. Off actions stay Off, and an action already at the rule keeps its
 * rule mark. True when something was written.
 */
export function setEveryAction(
  store: IntegrationSettingsStore,
  row: EveryRow,
  name: () => string,
  rule: EveryRule,
  expected: string | undefined,
  seen: string | undefined,
): boolean {
  if (row.binding.kind !== "mcp")
    // i18n-exempt: Settings draws the line only on an MCP row, so no person reads this; it reaches an agent or a script
    throw new IntegrationRefusal(
      `${name()} is not an MCP server, so its actions are set one by one.`,
    );
  // An Always allow is for the actions the person saw; one the server added since asks until it is seen.
  if (rule !== "ask" && seen !== rosterOf(row))
    throw new IntegrationRefusal(m.integrationsRulesStale());
  const approvals = store.approvals();
  const moves = rosterMoves(row.connection.actions, row.settings.off ?? [], rule).filter(
    ({ spec, allowed }) => (approvals[row.ref]?.[spec.name] === actionSignature(spec)) !== allowed,
  );
  if (moves.length === 0) return false;
  if (moves.some(({ allowed }) => allowed)) checkGrant(row, expected);
  writeGrants(store, row, moves, approvals);
  return true;
}
