import { spawn } from "node:child_process";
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
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { eventually } from "../../../helpers/eventually.ts";
import { startPrivateRuntimeApplication } from "../../../../packages/runtime/src/service/application.ts";
import {
  DRAFT_INTERVAL_MS,
  replyDraft,
} from "../../../../packages/runtime/src/service/application/reply-draft.ts";
import { openSessionViewStore } from "../../../../packages/runtime/src/storage/session-views.ts";
import { connectPrivateLocalService } from "../../../../packages/client/src/local-connection.ts";
import {
  encodeRpcNotification,
  encodeRpcRequest,
  encodeRpcResponse,
  parseRpcEnvelope,
} from "../../../../packages/protocol/src/rpc-envelope.ts";
import {
  progressDecoder,
  progressEncoder,
} from "../../../../packages/protocol/src/progress-delta.ts";
import { startPrivateLocalService } from "../../../../packages/runtime/src/service/local-service.ts";

const module = (path: string) => new URL(`../../../../packages/${path}`, import.meta.url).href;
const KEY = "AKIAIOSFODNN7EXAMPLE";
const paramsOf = (frame: Uint8Array) =>
  (parseRpcEnvelope(frame) as { params: Record<string, unknown> }).params;

/** A runtime whose reply streams one part and then never ends, with a client that submitted it. */
const RUNTIME = `
import { startPrivateRuntimeApplication } from ${JSON.stringify(module("runtime/src/service/application.ts"))};
import { connectPrivateLocalService } from ${JSON.stringify(module("client/src/local-connection.ts"))};
import { encodeRpcRequest, parseRpcEnvelope } from ${JSON.stringify(module("protocol/src/rpc-envelope.ts"))};
import { createRemoteProfilePeer } from ${JSON.stringify(module("client/src/remote-profile-peer.ts"))};
const [stateDirectory, workspaceDirectory] = process.argv.slice(2);
const part = { candidates: [{ content: { role: "model", parts: [{ text: "Half of an answer, key ${KEY}. " }] } }] };
const application = await startPrivateRuntimeApplication({
  stateDirectory,
  workspaceDirectory,
  provider: {
    kind: "generate-content", label: "Held", credentialReference: "held", modelReference: "held",
    selection: { accountId: "held", apiKey: "dummy-key", model: "held" }, maxOutputTokens: 64,
    fetcher: async () => new Response(new ReadableStream({
      start(c) { c.enqueue(new TextEncoder().encode("data: " + JSON.stringify(part) + "\\n\\n")); },
    }), { headers: { "content-type": "text/event-stream" } }),
  },
});
const client = await connectPrivateLocalService({ socketPath: application.socketPath, credentialPath: application.credentialPaths.user });
let joined = false;
async function joinLate() {
  if (joined) return;
  joined = true;
  const late = await connectPrivateLocalService({ socketPath: application.socketPath, credentialPath: application.credentialPaths.user });
  const snapshot = await createRemoteProfilePeer(late).openWorkspace();
  const reply = snapshot.runtime.transcript.find((entry) => entry.id === "assistant-one");
  process.stdout.write("streaming " + JSON.stringify(reply) + "\\n");
}
client.onFrame((frame) => {
  const notice = parseRpcEnvelope(frame);
  if (notice.method === "runtime.session.progress" && notice.params.text.includes("Half")) void joinLate();
});
const opened = parseRpcEnvelope(await client.sendFrame(encodeRpcRequest("client.runtime.open", "open", {}))).result;
void client.sendFrame(encodeRpcRequest("client.session.submit", "submit", {
  sequenceId: "one", payload: { text: "Answer at length." }, selectionRevision: opened.selectionRevision,
}));
setInterval(() => {}, 1000);
`;

