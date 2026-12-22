import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { connectPrivateLocalService } from "../../../../packages/client/src/local-connection.ts";
import { createRemoteProfilePeer } from "../../../../packages/client/src/remote-profile-peer.ts";
import {
  encodeRpcRequest,
  parseRpcEnvelope,
} from "../../../../packages/protocol/src/rpc-envelope.ts";
import type { ControlObject } from "../../../../packages/protocol/src/session-contract.ts";
import { startPrivateRuntimeApplication } from "../../../../packages/runtime/src/service/application.ts";
import type { PrivateRuntimeProvider } from "../../../../packages/runtime/src/service/application/types.ts";
import { ProviderAccounts } from "../../../../packages/runtime/src/service/provider-accounts.ts";

const KEPT = "This session can't continue";
const NOTICE = "Switched to big-model for this turn: small-model's context window is full.";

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

const overflow = () =>
  new Response(
    JSON.stringify({ error: { code: "context_length_exceeded", message: "too long" } }),
    {
      status: 400,
    },
  );

type Kind = "responses" | "messages" | "chat-completions" | "generate-content" | "bedrock-converse";
const FAMILY: Record<Kind, string> = {
  responses: "responses",
  messages: "messages",
  "chat-completions": "openai",
  "generate-content": "generate-content",
  "bedrock-converse": "bedrock-converse",
};

const limits = (contextWindow: number) => ({
  contextWindow,
  maxInputTokens: null,
  maxOutputTokens: null,
  source: "test limit",
});

/** The chosen model: it refuses every request as too large, except its retry after compacting (Responses only). */
function primaryOf(kind: Kind, fetcher: typeof fetch, window: number): PrivateRuntimeProvider {
  const base = {
    label: "Small",
    credentialReference: "small-credential",
    modelReference: "small-model",
    contextLimits: limits(window),
    fetcher,
  };
  const selection = { accountId: "small-account", apiKey: "small-key", model: "small-model" };
  if (kind === "responses") return { ...base, selection };
  if (kind === "chat-completions") return { ...base, kind, selection };
  if (kind === "bedrock-converse")
    return { ...base, kind, selection: { ...selection, region: "us-east-1" }, maxOutputTokens: 64 };
  return { ...base, kind, selection, maxOutputTokens: 64 };
}

interface Options {
  readonly kind?: Kind;
  /** Policy `promotion`; none leaves promotion off. */
  readonly targets?: Record<string, { credentialReference: string; modelReference: string }>;
  readonly quota?: ControlObject;
  readonly windows?: Record<string, number>;
  readonly unavailable?: readonly string[];
  /** The target's own answer: overflow again, to try a second promotion. */
  readonly bigOverflows?: boolean;
  /** An earlier turn exists, so a refusal has something to compact. Responses only. */
  readonly history?: boolean;
  /** With `history`: the chosen model answers a request that compaction made smaller, so compacting recovers the turn. */
  readonly recovers?: boolean;
  /** Policy `revert`: whether the turn after a fallback goes back to the chosen model. */
  readonly revert?: "next-turn" | "stay";
  /** Policy `chain`: fallback models, which also name the model a `stay` hold may keep. */
  readonly chain?: readonly { credentialReference: string; modelReference: string }[];
}

let cleanup: (() => Promise<void>) | undefined;
afterEach(async () => {
  vi.restoreAllMocks();
  await cleanup?.();
  cleanup = undefined;
});

const authorized = (init?: RequestInit) =>
  JSON.stringify([...new Headers(init?.headers).entries()]);

