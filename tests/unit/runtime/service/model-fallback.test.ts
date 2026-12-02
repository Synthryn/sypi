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
import {
  fallbackCause,
  nextFallback,
} from "../../../../packages/runtime/src/sessions/provider-fallback.ts";

function reply(text: string): Response {
  const item: ControlObject = {
    type: "message",
    id: "item",
    role: "assistant",
    status: "completed",
    content: [{ type: "output_text", text, annotations: [] }],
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

/** `failures` are the statuses the chosen model answers with, one per request, before it replies. */
async function start(failures: number[], fallback: Partial<ControlObject> = {}) {
  const calls = { primary: 0, standby: 0 };
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-fallback-"));
  const workspace = join(root, "workspace");
  const stateDirectory = join(root, "state");
  mkdirSync(workspace);
  mkdirSync(stateDirectory, { mode: 0o700 });
  const application = await startPrivateRuntimeApplication({
    stateDirectory,
    workspaceDirectory: workspace,
    additionalProviders: [
      {
        label: "Standby",
        credentialReference: "standby-credential",
        modelReference: "standby-model",
        selection: { accountId: "standby-account", apiKey: "standby-key", model: "standby-model" },
        fetcher: async () => {
          calls.standby += 1;
          return reply("standby answer");
        },
      },
    ],
    provider: {
      label: "Primary",
      credentialReference: "fixture-credential",
      modelReference: "fixture-model",
      selection: { accountId: "fixture-account", apiKey: "primary-key", model: "fixture-model" },
      fetcher: async () => {
        calls.primary += 1;
        const status = failures.shift();
        return status === undefined
          ? reply("primary answer")
          : new Response(JSON.stringify({ error: { message: "nope" } }), { status });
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
    parseRpcEnvelope(await client.sendFrame(encodeRpcRequest(method, `fb-${++sequence}`, params)));
  const profileId = (await peer.openWorkspace()).runtime.profile.id;
  await peer.selectProviderBinding(profileId, "fixture-credential", "fixture-model");
  await peer.loadDraft(profileId);
  cleanup = async () => {
    await client.close();
    await application.close();
    rmSync(root, { recursive: true, force: true });
  };
  await call("client.runtime.policy.set", {
    resumeJitterSeconds: 15,
    redaction: { transcript: true, log: true, patterns: [], secretFiles: [] },
    providerRetry: { maxAttempts: 0, baseDelayMs: 100, maxDelayMs: 1000 },
    modelFallback: {
      chain: [{ credentialReference: "standby-credential", modelReference: "standby-model" }],
      revert: "next-turn",
      on: "all",
      ...fallback,
    },
  });
  /** Sends one message; resolves once the turn and any message sent again for it have ended. */
  async function say(): Promise<string[]> {
    const id = `say-${++sequence}`;
    const first = notification(
      client,
      "runtime.session.terminal",
      (notice) => (notice.params as ControlObject)["submissionId"] === id,
    );
    await call("client.session.submit", {
      sequenceId: id,
      payload: { text: "plan" },
      selectionRevision: peer.getSelectionRevision?.(profileId) as string,
    });
    await first;
    await new Promise((resolve) => setTimeout(resolve, 600));
    const transcript = (await peer.openWorkspace()).runtime.transcript;
    return transcript.filter((entry) => entry.kind === "assistant").map((e) => e.content);
  }
  return { say, calls, call };
}

it.each([429, 503])(
  "sends a turn again on the next model when the chosen one answers %i",
  async (status) => {
    const run = await start([status]);
    const shown = await run.say();
    expect(run.calls).toEqual({ primary: 1, standby: 1 });
    expect(shown.at(-1)).toContain("standby answer");
    expect(shown.at(-1)).toContain("answered instead");
  },
);

it("does not move on for a refused credential", async () => {
  const run = await start([401]);
  await run.say();
  expect(run.calls).toEqual({ primary: 1, standby: 0 });
});

it("moves on only for the failures it was told to", async () => {
  const run = await start([503], { on: "rate-limit" });
  await run.say();
  expect(run.calls).toEqual({ primary: 1, standby: 0 });
});

it("tries the chosen model again on the next message, or stays on the fallback when told to", async () => {
  const back = await start([503]);
  await back.say();
  await back.say();
  expect(back.calls).toEqual({ primary: 2, standby: 1 });
  await cleanup?.();
  const stay = await start([503], { revert: "stay" });
  await stay.say();
  await stay.say();
  expect(stay.calls).toEqual({ primary: 1, standby: 2 });
});

it("classifies what may move a turn on", () => {
  expect(fallbackCause({ status: 429, unreachable: false }, "all")).toBe("rate-limit");
  expect(fallbackCause({ status: 502, unreachable: false }, "unavailable")).toBe("unavailable");
  expect(fallbackCause({ status: undefined, unreachable: true }, "all")).toBe("unavailable");
  expect(fallbackCause({ status: 429, unreachable: false }, "unavailable")).toBeUndefined();
  expect(fallbackCause({ status: 401, unreachable: false }, "all")).toBeUndefined();
  expect(fallbackCause({ status: 400, unreachable: false }, "all")).toBeUndefined();
  const chain = [
    { credentialReference: "a", modelReference: "x" },
    { credentialReference: "b", modelReference: "y" },
  ];
  const policy = { chain, revert: "next-turn", on: "all" } as const;
  expect(nextFallback(policy, new Set(["a\0x"]), () => true)).toBe(chain[1]);
});
