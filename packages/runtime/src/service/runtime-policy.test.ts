import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { notification } from "../../../../tests/helpers/service-provider-rpc.ts";
import { connectPrivateLocalService } from "../../../client/src/local-connection.ts";
import { createRemoteProfilePeer } from "../../../client/src/remote-profile-peer.ts";
import { encodeRpcRequest, parseRpcEnvelope } from "../../../protocol/src/rpc-envelope.ts";
import type { ControlObject } from "../../../protocol/src/session-contract.ts";
import { startPrivateRuntimeApplication } from "./application.ts";

const REPLY = "The classified-42 plan is ready.";

/** One streamed reply carrying `REPLY` as the model's final message. */
function finalReply(): Response {
  const item: ControlObject = {
    type: "message",
    id: "final-item",
    role: "assistant",
    status: "completed",
    content: [{ type: "output_text", text: REPLY, annotations: [] }],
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

let cleanup: (() => Promise<void>) | undefined;
afterEach(async () => {
  await cleanup?.();
  cleanup = undefined;
});

/** Every request body the provider received, so a test can read what the model was offered. */
const requests: string[] = [];

async function start() {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-policy-"));
  const workspace = join(root, "workspace");
  const stateDirectory = join(root, "state");
  mkdirSync(workspace);
  mkdirSync(stateDirectory, { mode: 0o700 });
  const application = await startPrivateRuntimeApplication({
    stateDirectory,
    workspaceDirectory: workspace,
    provider: {
      label: "Synthetic",
      credentialReference: "fixture-credential",
      modelReference: "fixture-model",
      selection: { accountId: "fixture-account", apiKey: "synthetic-key", model: "fixture-model" },
      fetcher: async (_url, init) => {
        requests.push(typeof init?.body === "string" ? init.body : "");
        return finalReply();
      },
    },
  });
  const client = await connectPrivateLocalService({
    socketPath: application.socketPath,
    credentialPath: application.credentialPaths.user,
  });
  const peer = createRemoteProfilePeer(client);
  let sequence = 0;
  const call = async (method: string, params: ControlObject = {}) =>
    parseRpcEnvelope(
      await client.sendFrame(encodeRpcRequest(method, `policy-${++sequence}`, params)),
    );
  const profileId = (await peer.openWorkspace()).runtime.profile.id;
  await peer.selectProviderBinding(profileId, "fixture-credential", "fixture-model");
  await peer.loadDraft(profileId);
  const revision = peer.getSelectionRevision?.(profileId);
  cleanup = async () => {
    await client.close();
    await application.close();
    rmSync(root, { recursive: true, force: true });
  };
  /** Sends one message and returns the assistant's text as the transcript shows it. */
  async function say(): Promise<string> {
    const id = `say-${++sequence}`;
    const done = notification(
      client,
      "runtime.session.terminal",
      (notice) => (notice.params as ControlObject)["submissionId"] === id,
    );
    await call("client.session.submit", {
      sequenceId: id,
      payload: { text: "plan" },
      selectionRevision: revision as string,
    });
    await done;
    const transcript = (await peer.openWorkspace()).runtime.transcript;
    return transcript.filter((entry) => entry.kind === "assistant").at(-1)?.content ?? "";
  }
  return { call, say };
}

const policy = (over: ControlObject = {}): ControlObject => ({
  resumeJitterSeconds: 15,
  redaction: { transcript: true, log: true, patterns: [], secretFiles: [] },
  ...over,
});

it("accepts a well-formed policy and names the redaction patterns it had to refuse", async () => {
  const run = await start();
  expect(await run.call("client.runtime.policy.set", policy())).toMatchObject({
    result: { invalidPatterns: [] },
  });
  expect(
    await run.call(
      "client.runtime.policy.set",
      policy({
        unstatedBackoffSeconds: [30, 120],
        redaction: {
          transcript: true,
          log: true,
          patterns: ["(a+)+$", "tok_[a-z]{4}"],
          secretFiles: [],
        },
      }),
    ),
  ).toMatchObject({ result: { invalidPatterns: ["(a+)+$"] } });
});

it.each([
  ["a jitter above ten minutes", { resumeJitterSeconds: 601 }],
  ["a fractional jitter", { resumeJitterSeconds: 1.5 }],
  ["a negative jitter", { resumeJitterSeconds: -1 }],
  [
    "more than 32 patterns",
    { redaction: { transcript: true, log: true, patterns: Array(33).fill("x"), secretFiles: [] } },
  ],
  [
    "a pattern that is not text",
    { redaction: { transcript: true, log: true, patterns: [1], secretFiles: [] } },
  ],
  [
    "a redaction switch that is not a boolean",
    { redaction: { transcript: "yes", log: true, patterns: [], secretFiles: [] } },
  ],
  [
    "an unknown redaction key",
    { redaction: { transcript: true, log: true, patterns: [], secretFiles: [], extra: 1 } },
  ],
  ["a zero-second backoff step", { unstatedBackoffSeconds: [0] }],
  ["a backoff schedule that is too long", { unstatedBackoffSeconds: Array(17).fill(30) }],
  ["a fallback step with an unknown key", { childFallbacks: { review: [{ model: "x" }] } }],
  ["a fallback chain that is not a list", { childFallbacks: { review: "x" } }],
  ["no agent running at once", { childParallel: 0 }],
  ["more agents at once than there are slots", { childParallel: 17 }],
  ["a fractional parallelism", { childParallel: 2.5 }],
])("refuses %s without changing anything", async (_name, over) => {
  const run = await start();
  const reply = await run.call("client.runtime.policy.set", policy(over as ControlObject));
  expect(reply).toMatchObject({ kind: "response", error: { code: -32602 } });
});

it("the redaction it sets masks the user's own pattern in the transcript, and switching it off shows the text", async () => {
  const run = await start();
  await run.call("client.runtime.policy.set", {
    ...policy(),
    redaction: { transcript: true, log: true, patterns: ["classified-\\d+"], secretFiles: [] },
  });
  const masked = await run.say();
  expect(masked).not.toContain("classified-42");
  expect(masked).toContain("plan is ready");
  await run.call("client.runtime.policy.set", {
    ...policy(),
    redaction: { transcript: false, log: true, patterns: ["classified-\\d+"], secretFiles: [] },
  });
  expect(await run.say()).toContain("classified-42");
});

it("reports no paused subscriptions and refuses to resume or cancel one that is not paused", async () => {
  const run = await start();
  expect(await run.call("client.subscription.state")).toMatchObject({ result: { pauses: [] } });
  for (const method of ["client.subscription.resume", "client.subscription.cancel"]) {
    expect(await run.call(method, { key: "nobody\u0000none" })).toMatchObject({
      error: { code: -32008 },
    });
    expect(await run.call(method, { key: 7 })).toMatchObject({ error: { code: -32602 } });
  }
});

const editDescription = (body: string): string => {
  const tools = (JSON.parse(body) as { tools: { name: string; description: string }[] }).tools;
  return tools.find((tool) => tool.name === "edit")?.description ?? "";
};

it("the edit format it sets decides what the model is told the edit tool takes, per model and per profile", async () => {
  const run = await start();
  const ask = async (formats: ControlObject | undefined) => {
    await run.call(
      "client.runtime.policy.set",
      policy(formats === undefined ? {} : { editFormats: formats }),
    );
    requests.length = 0;
    await run.say();
    return editDescription(requests[0] ?? "{}");
  };
  expect(await ask(undefined)).toContain("Replace an authorized text file");
  expect(await ask({ profiles: {}, models: { fixture: "patch" } })).toContain("unified diff");
  expect(await ask({ profiles: {}, models: { fixture: "hashline" } })).toContain("NUMBER#HASH");
  expect(await ask({ profiles: {}, models: { fixture: "replace" } })).toContain("SEARCH");
  expect(await ask({ profiles: {}, models: {} })).toContain("Replace an authorized text file");
});

it("refuses an edit format policy that is not a table of known formats", async () => {
  const run = await start();
  for (const editFormats of [{ profiles: {}, models: { x: "diff" } }, { profiles: {} }, "patch"]) {
    expect(
      await run.call(
        "client.runtime.policy.set",
        policy({ editFormats: editFormats as ControlObject }),
      ),
    ).toMatchObject({ error: { code: -32602 } });
  }
});
