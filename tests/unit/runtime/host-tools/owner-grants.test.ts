import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { grantConsent } from "../../../helpers/grant-consent.ts";
import { hostToolsIdentity } from "../../../../packages/protocol/src/host-tools-contract.ts";
import type { ExecutionIdentity } from "../../../../packages/protocol/src/handshake-contract.ts";
import { HostToolRegistry } from "../../../../packages/runtime/src/host-tools/registry.ts";
import { selectHostTools } from "../../../../packages/runtime/src/host-tools/tools.ts";
import { digest } from "../../../../packages/runtime/src/mcp/context-consent.ts";
import { consentMcpTools } from "../../../../packages/runtime/src/mcp/tool-consent.ts";
import { createGrantService } from "../../../../packages/runtime/src/service/grants.ts";
import { openJournal } from "../../../../packages/runtime/src/storage/journal.ts";

const execution: ExecutionIdentity = {
  profileId: "profile",
  runId: "run",
  generation: "g",
  configRevision: "cfg",
};
const LOOKUP = {
  name: "lookup",
  description: "Look a word up.",
  parameters: { type: "object", properties: {} },
};

it("a lasting grant made on one connection does not cover the same host tool on another", async () => {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-host-grants-"));
  const journal = await openJournal(join(temporary, "journal.sqlite"));
  const service = createGrantService({ store: journal.grants, workspaceId: "ws", notify() {} });
  // Each connection hears its own calls and answers them at once.
  const registry: HostToolRegistry = new HostToolRegistry((connectionId) => (frame) => {
    const text = new TextDecoder().decode(frame);
    const callId = /"callId":"([^"]+)"/u.exec(text)?.[1];
    if (callId !== undefined && text.includes("hosttools.call"))
      queueMicrotask(() =>
        registry.result(connectionId, callId, [{ type: "text", text: connectionId }], undefined),
      );
    return true;
  });
  const prompts: Array<{ owner: string | undefined; serverIdentity: string }> = [];
  try {
    for (const owner of ["A", "B"]) registry.declare(owner, [LOOKUP], new Set(), []);
    const [onA] = selectHostTools(registry, "A", execution);
    const [onB] = selectHostTools(registry, "B", execution);
    if (!onA || !onB) throw new Error("host tool missing");
    const args = {};
    await grantConsent(
      service,
      execution,
      { name: "lookup" },
      {
        family: "mcp",
        serverIdentity: hostToolsIdentity("A"),
        tool: "lookup",
        schemaBinding: digest(onA.entry.descriptor),
        argumentsDigest: digest(args),
      },
    );
    const [grantedA, grantedB] = consentMcpTools(
      [onA, onB],
      { execution, scope: {} as never },
      service.enforcement,
      async (target) => {
        prompts.push({
          owner: target.target.owner,
          serverIdentity: target.target.selector.serverIdentity,
        });
        return false;
      },
      await service.enforcement.capture(execution.profileId),
    );
    const run = async (tool: typeof grantedA, mine: typeof onA) =>
      tool?.catalogue.invokeTool({
        entry: mine.entry,
        arguments: { ...args },
        authorizeInvocation: () => true,
      });
    expect(await run(grantedA, onA)).toMatchObject({ status: "completed" });
    expect(prompts).toEqual([]);
    expect(await run(grantedB, onB)).toEqual({ status: "denied" });
    expect(prompts).toEqual([{ owner: "B", serverIdentity: hostToolsIdentity("B") }]);
  } finally {
    await journal.close();
    rmSync(temporary, { recursive: true, force: true });
  }
});