it("keeps the text of a reply the runtime died in the middle of", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "sypi-draft-")));
  const stateDirectory = join(root, "state");
  const workspaceDirectory = join(root, "workspace");
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(workspaceDirectory);
  const script = join(root, "runtime.mjs");
  writeFileSync(script, RUNTIME);
  const child = spawn(
    process.execPath,
    ["--experimental-strip-types", script, stateDirectory, workspaceDirectory],
    { stdio: ["ignore", "pipe", "inherit"] },
  );
  let joinedLate = "";
  try {
    await new Promise<void>((resolve, reject) => {
      child.stdout.on("data", (data) => {
        if (!String(data).includes("streaming")) return;
        joinedLate = String(data);
        resolve();
      });
      child.once("exit", (code) => reject(new Error(`runtime exited ${code}`)));
    });
    expect(joinedLate).toContain("Half of an answer");
    expect(joinedLate).toContain('"status":"running"');
    child.removeAllListeners("exit");
    const gone = new Promise((resolve) => child.once("exit", resolve));
    child.kill("SIGKILL");
    await gone;

    const application = await startPrivateRuntimeApplication({
      stateDirectory,
      workspaceDirectory,
      provider: {
        kind: "generate-content",
        label: "Held",
        credentialReference: "held",
        modelReference: "held",
        selection: { accountId: "held", apiKey: "dummy-key", model: "held" },
        maxOutputTokens: 64,
        fetcher: async () => {
          throw new Error("recovery must not call the provider");
        },
      },
    });
    const client = await connectPrivateLocalService({
      socketPath: application.socketPath,
      credentialPath: application.credentialPaths.user,
    });
    try {
      const opened = parseRpcEnvelope(
        await client.sendFrame(encodeRpcRequest("client.runtime.open", "open", {})),
      );
      const text = JSON.stringify(opened);
      expect(text).toContain("Half of an answer");
      expect(text).toContain("SyPi stopped while this reply was arriving");
      expect(text).not.toContain(KEY);
      expect(readdirSync(join(stateDirectory, "session-views")).join()).not.toContain(".draft.");
    } finally {
      await client.close();
      await application.close();
    }
  } finally {
    child.kill("SIGKILL");
    rmSync(root, { recursive: true, force: true });
  }
});

it("saves a streaming reply every few seconds, not on every part", () => {
  vi.useFakeTimers();
  try {
    const writes: number[] = [];
    const draft = replyDraft((text) => writes.push(text.length));
    // A 4,000 token reply (16 KB) arriving over a minute, in 4 byte parts.
    for (let length = 4; length <= 16_000; length += 4) {
      draft.push("x".repeat(length));
      vi.advanceTimersByTime(15);
    }
    vi.advanceTimersByTime(DRAFT_INTERVAL_MS);
    draft.stop();
    expect(writes.at(-1)).toBe(16_000);
    expect(writes.length).toBeLessThanOrEqual(22);
  } finally {
    vi.useRealTimers();
  }
});

it("sends a long reply as deltas that a client rebuilds, even across frames held back", () => {
  const sent = progressEncoder();
  const got = progressDecoder();
  const header = {
    identity: { runtimeId: "r".repeat(36), historyId: "h".repeat(36), sessionId: "s".repeat(36) },
    submissionId: "submission-1",
    profileId: "profile-1",
    execution: { provider: "held", model: "held-model", accountId: "held" },
  };
  let text = "";
  let shown = "";
  let before = 0;
  let after = 0;
  // 4,000 tokens, one frame each; every seventh frame is never written.
  for (let token = 0; token < 4000; token++) {
    // A rewrite of earlier text (masking) is carried by a shorter offset.
    text =
      token === 100 ? `${text.slice(0, 40)}[masked] 😀` : `${text}abc${token % 2 ? "😀" : " "}`;
    const full = encodeRpcNotification("runtime.session.progress", { ...header, text });
    before += full.byteLength;
    if (token % 7 === 3) continue;
    const delta = sent.encode({ ...header, text });
    if (delta === undefined) throw new Error("no frame");
    delta.commit();
    after += delta.frame.byteLength;
    const whole = got.decode(delta.frame);
    if (whole === undefined) throw new Error("frame dropped");
    shown = String(paramsOf(whole)["text"]);
    expect(shown).toBe(text);
  }
  expect(after).toBeLessThan(1_000_000);
});

it("delivers whole text to a client over the socket", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "sypi-delta-")));
  const stateDirectory = join(root, "state");
  const workspaceDirectory = join(root, "workspace");
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(workspaceDirectory);
  const reply = ["Hello", "Hello wor", "Hello world"];
  const service = await startPrivateLocalService({
    stateDirectory,
    workspaceDirectory,
    dispatch: async (frame, _principal, sendFrame) => {
      for (const text of reply)
        sendFrame(encodeRpcNotification("runtime.session.progress", { submissionId: "one", text }));
      return encodeRpcResponse((parseRpcEnvelope(frame) as { id: string }).id, { result: {} });
    },
  });
  const client = await connectPrivateLocalService({
    socketPath: service.socketPath,
    credentialPath: service.credentialPaths.user,
  });
  const seen: unknown[] = [];
  client.onFrame((frame) => seen.push(paramsOf(frame)["text"]));
  try {
    await client.sendFrame(encodeRpcRequest("client.runtime.open", "open", {}));
    expect(seen).toEqual(reply);
  } finally {
    await client.close();
    await service.close();
    rmSync(root, { recursive: true, force: true });
  }
});

