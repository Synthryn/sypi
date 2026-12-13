import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import {
  connectPrivateLocalService,
  type PrivateLocalConnection,
} from "../../../../packages/client/src/local-connection.ts";
import { parseContextConsent } from "../../../../packages/client/src/context.ts";
import { createRemoteProfilePeer } from "../../../../packages/client/src/remote-profile-peer.ts";
import {
  encodeRpcRequest,
  parseRpcEnvelope,
} from "../../../../packages/protocol/src/rpc-envelope.ts";
import type { ControlObject } from "../../../../packages/protocol/src/session-contract.ts";
import { startPrivateRuntimeApplication } from "../../../../packages/runtime/src/service/application.ts";
import { notification, object, result } from "../../../helpers/service-provider-rpc.ts";

// Numbered so the reply is long without repeating itself, which the loop guard would stop.
const older = Array.from({ length: 500 }, (_, i) => `Older factual conversation ${i}. `).join("");
const customPrompt = "Preserve the unique acceptance task and decisions.";
const HANDOFF = "A concise task handoff.";
const COMPACT_URL = "/responses/compact";

const event = (type: string, fields: ControlObject) =>
  `event: ${type}\ndata: ${JSON.stringify({ type, ...fields })}\n\n`;
function textReply(text: string): Response {
  const item = {
    id: "text",
    type: "message",
    status: "completed",
    role: "assistant",
    content: [{ type: "output_text", text, annotations: [] }],
  };
  const frames =
    event("response.output_item.added", {
      response_id: "reply",
      output_index: 0,
      item: { ...item, content: [] },
    }) +
    event("response.output_text.done", {
      response_id: "reply",
      output_index: 0,
      content_index: 0,
      item_id: "text",
      text,
    }) +
    event("response.output_item.done", { response_id: "reply", output_index: 0, item }) +
    event("response.completed", {
      response_id: "reply",
      response: { id: "reply", status: "completed", output: [item] },
    });
  return new Response(frames, { headers: { "content-type": "text/event-stream" } });
}

