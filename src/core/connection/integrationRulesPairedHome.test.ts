import { invokeContract } from "@shared/ipc";
import { expect, it, vi } from "vitest";
import { connectClient } from "../../../tests/helpers/connectionClient";
import { home } from "../../../tests/helpers/connectionHome";
import type { CoreDispatch } from "../dispatcher";
import { integrationHandlers } from "../dispatcher/integrationHandlers";

// An address (remote) MCP server's row has no `runsRevision`, so a paired view's
// `inf:integrations:rules` request carries undefined in the revision slot, which its JSON link
// sends as null. The home reads it as no revision and still hands the digest seen on.
it("takes a paired view's Always allow all for a remote server whose row has no runs revision", async () => {
  const setRules = vi.fn(() => ({ integrations: [], addable: [] }));
  const handlers = integrationHandlers(
    { integrations: { setRules } } as never,
    undefined,
    () => {},
  );
  const channel = "inf:integrations:rules";
  const at = await home({
    dispatch: (async (name, args) => {
      if (name !== channel) throw new Error("Unexpected request");
      const request = invokeContract[channel].request.parse(args);
      return handlers[channel](...request);
    }) as CoreDispatch,
  });
  const view = await connectClient(await at.join(), {});
  const seen = "a".repeat(64);
  await view.invoke(channel, ["mcp-linear", "allow", undefined, seen]);
  expect(setRules).toHaveBeenCalledWith("mcp-linear", "allow", undefined, seen);
  await view.close();
});
