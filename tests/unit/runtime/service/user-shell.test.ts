import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { connectPrivateLocalService } from "../../../../packages/client/src/local-connection.ts";
import { createRemoteProfilePeer } from "../../../../packages/client/src/remote-profile-peer.ts";
import type { RuntimeClientSnapshot } from "../../../../packages/client/src/snapshot.ts";
import {
  encodeRpcRequest,
  parseRpcEnvelope,
} from "../../../../packages/protocol/src/rpc-envelope.ts";
import type { ControlObject } from "../../../../packages/protocol/src/session-contract.ts";
import { startPrivateRuntimeApplication } from "../../../../packages/runtime/src/service/application.ts";

import { object } from "../../../helpers/service-provider-rpc.ts";

/** One reply with the model's final message, so a submitted prompt completes. */
function finalReply(): Response {
  const item: ControlObject = {
    type: "message",
    id: "final-item",
    role: "assistant",
    status: "completed",
    content: [{ type: "output_text", text: "Read it.", annotations: [] }],
  };
  const events: (ControlObject & { readonly type: string })[] = [
    { type: "response.output_item.added", output_index: 0, response_id: "r", item },
    { type: "response.output_item.done", response_id: "r", output_index: 0, item },
    {
      type: "response.completed",
      response_id: "r",
      response: { id: "r", status: "completed", output: [item] },
    },
  ];
  return new Response(
    events.map((event) => `event: ${event["type"]}\ndata: ${JSON.stringify(event)}\n\n`).join(""),
    { headers: { "content-type": "text/event-stream" } },
  );
}

/** One reply in which the model calls the command tool with `args`. */
function commandCallReply(args: ControlObject): Response {
  const item: ControlObject = {
    type: "function_call",
    id: "call-item",
    call_id: "model-command",
    name: "command",
    arguments: JSON.stringify(args),
  };
  const events: (ControlObject & { readonly type: string })[] = [
    { type: "response.output_item.added", output_index: 0, response_id: "r0", item },
    {
      type: "response.function_call_arguments.done",
      response_id: "r0",
      output_index: 0,
      item_id: "call-item",
      arguments: JSON.stringify(args),
    },
    { type: "response.output_item.done", response_id: "r0", output_index: 0, item },
    {
      type: "response.completed",
      response_id: "r0",
      response: { id: "r0", status: "completed", output: [item] },
    },
  ];
  return new Response(
    events.map((event) => `event: ${event["type"]}\ndata: ${JSON.stringify(event)}\n\n`).join(""),
    { headers: { "content-type": "text/event-stream" } },
  );
}

type Answer = "allow-once" | "allow-session" | "deny" | "none";

interface Harness {
  readonly workspace: string;
  readonly stateDirectory: string;
  readonly requests: string[];
  readonly asked: string[];
  readonly peer: ReturnType<typeof createRemoteProfilePeer>;
  /** What the next command approval is answered with; `none` leaves it pending. */
  answer: Answer;
  call(method: string, params: ControlObject): Promise<ReturnType<typeof parseRpcEnvelope>>;
  selectionRevision(): string;
  /** Re-reads the workspace after each runtime notice until `done` holds for it. */
  until(done: (snapshot: RuntimeClientSnapshot) => boolean): Promise<RuntimeClientSnapshot>;
}

let cleanup: (() => Promise<void>) | undefined;
afterEach(async () => {
  await cleanup?.();
  cleanup = undefined;
});

const NOTICES = new Set([
  "runtime.shell.updated",
  "runtime.session.terminal",
  "runtime.command.approval.pending",
  "runtime.command.approval.resolved",
]);