type CompactMode = "item" | "refuse" | "malformed";
async function setup(options: { compact: CompactMode; blobSize?: number; reply?: string }) {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-openai-compact-"));
  mkdirSync(join(root, "state"), { mode: 0o700 });
  mkdirSync(join(root, "workspace"), { mode: 0o700 });
  const mode = { compact: options.compact };
  const requests: { url: string; body: ControlObject }[] = [];
  const blobs: string[] = [];
  /** Every consent prompt the runtime raised; a submit with `consent` allows each of them once. */
  const asked: string[] = [];
  const fetcher = async (url: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    if (typeof init?.body !== "string") throw new Error("Expected serialized model request");
    const body = object(JSON.parse(init.body));
    const target = typeof url === "string" ? url : url instanceof URL ? url.href : url.url;
    requests.push({ url: target, body });
    if (target.endsWith(COMPACT_URL)) {
      if (mode.compact === "refuse") return new Response("{}", { status: 400 });
      if (mode.compact === "malformed")
        return Response.json({ output: [{ type: "message", content: "no compaction item" }] });
      const blob = `ENCRYPTED-${blobs.length}-`.padEnd(options.blobSize ?? 64, "x");
      blobs.push(blob);
      return Response.json({
        output: [
          { type: "message", role: "user", content: "kept by the provider" },
          { type: "compaction", id: `cmp_${blobs.length}`, encrypted_content: blob },
        ],
      });
    }
    if (JSON.stringify(body).includes(customPrompt)) return textReply(HANDOFF);
    return textReply(
      requests.filter((r) => !r.url.endsWith(COMPACT_URL)).length === 1
        ? (options.reply ?? older)
        : "Continued.",
    );
  };
  const clients: PrivateLocalConnection[] = [];
  const apps: Awaited<ReturnType<typeof startPrivateRuntimeApplication>>[] = [];
  let sequence = 0;
  /** Opens the runtime over the same state with `accountId` bound, and applies `settings`. */
  const start = async (
    accountId: string,
    settings: ControlObject,
    contextWindow = 30000,
    model = "selected-model",
  ) => {
    for (const client of clients.splice(0)) await client.close();
    for (const application of apps.splice(0)) await application.close();
    const application = await startPrivateRuntimeApplication({
      stateDirectory: join(root, "state"),
      workspaceDirectory: join(root, "workspace"),
      provider: {
        label: "Selected",
        credentialReference: "selected-credential",
        modelReference: "selected-reference",
        toolDescriptions: { read: "Read an allowed file." },
        selection: { accountId, apiKey: "selected-key", model },
        contextLimits: {
          contextWindow,
          maxInputTokens: null,
          maxOutputTokens: null,
          source: "acceptance limit",
        },
        fetcher,
      },
    });
    apps.push(application);
    const client = await connectPrivateLocalService({
      clientInstanceId: "context-user",
      socketPath: application.socketPath,
      credentialPath: application.credentialPaths.user,
    });
    clients.push(client);
    const rpc = async (method: string, params: ControlObject) =>
      parseRpcEnvelope(
        await client.sendFrame(encodeRpcRequest(method, `compact-${++sequence}`, params)),
      );
    const opened = object(result(await rpc("client.runtime.open", {})));
    await createRemoteProfilePeer(client).setContextSettings(
      object(opened["profile"])["id"] as string,
      {
        updates: {
          warningThreshold: 1,
          summaryPrompt: customPrompt,
          compaction: "auto",
          method: "summary",
          ...settings,
        },
      },
    );
    return async (text: string, consent = false) => {
      const terminal = notification(client, "runtime.session.terminal");
      // An estimated overflow asks before summarizing; the person allows it once.
      const decisions: Promise<unknown>[] = [];
      const stop = consent
        ? client.onFrame((frame) => {
            const parsed = parseRpcEnvelope(frame);
            if (
              parsed.kind !== "notification" ||
              parsed.method !== "runtime.context.consent.pending"
            )
              return;
            const target = parseContextConsent(parsed.params).target;
            asked.push(target.planId);
            decisions.push(createRemoteProfilePeer(client).decideContextConsent(target, "once"));
          })
        : undefined;
      const current = object(result(await rpc("client.runtime.open", {})));
      expect(
        result(
          await rpc("client.session.submit", {
            sequenceId: `submission-${++sequence}`,
            payload: { text },
            selectionRevision: current["selectionRevision"],
          }),
        ),
      ).toMatchObject({ status: "admitted" });
      const done = (await terminal).params;
      stop?.();
      await Promise.all(decisions);
      return done;
    };
  };
  const finish = async () => {
    for (const client of clients) await client.close();
    for (const application of apps) await application.close();
    rmSync(root, { recursive: true, force: true });
  };
  const compactCalls = () => requests.filter((r) => r.url.endsWith(COMPACT_URL));
  const summaries = () =>
    requests.filter(
      (r) => !r.url.endsWith(COMPACT_URL) && JSON.stringify(r.body).includes(customPrompt),
    );
  const last = () => JSON.stringify(requests.at(-1)?.body);
  return { start, finish, mode, requests, blobs, asked, compactCalls, summaries, last };
}

/** The first conversation turn, then a second one that compacts. */
async function compactedOnce(f: Awaited<ReturnType<typeof setup>>, settings: ControlObject) {
  const submit = await f.start("account-a", settings);
  expect(await submit("Establish previous conversation.")).toMatchObject({ status: "completed" });
  expect(await submit("Newest stays verbatim.")).toMatchObject({ status: "completed" });
  return submit;
}

