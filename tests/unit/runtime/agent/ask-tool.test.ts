import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import type { ActivityEvent } from "../../../../packages/protocol/src/event-contract.ts";
import type { ExecutionIdentity } from "../../../../packages/protocol/src/handshake-contract.ts";
import { encodeRpcRequest } from "../../../../packages/protocol/src/rpc-envelope.ts";
import type { ControlObject } from "../../../../packages/protocol/src/session-contract.ts";
import { startAdmitted } from "../../../helpers/service-provider-rpc.ts";
import { ProfileDraftCatalog } from "../../../../packages/runtime/src/profiles/drafts.ts";
import type {
  ProfileDefinition,
  ProfileEntry,
  SectionSchemas,
} from "../../../../packages/runtime/src/profiles/resolve.ts";
import {
  runAdmittedMessagesFileLoop,
  type AdmittedMessagesFileTurnResult,
} from "../../../../packages/runtime/src/agent/messages-file-turn.ts";
import {
  createClientSubmitHandler,
  issueClientSelectionToken,
} from "../../../../packages/runtime/src/sessions/client-submit.ts";
import { RuntimeFileExecutionOwner } from "../../../../packages/runtime/src/sessions/file-execution.ts";
import { openJournal } from "../../../../packages/runtime/src/storage/journal.ts";
import { parseAskArguments } from "../../../../packages/runtime/src/tools/ask.ts";
import { TodoStore } from "../../../../packages/runtime/src/tools/todo.ts";
import { configureRunTools, RunTools } from "../../../../packages/runtime/src/agent/run-tools.ts";

const identity = { runtimeId: "runtime-ask", historyId: "history-ask" };
const execution: ExecutionIdentity = {
  profileId: "profile-ask",
  runId: "run-ask",
  generation: "generation-ask",
  configRevision: "revision-ask",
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
    displayName: "Ask",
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
    events.map((e) => `event: ${e["type"] as string}\ndata: ${JSON.stringify(e)}\n\n`).join(""),
    { headers: { "content-type": "text/event-stream" } },
  );
}

const ask = (input: Partial<ControlObject> = {}): ControlObject => ({
  type: "tool_use",
  id: "c-ask",
  name: "ask",
  input: {
    question: "Which package manager?",
    mode: "single",
    options: [
      { label: "pnpm", description: "fast" },
      { label: "npm", description: null },
    ],
    recommended: ["pnpm"],
    timeoutSeconds: null,
    ...input,
  },
});

async function withRun<T>(
  setup: (tools: RunTools) => void,
  body: (run: {
    readonly tools: RunTools;
    readonly events: ActivityEvent[];
    readonly offered: () => string[];
    readonly turn: (signal?: AbortSignal) => Promise<AdmittedMessagesFileTurnResult>;
    readonly asked: () => Promise<Extract<ActivityEvent, { kind: "ask.requested" }>>;
  }) => Promise<T>,
  blocks: readonly ControlObject[] = [ask()],
): Promise<T> {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-ask-"));
  const workspace = join(temporary, "workspace");
  mkdirSync(workspace);
  const journal = await openJournal(join(temporary, "journal.sqlite"));
  const tools = new RunTools({ todos: new TodoStore(join(temporary, "todos")), heartbeatMs: 0 });
  setup(tools);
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
        payload: { text: "decide something" },
        selectionRevision: issueClientSelectionToken(trusted),
      }),
    );
    if (!submission.admitted) throw new Error("not admitted");
    const admitted = await startAdmitted(journal, submission.admitted);
    const events: ActivityEvent[] = [];
    const waiting: ((event: ActivityEvent) => void)[] = [];
    tools.bind(admitted.admission.scope, (event) => {
      events.push(event);
      for (const listener of waiting) listener(event);
    });
    let round = 0;
    let requested: string[] = [];
    return await body({
      tools,
      events,
      offered: () => requested,
      asked: () =>
        new Promise((resolve) => {
          const found = events.find((event) => event.kind === "ask.requested");
          if (found) resolve(found);
          else
            waiting.push((event) => {
              if (event.kind === "ask.requested") resolve(event);
            });
        }),
      turn: (signal) =>
        runAdmittedMessagesFileLoop({
          admitted,
          journal,
          selection: { accountId: "fixture", apiKey: "synthetic", model: "fixture" },
          maxModelRequests: 4,
          maxOutputTokens: 64,
          ...(signal ? { signal } : {}),
          fetcher: async (_url, init) => {
            const request: { tools?: { name: string }[] } = JSON.parse(init?.body as string);
            requested = (request.tools ?? []).map((tool) => tool.name);
            return messages(round++ === 0 ? blocks : [{ type: "text", text: "done" }]);
          },
        }),
    });
  } finally {
    await journal.close();
    rmSync(temporary, { recursive: true, force: true });
  }
}

