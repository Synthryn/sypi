import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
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
import { RuntimeCommandExecutionOwner } from "../../../../packages/runtime/src/sessions/command-execution.ts";
import { RuntimeFileExecutionOwner } from "../../../../packages/runtime/src/sessions/file-execution.ts";
import { createOriginalStore } from "../../../../packages/runtime/src/artifacts/originals.ts";
import { openJournal } from "../../../../packages/runtime/src/storage/journal.ts";
import { todoSessionKey, TodoStore } from "../../../../packages/runtime/src/tools/todo.ts";
import { setSandbox, systemHost } from "../../../../packages/runtime/src/commands/sandbox.ts";
import { JobManager, type JobLimits } from "../../../../packages/runtime/src/commands/jobs.ts";
import { configureRunTools, RunTools } from "../../../../packages/runtime/src/agent/run-tools.ts";
import { eventually } from "../../../helpers/eventually.ts";

const node = realpathSync(process.execPath);
const identity = { runtimeId: "runtime-jobs", historyId: "history-jobs", sessionId: "s1" };
const execution: ExecutionIdentity = {
  profileId: "profile-jobs",
  runId: "run-jobs",
  generation: "generation-jobs",
  configRevision: "revision-jobs",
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
    displayName: "Jobs",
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

const background = (id: string, script: string, input: Partial<ControlObject> = {}) => ({
  type: "tool_use",
  id,
  name: "command",
  input: {
    executable: node,
    argv: ["-e", script],
    cwd: ".",
    why: "Run it in the background",
    background: true,
    ...input,
  },
});

const wait = (input: Partial<ControlObject> = {}) => ({
  type: "tool_use",
  id: "c-wait",
  name: "wait",
  input: { jobs: null, timeoutSeconds: 30, until: "all", ...input },
});

interface Prompt {
  readonly bindings: { readonly decision: string };
}

/** One admitted run whose model plays `rounds` in order (a last text round is added). */
async function withRun<T>(
  options: {
    readonly limits?: Partial<JobLimits>;
    readonly mode?: "always-ask" | "approve-all";
    readonly grants?: readonly { id: string; executable: string; directory: string }[];
    readonly approve?: boolean;
  },
  rounds: readonly (readonly ControlObject[])[],
  body: (run: {
    readonly workspace: string;
    readonly tools: RunTools;
    readonly events: ActivityEvent[];
    readonly prompts: Prompt[];
    readonly sessionKey: string;
    readonly turn: () => Promise<AdmittedMessagesFileTurnResult>;
    readonly offered: () => string[];
    /** The command a call's saved original describes, as the transcript card reads it back. */
    readonly retained: (
      callId: string,
    ) => Promise<{ readonly argv: unknown; readonly stdout: unknown }>;
  }) => Promise<T>,
): Promise<T> {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-jobs-"));
  const workspace = join(temporary, "workspace");
  mkdirSync(workspace);
  const journal = await openJournal(join(temporary, "journal.sqlite"));
  const tools = new RunTools({
    todos: new TodoStore(join(temporary, "todos")),
    heartbeatMs: 0,
    ...(options.limits ? { jobs: options.limits } : {}),
  });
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
    const trusted = { identity, clientId: "client-1", execution };
    const submission = await createClientSubmitHandler({ runtime, trusted })(
      encodeRpcRequest("client.session.submit", "rpc-1", {
        sequenceId: "seq-1",
        payload: { text: "run it" },
        selectionRevision: issueClientSelectionToken(trusted),
      }),
    );
    if (!submission.admitted) throw new Error("not admitted");
    const admitted = await startAdmitted(journal, submission.admitted);
    const scope = admitted.admission.scope;
    const events: ActivityEvent[] = [];
    tools.bind(scope, (event) => events.push(event));
    const owner = new RuntimeCommandExecutionOwner({
      workspaceRoot: workspace,
      originalsDirectory: join(temporary, "originals"),
      policy: {
        grants: options.grants ?? [{ id: "node", executable: node, directory: "." }],
      },
    });
    const prompts: Prompt[] = [];
    const commandExecutor = owner.createTurnExecutor({
      admitted,
      journal,
      jobs: { manager: tools.jobs, sink: () => tools.sinkFor(scope) },
      approval: owner.approvalOptions({ mode: options.mode ?? "approve-all" }),
      requestUserApproval: (prompt) => {
        prompts.push(prompt);
        return options.approve === false
          ? { status: "denied", binding: prompt.bindings.decision }
          : { status: "approved", binding: prompt.bindings.decision };
      },
    });
    let round = 0;
    let requested: string[] = [];
    const sessionKey = todoSessionKey(scope.identity);
    try {
      return await body({
        workspace,
        tools,
        events,
        prompts,
        sessionKey,
        offered: () => requested,
        retained: async (callId) => {
          const effect = (await journal.readSubmission(scope))?.effects.find(
            (entry) => entry.effectId === callId,
          );
          if (!effect) throw new Error("no such effect");
          const value = await createOriginalStore({
            directory: join(temporary, "originals"),
            scope,
            journal,
          }).read(effect);
          const found = owner.retainedOriginal({ value, effect, profileId: execution.profileId });
          const action = found?.operation["action"] as { argv: unknown } | undefined;
          return {
            argv: action?.argv,
            stdout: (value as { result?: { stdout?: unknown } } | undefined)?.result?.stdout,
          };
        },
        turn: () =>
          runAdmittedMessagesFileLoop({
            admitted,
            journal,
            selection: { accountId: "fixture", apiKey: "synthetic", model: "fixture" },
            maxModelRequests: rounds.length + 1,
            maxOutputTokens: 64,
            commandExecutor,
            fetcher: async (_url, init) => {
              const request: { tools?: { name: string }[] } = JSON.parse(init?.body as string);
              requested = (request.tools ?? []).map((tool) => tool.name);
              return messages(rounds[round++] ?? [{ type: "text", text: "done" }]);
            },
          }),
      });
    } finally {
      await tools.jobs.cancelAll();
    }
  } finally {
    await journal.close();
    rmSync(temporary, { recursive: true, force: true });
  }
}

