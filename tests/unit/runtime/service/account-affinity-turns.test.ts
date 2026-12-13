import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { notification } from "../../../helpers/service-provider-rpc.ts";
import { connectPrivateLocalService } from "../../../../packages/client/src/local-connection.ts";
import { createRemoteProfilePeer } from "../../../../packages/client/src/remote-profile-peer.ts";
import {
  encodeRpcRequest,
  parseRpcEnvelope,
} from "../../../../packages/protocol/src/rpc-envelope.ts";
import type { ControlObject } from "../../../../packages/protocol/src/session-contract.ts";
import { startPrivateRuntimeApplication } from "../../../../packages/runtime/src/service/application.ts";
import type { PrivateRuntimeProvider } from "../../../../packages/runtime/src/service/application/types.ts";

// Two accounts of one model under a headroom policy: which one each session's turn, side question
// and image probe lands on shows what the runtime pinned, and under whose key.

function reply(): Response {
  const item: ControlObject = {
    type: "message",
    id: "item",
    role: "assistant",
    status: "completed",
    content: [{ type: "output_text", text: "ok", annotations: [] }],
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

const later = new Date(Date.now() + 3_600_000).toISOString();
const PIXEL = { name: "dot.png", mimeType: "image/png", data: "iVBORw0KGgo=" };

let cleanup: (() => Promise<void>) | undefined;
afterEach(async () => {
  await cleanup?.();
  cleanup = undefined;
});

async function start() {
  const used = { x: 20, y: 40 };
  const hits = { x: 0, y: 0, vision: 0 };
  const account = (
    name: "x" | "y",
    credential: string,
    model = "same-model",
  ): PrivateRuntimeProvider => ({
    label: name,
    credentialReference: credential,
    modelReference: `${credential}-model`,
    selection: { accountId: `${name}-account`, apiKey: `${name}-key`, model },
    fetcher: async () => {
      hits[name] += 1;
      return reply();
    },
    subscriptionUsage: () => ({
      observedAt: new Date().toISOString(),
      windows: [
        { name: "five-hour", usedPercent: used[name], resetsAt: later, windowMinutes: 300 },
      ],
    }),
  });
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-affinity-"));
  const workspace = join(root, "workspace");
  const stateDirectory = join(root, "state");
  mkdirSync(workspace);
  mkdirSync(stateDirectory, { mode: 0o700 });
  const application = await startPrivateRuntimeApplication({
    stateDirectory,
    workspaceDirectory: workspace,
    additionalProviders: [
      account("y", "y-credential"),
      {
        label: "Vision",
        credentialReference: "vision-credential",
        modelReference: "vision-model",
        selection: { accountId: "v-account", apiKey: "v-key", model: "vision-model" },
        fetcher: async () => {
          hits.vision += 1;
          return reply();
        },
      },
    ],
    provider: account("x", "x-credential"),
  });
  const client = await connectPrivateLocalService({
    socketPath: application.socketPath,
    credentialPath: application.credentialPaths.user,
  });
  const peer = createRemoteProfilePeer(client);
  let sequence = 0;
  const call = async (method: string, params: ControlObject = {}) =>
    parseRpcEnvelope(await client.sendFrame(encodeRpcRequest(method, `aff-${++sequence}`, params)));
  const opened = (await peer.openWorkspace()).runtime;
  const profileId = opened.profile.id;
  await peer.loadDraft(profileId);
  cleanup = async () => {
    await client.close();
    await application.close();
    rmSync(root, { recursive: true, force: true });
  };
  const set = await call("client.runtime.policy.set", {
    resumeJitterSeconds: 15,
    redaction: { transcript: true, log: true, patterns: [], secretFiles: [] },
    providerRetry: { maxAttempts: 0, baseDelayMs: 100, maxDelayMs: 1000 },
    modelFallback: {
      chain: [],
      revert: "next-turn",
      on: "all",
      quota: { reservePct: 10, accounts: [], select: "headroom" },
    },
  });
  expect(set).toMatchObject({ result: { invalidPatterns: [] } });
  /** One message in the selected session; resolves when its run ends, with the account it hit. */
  async function say(payload: ControlObject = {}): Promise<string> {
    const before = { ...hits };
    const id = `say-${++sequence}`;
    const done = notification(
      client,
      "runtime.session.terminal",
      (notice) => (notice.params as ControlObject)["submissionId"] === id,
    );
    await call("client.session.submit", {
      sequenceId: id,
      payload: { text: "hello", ...payload },
      selectionRevision: peer.getSelectionRevision?.(profileId) as string,
    });
    await done;
    return (Object.keys(hits) as (keyof typeof hits)[]).filter((k) => hits[k] > before[k]).join();
  }
  /** A side question of `sessionId`: the account that answered it. */
  async function ask(sessionId: string): Promise<string> {
    const before = { ...hits };
    await call("client.side.ask", { sessionId, askId: `ask-${++sequence}`, question: "hi" });
    return (Object.keys(hits) as (keyof typeof hits)[]).filter((k) => hits[k] > before[k]).join();
  }
  return { say, ask, used, peer, profileId };
}

it("keeps each session of a profile on its own account while that account stays healthy", async () => {
  const run = await start();
  const first = run.peer.selectedSession()?.id as string;
  expect(await run.say()).toBe("x");
  // Another session starts once x is the fuller account: it is pinned afresh, not onto the first's.
  await run.peer.createSession(run.profileId);
  const second = run.peer.selectedSession()?.id as string;
  run.used.x = 60;
  run.used.y = 0;
  expect(await run.say()).toBe("y");
  await run.peer.openSession(first);
  expect(await run.say()).toBe("x");
  await run.peer.openSession(second);
  expect(await run.say()).toBe("y");
  // A session leaves its account only once that account is unhealthy.
  run.used.x = 90;
  await run.peer.openSession(first);
  expect(await run.say()).toBe("y");
});

it("answers a side question on the account its session turns on", async () => {
  const run = await start();
  const first = run.peer.selectedSession()?.id as string;
  expect(await run.say()).toBe("x");
  run.used.x = 60;
  run.used.y = 0;
  expect(await run.ask(first)).toBe("x");
});

it("an image turn's read-only look at the asked role does not pin the session", async () => {
  const run = await start();
  await run.peer.setContextSettings(run.profileId, {
    updates: {
      modelRoles: JSON.stringify({
        vision: { credentialReference: "vision-credential", modelReference: "vision-model" },
      }),
    },
  });
  // The turn runs on the vision model; asking whether `fast` reads images must leave no pin behind.
  expect(await run.say({ role: "fast", images: [PIXEL] })).toBe("vision");
  run.used.x = 60;
  run.used.y = 0;
  expect(await run.say()).toBe("y");
});
