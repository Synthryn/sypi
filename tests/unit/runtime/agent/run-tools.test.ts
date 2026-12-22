import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import type { ActivityEvent } from "../../../../packages/protocol/src/event-contract.ts";
import { encodeRpcRequest } from "../../../../packages/protocol/src/rpc-envelope.ts";
import type { ExecutionIdentity } from "../../../../packages/protocol/src/handshake-contract.ts";
import type { ControlObject } from "../../../../packages/protocol/src/session-contract.ts";
import { startAdmitted } from "../../../helpers/service-provider-rpc.ts";
import { ProfileDraftCatalog } from "../../../../packages/runtime/src/profiles/drafts.ts";
import type {
  ProfileDefinition,
  ProfileEntry,
  SectionSchemas,
} from "../../../../packages/runtime/src/profiles/resolve.ts";
import {
  createClientSubmitHandler,
  issueClientSelectionToken,
} from "../../../../packages/runtime/src/sessions/client-submit.ts";
import { RuntimeFileExecutionOwner } from "../../../../packages/runtime/src/sessions/file-execution.ts";
import { openJournal } from "../../../../packages/runtime/src/storage/journal.ts";
import {
  applyTodoOperation,
  parseTodoArguments,
  TodoStore,
  type TodoPhase,
} from "../../../../packages/runtime/src/tools/todo.ts";
import { withSessionTools } from "../../../../packages/runtime/src/agent/file-turn-core.ts";
import { runAdmittedMessagesFileLoop } from "../../../../packages/runtime/src/agent/messages-file-turn.ts";
import { configureRunTools, RunTools } from "../../../../packages/runtime/src/agent/run-tools.ts";

const init = (phases: Record<string, string[]>) =>
  ({
    op: "init",
    phases: Object.entries(phases).map(([name, items]) => ({ name, items })),
  }) as const;

function statuses(phases: readonly TodoPhase[]): string[] {
  return phases.flatMap((phase) => phase.items.map((item) => `${item.content}:${item.status}`));
}

it("applies todo operations atomically and refuses invalid ones with a clear error", () => {
  const started = applyTodoOperation([], init({ Build: ["a", "b"], Ship: ["c"] }));
  if (!started.ok) throw new Error("init failed");
  expect(statuses(started.phases)).toEqual(["a:in_progress", "b:pending", "c:pending"]);

  const bad = applyTodoOperation(started.phases, { op: "done", task: "missing" });
  expect(bad).toEqual({
    ok: false,
    errors: ['Task "missing" not found; pass its full text exactly'],
  });
  expect(applyTodoOperation(started.phases, { op: "start", items: ["a", "b"] })).toMatchObject({
    ok: false,
  });
  expect(applyTodoOperation(started.phases, init({ X: ["t", "t"] }))).toMatchObject({ ok: false });
  expect(applyTodoOperation(started.phases, { op: "append", items: ["a"] })).toMatchObject({
    ok: false,
  });

  const done = applyTodoOperation(started.phases, { op: "done", task: "a" });
  if (!done.ok) throw new Error("done failed");
  expect(statuses(done.phases)).toEqual(["a:done", "b:in_progress", "c:pending"]);

  const dropped = applyTodoOperation(done.phases, { op: "drop", phase: "Ship" });
  if (!dropped.ok) throw new Error("drop failed");
  expect(statuses(dropped.phases)).toEqual(["a:done", "b:in_progress", "c:dropped"]);

  const appended = applyTodoOperation(dropped.phases, { op: "append", items: ["d"] });
  if (!appended.ok) throw new Error("append failed");
  // Without a phase, append lands in the active task's phase.
  expect(statuses(appended.phases)).toEqual(["a:done", "b:in_progress", "d:pending", "c:dropped"]);
  expect(parseTodoArguments({ op: "explode" })).toHaveProperty("error");
  expect(parseTodoArguments({ op: "done", task: "", phases: null })).toHaveProperty("error");
  expect(parseTodoArguments({ op: "done", task: "a", phases: null, items: null })).toEqual({
    op: "done",
    task: "a",
  });
});

