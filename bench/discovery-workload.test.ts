import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative, sep } from "node:path";
import { expect, it } from "vitest";
import { runDiscoveryComparison } from "./discovery-sample.ts";
import { summarizeTaskCosts } from "./measurement.ts";
import { httpRevisionFixture } from "../tests/fixtures/mcp-revisions.mjs";
import { startAdmitted, object } from "../tests/helpers/service-provider-rpc.ts";
import { encodeRpcRequest } from "../packages/protocol/src/rpc-envelope.ts";
import type { ControlObject } from "../packages/protocol/src/session-contract.ts";
import { ProfileDraftCatalog } from "../packages/runtime/src/profiles/drafts.ts";
import { RuntimeFileExecutionOwner } from "../packages/runtime/src/sessions/file-execution.ts";
import {
  createClientSubmitHandler,
  issueClientSelectionToken,
} from "../packages/runtime/src/sessions/client-submit.ts";
import { openJournal } from "../packages/runtime/src/storage/journal.ts";
import { runAdmittedResponsesFileLoop } from "../packages/runtime/src/agent/file-turn.ts";
import { McpConnectionRuntime } from "../packages/runtime/src/mcp/connection-runtime.ts";
import { parseMcpServerSetting } from "../packages/runtime/src/mcp/settings.ts";

function response(index: number, output: ControlObject[]): Response {
  const id = `fixture-${index}`;
  const events: ControlObject[] = [];
  for (const [output_index, item] of output.entries()) {
    const base = { response_id: id, output_index, item_id: item["id"] as string };
    events.push({ type: "response.output_item.added", ...base, item });
    if (item["type"] === "function_call")
      events.push({
        type: "response.function_call_arguments.done",
        ...base,
        arguments: item["arguments"] as string,
      });
    events.push({ type: "response.output_item.done", ...base, item });
  }
  events.push({
    type: "response.completed",
    response_id: id,
    response: { id, status: "completed", output },
  });
  return new Response(
    events
      .map((event) => {
        const type = event["type"];
        if (typeof type !== "string") throw new Error("fixture event has no type");
        return `event: ${type}\ndata: ${JSON.stringify(event)}\n\n`;
      })
      .join(""),
    { headers: { "content-type": "text/event-stream" } },
  );
}

