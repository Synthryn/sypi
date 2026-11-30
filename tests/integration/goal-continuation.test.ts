import { createHash } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, expect, it } from "vitest";
import { connectPrivateLocalService } from "../../packages/client/src/local-connection.ts";
import { createPluginClient } from "../../packages/client/src/plugin-client.ts";
import {
  createRemoteProfilePeer,
  parsePluginApproval,
} from "../../packages/client/src/remote-profile-peer.ts";
import { replayEventProjection } from "../../packages/protocol/src/event-contract.ts";
import { portableContributionMode } from "../../packages/protocol/src/plugin-contribution-contract.ts";
import { encodeRpcRequest, parseRpcEnvelope } from "../../packages/protocol/src/rpc-envelope.ts";
import type { ControlObject } from "../../packages/protocol/src/session-contract.ts";
import { openPrivateProfileStore } from "../../packages/runtime/src/profiles/private-store.ts";
import { startPrivateRuntimeApplication } from "../../packages/runtime/src/service/application.ts";
import { makePluginFixtureWritable } from "../helpers/plugin-activation.ts";
import { notification, object, result } from "../helpers/service-provider-rpc.ts";

type Block = { text: string } | { tool: string; input: object };
/** What the fixture model does with request number `n` (1-based). */
type Script = (n: number, tools: readonly string[], lastWasToolResult: boolean) => Block[];

const sse = (blocks: Block[], inputTokens: number, n: number) => {
  const events: { type: string; [key: string]: unknown }[] = [
    {
      type: "message_start",
      message: {
        id: "goal-response",
        type: "message",
        role: "assistant",
        model: "synthetic-model",
        content: [],
        usage: { input_tokens: inputTokens, output_tokens: 0 },
      },
    },
  ];
  blocks.forEach((block, index) => {
    if ("text" in block)
      events.push(
        { type: "content_block_start", index, content_block: { type: "text", text: "" } },
        { type: "content_block_delta", index, delta: { type: "text_delta", text: block.text } },
      );
    else
      events.push(
        {
          type: "content_block_start",
          index,
          content_block: {
            type: "tool_use",
            id: `tool-${n}-${index}`,
            name: block.tool,
            input: {},
          },
        },
        {
          type: "content_block_delta",
          index,
          delta: { type: "input_json_delta", partial_json: JSON.stringify(block.input) },
        },
      );
    events.push({ type: "content_block_stop", index });
  });
  events.push(
    {
      type: "message_delta",
      delta: {
        stop_reason: blocks.some((block) => "tool" in block) ? "tool_use" : "end_turn",
        stop_sequence: null,
      },
      usage: { output_tokens: 1 },
    },
    { type: "message_stop" },
  );
  return events
    .map((event) => `event: ${event["type"]}\ndata: ${JSON.stringify(event)}\n\n`)
    .join("");
};

const cleanups: (() => Promise<void>)[] = [];
const roots: string[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) await cleanup();
  for (const root of roots.splice(0)) {
    makePluginFixtureWritable(root);
    rmSync(root, { recursive: true, force: true });
  }
});