const jobEvents = (events: readonly ActivityEvent[]) =>
  events.flatMap((event) => (event.kind === "job.updated" ? [event] : []));

it("answers a background command at once and wait reports its exit code and output", async () => {
  await withRun(
    {},
    [[background("c-bg", "console.log('building'); process.exitCode = 3"), wait()]],
    async ({ events, turn, offered, retained }) => {
      const result = await turn();
      expect(result.status).toBe("completed");
      expect(offered()).toContain("wait");
      const [started, waited] = result.toolResults.map((entry) => entry.result);
      expect(started).toMatchObject({ status: "started", operation: "command" });
      expect(waited).toMatchObject({
        status: "completed",
        operation: "wait",
        value: {
          timedOut: false,
          jobs: [{ status: "exited", exitCode: 3, tail: expect.stringContaining("building") }],
        },
      });
      const states = jobEvents(events).map((event) => event.status);
      // The turn got its answer while the job ran: the first event is a running one.
      expect(states[0]).toBe("running");
      expect(states.at(-1)).toBe("exited");
      expect(jobEvents(events).at(-1)).toMatchObject({ callId: "c-bg", exitCode: 3 });
      // The transcript card for the call shows the command and where its output is.
      const card = await retained("c-bg");
      expect(card.argv).toEqual(["-e", expect.stringContaining("building")]);
      expect(card.stdout).toMatch(/^Started in the background as job /u);
    },
  );
});

it("a wait that times out leaves the job running and a session stop cancels it", async () => {
  await withRun(
    {},
    [[background("c-bg", "setTimeout(() => {}, 60000)"), wait({ timeoutSeconds: 1 })]],
    async ({ tools, turn, sessionKey }) => {
      const result = await turn();
      expect(result.toolResults[1]?.result).toMatchObject({
        status: "completed",
        value: { timedOut: true, jobs: [{ status: "running", exitCode: null }] },
      });
      expect(tools.jobs.list(sessionKey)[0]?.status).toBe("running");
      await tools.jobs.cancelSession(sessionKey);
      expect(tools.jobs.list(sessionKey)[0]?.status).toBe("cancelled");
    },
  );
});

it("refuses a background command past the running cap without starting it", async () => {
  await withRun(
    { limits: { maxRunning: 1 } },
    [
      [
        background("c-one", "setTimeout(() => {}, 60000)"),
        background("c-two", "setTimeout(() => {}, 60000)"),
      ],
    ],
    async ({ tools, turn, sessionKey }) => {
      const result = await turn();
      expect(result.toolResults.map((entry) => entry.result.status)).toEqual(["started", "failed"]);
      expect(result.toolResults[1]?.result).toMatchObject({
        reason: "runner-rejected",
        stderr: expect.stringContaining("1 background jobs are already running"),
      });
      expect(tools.jobs.list(sessionKey)).toHaveLength(1);
    },
  );
});