it("nativeCompaction on sends one compact request and replays the encrypted item verbatim", async () => {
  const f = await setup({ compact: "item" });
  try {
    const submit = await compactedOnce(f, { nativeCompaction: "on" });
    expect(f.compactCalls()).toHaveLength(1);
    const call = f.compactCalls()[0]?.body as ControlObject;
    expect(call).toMatchObject({ model: "selected-model" });
    expect(call["tools"]).toBeUndefined();
    expect(call["stream"]).toBeUndefined();
    expect(JSON.stringify(call["input"])).toContain("Older factual conversation 0.");
    // No ordinary summary request follows a successful native one.
    expect(f.summaries()).toHaveLength(0);
    const input = f.requests.at(-1)?.body["input"] as ControlObject[];
    expect(input[0]).toEqual({
      type: "compaction",
      id: "cmp_1",
      encrypted_content: f.blobs[0],
    });
    expect(f.last()).toContain("Newest stays verbatim.");
    // The next turn still carries the item, and compacting again is not needed.
    await submit("A third message.");
    expect(f.last()).toContain(f.blobs[0] as string);
  } finally {
    await f.finish();
  }
});

it.each(["refuse", "malformed"] as const)(
  "a %s compact reply falls back to the ordinary summary",
  async (compact) => {
    const f = await setup({ compact });
    try {
      await compactedOnce(f, { nativeCompaction: "on" });
      expect(f.compactCalls()).toHaveLength(1);
      expect(f.summaries()).toHaveLength(1);
      expect(f.last()).toContain(HANDOFF);
      expect(f.last()).not.toContain("compaction");
    } finally {
      await f.finish();
    }
  },
);

it("nativeCompaction is off by default: no compact request", async () => {
  const f = await setup({ compact: "item" });
  try {
    await compactedOnce(f, {});
    expect(f.compactCalls()).toHaveLength(0);
    expect(f.summaries()).toHaveLength(1);
    expect(f.last()).toContain(HANDOFF);
  } finally {
    await f.finish();
  }
});

it("a fallback after a native compaction still carries the history that compaction covered", async () => {
  const f = await setup({ compact: "item", blobSize: 1_000 });
  try {
    const submit = await f.start("account-a", { nativeCompaction: "on" });
    expect(await submit("Establish previous conversation.")).toMatchObject({ status: "completed" });
    expect(await submit("Newest stays verbatim.")).toMatchObject({ status: "completed" });
    expect(f.compactCalls().length).toBeGreaterThan(0);
    // The provider now refuses, so the next compaction falls back to the ordinary summary.
    f.mode.compact = "refuse";
    const nativeItems = f.blobs.length;
    for (let i = 0; i < 6 && f.summaries().length === 0; i++)
      expect(await submit(older.slice(0, 4_000))).toMatchObject({ status: "completed" });
    expect(f.summaries()).toHaveLength(1);
    expect(f.blobs).toHaveLength(nativeItems);
    // The provider item of the earlier span still goes ahead of the new summary.
    const input = f.requests.at(-1)?.body["input"] as ControlObject[];
    expect(input[0]).toMatchObject({ type: "compaction", encrypted_content: f.blobs.at(-1) });
    expect(f.last()).toContain(HANDOFF);
  } finally {
    await f.finish();
  }
});

it("carried provider items that do not fit the window give way to a local summary of their span", async () => {
  // The first compaction leaves a 63 KB provider item (about 21k tokens), more than the 28k-token window
  // of the last run leaves room for, while the history it replaced and the next span summarise within it.
  const f = await setup({
    compact: "item",
    blobSize: 63_000,
    reply: Array.from({ length: 2000 }, (_, i) => `Older factual conversation ${i}. `).join(""),
  });
  try {
    const first = await f.start("account-a", { nativeCompaction: "on" }, 40_000);
    expect(await first(`Establish previous conversation. `)).toMatchObject({ status: "completed" });
    expect(await first("Newest stays verbatim.")).toMatchObject({ status: "completed" });
    expect(f.compactCalls()).toHaveLength(1);
    const mid = await f.start("account-a", { nativeCompaction: "on" }, 40_000);
    for (let i = 0; i < 2; i++)
      expect(await mid(older.slice(0, 4_000))).toMatchObject({ status: "completed" });
    f.mode.compact = "refuse";
    const second = await f.start("account-a", { nativeCompaction: "on" }, 28_000);
    const summariesBefore = f.summaries().length;
    // The carried item cannot fit this window, so the run summarises locally from the checkpoint before it.
    expect(await second(older.slice(0, 4_000), true)).toMatchObject({ status: "completed" });
    // The first plan (carrying the item) summarised and was refused; the retry summarised the span again.
    const attempts = f.summaries().slice(summariesBefore);
    expect(attempts).toHaveLength(2);
    expect(JSON.stringify(attempts[0]?.body)).not.toContain("Establish previous conversation.");
    // The retry covers more than the person was asked about, so it asks again.
    expect(f.asked).toHaveLength(2);
    // The span the item covered is summarised again, and its first message still reaches the next request.
    expect(JSON.stringify(f.summaries().at(-1)?.body)).toContain(
      "Establish previous conversation.",
    );
    expect(f.last()).toContain("Establish previous conversation.");
    expect(f.blobs.length).toBeGreaterThan(0);
    for (const blob of f.blobs) expect(f.last()).not.toContain(blob);
  } finally {
    await f.finish();
  }
});