/** A real runtime with the built goal package installed and the fixture model scripted by `script`. */
async function harness(script: Script, tokensPerRequest: number, stateRoot?: string) {
  const root = stateRoot ?? realpathSync(mkdtempSync(join(realpathSync(tmpdir()), "sypi-goal-")));
  const stateDirectory = join(root, "state");
  const workspaceDirectory = join(root, "workspace");
  const first = stateRoot === undefined;
  if (first) {
    roots.push(root);
    for (const directory of [stateDirectory, workspaceDirectory])
      mkdirSync(directory, { mode: 0o700 });
    writeFileSync(join(workspaceDirectory, "a.txt"), "hello\n");
    const problems = openPrivateProfileStore({ stateDirectory, workspaceDirectory }).create(
      {
        id: "p",
        displayName: "p",
        revision: "initial",
        sections: {
          authReferences: { local: { credentialReference: "account", modelReference: "model" } },
          pluginConfiguration: {
            local: {
              hostSelections: {
                loop: { kind: "core" },
                tools: ["goal-checkpoint", "goal-complete"].map((contributionId) => ({
                  origin: "local:sypi-goal",
                  packageId: "goal",
                  contributionId,
                })),
              },
            },
          },
        },
      },
      [],
    );
    if (problems.length > 0) throw new Error(`goal profile refused: ${JSON.stringify(problems)}`);
  }
  const requests: ControlObject[] = [];
  let hold: { at: number; entered: () => void; release: Promise<void> } | undefined;
  const app = await startPrivateRuntimeApplication({
    stateDirectory,
    workspaceDirectory,
    provider: {
      kind: "messages",
      label: "Offline goal",
      credentialReference: "account",
      modelReference: "model",
      selection: { accountId: "account", apiKey: "synthetic-goal-key", model: "synthetic-model" },
      maxOutputTokens: 64,
      fetcher: async (_url, init) => {
        if (typeof init?.body !== "string") throw new Error("Missing provider request body");
        const body = object(JSON.parse(init.body));
        requests.push(body);
        const n = requests.length;
        if (hold?.at === n) {
          hold.entered();
          await hold.release;
        }
        const tools = (Array.isArray(body["tools"]) ? body["tools"] : []).map(
          (tool) => object(tool)["name"] as string,
        );
        const messages = Array.isArray(body["messages"]) ? body["messages"] : [];
        const last = object(messages.at(-1));
        const lastWasToolResult =
          Array.isArray(last["content"]) &&
          last["content"].some((part) => object(part)["type"] === "tool_result");
        return new Response(sse(script(n, tools, lastWasToolResult), tokensPerRequest, n), {
          headers: { "content-type": "text/event-stream" },
        });
      },
    },
  });
  const client = await connectPrivateLocalService({
    socketPath: app.socketPath,
    credentialPath: app.credentialPaths.user,
  });
  const peer = createRemoteProfilePeer(client);
  const plugins = createPluginClient(client, portableContributionMode);
  let serial = 0;
  const rpc = async (method: string, params: ControlObject) =>
    object(
      result(
        parseRpcEnvelope(
          await client.sendFrame(encodeRpcRequest(method, `goal-${++serial}`, params)),
        ),
      ),
    );
  let closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;
    await client.close();
    await app.waitForActiveDispatches();
    await app.close();
  };
  cleanups.push(close);
  await peer.openWorkspace();
  await peer.selectProfile("p");
  if (first) {
    const artifactPath = resolve("plugins", "goal", "sypi-goal-0.1.0.tgz");
    const sha256 = `sha256:${createHash("sha256").update(readFileSync(artifactPath)).digest("hex")}`;
    const review = await rpc("client.plugins.review", { artifactPath, sha256 });
    await rpc("client.plugins.approve", { reviewId: review["reviewId"] });
    await peer.discardDraft("p");
    await peer.loadDraft("p");
  }
  const opened = await peer.openWorkspace();
  const replay = replayEventProjection(opened.snapshotFrame, []);
  if (replay.status !== "applied") throw new Error("Invalid goal session snapshot");
  await plugins.subscribeContributions(
    { attachmentId: "goal-attachment", identity: replay.projection.identity, afterCursor: "0" },
    () => {},
    (error) => {
      throw error;
    },
  );
  /** The saved goal, read where the package keeps it. */
  const saved = (): { status: string; turns: number; used: number } | undefined => {
    const directory = join(stateDirectory, "plugin-effects");
    for (const name of readdirSync(directory)) {
      const record = JSON.parse(readFileSync(join(directory, name), "utf8")) as {
        value?: { goal?: { status: string; turns: number; used: number } };
      };
      if (record.value?.goal) return record.value.goal;
    }
    return undefined;
  };
  /** Runs `/goal <text>` as a person would and waits for the package to finish it. */
  const goal = async (text: string) => {
    const before = JSON.stringify(saved());
    const { snapshot } = await plugins.contributionSnapshot("goal-attachment");
    const record = snapshot.records.find(
      ({ descriptor }) => descriptor.kind === "command" && descriptor.name === "goal",
    );
    if (!record) throw new Error("goal command missing");
    const admitted = await plugins.invokePluginCommand({
      attachmentId: "goal-attachment",
      command: { registrationId: record.registrationId, expectedRevision: record.revision },
      profileId: "p",
      expectedConfigRevision: snapshot.configRevision,
      submissionId: `goal-command-${++serial}`,
      arguments: { text },
    });
    expect(admitted).toMatchObject({ status: "admitted" });
    // The runtime sends the outcome only to a caller that stays subscribed, so watch the saved
    // goal move instead; the host arms the allowance when the command settles just after.
    const deadline = Date.now() + 10_000;
    while (JSON.stringify(saved()) === before && Date.now() < deadline)
      await new Promise((wake) => setTimeout(wake, 10));
    await new Promise((wake) => setTimeout(wake, 150));
  };
  /** Sends a user message; `terminal` resolves with how the turn ended. */
  const send = async (text: string) => {
    const session = await rpc("client.runtime.open", {});
    const submissionId = `turn-${++serial}`;
    const terminal = notification(
      client,
      "runtime.session.terminal",
      (notice) => object(notice.params)["submissionId"] === submissionId,
      30_000,
    );
    const admitted = await rpc("client.session.submit", {
      sequenceId: submissionId,
      selectionRevision: session["selectionRevision"],
      payload: { text },
    });
    expect(admitted).toMatchObject({ status: "admitted" });
    return {
      submissionId,
      terminal: terminal.then((notice) => object(notice.params)),
      admitted,
      session,
    };
  };
  /** Waits for the saved goal to reach `status`; the package saves from observers, just after a turn ends. */
  const reaches = async (status: string) => {
    const deadline = Date.now() + 5_000;
    while (saved()?.status !== status && Date.now() < deadline)
      await new Promise((wake) => setTimeout(wake, 10));
    return saved();
  };
  return {
    reaches,
    root,
    client,
    peer,
    close,
    requests,
    goal,
    saved,
    send,
    rpc,
    holdRequest(at: number) {
      const seen = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      hold = { at, entered: seen.resolve, release: release.promise };
      return { seen: seen.promise, release: release.resolve };
    },
  };
}