it
  .runIf(systemHost.platform === "darwin" || systemHost.tool("bwrap") !== undefined)
  .each([true, false])(
  "a command the sandbox refuses is a failure that says why (background: %s)",
  async (later) => {
    await withRun(
      {},
      [[background("c-one", "console.log(1)", { background: later })]],
      async ({ workspace, turn, tools, sessionKey }) => {
        const locked = join(workspace, ".git", "modules");
        mkdirSync(locked, { recursive: true });
        writeFileSync(join(workspace, ".git", "HEAD"), "ref: refs/heads/main\n");
        for (const name of ["objects", "refs"]) mkdirSync(join(workspace, ".git", name));
        chmodSync(locked, 0o000);
        setSandbox("workspace");
        try {
          const result = await turn();
          expect(result.toolResults[0]?.result).toMatchObject({
            status: "failed",
            reason: "runner-rejected",
            stderr: expect.stringContaining("cannot read all of the git folder"),
            cleanup: { status: "not_started" },
          });
          expect(tools.jobs.list(sessionKey)).toHaveLength(0);
        } finally {
          setSandbox("off");
          chmodSync(locked, 0o700);
        }
      },
    );
  },
);

it("a background command needs the same grant and approval as a foreground one", async () => {
  await withRun(
    { grants: [] },
    [[background("c-bg", "console.log(1)")]],
    async ({ tools, turn, sessionKey, prompts }) => {
      const result = await turn();
      expect(result.toolResults[0]?.result).toEqual({ status: "denied", reason: "policy" });
      expect(tools.jobs.list(sessionKey)).toHaveLength(0);
      expect(prompts).toHaveLength(0);
    },
  );
  await withRun(
    { mode: "always-ask", approve: false },
    [[background("c-bg", "console.log(1)")]],
    async ({ tools, turn, sessionKey, prompts }) => {
      const result = await turn();
      expect(prompts).toHaveLength(1);
      expect(result.toolResults[0]?.result).toEqual({ status: "denied", reason: "approval" });
      expect(tools.jobs.list(sessionKey)).toHaveLength(0);
    },
  );
  await withRun(
    { mode: "always-ask" },
    [[background("c-bg", "console.log(1)"), wait()]],
    async ({ turn, prompts }) => {
      const result = await turn();
      expect(prompts).toHaveLength(1);
      expect(result.toolResults[0]?.result).toMatchObject({ status: "started" });
    },
  );
});

it("offers wait only to a run that can run commands", async () => {
  await withRun({}, [[]], async ({ turn, offered }) => {
    await turn();
    expect(offered()).toContain("command");
    expect(offered()).toContain("wait");
  });
});

it("keeps a bounded redacted output window with stable offsets and per-session ownership", async () => {
  const jobs = new JobManager({ maxOutputBytes: 1000, tailBytes: 50, emitIntervalMs: 10 });
  const script =
    "process.stdout.write('api-key=hunter2-secret-value\\n'); for (let i = 0; i < 50; i++) process.stdout.write('x'.repeat(99) + '\\n');";
  const events: ActivityEvent[] = [];
  const job = jobs.start({
    sessionKey: "a",
    scope: { clientId: "c", submissionId: "s" },
    callId: "call",
    label: "node",
    sink: (event) => events.push(event),
    command: { executable: node, argv: ["-e", script], cwd: realpathSync(tmpdir()), env: {} },
  });
  if (!job) throw new Error("job did not start");
  const done = await jobs.wait({ sessionKey: "a", timeoutMs: 20_000, until: "all" });
  expect(done.jobs[0]).toMatchObject({ status: "exited", exitCode: 0 });
  const written = 100 * 50 + "api-key=hunter2-secret-value\n".length;
  expect(done.jobs[0]?.outputBytes).toBe(written);
  const range = jobs.output("a", job.jobId, { offset: 0, limit: 5000 });
  // The oldest bytes (the secret line included) left the window; offsets still count them.
  expect(range).toMatchObject({ end: written, nextOffset: written, done: true });
  expect(range?.offset).toBe(written - 1000);
  expect(range?.text).not.toContain("hunter2");
  expect(jobs.output("b", job.jobId, { offset: 0, limit: 10 })).toBeUndefined();
  expect(jobs.cancel("b", job.jobId)).toBe(false);
  expect(events.at(-1)).toMatchObject({
    kind: "job.updated",
    status: "exited",
    outputBytes: written,
  });
});

