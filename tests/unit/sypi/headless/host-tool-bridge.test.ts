import { describe, expect, it } from "vitest";
import { createHostTools } from "../../../../apps/sypi/src/headless/host-tools.ts";
import type { RuntimeControl } from "../../../../apps/sypi/src/runtime/control.ts";
import type { ControlObject } from "../../../../packages/protocol/src/session-contract.ts";

const prompt = (tool: string, serverIdentity: string): ControlObject => ({
  approvalId: `${serverIdentity}-${tool}`,
  tool,
  arguments: {},
  selector: { family: "mcp", serverIdentity, tool },
});
const CONFIGURED = "sha256:abc";

/** A control whose approvals the test raises by hand; `decided` records what was answered. */
function bridge(enabled: boolean) {
  const listeners: Array<(approval: ControlObject) => void> = [];
  const decided: Array<[string, boolean]> = [];
  const events: Array<Record<string, unknown>> = [];
  const control = {
    hostTools: {
      set: () => Promise.resolve({ ok: true }),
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
    raise(prompt("other", "host-tools"));
    expect(events).toEqual([]);
  });

  it("bridges a registered host tool's prompt, answers it, and denies it when input closes", async () => {
    const { tools, raise, decided, events } = bridge(true);
    await register(tools);
    raise(prompt("lookup", "host-tools"));
    expect(events).toMatchObject([{ type: "approval_request", tool: "lookup" }]);
    expect(String(events[0]?.["prompt"])).not.toContain("Allow the host tool");
    await tools.answer("host-tools-lookup", true);
    raise({ ...prompt("lookup", "host-tools"), approvalId: "second" });
    await tools.close();
    expect(decided).toEqual([
      ["host-tools-lookup", true],
      ["second", false],
    ]);
  });

  it("bridges nothing while headless.hostTools is off", () => {
    const { raise, events } = bridge(false);
    raise(prompt("lookup", "host-tools"));
    expect(events).toEqual([]);
  });
});
