import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { startAdmitted } from "../../../../tests/helpers/service-provider-rpc.ts";
import type { ActivityEvent } from "../../../protocol/src/event-contract.ts";
import { encodeRpcRequest, parseRpcEnvelope } from "../../../protocol/src/rpc-envelope.ts";
import type { ExecutionIdentity } from "../../../protocol/src/handshake-contract.ts";
import { ProfileDraftCatalog } from "../profiles/drafts.ts";
import type { ProfileDefinition, ProfileEntry, SectionSchemas } from "../profiles/resolve.ts";
import { AgentRuntime } from "../providers/antigravity/agent.ts";
import { RuntimeFileExecutionOwner } from "../sessions/file-execution.ts";
import { createClientSubmitHandler, issueClientSelectionToken } from "../sessions/client-submit.ts";
import { openJournal, type OpenJournal } from "../storage/journal.ts";
import { TodoStore } from "../tools/todo.ts";
import type { ManagedFileOwnerPort } from "../tools/managed-files/types.ts";
import { runAdmittedAcpTurn, type AcpFailure } from "./acp-turn.ts";
import type { CommandToolCall, CommandToolExecutor } from "./file-tool-prepare.ts";
import { RunTools, configureRunTools } from "./run-tools.ts";

const FAKE = fileURLToPath(new URL("../acp/fake-agent.fixture.mjs", import.meta.url));
const identity = { runtimeId: "runtime-acp", historyId: "history-acp" };
const execution: ExecutionIdentity = {
  profileId: "profile-acp",
  runId: "run-acp",
  generation: "generation-acp",
  configRevision: "revision-acp",
};
const selection = {
  accountId: "agent-account",
  apiKey: "unused-placeholder",
  model: "gemini-test",
};
const schemas: SectionSchemas = {
  authReferences: { kind: "object", fields: {} },
  appearance: { kind: "object", fields: { theme: { kind: "string", required: true } } },
  permissionRequests: { kind: "object", fields: {} },
  pluginConfiguration: { kind: "namespaces" },
};

function profiles(): ProfileDraftCatalog {
  const definition: ProfileDefinition = {
    id: execution.profileId,
    displayName: "Agent Profile",
    revision: "saved:1",
    sections: { appearance: { local: { theme: "day" } } },
  };
  return new ProfileDraftCatalog({
    profiles: new Map<string, ProfileEntry>([
      [execution.profileId, { status: "available", definition }],
    ]),
    schemas,
    builtin: {
      revision: "builtin:1",
      sections: {
        authReferences: {},
        appearance: { theme: "default" },
        permissionRequests: {},
        pluginConfiguration: {},
      },
    },
    bindings: { credential: new Set(), model: new Set() },
  });
}