it("shows a job's output as readable, redacted lines", async () => {
  const jobs = new JobManager();
  const job = jobs.start({
    sessionKey: "a",
    scope: { clientId: "c", submissionId: "s" },
    callId: "call",
    label: "node",
    sink: undefined,
    command: {
      executable: node,
      argv: [
        "-e",
        "console.log('\\x1b[31mred\\x1b[0m line'); console.log('api-key=hunter2-secret-value'); process.stdout.write('bell\\x07\\n')",
      ],
      cwd: realpathSync(tmpdir()),
      env: {},
    },
  });
  if (!job) throw new Error("job did not start");
  await jobs.wait({ sessionKey: "a", timeoutMs: 20_000, until: "all" });
  const range = jobs.output("a", job.jobId, { offset: 0, limit: 500 });
  expect(range?.text).toBe("red line\napi-key=[redacted]\nbell\\u0007\n");
});

it("retains only the newest finished jobs of a session", async () => {
  const jobs = new JobManager({ maxRetained: 2 });
  const ids: string[] = [];
  for (let index = 0; index < 4; index++) {
    const job = jobs.start({
      sessionKey: "a",
      scope: { clientId: "c", submissionId: "s" },
      callId: `call-${index}`,
      label: "node",
      sink: undefined,
      command: {
        executable: node,
        argv: ["-e", "0"],
        cwd: realpathSync(tmpdir()),
        env: {},
      },
    });
    if (!job) throw new Error("job did not start");
    ids.push(job.jobId);
    await jobs.wait({ sessionKey: "a", jobIds: [job.jobId], timeoutMs: 20_000, until: "all" });
  }
  expect(jobs.list("a").map((job) => job.jobId)).toEqual(ids.slice(2));
});

it("a default wait reports a job that ended before it, once", async () => {
  const jobs = new JobManager();
  let ended!: () => void;
  const over = new Promise<void>((resolve) => {
    ended = resolve;
  });
  const job = jobs.start({
    sessionKey: "a",
    scope: { clientId: "c", submissionId: "s" },
    callId: "call",
    label: "node",
    sink: undefined,
    onEnd: ended,
    command: {
      executable: node,
      argv: ["-e", "console.log('quick'); process.exitCode = 4"],
      cwd: realpathSync(tmpdir()),
      env: {},
    },
  });
  if (!job) throw new Error("job did not start");
  await over;
  const first = await jobs.wait({ sessionKey: "a", timeoutMs: 1000, until: "any" });
  expect(first.jobs).toMatchObject([{ jobId: job.jobId, status: "exited", exitCode: 4 }]);
  // Handed over already: nothing is left to wait for, and the answer is immediate.
  const second = await jobs.wait({ sessionKey: "a", timeoutMs: 1000, until: "any" });
  expect(second).toEqual({ jobs: [], timedOut: false, aborted: false });
  const named = await jobs.wait({
    sessionKey: "a",
    jobIds: [job.jobId],
    timeoutMs: 1000,
    until: "all",
  });
  expect(named.jobs).toHaveLength(1);
});

it("a job a package runs itself takes the reported output and end, and a stop reaches the package", async () => {
  const jobs = new JobManager({ maxRunning: 2 });
  const events: ActivityEvent[] = [];
  const stops: string[] = [];
  const start = (label: string, stop: (() => void) | undefined) =>
    jobs.startExternal({
      sessionKey: "session",
      scope: { clientId: "plugin:tasks", submissionId: "sub" },
      callId: "call",
      label,
      sink: (event) => void events.push(event),
      stop,
    });
  const first = start("npm test", () => void stops.push("first"));
  expect(first).toMatchObject({ label: "npm test", status: "running" });
  expect(jobs.report(first?.jobId ?? "", { append: "ok 1\n" })).toBe(true);
  expect(jobs.output("session", first?.jobId ?? "", { offset: 0, limit: 100 })).toMatchObject({
    text: "ok 1\n",
    done: false,
  });
  expect(jobs.report(first?.jobId ?? "", { status: "exited", exitCode: 0 })).toBe(true);
  expect(jobs.get("session", first?.jobId ?? "")).toMatchObject({ status: "exited", exitCode: 0 });
  expect(jobs.report(first?.jobId ?? "", { status: "failed" })).toBe(false);
  expect(jobs.cancel("session", first?.jobId ?? "")).toBe(false);
  expect(events.at(-1)).toMatchObject({ kind: "job.updated", status: "exited", exitCode: 0 });

  const second = start("watch", () => void stops.push("second"));
  const quiet = start("no stop", undefined);
  expect(start("one more", undefined)).toBeUndefined();
  expect(jobs.cancel("session", quiet?.jobId ?? "")).toBe(false);
  expect(jobs.cancel("session", second?.jobId ?? "")).toBe(true);
  expect(stops).toEqual(["second"]);
  expect(jobs.get("session", second?.jobId ?? "")).toMatchObject({ status: "cancelled" });
  // Ending the session ends every job, and never waits on a package.
  await jobs.cancelSession("session");
  expect(jobs.get("session", quiet?.jobId ?? "")).toMatchObject({ status: "cancelled" });
});

