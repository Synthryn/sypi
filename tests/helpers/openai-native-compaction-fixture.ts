import { DatabaseSync } from "node:sqlite";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect } from "vitest";
import {
  connectPrivateLocalService,
  type PrivateLocalConnection,
} from "../../packages/client/src/local-connection.ts";
import { parseContextConsent } from "../../packages/client/src/context.ts";
import { createRemoteProfilePeer } from "../../packages/client/src/remote-profile-peer.ts";
import { encodeRpcRequest, parseRpcEnvelope } from "../../packages/protocol/src/rpc-envelope.ts";
import type { ControlObject } from "../../packages/protocol/src/session-contract.ts";
import { startPrivateRuntimeApplication } from "../../packages/runtime/src/service/application.ts";
import { notification, object, result } from "./service-provider-rpc.ts";

// Numbered so the reply is long without repeating itself, which the loop guard would stop.
export const older = Array.from(
  { length: 500 },
  (_, i) => `Older factual conversation ${i}. `,
).join("");
export const customPrompt = "Preserve the unique acceptance task and decisions.";
export const HANDOFF = "A concise task handoff.";
export const COMPACT_URL = "/responses/compact";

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
export async function setup(options: {
  compact: CompactMode;
  blobSize?: number;
  reply?: string;
  later?: string;
}) {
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
        : (options.later ?? "Continued."),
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
          // The default keeps the newest 20k tokens whole, more than these histories hold.
          keepRecentTokens: 0,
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
  return { root, start, finish, mode, requests, blobs, asked, compactCalls, summaries, last };
}

/** The first conversation turn, then a second one that compacts. */
export async function compactedOnce(f: Awaited<ReturnType<typeof setup>>, settings: ControlObject) {
  const submit = await f.start("account-a", settings);
  expect(await submit("Establish previous conversation.")).toMatchObject({ status: "completed" });
  expect(await submit("Newest stays verbatim.")).toMatchObject({ status: "completed" });
  return submit;
}

/** What the journal holds of native compaction: its effects, and each checkpoint's summary effect and carried provider items. */
export function journaledCompaction(root: string) {
  const database = new DatabaseSync(join(root, "state", "journal.sqlite"), { readOnly: true });
  try {
    const effects = database.prepare("select effect_id from journal_effects").all();
    const checkpoints = database
      .prepare("select payload from context_checkpoints_v6 order by sequence")
      .all()
      .map((row) => JSON.parse(String(row["payload"])) as ControlObject);
    return {
      nativeEffects: effects.filter((row) => String(row["effect_id"]).endsWith(":native")).length,
      checkpoints,
    };
  } finally {
    database.close();
  }
}
