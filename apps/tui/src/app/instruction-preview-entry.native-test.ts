import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createElement } from "react";
import { renderNode } from "../../../../tests/helpers/react-view.ts";
import { detached, renderNodeSpied } from "../../../../tests/helpers/action-spy.ts";
import { connectPrivateLocalService } from "../../../../packages/client/src/local-connection.ts";
import { createRemoteProfilePeer } from "../../../../packages/client/src/remote-profile-peer.ts";
import { startPrivateRuntimeApplication } from "../../../../packages/runtime/src/service/application.ts";
import { waitForNativeWorkspace } from "../../../../tests/helpers/native-workspace.ts";
import { createNativeJourney } from "../../../../tests/helpers/native-journey.ts";
import {
  encodeRpcRequest,
  parseRpcEnvelope,
} from "../../../../packages/protocol/src/rpc-envelope.ts";
import { createClientWorkspace } from "./client-app.tsx";
import { prepareFullPresentation } from "../presentation/select.ts";
await prepareFullPresentation();

type View = Parameters<typeof waitForNativeWorkspace>[1];

/** The Settings shell shows one section at a time; open it by command id, since the top bar also says "Profiles". */
async function showSection(
  workspace: Parameters<typeof waitForNativeWorkspace>[0],
  view: View,
  id: "general" | "profiles",
): Promise<void> {
  const findNav = () => {
    const entry = view.output.interaction.commandTargets.find((candidate) =>
      candidate.semanticCommandId.includes(`profile.shell.nav.${id}`),
    );
    return view.accessibility.nodes.find(
      (node) => node.id === String(entry?.nodeId) && !node.state.disabled,
    );
  };
  await waitForNativeWorkspace(workspace, view, () => findNav() !== undefined, `${id} nav`);
  const nav = findNav();
  assert.ok(nav?.bounds);
  assert.ok((await view.user.click(nav.bounds.column + 1, nav.bounds.row)).ok);
  assert.ok((await view.user.idle()).ok);
}

void test(
  "workspace instruction preview is user initiated and fences disconnection",
  { timeout: 80_000 },
  async () => {
    const temporary = mkdtempSync(join(realpathSync(tmpdir()), "se-"));
    const stateDirectory = join(temporary, "s");
    const workspaceDirectory = join(temporary, "w");
    mkdirSync(stateDirectory, { mode: 0o700 });
    mkdirSync(workspaceDirectory, { mode: 0o700 });
    let providerCalls = 0;
    const application = await startPrivateRuntimeApplication({
      stateDirectory,
      workspaceDirectory,
      provider: {
        kind: "responses",
        label: "Preview control",
        credentialReference: "credential",
        modelReference: "model-reference",
        selection: { accountId: "account", apiKey: "synthetic-entry-key", model: "model" },
        fetcher: async () => {
          providerCalls++;
          throw new Error("unexpected provider call");
        },
      },
    });
    const connection = await connectPrivateLocalService({
      socketPath: application.socketPath,
      credentialPath: application.credentialPaths.user,
    });
    const peer = createRemoteProfilePeer(connection);
    try {
      const opened = await peer.openWorkspace();
      const profileId = opened.runtime.profile.id;
      await peer.loadDraft(profileId);
      await peer.setInstructionsText(profileId, "Unsaved entry instructions");
      let previews = 0;
      let transportWrites = 0;
      let hold = false;
      let markEntered!: () => void;
      let releaseDelivery!: () => void;
      let markReplied!: () => void;
      const entered = new Promise<void>((resolve) => {
        markEntered = resolve;
      });
      const delivery = new Promise<void>((resolve) => {
        releaseDelivery = resolve;
      });
      const replied = new Promise<void>((resolve) => {
        markReplied = resolve;
      });
      const workspace = createClientWorkspace({
        initialSnapshot: opened.runtime,
        initialSnapshotFrame: opened.snapshotFrame,
        profilePeer: {
          ...peer,
          async previewInstructions(id) {
            previews++;
            const result = await peer.previewInstructions?.(id);
            assert.ok(result);
            if (hold) {
              markEntered();
              await delivery;
              markReplied();
            }
            return result;
          },
        },
        sendFrame: async () => {
          transportWrites++;
        },
        requestResync: () => {
          throw new Error("unexpected resync");
        },
      });
      const { renderer: view } = renderNodeSpied(
        createElement(workspace.Frame),
        { viewport: { columns: 120, rows: 60 }, actions: workspace.actions },
        detached("profile.instructions.preview"),
      );
      try {
        await view.user.idle();
        assert.equal(previews, 0);
        const click = async (name: string) => {
          assert.ok((await view.user.clickTarget(view.screen.getByRole("button", { name }))).ok);
          await view.user.idle();
        };
        await click("Profiles");
        await showSection(workspace, view, "general");
        await waitForNativeWorkspace(
          workspace,
          view,
          () =>
            view.screen.queryByRole("button", { name: "Preview composed instructions" })?.node
              ?.state.disabled === false,
          "profile editor loaded",
        );
        await click("Preview composed instructions");
        await waitForNativeWorkspace(
          workspace,
          view,
          () => view.screen.captureText().includes("Snapshot only"),
          "instruction preview ready",
        );
        assert.match(view.screen.captureText(), /Unsaved entry instructions/u);
        assert.match(view.screen.captureText(), /Current draft\/configuration snapshot/u);
        assert.equal(previews, 1);
        assert.equal(providerCalls, 0);
        assert.equal(transportWrites, 0);
        assert.equal(peer.hasUnsavedChanges(profileId), true);
        assert.deepEqual((await peer.openWorkspace()).snapshotFrame, opened.snapshotFrame);
        hold = true;
        await click("Preview composed instructions");
        await entered;
        workspace.disconnect();
        releaseDelivery();
        await replied;
        await view.user.idle();
        assert.equal(
          view.screen.queryByRole("region", { name: "Composed instructions viewport" }),
          null,
        );
        assert.doesNotMatch(view.screen.captureText(), /Current draft\/configuration snapshot/u);
        assert.doesNotMatch(view.screen.captureText(), /Snapshot only/u);
        assert.equal(previews, 2);
        assert.equal(providerCalls, 0);
        assert.equal(transportWrites, 0);
      } finally {
        releaseDelivery();
        view.dispose();
        workspace.dispose();
      }
    } finally {
      await connection.close();
      await application.close();
      rmSync(temporary, { recursive: true, force: true });
    }
  },
);