it("stopping a run stops its jobs unless the job limits say they outlive it", async () => {
  const start = (jobs: JobManager) =>
    jobs.start({
      sessionKey: "a",
      scope: { clientId: "c", submissionId: "s" },
      callId: "call",
      label: "node",
      sink: undefined,
      command: {
        executable: node,
        argv: ["-e", "setTimeout(() => {}, 30000)"],
        cwd: realpathSync(tmpdir()),
        env: {},
      },
    });
  const stopping = new JobManager();
  expect(start(stopping)).toBeDefined();
  await stopping.stopForRun("a");
  const stopped = stopping.list("a");
  expect(stopped).toHaveLength(1);
  expect(stopped.every((job) => job.status !== "running")).toBe(true);

  const keeping = new JobManager({ stopWithRun: false });
  expect(start(keeping)).toBeDefined();
  await keeping.stopForRun("a");
  expect(keeping.list("a").some((job) => job.status === "running")).toBe(true);
  await keeping.cancelAll();
});

const foreground = (id: string, script: string) => ({
  type: "tool_use",
  id,
  name: "command",
  input: { executable: node, argv: ["-e", script], cwd: ".", why: "Run it" },
});

it("moves a foreground command still running after the threshold to the background", async () => {
  await withRun(
    { limits: { autoBackgroundMs: 300 } },
    [
      [
        foreground(
          "c-slow",
          "console.log('part-one'); const poll = setInterval(() => { if (require('node:fs').existsSync('release')) { clearInterval(poll); console.log('part-two'); } }, 20)",
        ),
      ],
    ],
    async ({ workspace, tools, turn, sessionKey }) => {
      const result = await turn();
      expect(result.toolResults[0]?.result).toMatchObject({
        status: "started",
        operation: "command",
      });
      expect(tools.jobs.list(sessionKey)[0]?.status).toBe("running");
      writeFileSync(join(workspace, "release"), "");
      await eventually(() => expect(tools.jobs.list(sessionKey)[0]?.status).toBe("exited"));
      const [job] = tools.jobs.list(sessionKey);
      expect(job?.exitCode).toBe(0);
      expect(job?.tail).toContain("part-one");
      expect(job?.tail).toContain("part-two");
    },
  );
});

it("keeps a call's own time limit instead of moving it to the background", async () => {
  await withRun(
    { limits: { autoBackgroundMs: 300 } },
    [
      [
        {
          ...foreground("c-limited", "setTimeout(() => {}, 20000)"),
          input: {
            executable: node,
            argv: ["-e", "setTimeout(() => {}, 20000)"],
            cwd: ".",
            why: "Run it",
            timeoutSeconds: 2,
          },
        },
      ],
    ],
    async ({ tools, turn, sessionKey }) => {
      const result = await turn();
      // Stopped by its own limit in the foreground: not moved to a job, and not refused unrun.
      expect(result.toolResults[0]?.result).toMatchObject({
        status: "completed",
        operation: "command",
        exitCode: null,
        signal: "SIGTERM",
        note: "stopped after 2 s at its time limit.",
      });
      expect(tools.jobs.list(sessionKey)).toEqual([]);
    },
  );
});

it("keeps a foreground command that ends before the threshold in front", async () => {
  await withRun(
    { limits: { autoBackgroundMs: 20_000 } },
    [[foreground("c-quick", "console.log('quick')")]],
    async ({ tools, turn, sessionKey }) => {
      const result = await turn();
      expect(result.toolResults[0]?.result).toMatchObject({
        status: "completed",
        stdout: expect.stringContaining("quick"),
      });
      expect(tools.jobs.list(sessionKey)).toEqual([]);
    },
  );
});
