import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { grantConsent } from "../../../helpers/grant-consent.ts";
import type { ExecutionIdentity } from "../../../../packages/protocol/src/handshake-contract.ts";
import type { SelectedMcpTool } from "../../../../packages/runtime/src/agent/file-turn-core.ts";
import { digest } from "../../../../packages/runtime/src/mcp/context-consent.ts";
import { foldMcpServer } from "../../../../packages/runtime/src/mcp/fold.ts";
import { consentMcpTools } from "../../../../packages/runtime/src/mcp/tool-consent.ts";
import { createGrantService } from "../../../../packages/runtime/src/service/grants.ts";
import { openJournal } from "../../../../packages/runtime/src/storage/journal.ts";

const execution: ExecutionIdentity = {
  profileId: "profile",
  runId: "run",
  generation: "g",
  configRevision: "cfg",
};
const SERVER = "server-1";

function member(name: string, ran: string[]) {
  const descriptor = { name, description: `Does ${name}.\nMore.`, inputSchema: { type: "object" } };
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

it("a folded server lists its tools, and each call asks for the tool behind it", async () => {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-mcp-fold-"));
  const journal = await openJournal(join(temporary, "journal.sqlite"));
  const service = createGrantService({ store: journal.grants, workspaceId: "ws", notify() {} });
  const ran: string[] = [];
  const asked: string[] = [];
  try {
    const read = member("read", ran);
    const write = member("write", ran);
    const folded = foldMcpServer({
      serverId: "big",
      members: [read.tool, write.tool],
      authorizeList: () => true,
    });
    const [tool] = consentMcpTools(
      [folded],
      { execution, scope: {} as never },
      service.enforcement,
      async (target) => {
        asked.push(target.target.tool);
        return false;
      },
      await service.enforcement.capture(execution.profileId),
    );
    if (!tool) throw new Error("folded tool missing");
    const run = async (args: Record<string, unknown>) =>
      tool.catalogue.invokeTool({
        entry: tool.entry,
        arguments: args as never,
        authorizeInvocation: () => true,
      });

    expect(await run({ action: "list" })).toEqual({
      status: "completed",
      value: {
        tools: [
          { name: "read", summary: "Does read." },
          { name: "write", summary: "Does write." },
        ],
      },
    });
    expect(await run({ action: "describe", tool: "write" })).toMatchObject({
      status: "completed",
      value: { name: "write" },
    });
    // Listing and describing never ask or call a server.
    expect(asked).toEqual([]);

    // A call to an ungranted tool asks about that tool, and a refusal runs nothing.
    expect((await run({ action: "call", tool: "write", arguments: { path: "a" } })).status).toBe(
      "denied",
    );
    expect(asked).toEqual(["write"]);
    expect(ran).toEqual([]);

    // Granting that exact call lets it through without a prompt, as for an unfolded tool.
    await grantConsent(
      service,
      execution,
      { name: "write" },
      {
        family: "mcp",
        serverIdentity: SERVER,
        tool: "write",
        schemaBinding: write.schemaBinding,
        argumentsDigest: digest({ path: "a" }),
      },
    );
    const [again] = consentMcpTools(
      [folded],
      { execution, scope: {} as never },
      service.enforcement,
      async (target) => {
        asked.push(target.target.tool);
        return false;
      },
      await service.enforcement.capture(execution.profileId),
    );
    if (!again) throw new Error("folded tool missing");
    const granted = await again.catalogue.invokeTool({
      entry: again.entry,
      arguments: { action: "call", tool: "write", arguments: { path: "a" } },
      authorizeInvocation: () => true,
    });
    expect(granted.status).toBe("completed");
    expect(ran).toEqual(["write"]);
    expect(asked).toEqual(["write"]);

    // A tool the server does not have is not found, and nothing runs.
    expect(await run({ action: "call", tool: "nope", arguments: {} })).toEqual({
      status: "completed",
      value: { found: false },
    });
  } finally {
    await journal.close();
    rmSync(temporary, { recursive: true, force: true });
  }
});