/** `modelCall`, when given, is what the model's first reply asks the command tool to run. */
async function start(modelCall?: ControlObject): Promise<Harness> {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-user-shell-"));
  const workspace = join(root, "workspace");
  const stateDirectory = join(root, "state");
  mkdirSync(workspace);
  mkdirSync(stateDirectory, { mode: 0o700 });
  writeFileSync(join(workspace, "notes.txt"), "one\ntwo\nthree\nfour\n");
  writeFileSync(join(workspace, "secret.log"), "do not attach\n");
  writeFileSync(join(workspace, ".gitignore"), "*.log\n");
  writeFileSync(join(root, "outside.txt"), "outside\n");
  execFileSync("git", ["init", "-q"], { cwd: workspace });
  const requests: string[] = [];
  const application = await startPrivateRuntimeApplication({
    stateDirectory,
    workspaceDirectory: workspace,
    commandPolicy: { grants: [], limits: { deadlineMs: 8000 } },
    provider: {
      label: "Synthetic",
      credentialReference: "fixture-credential",
      modelReference: "fixture-model",
      selection: { accountId: "fixture-account", apiKey: "synthetic-key", model: "fixture-model" },
      fetcher: async (_url, init) => {
        requests.push(typeof init?.body === "string" ? init.body : "");
        return requests.length === 1 && modelCall !== undefined
          ? commandCallReply(modelCall)
          : finalReply();
      },
    },
  });
  const client = await connectPrivateLocalService({
    socketPath: application.socketPath,
    credentialPath: application.credentialPaths.user,
  });
  const peer = createRemoteProfilePeer(client);
  let sequence = 0;
  const call: Harness["call"] = async (method, params) =>
    parseRpcEnvelope(
      await client.sendFrame(encodeRpcRequest(method, `shell-test-${++sequence}`, params)),
    );
  let notices = 0;
  const waiting: (() => void)[] = [];
  const harness: Harness = {
    workspace,
    stateDirectory,
    requests,
    peer,
    asked: [],
    answer: "allow-once",
    call,
    selectionRevision: () => {
      throw new Error("not opened yet");
    },
    async until(done) {
      for (;;) {
        const seen = notices;
        const snapshot = (await peer.openWorkspace()).runtime;
        if (done(snapshot)) return snapshot;
        if (notices === seen) {
          await new Promise<void>((resolve) => waiting.push(resolve));
        }
      }
    },
  };
  const stopListening = client.onFrame((frame) => {
    const notice = parseRpcEnvelope(frame);
    if (notice.kind !== "notification" || !NOTICES.has(notice.method)) return;
    if (notice.method === "runtime.command.approval.pending") {
      const value = object(notice.params);
      harness.asked.push(JSON.stringify(object(value["action"])["argv"]));
      const target = {
        approvalId: value["approvalId"],
        callId: value["callId"],
        execution: value["execution"],
        binding: object(value["bindings"])["decision"],
      };
      if (harness.answer === "allow-session") {
        void peer
          .allowCommandForSession(
            target as unknown as Parameters<typeof peer.allowCommandForSession>[0],
          )
          .catch(() => undefined);
      } else if (harness.answer !== "none") {
        void call("client.command.approval.decide", {
          target,
          decision: harness.answer,
        }).catch(() => undefined);
      }
    }
    notices += 1;
    for (const wake of waiting.splice(0)) wake();
  });
  const profileId = (await peer.openWorkspace()).runtime.profile.id;
  await peer.selectProviderBinding(profileId, "fixture-credential", "fixture-model");
  await peer.loadDraft(profileId);
  const revision = peer.getSelectionRevision?.(profileId);
  if (revision === undefined) throw new Error("no selection revision");
  harness.selectionRevision = () => revision;
  cleanup = async () => {
    stopListening();
    await client.close();
    await application.close();
    rmSync(root, { recursive: true, force: true });
  };
  return harness;
}

const mentions = (body: string | undefined) => (body ?? "").split("shared-marker").length;
const shellEntry = (snapshot: RuntimeClientSnapshot) =>
  snapshot.transcript.find((entry) => entry.tool === "shell");

const submit = (run: Harness, sequenceId: string, payload: ControlObject) =>
  run.call("client.session.submit", {
    sequenceId,
    payload,
    selectionRevision: run.selectionRevision(),
  });

it("!echo hi runs through the approval path and streams into the transcript with its exit code", async () => {
  const run = await start();
  const reply = await run.call("client.session.shell", { command: "echo hi", addToContext: true });
  expect(reply).toMatchObject({ kind: "response", result: { status: "started" } });
  const done = await run.until((snapshot) => shellEntry(snapshot)?.status === "completed");
  expect(shellEntry(done)).toMatchObject({
    kind: "tool",
    tool: "shell",
    title: "$ echo hi",
    content: "hi\n",
    exitCode: 0,
    input: JSON.stringify({ command: "echo hi" }),
  });
  expect(run.asked).toHaveLength(1);
});