function completedResponse() {
  return new Response(
    'event: response.completed\ndata: {"type":"response.completed","response":{"id":"preview-next","status":"completed","output":[]}}\n\n',
    { headers: { "content-type": "text/event-stream" } },
  );
}

async function nextRunFixture() {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sn-"));
  const stateDirectory = join(temporary, "s");
  const workspaceDirectory = join(temporary, "w");
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(workspaceDirectory, { mode: 0o700 });
  const requests: Record<string, unknown>[] = [];
  const releases: (() => void)[] = [];
  let drain = false;
  let aborts = 0;
  let markFirstRequest!: () => void;
  const firstRequest = new Promise<void>((resolve) => {
    markFirstRequest = resolve;
  });
  const terminalStatuses: unknown[] = [];
  let markThreeTerminals!: () => void;
  const threeTerminals = new Promise<void>((resolve) => {
    markThreeTerminals = resolve;
  });
  const application = await startPrivateRuntimeApplication({
    stateDirectory,
    workspaceDirectory,
    provider: {
      kind: "responses",
      label: "Next run preview",
      credentialReference: "credential",
      modelReference: "model-reference",
      selection: { accountId: "account", apiKey: "synthetic-next-key", model: "model" },
      fetcher: async (_url, init) => {
        assert.equal(typeof init?.body, "string");
        requests.push(JSON.parse(init?.body as string) as Record<string, unknown>);
        markFirstRequest();
        if (drain) return completedResponse();
        return new Promise<Response>((resolve) => {
          const release = () => resolve(completedResponse());
          releases.push(release);
          const abort = () => {
            aborts++;
            // Deliver a late provider completion after Escape has requested cancellation.
            release();
          };
          if (init?.signal?.aborted) abort();
          else init?.signal?.addEventListener("abort", abort, { once: true });
        });
      },
    },
  });
  const connection = await connectPrivateLocalService({
    socketPath: application.socketPath,
    credentialPath: application.credentialPaths.user,
  });
  const peer = createRemoteProfilePeer(connection);
  const initial = await peer.openWorkspace();
  assert.ok(initial.runtime.queue);
  assert.ok(await peer.followQueue?.(initial.runtime.queue));
  const profileId = initial.runtime.profile.id;
  await peer.loadDraft(profileId);
  await peer.setInstructionsText(profileId, "Original run guidance");
  assert.equal((await peer.saveDraft(profileId)).status, "saved");
  let transportWrites = 0;
  let requestId = 0;
  const workspace = createClientWorkspace({
    initialSnapshot: initial.runtime,
    initialSnapshotFrame: initial.snapshotFrame,
    profilePeer: peer,
    queuePeer: peer,
    approvalPeer: peer,
    sendFrame: async (frame) => {
      transportWrites++;
      await connection.sendFrame(frame);
    },
    requestResync: () => {
      void refresh();
    },
  });
  const detach = connection.onFrame((frame) => {
    workspace.receiveNotification(frame);
    const notice = parseRpcEnvelope(frame);
    if (notice.kind === "notification" && notice.method === "runtime.session.terminal") {
      terminalStatuses.push((notice.params as Record<string, unknown>)["status"]);
      if (terminalStatuses.length === 3) markThreeTerminals();
    }
  });
  const view = renderNode(createElement(workspace.Frame), {
    viewport: { columns: 120, rows: 60 },
    actions: workspace.actions,
    keymap: workspace.keymap,
  });
  async function refresh() {
    const opened = await peer.openWorkspace();
    workspace.updateSnapshot(
      opened.runtime,
      opened.snapshotFrame,
      opened.pendingApproval,
      opened.activeStop,
    );
    await view.user.idle();
  }
  async function click(name: string) {
    const result = await view.user.clickTarget(view.screen.getByRole("button", { name }));
    assert.ok(result.ok);
    assert.equal(result.value.pointer?.activated, true, `${name} must be enabled and reachable`);
    await view.user.idle();
  }
  const journey = createNativeJourney(view);
  async function submit(text: string) {
    const opened = await peer.openWorkspace();
    assert.ok(opened.runtime.selectionRevision);
    const reply = parseRpcEnvelope(
      await connection.sendFrame(
        encodeRpcRequest("client.session.submit", `preview-submit-${++requestId}`, {
          sequenceId: `preview-message-${requestId}`,
          payload: { text },
          selectionRevision: opened.runtime.selectionRevision,
        }),
      ),
    );
    assert.ok(reply.kind === "response" && "result" in reply);
    assert.equal((reply.result as Record<string, unknown>)["status"], "admitted");
    await refresh();
  }
  async function preview(expected: string) {
    // Once Settings is open, the left rail and the top bar both carry a "Profiles" button.
    if (!view.accessibility.nodes.some((node) => node.role === "button" && node.name === "General"))
      await click("Profiles");
    await showSection(workspace, view, "general");
    await waitForNativeWorkspace(
      workspace,
      view,
      () =>
        view.screen.queryByRole("button", { name: "Preview composed instructions" })?.node?.state
          .disabled === false,
      "next-run profile draft loaded",
    );
    await click("Preview composed instructions");
    await waitForNativeWorkspace(
      workspace,
      view,
      () => view.screen.captureText().includes("Snapshot only"),
      "next-run instruction preview ready",
    );
    const text = view.screen.captureText();
    assert.ok(text.includes(expected), text);
    assert.match(text, /used by this client's next message/u);
    assert.match(text, /sent and queued messages keep their captured instructions/u);
    assert.equal(transportWrites, 0, "preview must not submit or replay a message");
  }
  return {
    peer,
    profileId,
    workspace,
    view,
    requests,
    firstRequest,
    threeTerminals,
    terminalStatuses,
    click,
    showSession: journey.showSession,
    submit,
    preview,
    refresh,
    get aborts() {
      return aborts;
    },
    finish() {
      drain = true;
      for (const release of releases) release();
    },
    async dispose() {
      drain = true;
      for (const release of releases) release();
      detach();
      assert.ok(view.dispose().ok);
      workspace.dispose();
      await connection.close();
      await application.close();
      rmSync(temporary, { recursive: true, force: true });
    },
  };
}

void test(
  "queued messages keep captured instructions while preview describes the next admission",
  { timeout: 80_000 },
  async () => {
    const f = await nextRunFixture();
    try {
      await f.submit("First admitted message");
      await f.firstRequest;
      assert.equal(f.requests[0]?.["instructions"], "Original run guidance");
      await f.peer.setInstructionsText(f.profileId, "Queued message guidance");
      await f.submit("Already queued message");
      assert.ok(f.workspace.session.snapshot?.queue?.rows.some((row) => row.state === "queued"));
      await f.peer.setInstructionsText(f.profileId, "Next message guidance");
      await f.preview("Next message guidance");
      assert.doesNotMatch(
        f.view.screen.captureText(),
        /Original run guidance|Queued message guidance/u,
      );
      assert.equal(f.requests.length, 1, "opening preview must not dispatch queued work");
      await f.submit("Next admitted message");
      f.finish();
      await f.threeTerminals;
      assert.deepEqual(f.terminalStatuses, ["completed", "completed", "completed"]);
      assert.deepEqual(
        f.requests.map((request) => request["instructions"]),
        ["Original run guidance", "Queued message guidance", "Next message guidance"],
      );
    } finally {
      await f.dispose();
    }
  },
);

void test(
  "profile switch previews the next profile without changing the active instruction snapshot",
  { timeout: 80_000 },
  async () => {
    const f = await nextRunFixture();
    try {
      await f.submit("Original profile message");
      await f.firstRequest;
      const active = (await f.peer.openWorkspace()).activeStop;
      assert.ok(active);
      const copied = await f.peer.saveDraftAsCopy(f.profileId, "Next preview profile");
      assert.equal(copied.status, "copied");
      if (copied.status !== "copied") throw new Error("profile copy unavailable");
      const nextId = copied.profile.id;
      await f.peer.loadDraft(nextId);
      await f.peer.setInstructionsText(nextId, "New profile guidance");
      assert.equal((await f.peer.saveDraft(nextId)).status, "saved");
      await f.click("Profiles");
      await showSection(f.workspace, f.view, "profiles");
      await waitForNativeWorkspace(
        f.workspace,
        f.view,
        () =>
          f.view.screen.queryByRole("button", { name: "Saved profiles" })?.node?.state.disabled ===
          false,
        "profile selector ready",
      );
      await f.click("Saved profiles");
      await waitForNativeWorkspace(
        f.workspace,
        f.view,
        () => f.view.screen.queryByRole("option", { name: "Next preview profile" }) !== null,
        "saved next-run profile option ready",
      );
      assert.ok(
        (
          await f.view.user.clickTarget(
            f.view.screen.getByRole("option", { name: "Next preview profile" }),
          )
        ).ok,
      );
      await waitForNativeWorkspace(
        f.workspace,
        f.view,
        () => f.workspace.session.snapshot?.profile.id === nextId,
        "next-run profile selected",
      );
      await f.preview("New profile guidance");
      assert.doesNotMatch(f.view.screen.captureText(), /Original run guidance/u);
      assert.deepEqual((await f.peer.openWorkspace()).activeStop, active);
      assert.deepEqual(
        f.requests.map((request) => request["instructions"]),
        ["Original run guidance"],
      );
      await f.submit("New profile message");
      f.finish();
      await waitForNativeWorkspace(
        f.workspace,
        f.view,
        () =>
          f.workspace.session.snapshot?.queue?.rows.filter((row) => row.state === "completed")
            .length === 2,
        "both profile messages completed",
      );
      assert.deepEqual(
        f.requests.map((request) => request["instructions"]),
        ["Original run guidance", "New profile guidance"],
      );
    } finally {
      await f.dispose();
    }
  },
);

void test(
  "late Escape cancellation preserves next-run preview without resending admitted work",
  { timeout: 80_000 },
  async () => {
    const f = await nextRunFixture();
    try {
      await f.submit("Cancel this admitted message");
      await f.firstRequest;
      assert.equal(f.requests[0]?.["instructions"], "Original run guidance");
      await f.peer.setInstructionsText(f.profileId, "After cancellation guidance");
      await f.preview("After cancellation guidance");
      await f.showSession();
      assert.ok((await f.view.user.keyboard({ key: "Escape" })).ok);
      await waitForNativeWorkspace(
        f.workspace,
        f.view,
        () => f.view.screen.captureText().includes("Stopped"),
        "late cancellation observed quiescent",
      );
      assert.equal(f.aborts, 1);
      await f.preview("After cancellation guidance");
      assert.equal(f.requests.length, 1, "late completion and preview must not resend the old run");
      assert.doesNotMatch(f.view.screen.captureText(), /Original run guidance/u);
      assert.deepEqual(
        f.workspace.session.snapshot?.queue?.rows.map((row) => ({
          text: row.text,
          state: row.state,
        })),
        [{ text: "Cancel this admitted message", state: "cancelled" }],
      );
    } finally {
      await f.dispose();
    }
  },
);