const roots: string[] = [];
const journals: OpenJournal[] = [];
afterEach(async () => {
  for (const journal of journals.splice(0)) await journal.close?.();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

/** A run with a real journal, a workspace and a fake agent installed the way the managed install would be. */
async function setup(
  config: object | undefined,
  onEvent: (event: ActivityEvent) => void = () => undefined,
) {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-acp-turn-"));
  roots.push(root);
  const workspace = join(root, "workspace");
  mkdirSync(workspace, { recursive: true });
  writeFileSync(join(workspace, "notes.txt"), "one\ntwo\n");
  const install = join(root, "agent");
  const agent = new AgentRuntime(install, "Google Antigravity", { fetcher: fetch });
  if (config !== undefined) {
    mkdirSync(join(install, "1.0.0"), { recursive: true });
    const program = join(install, "1.0.0", "agent.sh");
    writeFileSync(program, `#!/bin/sh\nexec "${process.execPath}" "${FAKE}" "$1"\n`);
    chmodSync(program, 0o755);
    writeFileSync(
      join(install, "install.json"),
      JSON.stringify({
        version: "1.0.0",
        cmd: "./agent.sh",
        args: [JSON.stringify(config)],
        sha256: "0".repeat(64),
        sourceUrl: "https://dl.google.com/agent.zip",
      }),
    );
  }
  mkdirSync(join(root, "originals"), { recursive: true, mode: 0o700 });
  const journal = await openJournal(join(root, "journal.sqlite"));
  journals.push(journal);
  const tools = new RunTools({ todos: new TodoStore(join(root, "todos")), heartbeatMs: 0 });
  configureRunTools(journal, tools);
  const owner: ManagedFileOwnerPort = {
    requestEdit: async () => undefined,
    requestWrite: async () => undefined,
    isRevoked: () => false,
    isRevokedNow: () => false,
  };
  const runtime = new RuntimeFileExecutionOwner({
    workspaceRoot: workspace,
    policy: { grants: [{ id: "all", directory: ".", operations: ["read"] }] },
    originalsDirectory: join(root, "originals"),
    owner,
    profiles: profiles(),
    journal,
  });
  const submitted = await createClientSubmitHandler({
    runtime,
    trusted: {
      identity: { ...identity, sessionId: "session-acp" },
      clientId: "client-acp",
      execution,
    },
  })(
    encodeRpcRequest("client.session.submit", "submit-acp", {
      sequenceId: "acp-1",
      payload: { text: "Change the second line." },
      selectionRevision: issueClientSelectionToken({
        identity: { ...identity, sessionId: "session-acp" },
        clientId: "client-acp",
        execution,
      }),
    }),
  );
  if (!submitted.response || !submitted.admitted) throw new Error("submission was not admitted");
  if (parseRpcEnvelope(submitted.response).kind !== "response") throw new Error("not admitted");
  const admitted = await startAdmitted(journal, submitted.admitted);
  const events: ActivityEvent[] = [];
  tools.bind(admitted.admission.scope, (event) => {
    events.push(event);
    onEvent(event);
  });
  return { workspace, agent, journal, admitted, events };
}

const chunk = (kind: string, text: string) => ({
  update: { sessionUpdate: kind, content: { type: "text", text } },
});
const frame = (sessionUpdate: string, rest: Record<string, unknown>) => ({
  update: { sessionUpdate, ...rest },
});

function commands(allow: boolean) {
  const asked: CommandToolCall[] = [];
  const executor: CommandToolExecutor = {
    execute: () => Promise.reject(new Error("the agent runs its own commands")),
    decide: ({ call }) => {
      asked.push(call);
      return Promise.resolve(allow);
    },
  };
  return { executor, asked };
}

type BoxAdmitted = Awaited<ReturnType<typeof setup>>["admitted"];

describe("a turn on the provider's own agent", () => {
  it("streams the reply and mirrors the agent's edit with its diff and its command, settled at the message end", async () => {
    const box = await setup({
      steps: [
        chunk("agent_thought_chunk", "I should change line two, then check it. ".repeat(4)),
        chunk("agent_message_chunk", "Changing it. "),
        {
          ask: {
            name: "permission",
            method: "session/request_permission",
            params: {
              toolCall: {
                toolCallId: "permission-1",
                kind: "edit",
                title: "Edit notes.txt",
                content: [
                  { type: "diff", path: "notes.txt", oldText: "one\ntwo\n", newText: "one\n2\n" },
                ],
              },
              options: [
                { optionId: "yes", name: "Allow", kind: "allow_once" },
                { optionId: "no", name: "Reject", kind: "reject_once" },
              ],
            },
          },
        },
        // Executed under another call id, with no diff and no closing frame: only the message end settles it.
        frame("tool_call", {
          toolCallId: "run-1",
          kind: "edit",
          title: "Edit notes.txt",
          status: "in_progress",
          locations: [{ path: "notes.txt" }],
        }),
        frame("tool_call", {
          toolCallId: "run-2",
          kind: "execute",
          title: "Run cat notes.txt",
          status: "completed",
          rawInput: { command: "cat notes.txt" },
          rawOutput: { output: "one\n2\n", exitCode: 0 },
        }),
        chunk("agent_message_chunk", "Done. "),
      ],
    });
    const { executor, asked } = commands(true);
    const progress: string[] = [];
    const turn = await runAdmittedAcpTurn({
      admitted: box.admitted,
      journal: box.journal,
      selection,
      agent: box.agent,
      workspaceDirectory: box.workspace,
      commandExecutor: executor,
      onProgress: (text) => void progress.push(text),
    });
    box.agent.closeAll();

    expect(turn.status).toBe("completed");
    if (turn.status !== "completed") return;
    expect(turn.text.startsWith("Changing it. Done. RESULTS")).toBe(true);
    expect(progress[0]).toBe("Changing it. ");
    // The agent's permission request went to SyPi's approval, naming the program, kind and file.
    expect(asked).toHaveLength(1);
    expect(asked[0]).toMatchObject({ argv: ["edit", "notes.txt"], cwd: "." });
    expect(asked[0]?.executable).toMatch(/agent\.sh$/u);
    expect(turn.text).toContain('"optionId":"yes"');

    const submission = await box.journal.readSubmission(box.admitted.admission.scope);
    const effects = submission?.effects ?? [];
    expect(effects.map((effect) => [effect.effectId, effect.outcome])).toEqual([
      ["acp-card-1", "completed"],
      ["acp-card-2", "completed"],
    ]);
    const [edit, command] = await Promise.all(
      effects.map(
        (effect) => box.admitted.tools.originals?.read(effect) ?? Promise.resolve(undefined),
      ),
    );
    expect(edit).toMatchObject({
      operation: { kind: "provider-action", tool: "edit", target: "notes.txt" },
      result: {
        status: "completed",
        added: 1,
        removed: 1,
        diff: "--- notes.txt\n+++ notes.txt\n@@ -2,1 +2,1 @@\n-two\n+2",
      },
    });
    expect(command).toMatchObject({
      operation: { kind: "provider-action", tool: "command", target: "cat notes.txt" },
      result: { status: "completed", output: "one\n2\n", exitCode: 0 },
    });

    // Both cards were announced as tool calls and each one finished exactly once.
    const kinds = box.events.map(
      (event) => `${event.kind}:${"callId" in event ? event.callId : ""}`,
    );
    expect(kinds.filter((kind) => kind.startsWith("tool.started"))).toEqual([
      "tool.started:acp-card-1",
      "tool.started:acp-card-2",
    ]);
    expect(kinds.filter((kind) => kind.startsWith("tool.finished")).toSorted()).toEqual([
      "tool.finished:acp-card-1",
      "tool.finished:acp-card-2",
    ]);
    expect(
      box.events.some((event) => event.kind === "run.intent" && event.callId === "acp-thinking"),
    ).toBe(true);
  });

  it("tells the agent no when the approval mode refuses, and mirrors nothing it never ran", async () => {
    const box = await setup({
      steps: [
        {
          ask: {
            name: "permission",
            method: "session/request_permission",
            params: {
              toolCall: {
                toolCallId: "p1",
                kind: "execute",
                title: "Run rm -rf build",
                rawInput: { command: "rm -rf build" },
              },
              options: [
                { optionId: "yes", name: "Allow", kind: "allow_once" },
                { optionId: "no", name: "Reject", kind: "reject_once" },
              ],
            },
          },
        },
      ],
    });
    const { executor, asked } = commands(false);
    const turn = await runAdmittedAcpTurn({
      admitted: box.admitted,
      journal: box.journal,
      selection,
      agent: box.agent,
      workspaceDirectory: box.workspace,
      commandExecutor: executor,
    });
    box.agent.closeAll();
    expect(turn.status === "completed" && turn.text.includes('"optionId":"no"')).toBe(true);
    expect(asked[0]).toMatchObject({ argv: ["execute", "rm -rf build"] });
    expect((await box.journal.readSubmission(box.admitted.admission.scope))?.effects).toEqual([]);
  });

  it("never lets the agent act when the run has no approval path at all", async () => {
    const box = await setup({
      steps: [
        {
          ask: {
            name: "permission",
            method: "session/request_permission",
            params: {
              toolCall: { toolCallId: "p1", kind: "edit", title: "Edit" },
              options: [
                { optionId: "yes", name: "Allow", kind: "allow_once" },
                { optionId: "no", name: "Reject", kind: "reject_once" },
              ],
            },
          },
        },
      ],
    });
    const turn = await runAdmittedAcpTurn({
      admitted: box.admitted,
      journal: box.journal,
      selection,
      agent: box.agent,
      workspaceDirectory: box.workspace,
    });
    box.agent.closeAll();
    expect(turn.status === "completed" && turn.text.includes('"optionId":"no"')).toBe(true);
  });

  it("settles a card as stopped when the person stops the turn, and lets the next message go on", async () => {
    const controller = new AbortController();
    const box = await setup(
      {
        steps: [
          frame("tool_call", {
            toolCallId: "run-1",
            kind: "execute",
            title: "Run sleep 60",
            status: "in_progress",
            rawInput: { command: "sleep 60" },
          }),
          { untilCancelled: true },
        ],
      },
      (event) => {
        if (event.kind === "tool.started") controller.abort();
      },
    );
    const turn = await runAdmittedAcpTurn({
      admitted: box.admitted,
      journal: box.journal,
      selection,
      agent: box.agent,
      workspaceDirectory: box.workspace,
      signal: controller.signal,
    });
    box.agent.closeAll();
    expect(turn.status).toBe("stopped");
    const effects = (await box.journal.readSubmission(box.admitted.admission.scope))?.effects ?? [];
    expect(effects.map((effect) => effect.outcome)).toEqual(["cancelled"]);
  });

  it("offers the install, not a vague failure, when the agent is not installed", async () => {
    const box = await setup(undefined);
    const failures: [AcpFailure, string][] = [];
    const turn = await runAdmittedAcpTurn({
      admitted: box.admitted,
      journal: box.journal,
      selection,
      agent: box.agent,
      workspaceDirectory: box.workspace,
      onFailure: (failure, detail) => void failures.push([failure, detail]),
    });
    expect(turn.status).toBe("provider-failed");
    expect(failures).toHaveLength(1);
    expect(failures[0]?.[0]).toBe("provider-unreachable");
    expect(failures[0]?.[1]).toMatch(/not installed.*Approve its install/u);
  });

  const asChild = (admitted: BoxAdmitted, tools: string[]): BoxAdmitted => {
    const { queue } = admitted.admission.receipt;
    const child = { snapshot: { role: { tools: tools.map((id) => ({ kind: "core", id })) } } };
    return {
      ...admitted,
      admission: {
        ...admitted.admission,
        receipt: {
          ...admitted.admission.receipt,
          queue: { ...queue, enqueue: { ...queue?.enqueue, child } },
        },
      },
    } as unknown as BoxAdmitted;
  };

  it("refuses a child run whose role narrows the tools, but not one that holds them all", async () => {
    const run = async (tools: string[]) => {
      const box = await setup(undefined);
      const failures: string[] = [];
      await runAdmittedAcpTurn({
        admitted: asChild(box.admitted, tools),
        journal: box.journal,
        selection,
        agent: box.agent,
        workspaceDirectory: box.workspace,
        onFailure: (_failure, detail) => void failures.push(detail),
      });
      return failures;
    };
    expect(await run(["read"])).toEqual([expect.stringMatching(/child run whose role narrows/u)]);
    const all = ["read", "search", "workspace_search", "edit", "write", "command"];
    expect(await run(all)).toEqual([expect.stringMatching(/not installed/u)]);
  });
});