it("matched offline discovery task records every schema and auxiliary request", async () => {
  const report = await runDiscoveryComparison(
    async (
      strategy: "all" | "pinned" | "on-demand",
      fixture: { task: string; tools: string[] },
    ) => {
      const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-discovery-cost-"));
      const workspace = join(root, "workspace");
      mkdirSync(workspace);
      const peer = await httpRevisionFixture("2026-07-28", {
        tools: () => fixture.tools.map((name) => ({ name, inputSchema: { type: "object" } })),
      });
      const journal = await openJournal(join(root, "journal.sqlite"));
      const setting = parseMcpServerSetting({
        id: "peer",
        name: "Offline fixture",
        enabled: true,
        discovery: strategy === "pinned" ? { strategy, tools: ["lookup"] } : { strategy },
        transport: { kind: "remote", url: peer.endpoint, protocolVersion: "2026-07-28" },
      });
      const mcp = new McpConnectionRuntime({
        workspaceIdentity: workspace,
        settings: () => ({
          revision: 1,
          servers: { peer: { definition: setting, source: "profile" } },
        }),
        launch: async () => {
          throw new Error("remote fixture cannot launch");
        },
      });
      try {
        const schemas = {
          authReferences: { kind: "object", fields: {} },
          appearance: { kind: "object", fields: {} },
          permissionRequests: { kind: "object", fields: {} },
          pluginConfiguration: { kind: "namespaces" },
        } as const;
        const profiles = new ProfileDraftCatalog({
          profiles: new Map([
            [
              "profile",
              {
                status: "available",
                definition: {
                  id: "profile",
                  displayName: "Fixture",
                  revision: "saved:1",
                  sections: {},
                },
              },
            ],
          ]),
          schemas,
          builtin: {
            revision: "builtin:1",
            sections: {
              authReferences: {},
              appearance: {},
              permissionRequests: {},
              pluginConfiguration: {},
            },
          },
          bindings: { credential: new Set(), model: new Set() },
        });
        const runtime = new RuntimeFileExecutionOwner({
          workspaceRoot: workspace,
          profiles,
          journal,
          policy: { grants: [] },
          owner: {
            requestEdit: async () => {
              throw new Error("no edit expected");
            },
            isRevoked: () => false,
            isRevokedNow: () => false,
          },
        });
        const identity = { runtimeId: "fixture", historyId: "fixture", sessionId: strategy };
        const execution = {
          profileId: "profile",
          runId: "run",
          generation: "generation",
          configRevision: "revision",
        };
        const submit = createClientSubmitHandler({
          runtime,
          trusted: { identity, clientId: "user", execution },
        });
        const submitted = await submit(
          encodeRpcRequest("client.session.submit", "fixture", {
            sequenceId: "task",
            payload: { text: fixture.task },
            selectionRevision: issueClientSelectionToken({ identity, clientId: "user", execution }),
          }),
        );
        if (!submitted.admitted) throw new Error("fixture admission failed");
        const admitted = await startAdmitted(journal, submitted.admitted);
        await mcp.connect("profile", "peer", new AbortController().signal);
        const tools = mcp.select(admitted.execution, mcp.references("profile"));
        const lookup = tools.find((tool) => tool.entry.provenance.name === "lookup");
        if (!lookup) throw new Error("lookup not selected");
        let totalRequests = 0;
        let discoveryCalls = 0;
        let schemasSent = 0;
        let mcpSchemasSent = 0;
        const requestSchemas: string[][] = [];
        const result = await runAdmittedResponsesFileLoop({
          admitted,
          journal,
          selection: { accountId: "fixture", apiKey: "fixture-key", model: "fixture" },
          maxModelRequests: 4,
          mcpTools: tools,
          fetcher: async (_url, init) => {
            const body = JSON.parse(init?.body as string) as { tools: { name: string }[] };
            totalRequests++;
            const names = body.tools.map((tool) => tool.name);
            requestSchemas.push(names);
            schemasSent += names.length;
            mcpSchemasSent += names.filter(
              (name) => name.startsWith("mcp_") || name === "search_mcp_tools",
            ).length;
            expect(names.includes(lookup.alias)).toBe(
              !(strategy === "on-demand" && totalRequests === 1),
            );
            let name: string;
            if (strategy === "on-demand" && totalRequests === 1) {
              name = "search_mcp_tools";
              discoveryCalls++;
            } else if (totalRequests === (strategy === "on-demand" ? 2 : 1)) {
              name = lookup.alias;
            } else
              return response(totalRequests, [
                {
                  type: "message",
                  id: "done",
                  role: "assistant",
                  status: "completed",
                  content: [{ type: "output_text", text: "2026-07-28", annotations: [] }],
                },
              ]);
            return response(totalRequests, [
              {
                type: "function_call",
                id: `item-${totalRequests}`,
                call_id: `call-${totalRequests}`,
                name,
                arguments: JSON.stringify(name === "search_mcp_tools" ? { query: "lookup" } : {}),
              },
            ]);
          },
        });
        expect(result.status).toBe("completed");
        expect(
          peer.messages.filter((message) => object(message)["method"] === "tools/call"),
        ).toHaveLength(1);
        expect(result.toolResults.every((item) => item.result.status === "completed")).toBe(true);
        expect(result.toolResults.at(-1)?.result).toMatchObject({
          status: "completed",
          value: { structuredContent: { revision: "2026-07-28" } },
        });
        return {
          schemasSent,
          mcpSchemasSent,
          discoveryCalls,
          totalRequests,
          retries: 0,
          outcome: "success" as const,
          requestSchemas,
          cacheUsage: "unknown",
          providerCost: "unknown",
        };
      } finally {
        await mcp.close();
        await journal.close();
        await peer.close();
        rmSync(root, { recursive: true, force: true });
      }
    },
    summarizeTaskCosts,
  );
  expect(report.results.map((result: { mcpSchemasSent: number }) => result.mcpSchemasSent)).toEqual(
    [16, 2, 5],
  );
  const directory = process.env["SYPI_DISCOVERY_REPORT_DIRECTORY"];
  if (directory) {
    assert.ok(isAbsolute(directory));
    const external = realpathSync(directory);
    assert.ok(relative(realpathSync("."), external).startsWith(`..${sep}`));
    writeFileSync(join(external, "discovery-comparison.json"), JSON.stringify(report, null, 2), {
      flag: "wx",
    });
  }
}, 12000);
