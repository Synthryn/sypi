import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import {
  connectPrivateLocalService,
  type PrivateLocalConnection,
} from "../../packages/client/src/local-connection.ts";
import { createRemoteProfilePeer } from "../../packages/client/src/remote-profile-peer.ts";
import { encodeRpcRequest, parseRpcEnvelope } from "../../packages/protocol/src/rpc-envelope.ts";
import type { ControlObject } from "../../packages/protocol/src/session-contract.ts";
import {
  startPrivateRuntimeApplication,
  type PrivateRuntimeApplication,
} from "../../packages/runtime/src/service/application.ts";
import type { PrivateRuntimeProvider } from "../../packages/runtime/src/service/application/types.ts";
import { withoutRequestContext } from "../helpers/request-context.ts";

function reply(id: string, text: string): Response {
  const item = {
    id: `${id}-text`,
    type: "message",
    status: "completed",
    role: "assistant",
    content: [{ type: "output_text", text }],
  };
  const events = [
    { type: "response.output_item.added", response_id: id, output_index: 0, item },
    { type: "response.output_item.done", response_id: id, output_index: 0, item },
    {
      type: "response.completed",
      response_id: id,
      response: { id, status: "completed", output: [item] },
    },
  ];
  return new Response(
    events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(""),
    { headers: { "content-type": "text/event-stream" } },
  );
}

async function bounded<T>(promise: Promise<T>, name: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  // IPC needs a platform-clock watchdog; fake timers cannot drive socket delivery.
  try {
    const timeout = Promise.withResolvers<never>();
    timer = setTimeout(() => timeout.reject(new Error(`${name} did not complete`)), 5_000);
    return await Promise.race([promise, timeout.promise]);
  } finally {
    clearTimeout(timer);
  }
}

