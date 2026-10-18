import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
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

async function fixture() {
  const root = mkdtempSync(join(tmpdir(), "sypi-recorded-messages-"));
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
        throw new Error("saved reads must not call provider");
      },
    },
  });
  const connections: PrivateLocalConnection[] = [];
  const journal = await openJournal(join(stateDirectory, "journal.sqlite"));
  const views = openSessionViewStore({ stateDirectory, workspaceDirectory });
  let request = 0;
  async function connect(principal: "user" | "model" | "plugin") {
    const connection = await connectPrivateLocalService({
      socketPath: application.socketPath,
      credentialPath: application.credentialPaths[principal],
    });
    connections.push(connection);
    return connection;
  }
  const user = await connect("user");
  const peer = createRemoteProfilePeer(user);
  const workspace = await peer.openWorkspace();
  const identity = { ...workspace.runtime.projection.identity, sessionId: "saved" };
  async function save(
    submissionId: string,
    text: string,
    options: {
      clientId?: string;
      profileId?: string;
      viewProfileId?: string;
      saveView?: boolean;
    } = {},
  ) {
    const scope = {
      identity,
      clientId: options.clientId ?? "private-user",
      submissionId,
      profileId: options.profileId ?? "deleted-profile",
    };
    await journal.admit({ scope, payload: { text: "saved request" } });
    await journal.conversation.appendRecord({
      ...scope,
      recordId: "user",
      kind: "user-message",
      content: { text: "saved request" },
    });
    await journal.conversation.appendRecord({
      ...scope,
      recordId: "reply",
      kind: "assistant-message",
      content: { text },
      provider: {
        providerId: "offline",
        accountBindingId: "offline",
        opaque: { text: "opaque must stay private" },
      },
    });
    const admission = await journal.readSubmission(scope);
    if (!admission) throw new Error("missing admission");
    if (options.saveView !== false)
      views.saveSessionView({
        ...scope,
        profileId: options.viewProfileId ?? scope.profileId,
        sequence: admission.admissionSequence,
        status: "completed",
        text: "legacy must stay private",
        journal: admission,
      });
    return admission.admissionSequence;
  }
  return {
    identity,
    peer,
    journal,
    save,
    connect,
    rpc: async (connection: PrivateLocalConnection, params: ControlObject) =>
      parseRpcEnvelope(
        await connection.sendFrame(
          encodeRpcRequest(
            "client.session.recorded.messages.page",
            `messages-${++request}`,
            params,
          ),
        ),
      ),
    close: async () => {
      expect(providerCalls).toBe(0);
      await journal.close();
      for (const connection of connections) await connection.close();
      await application.close();
      rmSync(root, { recursive: true, force: true });
    },
  };
}

it("recorded message pages derive user-only saved admission authority", async () => {
  const f = await fixture();
  try {
    await f.save("older", "older canonical");
    const sequence = await f.save("newest", "canonical 😀reply");
    const before = await f.journal.lastSequence();
    const page = await f.peer.pageRecordedMessages?.(f.identity);
    expect(page).toMatchObject({
      identity: f.identity,
      status: "available",
      submissionId: "newest",
      profileId: "deleted-profile",
      admissionSequence: sequence,
      nextCursor: null,
    });
    expect(page?.messages.map((part) => part.text)).toEqual(["saved request", "canonical 😀reply"]);
    expect(page?.cursor).toEqual(expect.any(String));
    for (const principal of ["model", "plugin"] as const) {
      const denied = await f.rpc(await f.connect(principal), { sessionId: f.identity.sessionId });
      expect(denied.kind === "response" && "error" in denied && denied.error.code).toBe(-32001);
    }
    const user = await f.connect("user");
    for (const params of [
      { sessionId: "saved", profileId: "current" },
      { sessionId: "saved", cursor: "unsigned" },
    ]) {
      const invalid = await f.rpc(user, params);
      expect(invalid.kind === "response" && "error" in invalid && invalid.error.code).toBe(-32602);
    }
    expect(await f.journal.lastSequence()).toBe(before);
    await f.save("foreign-client", "private namespace", { clientId: "foreign" });
    await f.save("wrong-profile", "private profile", { viewProfileId: "other-profile" });
    await f.save("missing-view", "not visible", { saveView: false });
    for (const submissionId of ["foreign-client", "wrong-profile", "missing-view", "absent"]) {
      expect(await f.peer.pageRecordedMessages?.(f.identity, { submissionId })).toEqual({
        identity: f.identity,
        status: "unavailable",
        submissionId: null,
        profileId: null,
        admissionSequence: null,
        messages: [],
        cursor: null,
        nextCursor: null,
      });
    }
    expect(await f.peer.pageRecordedMessages?.(f.identity)).toMatchObject({
      status: "unavailable",
      submissionId: null,
    });
  } finally {
    await f.close();
  }
});

it("recorded message continuations retain captured scope across profile changes", async () => {
  const f = await fixture();
  try {
    const text = "😀".repeat(10_000);
    await f.save("long", text);
    const first = await f.peer.pageRecordedMessages?.(f.identity, { submissionId: "long" });
    if (!first?.nextCursor) throw new Error("expected continuation");
    const changed = await f.peer.createProfile("Changed current profile");
    if (changed.status !== "created") throw new Error("profile unavailable");
    const pending = f.peer.pageRecordedMessages?.(f.identity, {
      submissionId: "long",
      cursor: first.nextCursor,
    });
    await f.peer.selectProfile(changed.profile.id);
    await f.save("newer", "must not replace pinned admission");
    const continuation = await pending;
    expect(continuation).toMatchObject({
      status: "available",
      submissionId: "long",
      profileId: "deleted-profile",
      cursor: first.nextCursor,
    });
    expect(
      [...first.messages, ...(continuation?.messages ?? [])]
        .filter((part) => part.kind === "assistant-message")
        .map((part) => part.text)
        .join(""),
    ).toBe(text);
    expect(
      await f.peer.pageRecordedMessages?.(f.identity, {
        submissionId: "newer",
        cursor: first.nextCursor,
      }),
    ).toMatchObject({ status: "unavailable" });
    expect(
      await f.peer.pageRecordedMessages?.(f.identity, {
        submissionId: "long",
        cursor: `${first.nextCursor}tampered`,
      }),
    ).toMatchObject({ status: "unavailable" });
    expect(
      await f.peer.pageRecordedMessages?.(f.identity, {
        submissionId: "long",
        cursor: first.cursor ?? "",
      }),
    ).toEqual(first);
  } finally {
    await f.close();
  }
});