it("a command allowed for the session runs again without asking; a different one still asks", async () => {
  const run = await start();
  run.answer = "allow-session";
  const finished = async (command: string, count: number) => {
    await run.call("client.session.shell", { command, addToContext: false });
    return run.until(
      (snapshot) =>
        snapshot.transcript.filter((entry) => entry.tool === "shell" && entry.status !== "running")
          .length === count,
    );
  };
  await finished("echo hi", 1);
  expect(run.asked).toHaveLength(1);
  await finished("echo hi", 2);
  expect(run.asked).toHaveLength(1);
  const done = await finished("echo hi there", 3);
  expect(run.asked).toHaveLength(2);
  expect(shellEntry(done)).toBeDefined();
});

it("a command allowed in one session still asks in another session of the same profile", async () => {
  const run = await start();
  run.answer = "allow-session";
  const finished = async (command: string, count: number) => {
    await run.call("client.session.shell", { command, addToContext: false });
    await run.until(
      (snapshot) =>
        snapshot.transcript.filter((entry) => entry.tool === "shell" && entry.status !== "running")
          .length === count,
    );
  };
  const opened = (await run.call("client.runtime.open", {})) as { result: ControlObject };
  const profileId = object(opened.result["profile"])["id"];
  const first = object(opened.result["session"])["id"];
  await finished("echo hi", 1);
  expect(run.asked).toHaveLength(1);
  await run.call("client.session.create", { profileId });
  await finished("echo hi", 1); // the second session's first command: not covered by the first session's allowance
  expect(run.asked).toHaveLength(2);
  await finished("echo hi", 2); // its own allowance now covers it
  expect(run.asked).toHaveLength(2);
  await run.call("client.session.open", { sessionId: first });
  await finished("echo hi", 2); // control: the first session still repeats without asking
  expect(run.asked).toHaveLength(2);
});

it("a failing command keeps its exit code and output", async () => {
  const run = await start();
  await run.call("client.session.shell", { command: "echo out; exit 3", addToContext: false });
  const done = await run.until((snapshot) => shellEntry(snapshot)?.status === "failed");
  expect(shellEntry(done)).toMatchObject({ content: "out\n", exitCode: 3 });
});

it("a denied approval runs nothing and says so", async () => {
  const run = await start();
  run.answer = "deny";
  const marker = join(run.workspace, "ran.txt");
  await run.call("client.session.shell", { command: `echo x > ${marker}`, addToContext: true });
  const done = await run.until((snapshot) => shellEntry(snapshot)?.status === "failed");
  expect(shellEntry(done)?.content).toContain("Not run");
  expect(shellEntry(done)?.exitCode).toBeUndefined();
  expect(existsSync(marker)).toBe(false);
});

it("one command at a time; stopping one that waits for approval cancels it without running it", async () => {
  const run = await start();
  run.answer = "none";
  const marker = join(run.workspace, "ran.txt");
  await run.call("client.session.shell", { command: `echo x > ${marker}`, addToContext: false });
  await run.until(() => run.asked.length === 1);
  expect(
    await run.call("client.session.shell", { command: "echo y", addToContext: false }),
  ).toMatchObject({
    result: { status: "refused", reason: "a shell command is already running" },
  });
  expect(await run.call("client.session.shell.stop", {})).toMatchObject({
    result: { status: "stopping" },
  });
  const done = await run.until((snapshot) => shellEntry(snapshot)?.status === "cancelled");
  expect(shellEntry(done)?.exitCode).toBeUndefined();
  expect(existsSync(marker)).toBe(false);
  expect(await run.call("client.session.shell.stop", {})).toMatchObject({
    result: { status: "idle" },
  });
});

it("refuses a blank command", async () => {
  const run = await start();
  expect(
    await run.call("client.session.shell", { command: "   ", addToContext: true }),
  ).toMatchObject({
    result: { status: "refused" },
  });
});

it("an @mention attaches the file's line range; the transcript shows only what was typed", async () => {
  const run = await start();
  const typed = "Summarize @notes.txt:2-3";
  const admitted = await submit(run, "mention-1", {
    text: typed,
    attachments: [{ path: "notes.txt", from: 2, to: 3 }],
  });
  expect(admitted).toMatchObject({ result: { status: "admitted" } });
  const shown = await run.until((snapshot) =>
    snapshot.transcript.some(
      (entry) => entry.kind === "assistant" && entry.id.startsWith("assistant-"),
    ),
  );
  const sent = run.requests.join("\n");
  expect(sent).toContain('lines=\\"2-3\\"');
  expect(sent).toContain("two\\nthree");
  expect(sent).not.toContain("four");
  expect(shown.transcript.find((entry) => entry.kind === "user")?.content).toBe(typed);
});

