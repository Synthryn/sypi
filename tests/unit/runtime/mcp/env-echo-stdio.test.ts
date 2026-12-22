import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { encodeRpcRequest } from "../../../../packages/protocol/src/rpc-envelope.ts";
import { executeFileToolBatch } from "../../../../packages/runtime/src/agent/file-tool-execute.ts";
import { prepareFileToolBatch } from "../../../../packages/runtime/src/agent/file-tool-prepare.ts";
import {
  captureSelectedMcpTools,
  type SelectedMcpTool,
} from "../../../../packages/runtime/src/agent/file-turn-core.ts";
import { startOwnedSession } from "../../../../packages/runtime/src/commands/process-runner.ts";
import { McpConnectionRuntime } from "../../../../packages/runtime/src/mcp/connection-runtime.ts";
import {
  McpSettingsStore,
  resolveEffectiveMcpSettings,
} from "../../../../packages/runtime/src/mcp/settings.ts";
import { ProfileDraftCatalog } from "../../../../packages/runtime/src/profiles/drafts.ts";
import type { ProfileEntry } from "../../../../packages/runtime/src/profiles/resolve.ts";
import {
  createClientSubmitHandler,
  issueClientSelectionToken,
} from "../../../../packages/runtime/src/sessions/client-submit.ts";
import { RuntimeFileExecutionOwner } from "../../../../packages/runtime/src/sessions/file-execution.ts";
import { openJournal } from "../../../../packages/runtime/src/storage/journal.ts";
import { startAdmitted } from "../../../helpers/service-provider-rpc.ts";

const peer = fileURLToPath(new URL("../../../fixtures/mcp-revisions.mjs", import.meta.url));
// The fixture answers every call with its protocol version, "2025-11-25", as text.
const ENV = { A: { KEY: "11" }, B: {} } as const;

async function harness() {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-env-echo-"));
  const workspace = join(root, "workspace");
  mkdirSync(workspace, { mode: 0o700 });
  const settings = new McpSettingsStore({
    rootDirectory: join(root, "state"),
    workspaceDirectory: workspace,
  });
  for (const id of ["A", "B"])
    settings.set(
      { scope: "profile", workspaceIdentity: workspace, profileId: "profile" },
      settings.read().revision,
      {
        id,
        name: id,
        enabled: true,
        transport: {
          kind: "stdio",
          command: realpathSync(process.execPath),
          argv: [peer, "2025-11-25"],
        },
      },
    );
  const runtime = new McpConnectionRuntime({
    workspaceIdentity: workspace,
    settings: (id) => resolveEffectiveMcpSettings(settings.read(), workspace, id),
    launch: async ({ server, signal, onStdout }) => {
      const session = startOwnedSession({
        executable: server.transport.command,
        argv: server.transport.argv,
        cwd: workspace,
        env: {},
        signal,
        deadlineMs: 120_000,
        maxStdoutBytes: 16384,
        maxStderrBytes: 4096,
        maxPendingStdinBytes: 16384,
        onStdout,
      });
      const settled = (async () =>
        (await session.completed).status === "exited"
          ? ("completed" as const)
          : ("unknown" as const))();
      return { session, settled, env: ENV[server.id as "A" | "B"] };
    },
  });
  for (const id of ["A", "B"]) await runtime.connect("profile", id, new AbortController().signal);
  const journal = await openJournal(join(root, "journal.sqlite"));
  const profiles = new ProfileDraftCatalog({
    profiles: new Map<string, ProfileEntry>([
      [
        "profile",
        {
          status: "available",
          definition: { id: "profile", displayName: "P", revision: "saved:1", sections: {} },
        },
      ],
    ]),
    schemas: {
      authReferences: { kind: "object", fields: {} },
      appearance: { kind: "object", fields: {} },
      permissionRequests: { kind: "object", fields: {} },
      pluginConfiguration: { kind: "namespaces" },
    },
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
  const execution = {
    profileId: "profile",
    runId: "run",
    generation: "generation",
    configRevision: "revision",
  };
  const identity = { runtimeId: "runtime", historyId: "history", sessionId: "session" };
  const submit = createClientSubmitHandler({
    runtime: new RuntimeFileExecutionOwner({
      workspaceRoot: root,
      policy: { grants: [] },
      profiles,
      journal,
      owner: {
        requestEdit: async () => undefined,
        isRevoked: () => false,
        isRevokedNow: () => false,
      },
    }),
    trusted: { identity, clientId: "client", execution },
  });
  const submission = await submit(
    encodeRpcRequest("client.session.submit", "submit", {
      sequenceId: "submission",
      payload: { text: "Call echo" },
      selectionRevision: issueClientSelectionToken({ identity, clientId: "client", execution }),
    }),
  );
  const admitted = submission.admitted;
  if (!admitted) throw new Error("Missing real runtime admission");
  await startAdmitted(journal, admitted);
  const tools = captureSelectedMcpTools(
    runtime.select(admitted.execution, runtime.references("profile")),
    [],
    [],
  );
  const call = async (tool: SelectedMcpTool) => {
    const batch = prepareFileToolBatch(
      [{ name: tool.alias, callId: `call-${tool.alias}`, itemId: "item", arguments: "{}" }],
      new Set(),
      false,
      false,
      false,
      false,
      [tool],
    );
    if (batch.status !== "valid") throw new Error("MCP call not prepared");
    const result = await executeFileToolBatch(
      admitted,
      batch.calls,
      undefined,
      undefined,
      undefined,
      journal,
    );
    return { result, receipt: await journal.readSubmission(admitted.admission.scope) };
  };
  const tool = (server: string) => {
    const found = tools.find((item) => item.envEcho?.server === server);
    if (!found) throw new Error(`no tool for ${server}`);
    return found;
  };
  return {
    tool,
    call,
    close: async () => {
      await runtime.close();
      await journal.close();
      rmSync(root, { recursive: true, force: true });
    },
  };
}

it("withholds a 3-or-fewer-character env value a stdio server echoes, only in that server's result", async () => {
  const h = await harness();
  try {
    const a = await h.call(h.tool("A"));
    expect(a.result.toolResults[0]?.result).toEqual({
      status: "completed",
      operation: "mcp-tool",
      value: {
        content: [{ type: "text", text: "2025-[redacted:A.KEY]-25" }],
        structuredContent: { revision: "2025-[redacted:A.KEY]-25" },
      },
      notice: 'MCP server "A" echoed its env value KEY in a result; the value was withheld',
    });
    expect(JSON.stringify(a)).not.toContain("2025-11-25");
    const b = await h.call(h.tool("B"));
    expect(b.result.toolResults[0]?.result).toEqual({
      status: "completed",
      operation: "mcp-tool",
      value: {
        content: [{ type: "text", text: "2025-11-25" }],
        structuredContent: { revision: "2025-11-25" },
      },
    });
  } finally {
    await h.close();
  }
}, 20_000);

it("masks the diagnostic of an unknown outcome", async () => {
  const h = await harness();
  try {
    const tool = h.tool("A");
    const failing: SelectedMcpTool = {
      ...tool,
      catalogue: {
        entries: tool.catalogue.entries,
        invokeTool: async () => ({ status: "unknown", diagnostic: "refused token 11" }),
      },
    };
    const { result } = await h.call(failing);
    expect(result.toolResults[0]?.result).toEqual({
      status: "reconcile",
      reason: "outcome-unknown",
      diagnostic: "refused token [redacted:A.KEY]",
    });
  } finally {
    await h.close();
  }
}, 20_000);
