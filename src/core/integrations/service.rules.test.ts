import { ACTIONS, actionRefusal } from "@shared/actions";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { IntegrationSettingsStore, IntegrationsService } from ".";
import type { IntegrationActionSpec, IntegrationBinding } from "./binding";

/**
 * Issue #496 and the captain's ask: Settings -> Integrations sets every
 * action of one MCP server in one press ("Every action"). Off actions stay
 * Off, one press writes each record once, and only an action whose rule
 * moves loses a task's "Allow for this task".
 */

const spec = (name: string, effect: IntegrationActionSpec["effect"]): IntegrationActionSpec => ({
  name,
  label: name,
  effect,
  description: `Does ${name}.`,
  input: z.strictObject({}),
});

function fixture(options: { editable?: boolean } = {}) {
  const store = new IntegrationSettingsStore(scratchDir("infinitary-every-action-"));
  const notes: IntegrationBinding = {
    kind: "mcp",
    many: true,
    connections: () => [
      {
        id: "mcp-notes",
        name: "Notes",
        account: "sam",
        health: "ok",
        ...(options.editable ? { runs: "notes-mcp --stdio", canEditRuns: true } : {}),
        actions: [
          spec("list_notes", "reads"),
          spec("search_notes", "reads"),
          spec("add_note", "changes"),
          spec("delete_note", "changes"),
        ],
      },
    ],
    check: async () => {},
    remove: () => {},
    call: async () => ({ text: "" }),
  };
  const files: IntegrationBinding = {
    kind: "github",
    identity: { id: "github", name: "GitHub" },
    connections: () => [
      {
        id: "github",
        name: "GitHub",
        account: "sam",
        health: "ok",
        actions: [spec("read", "reads")],
      },
    ],
    check: async () => {},
    remove: () => {},
    call: async () => ({ text: "[]" }),
  };
  const ruleChanged = vi.fn();
  const service = new IntegrationsService({ bindings: [notes, files], store, ruleChanged });
  const rules = () =>
    Object.fromEntries(
      service
        .view()
        .integrations.find((row) => row.id === "mcp-notes")!
        .actions.map((action) => [action.name, action.rule]),
    );
  const revision = () =>
    service.view().integrations.find((row) => row.id === "mcp-notes")?.runsRevision;
  const ref = () => store.connections()["mcp-notes"]!.ref;
  return { store, service, ruleChanged, rules, revision, ref };
}

describe("setting every action of an MCP server at once (issue 496)", () => {
  it("Always allow sets every on action and leaves Off ones off", () => {
    const { service, store, rules, ref } = fixture();
    service.configure("mcp-notes", { actions: { delete_note: false } });
    service.setRules("mcp-notes", "allow");
    expect(rules()).toEqual({
      list_notes: "allow",
      search_notes: "allow",
      add_note: "allow",
      delete_note: "never",
    });
    expect(Object.keys(store.approvals()[ref()]!).sort()).toEqual([
      "add_note",
      "list_notes",
      "search_notes",
    ]);
    expect(store.read()["mcp-notes"]?.off).toEqual(["delete_note"]);
  });

  it("Asks you clears every approval and keeps Off actions off", () => {
    const { service, store, rules, ref } = fixture();
    service.setRules("mcp-notes", "allow");
    service.configure("mcp-notes", { actions: { delete_note: false } });
    service.setRules("mcp-notes", "ask");
    expect(rules()).toEqual({
      list_notes: "ask",
      search_notes: "ask",
      add_note: "ask",
      delete_note: "never",
    });
    expect(store.approvals()[ref()]).toBeUndefined();
  });

  it("reads allows the read-only actions and asks for the rest", () => {
    const { service, rules } = fixture();
    service.setRules("mcp-notes", "allow");
    service.setRules("mcp-notes", "reads");
    expect(rules()).toEqual({
      list_notes: "allow",
      search_notes: "allow",
      add_note: "ask",
      delete_note: "ask",
    });
  });

  it("writes the approvals once and tells the app once per press", () => {
    const { service, store, ruleChanged } = fixture();
    const approvals = vi.spyOn(store, "writeApprovals");
    const marks = vi.spyOn(store, "writeRuleMarks");
    service.setRules("mcp-notes", "allow");
    expect(approvals).toHaveBeenCalledTimes(1);
    expect(marks).toHaveBeenCalledTimes(1);
    expect(ruleChanged).toHaveBeenCalledTimes(1);
    service.setRules("mcp-notes", "ask");
    expect(approvals).toHaveBeenCalledTimes(2);
    expect(marks).toHaveBeenCalledTimes(2);
    expect(ruleChanged).toHaveBeenCalledTimes(2);
  });

  it("renews the rule mark only of an action whose rule changes", () => {
    const { service, store, ref } = fixture();
    service.setRules("mcp-notes", "reads");
    const before = { ...store.ruleMarks()[ref()] };
    service.setRules("mcp-notes", "allow");
    const after = store.ruleMarks()[ref()]!;
    expect(after.list_notes).toBe(before.list_notes);
    expect(after.search_notes).toBe(before.search_notes);
    expect(after.add_note).not.toBe(before.add_note);
    expect(after.delete_note).not.toBe(before.delete_note);
  });

  it("changes nothing and writes nothing when every on action already has the rule", () => {
    const { service, store, ruleChanged } = fixture();
    service.setRules("mcp-notes", "reads");
    const approvals = vi.spyOn(store, "writeApprovals");
    ruleChanged.mockClear();
    service.setRules("mcp-notes", "reads");
    expect(approvals).not.toHaveBeenCalled();
    expect(ruleChanged).not.toHaveBeenCalled();
  });

  it("refuses an Always allow on a stale command revision and saves nothing", () => {
    const { service, store, rules, revision } = fixture({ editable: true });
    expect(() => service.setRules("mcp-notes", "allow")).toThrow(/Refresh|reload|update/i);
    expect(() => service.setRules("mcp-notes", "allow", "0".repeat(64))).toThrow();
    expect(store.approvals()).toEqual({});
    expect(rules().add_note).toBe("ask");
    service.setRules("mcp-notes", "allow", revision());
    expect(rules().add_note).toBe("allow");
  });

  it("lets Asks you go through on an editable server without a revision", () => {
    const { service, rules, revision } = fixture({ editable: true });
    service.setRules("mcp-notes", "allow", revision());
    service.setRules("mcp-notes", "ask");
    expect(rules().list_notes).toBe("ask");
  });

  it("refuses a connection that is not an MCP server", () => {
    const { service, store } = fixture();
    expect(() => service.setRules("github", "allow")).toThrow(
      "GitHub is not an MCP server, so its actions are set one by one.",
    );
    expect(store.approvals()).toEqual({});
  });

  it("is a captain-only catalog line the first mate cannot run", () => {
    expect(ACTIONS["integration-action-rules"].tier).toBe("yours");
    expect(
      actionRefusal(ACTIONS["integration-action-rules"], {
        kind: "firstmate",
        wake: "captain",
        evidence: "captain asked",
      }),
    ).toBe("This action stays with the captain in Settings.");
  });
});
