import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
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

/** A reply that asks for one tool: the turn has then got an answer and may have acted. */
function toolCall(): Response {
  const item: ControlObject = {
    id: "call-item",
    type: "function_call",
    call_id: "call-1",
    name: "read",
    arguments: JSON.stringify({ path: "missing.txt", range: null }),
  };
  const events: (ControlObject & { readonly type: string })[] = [
    { type: "response.output_item.added", output_index: 0, response_id: "t", item },
    {
      type: "response.function_call_arguments.done",
      output_index: 0,
      item_id: "call-item",
      arguments: item["arguments"],
    },
    { type: "response.output_item.done", response_id: "t", output_index: 0, item },
    {
      type: "response.completed",
      response_id: "t",
      response: { id: "t", status: "completed", output: [item] },
    },
  ];
  return new Response(
    events.map((event) => `event: ${event["type"]}\ndata: ${JSON.stringify(event)}\n\n`).join(""),
    { headers: { "content-type": "text/event-stream" } },
  );
}

/**
 * `failures` are what the chosen model answers with, one per request, before it replies: a status,
 * or "tool" for a reply that asks for a tool. `standbyStatus` makes the fallback model fail too.
 */
async function start(
  failures: (number | "tool" | "ok")[],
  fallback: Partial<ControlObject> = {},
  standbyStatus?: number,
) {
  const calls = { primary: 0, standby: 0 };
  let beforeReply: (() => Promise<void>) | undefined;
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
          return standbyStatus === undefined
            ? reply("standby answer")
            : new Response(JSON.stringify({ error: { message: "nope" } }), {
                status: standbyStatus,
              });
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
        const hook = beforeReply;
        beforeReply = undefined;
        if (status !== undefined) await hook?.();
        else beforeReply = hook;
        return status === undefined || status === "ok"
          ? reply("primary answer")
          : status === "tool"
            ? toolCall()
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
  /** Sends one message; resolves once `turns` turns have ended: the message and any sent again for it. */
  async function say(turns = 1): Promise<{ replies: string[]; failures: string[] }> {
    const id = `say-${++sequence}`;
    const ended = new Promise<void>((resolve, reject) => {
      let seen = 0;
      const timer = setTimeout(() => reject(new Error("turns did not end")), 10_000);
      const stop = client.onFrame((frame) => {
        const parsed = parseRpcEnvelope(frame);
        if (parsed.kind !== "notification" || parsed.method !== "runtime.session.terminal") return;
        if (++seen < turns) return;
        clearTimeout(timer);
        stop();
        resolve();
      });
    });
    await call("client.session.submit", {
      sequenceId: id,
      payload: { text: "plan" },
      selectionRevision: peer.getSelectionRevision?.(profileId) as string,
    });
    await ended;
    const transcript = (await peer.openWorkspace()).runtime.transcript;
    const texts = (kind: string) =>
      transcript.filter((entry) => entry.kind === kind).map((entry) => entry.content);
    return { replies: texts("assistant"), failures: texts("error") };
  }
  const interfere = (hook: () => Promise<void>) => {
    beforeReply = hook;
  };
  return { say, calls, call, peer, profileId, interfere };
}

it.each([429, 503])(
  "sends a turn again on the next model when the chosen one answers %i",
  async (status) => {
    const run = await start([status]);
    const { replies } = await run.say(2);
    expect(run.calls).toEqual({ primary: 1, standby: 1 });
    expect(replies.at(-1)).toContain("standby answer");
    expect(replies.at(-1)).toContain("answered instead");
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

it("never sends a turn again once a request of it got a reply, even if a tool ran", async () => {
  const run = await start(["tool", 503]);
  await run.say();
  // A message sent again would be queued before this one and reach the fallback model first.
  await run.say();
  expect(run.calls).toEqual({ primary: 3, standby: 0 });
});

it("leaves the turn failed when the fallback model fails too, or the chain is used up", async () => {
  const both = await start([503], {}, 503);
  const failed = await both.say(2);
  expect(both.calls).toEqual({ primary: 1, standby: 1 });
  expect(failed.replies).toHaveLength(2);
  expect(failed.replies[0]).toContain("sent again on standby-model");
  expect(failed.replies[1]).not.toContain("sent again");
  await cleanup?.();
  const none = await start([503], { chain: [] });
  expect((await none.say()).replies.join("")).not.toContain("sent again");
  expect(none.calls).toEqual({ primary: 1, standby: 0 });
  await cleanup?.();
  const itself = await start([503], {
    chain: [{ credentialReference: "fixture-credential", modelReference: "fixture-model" }],
  });
  expect((await itself.say()).replies.join("")).not.toContain("sent again");
  expect(itself.calls).toEqual({ primary: 1, standby: 0 });
});

it("sends nothing again when the profile changed while the turn ran", async () => {
  const run = await start([503]);
  run.interfere(async () => {
    await run.peer.selectProviderBinding(run.profileId, "standby-credential", "standby-model");
  });
  expect((await run.say()).replies.join("")).not.toContain("sent again");
  expect(run.calls).toEqual({ primary: 1, standby: 0 });
});

it("follows the chain a queued message was sent under, not one set while it waited", async () => {
  const run = await start(["ok", 503]);
  run.interfere(async () => {
    await run.call("client.session.submit", {
      sequenceId: "queued-behind",
      payload: { text: "second" },
      selectionRevision: run.peer.getSelectionRevision?.(run.profileId) as string,
    });
    await run.call("client.runtime.policy.set", {
      resumeJitterSeconds: 15,
      redaction: { transcript: true, log: true, patterns: [], secretFiles: [] },
      providerRetry: { maxAttempts: 0, baseDelayMs: 100, maxDelayMs: 1000 },
      modelFallback: {
        chain: [{ credentialReference: "standby-credential", modelReference: "standby-model" }],
        revert: "next-turn",
        on: "rate-limit",
      },
    });
  });
  await run.say(3);
  expect(run.calls).toEqual({ primary: 2, standby: 1 });
});

it("tries the chosen model again on the next message, or stays on the fallback when told to", async () => {
  const back = await start([503]);
  await back.say(2);
  await back.say();
  expect(back.calls).toEqual({ primary: 2, standby: 1 });
  await cleanup?.();
  const stay = await start([503], { revert: "stay" });
  await stay.say(2);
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

it("fails the main session over by the chosen model's own chain, exact before wildcard before shared", async () => {
  const standby = [{ credentialReference: "standby-credential", modelReference: "standby-model" }];
  const exact = await start([503], {
    chain: [],
    modelChains: { "responses/fixture-model": standby },
  });
  expect((await exact.say(2)).replies.at(-1)).toContain("standby answer");
  expect(exact.calls).toEqual({ primary: 1, standby: 1 });
  await cleanup?.();
  const wild = await start([503], { chain: [], modelChains: { "responses/*": standby } });
  await wild.say(2);
  expect(wild.calls).toEqual({ primary: 1, standby: 1 });
  await cleanup?.();
  // An exact entry beats the wildcard, and an empty one switches failover off for that model.
  const off = await start([503], {
    modelChains: { "responses/fixture-model": [], "responses/*": standby },
  });
  await off.say();
  expect(off.calls).toEqual({ primary: 1, standby: 0 });
  await cleanup?.();
  const other = await start([503], { modelChains: { "responses/other-model": [] } });
  await other.say(2);
  expect(other.calls).toEqual({ primary: 1, standby: 1 });
});