async function start(options: Options = {}) {
  const { kind = "responses", windows = { "small-model": 5000, "big-model": 20_000 } } = options;
  const calls = { small: 0, big: 0, huge: 0 };
  const keys: string[] = [];
  let building = options.history === true;
  let refusedSize: number | undefined;
  let beforeSmall: (() => Promise<void>) | undefined;
  vi.spyOn(ProviderAccounts.prototype, "supportedWindow").mockImplementation(
    (_provider, model) => windows[model],
  );
  vi.spyOn(ProviderAccounts.prototype, "isDisabled").mockImplementation(
    (id) => options.unavailable?.includes(id) ?? false,
  );
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-promotion-"));
  const workspace = join(root, "workspace");
  const stateDirectory = join(root, "state");
  mkdirSync(workspace);
  mkdirSync(stateDirectory, { mode: 0o700 });
  const target = (id: "big" | "huge", answersOverflow: boolean): PrivateRuntimeProvider => ({
    label: id,
    credentialReference: `${id}-credential`,
    modelReference: `${id}-model`,
    contextLimits: limits(1_000_000),
    selection: { accountId: `${id}-account`, apiKey: `${id}-key`, model: `${id}-model` },
    fetcher: async (_url, init) => {
      calls[id] += 1;
      keys.push(authorized(init));
      return answersOverflow ? overflow() : reply(`${id} answer`);
    },
  });
  const application = await startPrivateRuntimeApplication({
    stateDirectory,
    workspaceDirectory: workspace,
    additionalProviders: [target("big", options.bigOverflows ?? false), target("huge", false)],
    provider: primaryOf(
      kind,
      async (_url, init) => {
        calls.small += 1;
        await beforeSmall?.();
        // With history, the first request is an earlier turn that is answered.
        if (building) return reply("small answer");
        const size = typeof init?.body === "string" ? init.body.length : 0;
        const compacted = refusedSize !== undefined && size < refusedSize;
        refusedSize ??= size;
        return compacted ? reply("small answer") : overflow();
      },
      // The preflight must not compact on its own: only the refusal does.
      options.recovers ? 1_000_000 : (windows["small-model"] ?? 1),
    ),
  });
  const client = await connectPrivateLocalService({
    socketPath: application.socketPath,
    credentialPath: application.credentialPaths.user,
  });
  const peer = createRemoteProfilePeer(client);
  let sequence = 0;
  const call = async (method: string, params: ControlObject = {}) =>
    parseRpcEnvelope(await client.sendFrame(encodeRpcRequest(method, `pr-${++sequence}`, params)));
  const profileId = (await peer.openWorkspace()).runtime.profile.id;
  await peer.selectProviderBinding(profileId, "small-credential", "small-model");
  await peer.loadDraft(profileId);
  // Compaction is asked about by default; auto makes the refusal's own compaction visible.
  await peer.setContextSettings(profileId, {
    // Keeping nothing recent: the default holds 20k tokens whole, more than these histories.
    updates: {
      compaction: "auto",
      warningThreshold: 100,
      method: "truncate",
      keepRecentTokens: 0,
    },
  });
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
      chain: options.chain ?? [],
      revert: options.revert ?? "next-turn",
      on: "all",
      ...(options.quota ? { quota: options.quota } : {}),
      ...(options.targets ? { promotion: { targets: options.targets } } : {}),
    },
  });
  /** Sends one message; resolves once the turns it caused have ended. */
  async function say(
    turns = 1,
    text = "plan",
    admission?: "read-only" | "unattended",
  ): Promise<{ replies: string[]; failures: string[] }> {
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
      payload: admission ? { text, admission } : { text },
      selectionRevision: peer.getSelectionRevision?.(profileId) as string,
    });
    await ended;
    const transcript = (await peer.openWorkspace()).runtime.transcript;
    const texts = (entry: string) =>
      transcript.filter((item) => item.kind === entry).map((item) => item.content);
    return { replies: texts("assistant"), failures: texts("error") };
  }
  if (options.history) {
    // Enough earlier turns that compacting a refused request can shrink it.
    for (let turn = options.recovers ? 10 : 1; turn > 0; turn--)
      await say(1, `earlier ${"word ".repeat(100)}`);
    building = false;
    // Only the turn under test is counted.
    if (options.recovers) calls.small = 0;
  }
  /** Runs `hook` as the chosen model is about to answer, i.e. while the turn is in flight. */
  const during = (hook: () => Promise<void>) => void (beforeSmall = hook);
  return { say, calls, keys, during, peer, profileId };
}

const BIG = { credentialReference: "big-credential", modelReference: "big-model" };
const HUGE = { credentialReference: "huge-credential", modelReference: "huge-model" };
const ALL_KINDS: Kind[] = [
  "responses",
  "messages",
  "chat-completions",
  "generate-content",
  "bedrock-converse",
];

// One table for the five turn executors: each settles an overflow through the same recovery.
it.each(ALL_KINDS)(
  "%s: a context overflow is sent again on the target, on its own credential",
  async (kind) => {
    const run = await start({ kind, targets: { [`${FAMILY[kind]}/small-model`]: BIG } });
    const { replies } = await run.say(2);
    expect(run.calls).toEqual({ small: 1, big: 1, huge: 0 });
    expect(replies.at(-1)).toContain("big answer");
    expect(replies.at(-1)).toContain(NOTICE);
    expect(run.keys.join()).toContain("big-key");
    expect(run.keys.join()).not.toContain("small-key");
  },
);