/** The model reads a file on every turn, so a continuation turn always shows progress. */
const working =
  (special?: (n: number, tools: readonly string[]) => Block[] | undefined): Script =>
  (n, tools, afterTool) => {
    const chosen = special?.(n, tools);
    if (chosen) return chosen;
    const read = tools.find((name) => /read/iu.test(name)) ?? "read";
    return afterTool ? [{ text: `step ${n}` }] : [{ tool: read, input: { path: "a.txt" } }];
  };

const BUDGET = "Tidy the notes --budget 150k";

it("a goal with a budget runs past the per-message limit and stops when the budget is spent", async () => {
  const run = await harness(working(), 10_000);
  await run.goal(BUDGET);
  const sent = await run.send("Begin the goal.");
  expect(await sent.terminal).toMatchObject({ status: "completed" });
  const goal = await run.reaches("limited");
  // The profile allows 3 continuations per message; the goal's own allowance carried it further.
  expect(goal?.turns).toBeGreaterThan(5);
  expect(goal?.used).toBeGreaterThanOrEqual(150_000);
  const spent = run.requests.length;
  expect(spent).toBeGreaterThan(12);
  // One wrap-up turn after the budget, then nothing more.
  expect(spent).toBeLessThan(24);
});

/** The execution of the turn in flight, from the progress the runtime streams while it runs. */
async function stopWhenHeld(run: Awaited<ReturnType<typeof harness>>, at: number) {
  const hold = run.holdRequest(at);
  const progress = notification(run.client, "runtime.session.progress", () => true, 30_000);
  const sent = await run.send("Begin the goal.");
  await hold.seen;
  const { identity, execution } = object((await progress).params);
  await run.rpc("client.session.stop", {
    identity,
    submissionId: sent.submissionId,
    execution,
  });
  hold.release();
  return sent;
}

it("Esc ends the continuing turn, pauses the goal, and a restart keeps it paused until resumed", async () => {
  const first = await harness(working(), 10_000);
  await first.goal(BUDGET);
  const stopped = await stopWhenHeld(first, 7);
  expect(await stopped.terminal).toMatchObject({ status: "stopped" });
  expect((await first.reaches("paused"))?.turns).toBeGreaterThan(2);
  const before = first.requests.length;
  expect(before).toBe(7);
  const turns = first.saved()?.turns ?? 0;
  await first.close();

  const restarted = await harness(working(), 10_000, first.root);
  expect(restarted.saved()).toMatchObject({ status: "paused", turns });
  // A message while paused is one plain turn: the package does not carry on.
  expect(await (await restarted.send("Anything new?")).terminal).toMatchObject({
    status: "completed",
  });
  expect(restarted.requests).toHaveLength(2);
  expect(restarted.saved()?.status).toBe("paused");
  // Resuming is a person's action, so it earns a fresh allowance; far more than 3 turns follow.
  await restarted.goal("resume");
  expect(await (await restarted.send("Carry on.")).terminal).toMatchObject({
    status: "completed",
  });
  const goal = await restarted.reaches("limited");
  expect(goal?.turns).toBeGreaterThan(turns + 2);
});

it("the agent's goal-complete call ends the goal and the turn", async () => {
  const run = await harness(
    working((n, tools) =>
      n === 7
        ? [
            {
              tool: tools.find((name) => name.includes("goal-complete")) ?? "goal__goal-complete",
              input: { evidence: "Read a.txt: the notes are tidy." },
            },
          ]
        : undefined,
    ),
    10_000,
  );
  await run.goal("Tidy the notes --budget 900k");
  const pending = notification(run.client, "runtime.plugin.approval.pending", () => true, 30_000);
  const sent = await run.send("Begin the goal.");
  const approval = parsePluginApproval((await pending).params);
  await run.peer.decidePluginApproval(approval, "allow-once");
  expect(await sent.terminal).toMatchObject({ status: "completed" });
  const goal = await run.reaches("complete");
  expect(goal?.turns).toBeGreaterThan(2);
  // The call's result is answered once, then the turn is allowed to end.
  expect(run.requests).toHaveLength(8);
});