it("a whole-file attachment is read inside the workspace", async () => {
  const run = await start();
  await submit(run, "whole-1", { text: "Read @notes.txt", attachments: [{ path: "notes.txt" }] });
  await run.until((snapshot) => snapshot.transcript.some((entry) => entry.kind === "assistant"));
  expect(run.requests.join("\n")).toContain("one\\ntwo\\nthree\\nfour");
});

it("refuses attachments outside the workspace or hidden by its ignore rules, and sends nothing", async () => {
  const run = await start();
  for (const [path, reason] of [
    ["../outside.txt", "outside the workspace"],
    ["secret.log", "ignored"],
    ["missing.txt", "no such file"],
    [".git/config", "not available"],
  ] as const) {
    const refused = await submit(run, `refuse-${path}`, {
      text: `read ${path}`,
      attachments: [{ path }],
    });
    expect(refused).toMatchObject({ kind: "response", error: { code: -32602 } });
    expect(JSON.stringify(refused)).toContain(reason);
  }
  expect(run.requests).toEqual([]);
});

it("shared shell output rides on the next prompt once; an unshared one never does", async () => {
  const run = await start();
  for (const [command, addToContext] of [
    ["echo shared-marker", true],
    ["echo private-marker", false],
  ] as const) {
    await run.call("client.session.shell", { command, addToContext });
    await run.until((snapshot) =>
      snapshot.transcript.some(
        (entry) => entry.title === `$ ${command}` && entry.status === "completed",
      ),
    );
  }
  await submit(run, "ctx-1", { text: "what did that print?" });
  await run.until(() => run.requests.length === 1);
  const first = run.requests[0] ?? "";
  expect(first).toContain("shared-marker");
  expect(first).not.toContain("private-marker");
  await run.until((snapshot) => snapshot.transcript.some((entry) => entry.kind === "assistant"));
  await submit(run, "ctx-2", { text: "and now?" });
  await run.until(() => run.requests.length === 2);
  expect(mentions(run.requests[1])).toBe(mentions(first));
});

it("a saved command tool call carries its arguments, exit code and readable output", async () => {
  const args = {
    executable: realpathSync(process.execPath),
    argv: ["-p", "'a\\nb'"],
    cwd: ".",
    why: "print two lines",
  };
  const run = await start(args);
  await submit(run, "tool-1", { text: "run it" });
  const done = await run.until((snapshot) =>
    snapshot.transcript.some((entry) => entry.tool === "command" && entry.status === "completed"),
  );
  const entry = done.transcript.find((item) => item.tool === "command");
  expect(entry).toMatchObject({ kind: "tool", exitCode: 0, content: "a\nb\n" });
  expect(JSON.parse(entry?.input ?? "{}")).toEqual({
    // PATH finds it, so it shows by its bare name; the approval card had the full path.
    executable: "node",
    argv: args.argv,
    cwd: ".",
  });
});

it("deleting a session erases the shell commands run in it", async () => {
  const run = await start();
  const opened = (await run.call("client.runtime.open", {})) as { result: ControlObject };
  const profileId = object(opened.result["profile"])["id"];
  const first = object(opened.result["session"])["id"];
  await run.call("client.session.shell", { command: "echo shell-secret", addToContext: false });
  await run.until((snapshot) => shellEntry(snapshot)?.status === "completed");
  await run.call("client.session.create", { profileId });
  const files = readdirSync(run.stateDirectory, { recursive: true, encoding: "utf8" });
  const journalFile = files.find((name) => name.endsWith(".sqlite"));
  const holding = (): string[] => {
    const database = new DatabaseSync(join(run.stateDirectory, journalFile ?? ""), {
      readOnly: true,
    });
    try {
      return database
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
        .all()
        .map((row) => String(row["name"]))
        .filter((name) =>
          JSON.stringify(database.prepare(`SELECT * FROM ${name}`).all()).includes("shell-secret"),
        );
    } finally {
      database.close();
    }
  };
  // Without this the search below would pass if the command were never stored where it looks.
  expect(holding()).not.toEqual([]);

  expect(await run.call("client.session.delete", { sessionId: first })).toMatchObject({
    result: { status: "deleted" },
  });
  expect(holding()).toEqual([]);
});

// Known by its format only to the session's redactor, not to the structural pass.
const VENDOR_KEY = "AKIAQ3EGVN5XJ7TPL2MB";

