import * as m from "@shared/i18n/messages.generated";
import type { IntegrationActionView, IntegrationView } from "@shared/integrations";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { expect, test } from "vitest";
import { userEvent } from "vitest/browser";
import { EveryAction, type EveryRule } from "../../src/renderer/src/settings/IntegrationRule";

/**
 * Upstream issue #496 (the captain's ask: set every action of an MCP server
 * at once): Settings -> Integrations draws an Every action line over an open
 * MCP server's actions. Always allow all asks twice and names what it covers,
 * Ask for all and Allow reads, ask for changes save at once, Off actions are
 * not counted and already-set choices read as set.
 */

const action = (
  name: string,
  effect: IntegrationActionView["effect"],
  rule: IntegrationActionView["rule"] = "ask",
  enabled = true,
): IntegrationActionView => ({ name, label: name, effect, enabled, rule });

const server = (actions: IntegrationActionView[], kind: IntegrationView["kind"] = "mcp") =>
  ({
    id: "mcp-notes",
    kind,
    name: "Notes",
    account: null,
    runs: "notes-server",
    health: "ok",
    paused: false,
    actions,
  }) as IntegrationView;

function draw(integration: IntegrationView) {
  const calls: EveryRule[] = [];
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  flushSync(() =>
    root.render(<EveryAction integration={integration} onRules={(rule) => calls.push(rule)} />),
  );
  return {
    calls,
    host,
    button: (rule: EveryRule) =>
      host.querySelector<HTMLButtonElement>(
        `[data-integration-every-rule="${rule}"]`,
      ) as HTMLButtonElement,
    done: () => {
      root.unmount();
      host.remove();
    },
  };
}

const MIXED = [
  action("read_a", "reads"),
  action("read_b", "reads"),
  action("write_a", "changes"),
  action("send_a", "sends"),
  action("old_send", "sends", "ask", false),
];

test("the first press of Always allow all arms and names what it covers, the second saves", async () => {
  const line = draw(server(MIXED));
  const allow = line.button("allow");
  allow.focus();
  await userEvent.keyboard("{Enter}");
  expect(line.calls).toEqual([]);
  // Four actions are on; the Off send is not counted, and two of the four change or send.
  expect(line.host.textContent).toContain(
    m.settingsIntegrationsEveryAllowArmed({ on: 4, changes: "2" }),
  );
  expect(allow).toHaveFocus();
  await userEvent.keyboard("{Enter}");
  expect(line.calls).toEqual(["allow"]);
  expect(allow).toHaveFocus();
  line.done();
});

test("Escape takes the arming back, and so does the focus leaving", async () => {
  const line = draw(server(MIXED));
  const allow = line.button("allow");
  allow.focus();
  await userEvent.keyboard("{Enter}");
  expect(line.host.querySelector("[role=status]")).not.toBeNull();
  await userEvent.keyboard("{Escape}");
  expect(line.host.querySelector("[role=status]")).toBeNull();
  await userEvent.keyboard("{Enter}");
  await userEvent.tab();
  expect(line.host.querySelector("[role=status]")).toBeNull();
  allow.focus();
  await userEvent.keyboard("{Enter}");
  expect(line.calls).toEqual([]);
  line.done();
});

test("Ask for all and Allow reads, ask for changes save on one press", async () => {
  const line = draw(server(MIXED.map((entry) => ({ ...entry, rule: "allow" as const }))));
  await userEvent.click(line.button("ask"));
  await userEvent.click(line.button("reads"));
  expect(line.calls).toEqual(["ask", "reads"]);
  line.done();
});

test("a button whose rule every on action already holds reads as already set and does nothing", async () => {
  const line = draw(
    server([
      action("read_a", "reads", "allow"),
      action("write_a", "changes", "ask"),
      action("old_write", "changes", "allow", false),
    ]),
  );
  const reads = line.button("reads");
  expect(reads.getAttribute("aria-pressed")).toBe("true");
  expect(reads.textContent).toContain(m.settingsIntegrationsEverySet());
  expect(line.button("ask").getAttribute("aria-pressed")).toBe("false");
  reads.click();
  expect(line.calls).toEqual([]);
  line.done();
});

test("with every action off the buttons are disabled, and a server with no actions draws no line", async () => {
  const off = draw(server(MIXED.map((entry) => ({ ...entry, enabled: false }))));
  expect(off.button("allow").disabled).toBe(true);
  expect(off.button("ask").disabled).toBe(true);
  off.done();
  const none = draw(server([]));
  expect(none.host.innerHTML).toBe("");
  none.done();
});