it("keeps old work on its recorded profile and admits the next selection while it runs", async () => {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-profile-continuity-"));
  const stateDirectory = join(temporary, "state");
  const workspaceDirectory = join(temporary, "workspace");
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(workspaceDirectory, { mode: 0o700 });
  const held = Promise.withResolvers<void>();
  const started = Promise.withResolvers<void>();
  const requests: { binding: string; authorization: string | null; body: ControlObject }[] = [];
  const provider = (binding: string): PrivateRuntimeProvider => ({
    label: `Synthetic ${binding}`,
    credentialReference: `credential-${binding}`,
    modelReference: `model-${binding}`,
    selection: {
      accountId: `account-${binding}`,
      apiKey: `synthetic-key-${binding}`,
      model: `model-${binding}`,
    },
    fetcher: async (_input, init) => {
      assert.equal(typeof init?.body, "string");
      requests.push({
        binding,
        authorization: new Headers(init?.headers).get("authorization"),
        body: JSON.parse(init?.body as string) as ControlObject,
      });
      if (requests.length === 1) {
        started.resolve();
        await held.promise;
      }
      return reply(`reply-${requests.length}`, `Answer ${binding}.`);
    },
  });
  let application: PrivateRuntimeApplication | undefined;
  const clients: PrivateLocalConnection[] = [];
  let pending: Promise<Uint8Array> | undefined;
  const queuedTerminal = Promise.withResolvers<unknown>();
  let unsubscribe: (() => void) | undefined;
  try {
    application = await startPrivateRuntimeApplication({
      stateDirectory,
      workspaceDirectory,
      provider: provider("a"),
      additionalProviders: [provider("b")],
    });
    const connect = async () => {
      assert.ok(application);
      const client = await connectPrivateLocalService({
        socketPath: application.socketPath,
        credentialPath: application.credentialPaths.user,
      });
      clients.push(client);
      return client;
    };
    const submissionClient = await connect();
    const controlClient = await connect();
    // Session streams reach only windows showing that session; a connection without a window sees
    // them all, so it hears queued-b finish after the control window has switched back to source.
    const observer = await connect();
    const peer = createRemoteProfilePeer(controlClient);
    const opened = await peer.openWorkspace();
    const sourceId = opened.runtime.profile.id;
    const submissionView = parseRpcEnvelope(
      await submissionClient.sendFrame(encodeRpcRequest("client.runtime.open", "open-a", {})),
    );
    if (submissionView.kind !== "response" || !("result" in submissionView))
      throw new Error("runtime open was not answered with a result");
    assert.ok(submissionView.result);
    const originalSelection = (submissionView.result as ControlObject)["selectionRevision"];
    const terminal = Promise.withResolvers<unknown>();
    unsubscribe = observer.onFrame((frame) => {
      const notice = parseRpcEnvelope(frame);
      if (notice.kind === "notification" && notice.method === "runtime.session.terminal") {
        const params = notice.params as ControlObject;
        if (params["submissionId"] === "queued-b") queuedTerminal.resolve(params);
        else terminal.resolve(params);
      }
    });
    pending = submissionClient.sendFrame(
      encodeRpcRequest("client.session.submit", "original-a", {
        sequenceId: "original-a",
        payload: { text: "Original question." },
        selectionRevision: originalSelection,
      }),
    );
    void pending.catch(() => undefined);
    await bounded(started.promise, "original provider request");
    const savedSource = await peer.loadDraft(sourceId);
    await peer.selectProviderBinding(sourceId, "credential-b", "model-b");
    await peer.setAppearanceTheme(sourceId, "light");
    const copy = await peer.saveDraftAsCopy(sourceId, "Independent copy");
    assert.equal(copy.status, "copied");
    assert.ok(copy.status === "copied");
    const copyId = copy.profile.id;
    assert.notEqual(copyId, sourceId);
    expect(JSON.stringify(copy)).not.toContain("synthetic-key-");
    assert.equal(await peer.discardDraft(sourceId), true);
    const selected = await peer.selectProfile(copyId);
    assert.equal(selected.runtime.profile.id, copyId);
    await peer.setAppearanceTheme(copyId, "dark");
    assert.equal(peer.hasUnsavedChanges(copyId), true);
    assert.equal(await peer.discardDraft(copyId), true);
    const restored = await peer.loadDraft(copyId);
    assert.equal(restored.sections.appearance.values["theme"], "light");
    // Selecting a binding also records which configured core binding was chosen.
    expect({ ...restored.sections.authReferences.values }).toEqual({
      credentialReference: "credential-b",
      modelReference: "model-b",
      providerChoice: { kind: "core", bindingId: expect.stringMatching(/^[0-9a-f]{64}$/u) },
    });
    const restoredSource = await peer.loadDraft(sourceId);
    // Discard starts a fresh draft lifetime; only its ephemeral revision changes.
    assert.ok(Object.entries(savedSource.sections).length > 0, "the saved source has sections");
    for (const [name, section] of Object.entries(savedSource.sections)) {
      const current = restoredSource.sections[name as keyof typeof restoredSource.sections];
      assert.deepEqual(current.values, section.values);
      assert.deepEqual(Object.keys(current.provenance), Object.keys(section.provenance));
      // test-lint-allow vacuous-universal: a section may carry no provenance entries.
      for (const [path, origin] of Object.entries(section.provenance)) {
        const actual = current.provenance[path];
        assert.ok(actual);
        if (origin.kind === "draft") {
          const { revision, ...source } = origin;
          const { revision: currentRevision, ...currentSource } = actual;
          assert.deepEqual(currentSource, source);
          assert.notEqual(currentRevision, revision);
        } else assert.deepEqual(actual, origin);
      }
    }
    const nextSelection = (await peer.openWorkspace()).runtime.selectionRevision;
    const queued = parseRpcEnvelope(
      await controlClient.sendFrame(
        encodeRpcRequest("client.session.submit", "queued-b", {
          sequenceId: "queued-b",
          payload: { text: "Queued question." },
          selectionRevision: nextSelection,
        }),
      ),
    );
    assert.equal(requests.length, 1);
    await peer.selectProfile(sourceId);
    await peer.selectProviderBinding(copyId, "credential-a", "model-a");
    assert.equal(await peer.discardDraft(copyId), true);
    held.resolve();
    expect(parseRpcEnvelope(await bounded(pending, "original submission"))).toMatchObject({
      kind: "response",
      result: { status: "admitted" },
    });
    expect(await bounded(terminal.promise, "original terminal")).toMatchObject({
      submissionId: "original-a",
      status: "completed",
      text: "Answer a.",
      execution: { profileId: sourceId },
    });
    expect(requests[0]).toMatchObject({
      binding: "a",
      authorization: "Bearer synthetic-key-a",
      body: { model: "model-a" },
    });
    expect(withoutRequestContext(requests[0]?.body["input"])).toEqual([
      { role: "user", content: "Original question." },
    ]);
    // Admission must retain copy B even though the UI now selects source A.
    expect(queued).toMatchObject({ kind: "response", result: { status: "admitted" } });
    expect(await bounded(queuedTerminal.promise, "queued terminal")).toMatchObject({
      submissionId: "queued-b",
      status: "completed",
      text: "Answer b.",
      execution: { profileId: copyId },
    });
    expect(requests).toHaveLength(2);
    expect(requests[1]).toMatchObject({
      binding: "b",
      authorization: "Bearer synthetic-key-b",
      body: { model: "model-b" },
    });
    expect(withoutRequestContext(requests[1]?.body["input"])).toEqual([
      { role: "user", content: "Queued question." },
    ]);
  } finally {
    held.resolve();
    unsubscribe?.();
    await Promise.allSettled(pending ? [pending] : []);
    try {
      for (const client of clients) await client.close();
    } finally {
      try {
        await application?.waitForActiveDispatches();
        await application?.close();
      } finally {
        rmSync(temporary, { recursive: true, force: true });
      }
    }
  }
}, 15_000);