it.each(ALL_KINDS)("%s: with promotion off an overflow stays on the chosen model", async (kind) => {
  const run = await start({ kind });
  const { replies } = await run.say();
  expect(run.calls).toEqual({ small: 1, big: 0, huge: 0 });
  expect(replies.join()).toContain(KEPT);
  expect(replies.join()).not.toContain("Switched to");
  expect(replies.join()).not.toContain("sent again on");
});

it("with promotion off an overflow compacts and retries the chosen model", async () => {
  const run = await start({ history: true });
  const { replies } = await run.say();
  expect(run.calls).toEqual({ small: 2, big: 0, huge: 0 });
  expect(replies.join()).toContain(KEPT);
  expect(replies.join()).not.toContain("Switched to");
  expect(replies.join()).not.toContain("sent again on");
});

it("a wildcard target serves any model of the family, the exact model first", async () => {
  const run = await start({
    targets: { "responses/*": HUGE, "responses/small-model": BIG },
    windows: { "small-model": 5000, "big-model": 20_000, "huge-model": 50_000 },
  });
  const { replies } = await run.say(2);
  expect(run.calls).toEqual({ small: 1, big: 1, huge: 0 });
  expect(replies.at(-1)).toContain(NOTICE);
});

// Each refusal leaves the turn to the ordinary overflow handling on the chosen model.
it.each([
  [
    "a target routing does not admit",
    {
      quota: {
        reservePct: 10,
        accounts: [{ credentialReference: "big-credential", priority: 0, disabled: true }],
      },
    },
  ],
  ["a target the account cannot use", { unavailable: ["big-credential"] }],
  ["a target whose window is not larger", { windows: { "small-model": 5000, "big-model": 5000 } }],
  ["a target whose window is unknown", { windows: { "small-model": 5000 } }],
  [
    "a target that is not bound",
    { targets: { "responses/small-model": { ...BIG, credentialReference: "nobody" } } },
  ],
] as [string, Options][])(
  "%s is skipped and the turn stays on the chosen model",
  async (_, options) => {
    const run = await start({
      history: true,
      targets: { "responses/small-model": BIG },
      ...options,
    });
    const { replies } = await run.say();
    // The earlier turn and the refused request; compaction cannot shrink it, so the turn is refused.
    expect(run.calls).toEqual({ small: 2, big: 0, huge: 0 });
    expect(replies.join()).toContain(KEPT);
    expect(replies.join()).not.toContain("Switched to");
    expect(replies.join()).not.toContain("sent again on");
  },
);

it("a promoted turn that overflows again is never promoted a second time", async () => {
  const run = await start({
    history: true,
    targets: { "responses/small-model": BIG, "responses/big-model": HUGE },
    windows: { "small-model": 5000, "big-model": 20_000, "huge-model": 50_000 },
    bigOverflows: true,
  });
  const { replies } = await run.say(2);
  expect(replies.join()).not.toContain("huge-model");
  // The promoted request refused again: compacted (and refused), never a second hop to huge.
  expect(run.calls).toEqual({ small: 2, big: 1, huge: 0 });
});

it("the turn after a promotion goes back to the chosen model even when the user's fallback stays", async () => {
  const run = await start({
    revert: "stay",
    chain: [BIG],
    targets: { "responses/small-model": BIG },
  });
  await run.say(2);
  expect(run.calls).toEqual({ small: 1, big: 1, huge: 0 });
  // Sticky applies to a fallback, not to a promotion: the next message tries the small model first again.
  await run.say(2);
  expect(run.calls).toEqual({ small: 2, big: 2, huge: 0 });
});

it.each(["unattended", "read-only"] as const)(
  "a %s turn cannot be sent again, so its overflow compacts on the chosen model",
  async (admission) => {
    const run = await start({
      history: true,
      recovers: true,
      targets: { "responses/small-model": BIG },
    });
    const { replies } = await run.say(1, "plan", admission);
    // Refused once, then answered after compaction made the request smaller.
    expect(run.calls).toEqual({ small: 2, big: 0, huge: 0 });
    expect(replies.at(-1)).toBe("small answer");
  },
);

it("an offer that stopped holding mid-turn compacts on the chosen model instead of ending the turn", async () => {
  const run = await start({
    history: true,
    recovers: true,
    targets: { "responses/small-model": BIG },
  });
  run.during(async () => {
    await run.peer.selectProviderBinding(run.profileId, "huge-credential", "huge-model");
  });
  const { replies } = await run.say();
  // Refused once, then answered after compaction; nothing was sent to a larger model.
  expect(run.calls).toEqual({ small: 2, big: 0, huge: 0 });
  expect(replies.at(-1)).toBe("small answer");
});