it("offers a draft to recovery only once its writer is gone", () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "sypi-own-draft-")));
  const stateDirectory = join(root, "state");
  const workspaceDirectory = join(root, "workspace");
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(workspaceDirectory);
  const scope = {
    identity: { runtimeId: "r", historyId: "h", sessionId: "s" },
    clientId: "c",
    submissionId: "one",
  };
  try {
    const writer = openSessionViewStore({ stateDirectory, workspaceDirectory });
    writer.saveDraft(scope, "p", "half");
    // A second window entering the session mid-reply must not close it as interrupted.
    expect(writer.readDraft(scope)).toBeUndefined();
    const next = openSessionViewStore({ stateDirectory, workspaceDirectory });
    expect(next.readDraft(scope)).toEqual({ profileId: "p", text: "half" });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it("reports a draft that cannot be saved once, and keeps the turn going", () => {
  vi.useFakeTimers();
  try {
    const reported: unknown[] = [];
    const draft = replyDraft(
      () => {
        throw new Error("disk full");
      },
      (error) => reported.push(error),
    );
    draft.push("a");
    draft.push("ab");
    vi.advanceTimersByTime(DRAFT_INTERVAL_MS);
    draft.stop();
    expect(reported).toEqual([new Error("disk full")]);
  } finally {
    vi.useRealTimers();
  }
});

it("closes the draft of a reply the journal recorded as finished as completed", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "sypi-done-draft-")));
  const stateDirectory = join(root, "state");
  const workspaceDirectory = join(root, "workspace");
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(workspaceDirectory);
  const part = {
    candidates: [
      { content: { role: "model", parts: [{ text: "The whole answer." }] }, finishReason: "STOP" },
    ],
  };
  const start = async () => {
    const application = await startPrivateRuntimeApplication({
      stateDirectory,
      workspaceDirectory,
      provider: {
        kind: "generate-content",
        label: "Held",
        credentialReference: "held",
        modelReference: "held",
        selection: { accountId: "held", apiKey: "dummy-key", model: "held" },
        maxOutputTokens: 64,
        fetcher: async () =>
          new Response(`data: ${JSON.stringify(part)}\n\n`, {
            headers: { "content-type": "text/event-stream" },
          }),
      },
    });
    const client = await connectPrivateLocalService({
      socketPath: application.socketPath,
      credentialPath: application.credentialPaths.user,
    });
    const rpc = async (method: string, id: string, params: Record<string, unknown>) =>
      parseRpcEnvelope(await client.sendFrame(encodeRpcRequest(method, id, params as never)));
    return {
      client,
      rpc,
      async close() {
        await client.close();
        await application.close();
      },
    };
  };
  const views = join(stateDirectory, "session-views");
  const saved = () =>
    readdirSync(views).filter((name) => /^[a-f0-9]{64}\.[a-f0-9]{64}\.json$/u.test(name));
  try {
    const first = await start();
    const opened = (await first.rpc("client.runtime.open", "open", {})) as unknown as {
      result: { selectionRevision: string };
    };
    await first.rpc("client.session.submit", "submit", {
      sequenceId: "one",
      payload: { text: "Answer." },
      selectionRevision: opened.result.selectionRevision,
    });
    await eventually(() => expect(saved()).toHaveLength(1));
    await first.close();
    // What a death just before the view was saved leaves: the draft, short of the reply's end.
    const path = join(views, saved()[0] ?? "");
    const view = JSON.parse(readFileSync(path, "utf8")) as {
      identity: { runtimeId: string; historyId: string; sessionId: string };
      clientId: string;
      submissionId: string;
      profileId: string;
    };
    rmSync(path);
    openSessionViewStore({ stateDirectory, workspaceDirectory }).saveDraft(
      view,
      view.profileId,
      "The whole",
    );
    const next = await start();
    try {
      const text = JSON.stringify(await next.rpc("client.runtime.open", "open", {}));
      expect(text).toContain("The whole answer.");
      expect(text).not.toContain("SyPi stopped while this reply was arriving");
    } finally {
      await next.close();
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
