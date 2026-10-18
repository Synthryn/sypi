import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import {
  connectPrivateLocalService,
  type PrivateLocalConnection,
} from "../../../client/src/local-connection.ts";
import { createRemoteProfilePeer } from "../../../client/src/remote-profile-peer.ts";
import { encodeRpcRequest, parseRpcEnvelope } from "../../../protocol/src/rpc-envelope.ts";
import type { ControlObject } from "../../../protocol/src/session-contract.ts";
import { openJournal } from "../storage/journal.ts";
import { openSessionViewStore } from "../storage/session-views.ts";
import { startPrivateRuntimeApplication } from "./application.ts";

it("recorded reply preview reads only the selected canonical admission", async () => {
  const root = mkdtempSync(join(tmpdir(), "sypi-recorded-reply-"));
  const stateDirectory = join(root, "state");
  const workspaceDirectory = join(root, "workspace");
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(workspaceDirectory);
  let providerCalls = 0;
  const application = await startPrivateRuntimeApplication({
    stateDirectory,
    workspaceDirectory,
    provider: {
      kind: "generate-content",
      label: "Offline provider",
      credentialReference: "offline-account",
      modelReference: "offline-binding",
      selection: { accountId: "offline-account", apiKey: "dummy-key", model: "offline-model" },
      maxOutputTokens: 64,
      fetcher: async () => {
        providerCalls++;
        throw new Error("preview must not call provider");
      },
    },
  });
  const connections: PrivateLocalConnection[] = [];
  const journal = await openJournal(join(stateDirectory, "journal.sqlite"));
  let request = 0;
  async function connect(principal: "user" | "model" | "plugin") {
    const connection = await connectPrivateLocalService({
      socketPath: application.socketPath,
      credentialPath: application.credentialPaths[principal],
    });
    connections.push(connection);
    return connection;
  }
  async function rpc(connection: PrivateLocalConnection, params: ControlObject) {
    return parseRpcEnvelope(
      await connection.sendFrame(
        encodeRpcRequest("client.session.recorded.preview", `preview-${++request}`, params),
      ),
    );
  }
  try {
    const user = await connect("user");
    const peer = createRemoteProfilePeer(user);
    const workspace = await peer.openWorkspace();
    const identity = {
      ...workspace.runtime.projection.identity,
      sessionId: "recorded-deleted-profile",
    };
    const views = openSessionViewStore({ stateDirectory, workspaceDirectory });
    async function save(submissionId: string, text: string | undefined, saveView = true) {
      const scope = {
        identity,
        clientId: "private-user",
        submissionId,
        profileId: "deleted-profile",
      };
      await journal.admit({ scope, payload: { text: "recorded request" } });
      if (text !== undefined)
        await journal.conversation.appendRecord({
          ...scope,
          recordId: "reply",
          kind: "assistant-message",
          content: { text },
          provider: {
            providerId: "offline",
            accountBindingId: "offline",
            opaque: { text: "opaque must not appear" },
          },
        });
      const submission = await journal.readSubmission(scope);
      if (!submission) throw new Error("missing admission");
      if (saveView)
        views.saveSessionView({
          ...scope,
          sequence: submission.admissionSequence,
          status: "completed",
          text: "legacy must not appear",
          journal: submission,
        });
      return submission.admissionSequence;
    }
    await save("older", "older canonical reply");
    const canonical = `${"a".repeat(4093)}😀tail`;
    const sequence = await save("newest", canonical);
    const changed = await peer.createProfile("Current settings changed");
    if (changed.status !== "created") throw new Error("profile unavailable");
    await peer.selectProfile(changed.profile.id);
    const beforeSequence = await journal.lastSequence();
    const directory = join(stateDirectory, "session-views");
    const beforeFiles = readdirSync(directory)
      .filter((name) => name.endsWith(".json"))
      .map((name) => [name, readFileSync(join(directory, name), "utf8")]);
    expect(await peer.previewRecordedReply?.(identity)).toEqual({
      identity,
      status: "available",
      submissionId: "newest",
      profileId: "deleted-profile",
      admissionSequence: sequence,
      text: "a".repeat(4093),
      truncated: true,
    });
    for (const principal of ["model", "plugin"] as const) {
      const denied = await rpc(await connect(principal), { sessionId: identity.sessionId });
      expect(denied.kind === "response" && "error" in denied && denied.error.code).toBe(-32001);
    }
    const invalid = await rpc(user, { sessionId: identity.sessionId, profileId: "current" });
    expect(invalid.kind === "response" && "error" in invalid && invalid.error.code).toBe(-32602);
    expect(await journal.lastSequence()).toBe(beforeSequence);
    expect(
      readdirSync(directory)
        .filter((name) => name.endsWith(".json"))
        .map((name) => [name, readFileSync(join(directory, name), "utf8")]),
    ).toEqual(beforeFiles);
    const newestFile = beforeFiles.find(
      (entry) => JSON.parse(entry[1] ?? "{}").submissionId === "newest",
    );
    if (!newestFile?.[0] || !newestFile[1]) throw new Error("missing newest view");
    writeFileSync(join(directory, newestFile[0]), "{broken", { mode: 0o600 });
    expect(await peer.previewRecordedReply?.(identity)).toMatchObject({
      status: "unavailable",
      submissionId: "newest",
      profileId: null,
      text: null,
    });
    writeFileSync(join(directory, newestFile[0]), newestFile[1], { mode: 0o600 });
    const exact = "😀".repeat(1024);
    await save("unicode-boundary", exact);
    expect(await peer.previewRecordedReply?.(identity)).toMatchObject({
      status: "available",
      text: exact,
      truncated: false,
    });
    await save("missing-canonical", undefined);
    expect(await peer.previewRecordedReply?.(identity)).toMatchObject({
      status: "unavailable",
      submissionId: "missing-canonical",
      profileId: "deleted-profile",
      text: null,
    });
    const missingSequence = await save(
      "newest-without-view",
      "not visible without verified view",
      false,
    );
    expect(await peer.previewRecordedReply?.(identity)).toEqual({
      identity,
      status: "unavailable",
      submissionId: "newest-without-view",
      profileId: null,
      admissionSequence: missingSequence,
      text: null,
      truncated: false,
    });
    expect(await peer.previewRecordedReply?.({ ...identity, sessionId: "missing" })).toMatchObject({
      status: "unavailable",
      submissionId: null,
      text: null,
    });
    expect(providerCalls).toBe(0);
  } finally {
    await journal.close();
    for (const connection of connections) await connection.close();
    await application.close();
    rmSync(root, { recursive: true, force: true });
  }
});