const resultOf = (turn: AdmittedMessagesFileTurnResult): unknown =>
  turn.toolResults.find((entry) => entry.callId === "c-ask")?.result;

it("pauses the turn on a question and resumes with the answer as the tool result", async () => {
  await withRun(
    () => undefined,
    async ({ tools, events, turn, asked, offered }) => {
      const running = turn();
      const question = await asked();
      expect(question).toMatchObject({
        mode: "single",
        question: "Which package manager?",
        options: [
          { label: "pnpm", description: "fast" },
          { label: "npm", description: null },
        ],
        recommended: ["pnpm"],
        deadline: null,
      });
      let settled = false;
      void running.then(() => (settled = true));
      await new Promise((resolve) => setImmediate(resolve));
      expect(settled).toBe(false);
      expect(tools.asks.answer(question.askId, { selected: ["npm"], text: "" })).toBe("accepted");
      const finished = await running;
      expect(finished.status).toBe("completed");
      expect(resultOf(finished)).toEqual({
        status: "completed",
        operation: "ask",
        value: {
          outcome: "answered",
          question: "Which package manager?",
          selected: ["npm"],
          text: null,
        },
      });
      expect(events.filter((event) => event.kind === "ask.resolved")).toMatchObject([
        { askId: question.askId, outcome: "answered" },
      ]);
      expect(offered()).toContain("ask");
      expect(tools.asks.answer(question.askId, { selected: ["pnpm"], text: "" })).toBe("unknown");
    },
  );
});

it("refuses answers that do not fit the question and keeps waiting", async () => {
  await withRun(
    () => undefined,
    async ({ tools, turn, asked }) => {
      const running = turn();
      const { askId } = await asked();
      expect(tools.asks.answer(askId, { selected: ["yarn"], text: "" })).toBe("invalid");
      expect(tools.asks.answer(askId, { selected: ["pnpm", "npm"], text: "" })).toBe("invalid");
      expect(tools.asks.answer(askId, { selected: [], text: "  " })).toBe("invalid");
      // Another option plus their own words is a valid answer.
      expect(tools.asks.answer(askId, { selected: [], text: "bun, please" })).toBe("accepted");
      expect(resultOf(await running)).toMatchObject({
        value: { outcome: "answered", selected: [], text: "bun, please" },
      });
    },
  );
});

it("reports a skip as a skip", async () => {
  await withRun(
    () => undefined,
    async ({ tools, turn, asked }) => {
      const running = turn();
      const { askId } = await asked();
      expect(tools.asks.answer(askId, null)).toBe("accepted");
      expect(resultOf(await running)).toMatchObject({
        value: { outcome: "skipped", selected: [], text: null },
      });
    },
  );
});