it("masks a key a command prints, on the card and in what the model gets", async () => {
  const run = await start({
    executable: "/bin/cat",
    argv: ["key.txt"],
    cwd: ".",
    why: "read a file",
  });
  writeFileSync(join(run.workspace, "key.txt"), `id ${VENDOR_KEY}\n`);
  await submit(run, "key-1", { text: "read the key file" });
  const done = await run.until((snapshot) =>
    snapshot.transcript.some((entry) => entry.tool === "command" && entry.status === "completed"),
  );
  await expect.poll(() => run.requests.length).toBe(2);
  expect(run.requests[1]).toContain("id ");
  expect(run.requests[1]).not.toContain(VENDOR_KEY);
  expect(JSON.stringify(done.transcript)).not.toContain(VENDOR_KEY);
  await run.call("client.session.shell", { command: "cat key.txt", addToContext: false });
  const shown = await run.until((snapshot) => shellEntry(snapshot)?.status === "completed");
  expect(shellEntry(shown)?.content).toContain("id ");
  expect(shellEntry(shown)?.content).not.toContain(VENDOR_KEY);
});

it("a running command's card gets its last lines, then the whole output with stderr named", async () => {
  const run = await start({
    executable: "/bin/sh",
    argv: ["-c", "echo early; echo oops >&2; sleep 4; echo late"],
    cwd: ".",
    why: "print in steps",
  });
  await submit(run, "tail-1", { text: "run it" });
  const entry = async () =>
    (await run.until(() => true)).transcript.find((item) => item.tool === "command");
  await expect
    .poll(async () => (await entry())?.content, { timeout: 3500, interval: 100 })
    .toContain("early\noops");
  expect(await entry()).not.toMatchObject({ status: "completed" });
  const done = await run.until((snapshot) =>
    snapshot.transcript.some((item) => item.tool === "command" && item.status === "completed"),
  );
  const output = done.transcript.find((item) => item.tool === "command");
  expect(JSON.stringify(output)).toContain("early\\nlate\\n[stderr]\\noops");
});

it("a command with a huge output keeps its start and its end, and the session still opens", async () => {
  const run = await start({
    executable: process.execPath,
    argv: ["-e", 'for (let i = 0; i < 40000; i++) console.log(`row ${i} ${"x".repeat(54)}`)'],
    cwd: ".",
    why: "print a lot",
  });
  await submit(run, "big-1", { text: "run it" });
  await expect.poll(() => run.requests.length, { timeout: 90_000 }).toBe(2);
  const done = await run.until((snapshot) =>
    snapshot.transcript.some((item) => item.tool === "command" && item.status === "completed"),
  );
  const card = JSON.stringify(done.transcript.find((item) => item.tool === "command"));
  expect(card).toContain("row 0 ");
  expect(card).toContain("row 39999 ");
  expect(card).toContain("bytes not shown");
  expect(card.length).toBeLessThan(100_000);
  // test-lint-allow no-timeout-override: stores 2.5 MB, which a busy machine does slowly
}, 120_000);

it("pages the middle of an output far larger than the card holds, after the session reopens", async () => {
  const run = await start({
    executable: process.execPath,
    argv: [
      "-e",
      'const rows = (from) => { for (let i = from; i < from + 80000; i++) console.log(`row ${i} ${"x".repeat(56)}`); }; rows(0); console.log(["middle", "marker"].join("-")); rows(80000);',
    ],
    cwd: ".",
    why: "print about 11 MB",
  });
  await submit(run, "huge-1", { text: "run it" });
  await expect.poll(() => run.requests.length, { timeout: 90_000, interval: 200 }).toBe(2);
  await run.until((snapshot) =>
    snapshot.transcript.some((item) => item.tool === "command" && item.status === "completed"),
  );
  const page = async (offset: number) => {
    const read = await run.peer.getSessionOriginalRange?.("huge-1", "model-command", offset, 8192);
    if (read?.["status"] !== "available") throw new Error("expected a page of the original");
    return read;
  };
  const total = Number((await page(0))["totalBytes"]);
  expect(total).toBeGreaterThan(10_000_000);
  // The marker is printed halfway, so it is within a percent of the middle.
  let middle = "";
  for (let offset = Math.floor(total * 0.49); offset < total * 0.51; offset += 8192) {
    const { base64 } = await page(offset);
    if (typeof base64 !== "string") throw new Error("expected bytes");
    middle += Buffer.from(base64, "base64").toString("latin1");
  }
  expect(middle).toContain("\\\\u000amiddle-marker\\\\u000a");
  // test-lint-allow no-timeout-override: prints, stores and pages 11 MB
}, 120_000);