it("persists the todo list per session and survives a torn journal tail", () => {
  const directory = mkdtempSync(join(realpathSync(tmpdir()), "sypi-todos-"));
  try {
    const store = new TodoStore(directory);
    store.apply("session/one", { op: "init", phases: [{ name: "P", items: ["a", "b"] }] });
    store.apply("session/one", { op: "done", task: "a" });
    store.apply("session/two", { op: "init", phases: [{ name: "Q", items: ["z"] }] });
    expect(store.apply("session/one", { op: "done", task: "nope" }).ok).toBe(false);

    const reloaded = new TodoStore(directory);
    expect(statuses(reloaded.read("session/one"))).toEqual(["a:done", "b:in_progress"]);
    expect(statuses(reloaded.read("session/two"))).toEqual(["z:in_progress"]);
    expect(reloaded.read("session/none")).toEqual([]);

    const file = join(directory, `${encodeURIComponent("session/one")}.jsonl`);
    writeFileSync(file, '[{"name":"P","items":[{"content":"a","status":"done"}]}]\n[{"na', "utf8");
    expect(statuses(new TodoStore(directory).read("session/one"))).toEqual(["a:done"]);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

it.each([
  "responses",
  "messages",
  "generate-content",
  "bedrock-converse",
  "chat-completions",
] as const)("%s tool tables offer todo and an optional intent on built-in tools", (provider) => {
  const read: ControlObject =
    provider === "responses"
      ? {
          type: "function",
          name: "read",
          parameters: {
            type: "object",
            properties: { path: { type: "string" } },
            required: ["path"],
          },
          strict: true,
        }
      : provider === "messages"
        ? {
            name: "read",
            input_schema: {
              type: "object",
              properties: { path: { type: "string" } },
              required: ["path"],
            },
          }
        : provider === "generate-content"
          ? {
              functionDeclarations: [
                {
                  name: "read",
                  parametersJsonSchema: {
                    type: "object",
                    properties: { path: { type: "string" } },
                    required: ["path"],
                  },
                },
              ],
            }
          : provider === "bedrock-converse"
            ? {
                toolSpec: {
                  name: "read",
                  inputSchema: {
                    json: {
                      type: "object",
                      properties: { path: { type: "string" } },
                      required: ["path"],
                    },
                  },
                },
              }
            : {
                type: "function",
                function: {
                  name: "read",
                  parameters: {
                    type: "object",
                    properties: { path: { type: "string" } },
                    required: ["path"],
                  },
                  strict: true,
                },
              };
  const text = JSON.stringify(withSessionTools(provider, [read]));
  expect(text).toContain('"todo"');
  expect(text.match(/"intent":\{/gu)?.length).toBe(3);
});

const identity = { runtimeId: "runtime-run-tools", historyId: "history-run-tools" };
const execution: ExecutionIdentity = {
  profileId: "profile-run-tools",
  runId: "run-run-tools",
  generation: "generation-run-tools",
  configRevision: "revision-run-tools",
};
const schemas: SectionSchemas = {
  authReferences: { kind: "object", fields: {} },
  appearance: { kind: "object", fields: { theme: { kind: "string", required: true } } },
  permissionRequests: { kind: "object", fields: {} },
  pluginConfiguration: { kind: "namespaces" },
};

function catalog(): ProfileDraftCatalog {
  const definition: ProfileDefinition = {
    id: execution.profileId,
    displayName: "Run tools",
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

function messages(blocks: readonly ControlObject[]): Response {
  const hasTool = blocks.some((block) => block["type"] === "tool_use");
  const events: ControlObject[] = [
    {
      type: "message_start",
      message: {
        type: "message",
        id: "msg",
        model: "m",
        role: "assistant",
        content: [],
        usage: { input_tokens: 1 },
      },
    },
    ...blocks.flatMap((block, index) => [
      { type: "content_block_start", index, content_block: block },
      { type: "content_block_stop", index },
    ]),
    {
      type: "message_delta",
      delta: { stop_reason: hasTool ? "tool_use" : "end_turn", stop_sequence: null },
      usage: { output_tokens: 1 },
    },
    { type: "message_stop" },
  ];
  return new Response(
    events
      .map((e) => `event: ${(e as { type: string }).type}\ndata: ${JSON.stringify(e)}\n\n`)
      .join(""),
    { headers: { "content-type": "text/event-stream" } },
  );
}

const use = (id: string, name: string, input: ControlObject): ControlObject => ({
  type: "tool_use",
  id,
  name,
  input,
});

it("a turn journals todos, emits intents (model and derived) and times a long command", async () => {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-run-tools-"));
  const workspace = join(temporary, "workspace");
  mkdirSync(workspace);
  writeFileSync(join(workspace, "note.txt"), "original\n");
  const journal = await openJournal(join(temporary, "journal.sqlite"));
  const todoDirectory = join(temporary, "todos");
  const tools = new RunTools({ todos: new TodoStore(todoDirectory), heartbeatMs: 20 });
  configureRunTools(journal, tools);
  try {
    const runtime = new RuntimeFileExecutionOwner({
      workspaceRoot: workspace,
      policy: { grants: [{ id: "all-files", directory: ".", operations: ["read"] }] },
      owner: {
        requestEdit: async () => undefined,
        requestWrite: async () => undefined,
        isRevoked: () => false,
        isRevokedNow: () => false,
      },
      profiles: catalog(),
      journal,
    });
    const trusted = { identity: { ...identity, sessionId: "s1" }, clientId: "client-1", execution };
    const submission = await createClientSubmitHandler({ runtime, trusted })(
      encodeRpcRequest("client.session.submit", "rpc-1", {
        sequenceId: "seq-1",
        payload: { text: "plan and run" },
        selectionRevision: issueClientSelectionToken(trusted),
      }),
    );
    if (!submission.admitted) throw new Error("not admitted");
    const admitted = await startAdmitted(journal, submission.admitted);
    const events: ActivityEvent[] = [];
    let reported!: () => void;
    const longRunning = new Promise<void>((resolve) => (reported = resolve));
    tools.bind(admitted.admission.scope, (event) => {
      events.push(event);
      const beats = events.filter((seen) => seen.kind === "tool.elapsed");
      if (beats.length >= 2 && (beats.at(-1)?.elapsedMs ?? 0) >= 100) reported();
    });

    const rounds: (readonly ControlObject[])[] = [
      [
        use("c-todo", "todo", {
          op: "init",
          phases: [{ name: "Work", items: ["read note", "run check"] }],
          intent: "Plan the work",
        }),
        use("c-read", "read", { path: "note.txt", range: null }),
        use("c-cmd", "command", {
          executable: "/bin/sleep",
          argv: ["1"],
          cwd: ".",
          why: "slow check",
          intent: null,
        }),
      ],
      [use("c-bad", "todo", { op: "done", task: "nonexistent" })],
      [use("c-good", "todo", { op: "done", task: "read note" })],
      [{ type: "text", text: "done" }],
    ];
    let round = 0;
    const turn = await runAdmittedMessagesFileLoop({
      admitted,
      journal,
      selection: { accountId: "fixture", apiKey: "synthetic", model: "fixture" },
      maxModelRequests: 6,
      maxOutputTokens: 64,
      commandExecutor: {
        timeoutMs: 30_000,
        execute: async () => {
          // Finish only once heartbeats have reported a long-running command.
          await longRunning;
          return { status: "denied", reason: "policy" };
        },
      },
      fetcher: async () => messages(rounds[round++] ?? []),
    });
    if (turn.status !== "completed") throw new Error(`turn ended ${turn.status}`);
    const results = turn.toolResults;
    const byId = (id: string) => results.find((entry) => entry.callId === id)?.result;
    expect(byId("c-todo")).toMatchObject({ status: "completed", operation: "todo" });
    expect(byId("c-bad")).toMatchObject({
      status: "failed",
      reason: "invalid-operation",
      errors: ['Task "nonexistent" not found; pass its full text exactly'],
    });
    expect(byId("c-good")).toMatchObject({ status: "completed", operation: "todo" });

    const intents = events.filter((event) => event.kind === "run.intent");
    expect(intents.map((event) => [event.callId, event.text, event.source])).toEqual([
      ["c-todo", "Plan the work", "model"],
      ["c-read", "Read note.txt", "derived"],
      ["c-cmd", "Run sleep 1", "derived"],
      ["c-bad", "Update the todo list (done)", "derived"],
      ["c-good", "Update the todo list (done)", "derived"],
    ]);

    const command = events.filter((event) => "callId" in event && event.callId === "c-cmd");
    expect(command[1]).toMatchObject({ kind: "tool.started", tool: "command", timeoutMs: 30_000 });
    expect(command.filter((event) => event.kind === "tool.elapsed").length).toBeGreaterThanOrEqual(
      2,
    );
    const finished = command.at(-1);
    expect(finished).toMatchObject({ kind: "tool.finished", outcome: "denied" });
    expect((finished as { elapsedMs: number }).elapsedMs).toBeGreaterThanOrEqual(100);

    const updates = events.filter((event) => event.kind === "todo.updated");
    expect(updates.map((event) => statuses(event.phases))).toEqual([
      ["read note:in_progress", "run check:pending"],
      ["read note:done", "run check:in_progress"],
    ]);

    const key = JSON.stringify([identity.runtimeId, identity.historyId, "s1"]);
    expect(statuses(new TodoStore(todoDirectory).read(key))).toEqual([
      "read note:done",
      "run check:in_progress",
    ]);
  } finally {
    await journal.close();
    rmSync(temporary, { recursive: true, force: true });
  }
}, 30_000);