it("answers with the recommended option when the question times out", async () => {
  await withRun(
    () => undefined,
    async ({ turn, asked, events }) => {
      const started = Date.now();
      const running = turn();
      const question = await asked();
      expect(question.deadline).toBeGreaterThanOrEqual(started + 1000);
      expect(question.deadline).toBeLessThanOrEqual(Date.now() + 1000);
      const finished = await running;
      expect(resultOf(finished)).toMatchObject({
        value: { outcome: "timed-out", selected: ["pnpm"], text: null },
      });
      expect(events.some((e) => e.kind === "ask.resolved" && e.outcome === "timed-out")).toBe(true);
    },
    [ask({ timeoutSeconds: 1 })],
  );
});

it("uses the user's default timeout when the model gives none", async () => {
  await withRun(
    (tools) => tools.asks.configure({ enabled: true, timeoutSeconds: 1 }),
    async ({ turn, asked }) => {
      const running = turn();
      expect((await asked()).deadline).not.toBeNull();
      expect(resultOf(await running)).toMatchObject({ value: { outcome: "timed-out" } });
    },
  );
});

it("cancels the question when the run is stopped", async () => {
  await withRun(
    () => undefined,
    async ({ tools, turn, asked, events }) => {
      const controller = new AbortController();
      const running = turn(controller.signal);
      const { askId } = await asked();
      controller.abort();
      const finished = await running;
      expect(finished.status).toBe("stopped");
      expect(events.filter((event) => event.kind === "ask.resolved")).toMatchObject([
        { askId, outcome: "cancelled" },
      ]);
      expect(tools.asks.answer(askId, null)).toBe("unknown");
    },
  );
});

it("does not offer the tool when the user turned it off", async () => {
  await withRun(
    (tools) => tools.asks.configure({ enabled: false, timeoutSeconds: 0 }),
    async ({ turn, offered }) => {
      await turn();
      expect(offered().length).toBeGreaterThan(0);
      expect(offered()).not.toContain("ask");
    },
    [{ type: "text", text: "no question needed" }],
  );
});

it("normalises what the model sends and refuses what cannot be asked", () => {
  const base = {
    question: " Which? ",
    mode: "multiple",
    options: [
      { label: "a", description: "" },
      { label: "b", description: null },
    ],
    recommended: ["b", "nowhere"],
    timeoutSeconds: null,
  };
  expect(parseAskArguments(base)).toEqual({
    question: "Which?",
    mode: "multiple",
    options: [
      { label: "a", description: null },
      { label: "b", description: null },
    ],
    recommended: ["b"],
    timeoutSeconds: null,
  });
  expect(parseAskArguments({ ...base, mode: "single", recommended: ["a", "b"] })).toMatchObject({
    recommended: ["a"],
  });
  expect(parseAskArguments({ ...base, mode: "text" })).toMatchObject({
    options: [],
    recommended: [],
  });
  expect(parseAskArguments({ ...base, options: null })).toBeUndefined();
  expect(parseAskArguments({ ...base, question: "  " })).toBeUndefined();
  expect(parseAskArguments({ ...base, mode: "dial" })).toBeUndefined();
  expect(parseAskArguments({ ...base, timeoutSeconds: 0 })).toBeUndefined();
  expect(parseAskArguments({ ...base, options: [{ label: "a" }, { label: "a" }] })).toBeUndefined();
});

it("lowers a longer time limit to the user's cap, and a cap of 0 removes it", async () => {
  const limits: (number | null)[] = [];
  for (const maxTimeoutSeconds of [60, 0]) {
    await withRun(
      (tools) => tools.asks.configure({ enabled: true, timeoutSeconds: 0, maxTimeoutSeconds }),
      async ({ tools, turn, asked }) => {
        const started = Date.now();
        const running = turn();
        const { askId, deadline } = await asked();
        limits.push(deadline === null ? null : Math.round((deadline - started) / 10_000) * 10);
        tools.asks.answer(askId, null);
        await running;
      },
      [ask({ timeoutSeconds: 3600 })],
    );
  }
  // test-lint-allow no-wall-clock-assertion: the deadline is a clock time, rounded to 10 s, so the cap shows only against the start
  expect(limits).toEqual([60, null]);
});
