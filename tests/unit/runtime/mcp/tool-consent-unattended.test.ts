import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { grantConsent } from "../../../helpers/grant-consent.ts";
import type { ExecutionIdentity } from "../../../../packages/protocol/src/handshake-contract.ts";
import type { SelectedMcpTool } from "../../../../packages/runtime/src/agent/file-turn-core.ts";
import { createGrantService } from "../../../../packages/runtime/src/service/grants.ts";
import { restrictGrants } from "../../../../packages/runtime/src/service/unattended-grants.ts";
import { openJournal } from "../../../../packages/runtime/src/storage/journal.ts";
import { digest } from "../../../../packages/runtime/src/mcp/context-consent.ts";
import { consentMcpTools } from "../../../../packages/runtime/src/mcp/tool-consent.ts";

const execution: ExecutionIdentity = {
  profileId: "profile",
  runId: "run",
  generation: "g",
  configRevision: "cfg",
};
const SERVER = "server-1";

/** A tool as the consent wrapper reads it: identity, schema and a catalogue that records what ran. */
function fakeTool(name: string, ran: string[]): { tool: SelectedMcpTool; schemaBinding: string } {
  const descriptor = { name, inputSchema: { type: "object" } };
  const entry = { descriptor, provenance: { serverIdentity: SERVER, name } };
  const catalogue = {
    entries: [entry],
    invokeTool: async () => {
      ran.push(name);
      return { status: "completed", value: { resultType: "complete", content: [] } };
    },
  };
  return {
    schemaBinding: digest(descriptor),
    tool: {
      alias: name,
      catalogue,
      entry,
      execution,
      authorizeInvocation: () => true,
    } as unknown as SelectedMcpTool,
  };
}

it("a pre-approved unattended run calls a listed MCP tool, refuses an unlisted one, and never prompts", async () => {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-unattended-mcp-"));
  const journal = await openJournal(join(temporary, "journal.sqlite"));
  const service = createGrantService({ store: journal.grants, workspaceId: "ws", notify() {} });
  const ran: string[] = [];
  let prompts = 0;
  try {
    const listed = fakeTool("listed", ran);
    const unlisted = fakeTool("unlisted", ran);
    const args = { text: "hi" };
    const approve = (name: string, schemaBinding: string) =>
      grantConsent(
        service,
        execution,
        { name },
        {
          family: "mcp",
          serverIdentity: SERVER,
          tool: name,
          schemaBinding,
          argumentsDigest: digest(args),
        },
      );
    await approve("listed", listed.schemaBinding);
    const granted = (await service.read(execution.profileId)).grants[0];
    if (!granted) throw new Error("grant missing");
    // Approved earlier, but not on the scheduled run's list.
    await approve("unlisted", unlisted.schemaBinding);
    const consented = consentMcpTools(
      [listed.tool, unlisted.tool],
      { execution, scope: {} as never },
      restrictGrants(service.enforcement, new Set([granted.id])),
      async () => {
        prompts++;
        return true;
      },
      await service.enforcement.capture(execution.profileId),
    );
    const invoke = async (index: number) => {
      const tool = consented[index];
      if (!tool) throw new Error("tool missing");
      const entry = tool.entry;
      return (
        await tool.catalogue.invokeTool({
          entry,
          arguments: { ...args },
          authorizeInvocation: () => true,
        })
      ).status;
    };
    expect(await invoke(0)).toBe("completed");
    expect(await invoke(1)).toBe("denied");
    expect(ran).toEqual(["listed"]);
    expect(prompts).toBe(0);
  } finally {
    await journal.close();
    rmSync(temporary, { recursive: true, force: true });
  }
});