const bigReply = Array.from({ length: 2000 }, (_, i) => `Older factual conversation ${i}. `).join(
  "",
);
/** Account A compacts a long history natively; the runtime then reopens bound to `accountId`. */
async function compactedByA(f: Awaited<ReturnType<typeof setup>>) {
  const first = await f.start("account-a", { nativeCompaction: "on" }, 40_000);
  expect(await first("Establish previous conversation.")).toMatchObject({ status: "completed" });
  expect(await first("Newest stays verbatim.")).toMatchObject({ status: "completed" });
  expect(f.compactCalls()).toHaveLength(1);
}

it("a changed account binding does not replay the item and compacts again before sending", async () => {
  const f = await setup({ compact: "item", blobSize: 4_000, reply: bigReply });
  try {
    await compactedByA(f);
    const before = f.requests.length;
    const second = await f.start("account-b", { nativeCompaction: "on" }, 24_000);
    expect(await second("Third message.", true)).toMatchObject({ status: "completed" });
    const after = f.requests.slice(before);
    // Account A's item is in nothing account B sends, including its own compact request.
    expect(after.map((r) => JSON.stringify(r.body)).join("")).not.toContain(f.blobs[0] as string);
    expect(f.compactCalls()).toHaveLength(2);
    expect(f.last()).toContain(f.blobs[1] as string);
  } finally {
    await f.finish();
  }
});

it("a changed model alone does not replay the item either", async () => {
  const f = await setup({ compact: "item", blobSize: 4_000, reply: bigReply });
  try {
    await compactedByA(f);
    const before = f.requests.length;
    const second = await f.start("account-a", { nativeCompaction: "on" }, 24_000, "other-model");
    expect(await second("Third message.", true)).toMatchObject({ status: "completed" });
    const after = f.requests.slice(before);
    expect(after.map((r) => JSON.stringify(r.body)).join("")).not.toContain(f.blobs[0] as string);
    expect(f.compactCalls()).toHaveLength(2);
    expect(f.last()).toContain(f.blobs[1] as string);
  } finally {
    await f.finish();
  }
});

it("a mismatched binding with a long history is summarised locally before the request is sent", async () => {
  const f = await setup({ compact: "item", blobSize: 4_000, reply: bigReply });
  try {
    await compactedByA(f);
    const before = f.requests.length;
    // Without the item the whole history (about 26k tokens) no longer fits this 28k-token window.
    const second = await f.start("account-b", {}, 24_000);
    expect(await second("Third message.", true)).toMatchObject({ status: "completed" });
    const after = f.requests.slice(before);
    expect(f.compactCalls()).toHaveLength(1);
    expect(after).toHaveLength(2);
    expect(JSON.stringify(after[0]?.body)).toContain(customPrompt);
    expect(f.last()).toContain(HANDOFF);
    expect(f.last()).not.toContain("ENCRYPTED");
    expect(JSON.stringify(f.requests.at(-1)?.body).length).toBeLessThan(24_000 * 3);
  } finally {
    await f.finish();
  }
});
