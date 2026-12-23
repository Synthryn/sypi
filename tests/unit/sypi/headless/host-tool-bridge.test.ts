import { describe, expect, it } from "vitest";
import { createHostTools } from "../../../../apps/sypi/src/headless/host-tools.ts";
import type { RuntimeControl } from "../../../../apps/sypi/src/runtime/control.ts";
import { hostToolsIdentity } from "../../../../packages/protocol/src/host-tools-contract.ts";
import type { ControlObject } from "../../../../packages/protocol/src/session-contract.ts";

const prompt = (tool: string, serverIdentity: string, owner?: string): ControlObject => ({
  approvalId: `${serverIdentity}-${tool}`,
  tool,
  arguments: {},
  selector: { family: "mcp", serverIdentity, tool },
  ...(owner === undefined ? {} : { owner }),
});
/** The consent notice the runtime raises for `owner`'s host tool. */
const hosted = (tool: string, owner = "A"): ControlObject =>
  prompt(tool, hostToolsIdentity(owner), owner);
const CONFIGURED = "sha256:abc";

/** A control whose approvals the test raises by hand; `decided` records what was answered. */
function bridge(enabled: boolean, owner = "A", decided: Array<[string, boolean]> = []) {
  const listeners: Array<(approval: ControlObject) => void> = [];
  const events: Array<Record<string, unknown>> = [];
  const control = {
    hostTools: {
      set: () => Promise.resolve({ ok: true, owner }),
      decide: (approval: ControlObject, allowed: boolean) => {
        decided.push([approval["approvalId"] as string, allowed]);
        return Promise.resolve({ ok: true });
      },
      onFrame: () => () => undefined,
      onApproval: (listener: (approval: ControlObject) => void) => {
        listeners.push(listener);
        return () => undefined;
      },
    },
  } as unknown as RuntimeControl;
  const tools = createHostTools(control, enabled, (event) => events.push(event));
  const raise = (approval: ControlObject) => listeners.forEach((listener) => listener(approval));
  return { tools, raise, decided, events };
}
const register = (tools: ReturnType<typeof createHostTools>) =>
  tools.handlers["set_host_tools"]?.({ tools: [{ name: "lookup" }] });

describe("the ndjson host tool bridge", () => {
  it("leaves a plain configured MCP prompt alone", async () => {
    const { tools, raise, decided, events } = bridge(true);
    await register(tools);
    raise(prompt("fetch", CONFIGURED));
    await tools.close();
    expect(events).toEqual([]);
    expect(decided).toEqual([]);
  });

  it("leaves a configured MCP tool named like a registered host tool alone", async () => {
    const { tools, raise, decided, events } = bridge(true);
    await register(tools);
    raise(prompt("lookup", CONFIGURED));
    await tools.close();
    expect(events).toEqual([]);
    expect(decided).toEqual([]);
  });

  it("leaves a host tool this connection never registered alone", async () => {
    const { tools, raise, events } = bridge(true);
    await register(tools);
    raise(hosted("other"));
    expect(events).toEqual([]);
  });

  it("bridges a registered host tool's prompt, answers it, and denies it when input closes", async () => {
    const { tools, raise, decided, events } = bridge(true);
    await register(tools);
    raise(hosted("lookup"));
    expect(events).toMatchObject([{ type: "approval_request", tool: "lookup" }]);
    expect(String(events[0]?.["prompt"])).not.toContain("Allow the host tool");
    await tools.answer("host-tools:A-lookup", true);
    raise({ ...hosted("lookup"), approvalId: "second" });
    await tools.close();
    expect(decided).toEqual([
      ["host-tools:A-lookup", true],
      ["second", false],
    ]);
  });

  it("bridges nothing while headless.hostTools is off", async () => {
    const { tools, raise, events } = bridge(false);
    expect(await register(tools)).toMatchObject({ ok: false });
    raise(hosted("lookup"));
    expect(events).toEqual([]);
  });

  it("two programs offering the same tool name each see only their own call", async () => {
    const decided: Array<[string, boolean]> = [];
    const a = bridge(true, "A", decided);
    const b = bridge(true, "B", decided);
    await register(a.tools);
    await register(b.tools);
    // The runtime sends every notice to every connection.
    const notice = hosted("lookup", "A");
    a.raise(notice);
    b.raise(notice);
    expect(a.events).toMatchObject([{ type: "approval_request", tool: "lookup" }]);
    expect(b.events).toEqual([]);
    // B's caller never saw it, so it can neither answer it nor deny it by leaving.
    expect(await b.tools.answer(notice["approvalId"] as string, true)).toBeUndefined();
    await b.tools.close();
    expect(decided).toEqual([]);
    await a.tools.answer(notice["approvalId"] as string, true);
    expect(decided).toEqual([["host-tools:A-lookup", true]]);
  });

  it("ignores a host tool prompt with no owner or another owner's identity", async () => {
    const { tools, raise, events } = bridge(true, "A");
    await register(tools);
    raise(prompt("lookup", hostToolsIdentity("A")));
    raise(prompt("lookup", hostToolsIdentity("A"), "B"));
    raise(prompt("lookup", hostToolsIdentity("B"), "A"));
    expect(events).toEqual([]);
  });
});
