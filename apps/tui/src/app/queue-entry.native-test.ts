import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderNode } from "../../../../tests/helpers/react-view.ts";
import { mkdtempSync, mkdirSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { connectPrivateLocalService } from "../../../../packages/client/src/local-connection.ts";
import { createRemoteProfilePeer } from "../../../../packages/client/src/remote-profile-peer.ts";
import { startPrivateRuntimeApplication } from "../../../../packages/runtime/src/service/application.ts";
import {
  encodeRpcRequest,
  encodeRpcNotification,
  encodeRpcResponse,
  parseRpcEnvelope,
} from "../../../../packages/protocol/src/rpc-envelope.ts";
import { waitForNativeWorkspace } from "../../../../tests/helpers/native-workspace.ts";
import { parsePrivateNativeArguments } from "../main.tsx";
import { replayEventProjection } from "../../../../packages/protocol/src/event-contract.ts";
import { ProfileDraftCatalog } from "../../../../packages/runtime/src/profiles/drafts.ts";
import { createProfileEditorPeer } from "../profiles/catalog-peer.ts";
import { createClientWorkspace } from "./client-app.tsx";
import type { RuntimeClientSnapshot } from "../shell/shell.tsx";
import { prepareFullPresentation, prepareMinimalPresentation } from "../presentation/select.ts";
await prepareFullPresentation();

await prepareMinimalPresentation();

const identity = { runtimeId: "runtime", historyId: "history", sessionId: "work" };
const execution = {
  profileId: "work",
  runId: "run",
  generation: "generation",
  configRevision: "revision",
};
type Queue = NonNullable<RuntimeClientSnapshot["queue"]>;
function queued(): Queue {
  return {
    epoch: "epoch",
    cursor: "1",
    providerCapacity: 1,
    paused: false,
    mode: "fifo",
    controller: null,
    approvals: [],
    waitingApprovals: [],
    rows: ["work", "personal"].map((profileId, index) => ({
      scope: {
        identity: { ...identity, sessionId: profileId },
        clientId: "client",
        submissionId: `message-${index}`,
      },
      admissionSequence: String(index + 1),
      state: "queued",
      version: "1",
      profileId,
      text: `Draft ${index + 1}`,
    })),
  };
}
function fixture(
  mode: "full" | "minimal" = "full",
  columns = 110,
  initial = queued(),
  rows = 50,
  stopContinueKey?: string,
) {
  const frame = new TextEncoder().encode(
    JSON.stringify({
      kind: "snapshot",
      version: { major: 1, minor: 0 },
      identity,
      cursor: "0",
      state: {
        submissions: [
          {
            clientId: "client",
            submissionId: "running",
            disposition: "started",
            execution,
            terminal: null,
          },
        ],
        completedStreams: [],
        waitingApprovals: [],
        runtime: "active",
      },
      recent: [],
    }) + "\n",
  );
  const replay = replayEventProjection(frame, []);
  assert.equal(replay.status, "applied");
  if (replay.status !== "applied") throw new Error("Invalid queue fixture");
  const snapshot: RuntimeClientSnapshot = {
    connection: "connected",
    profile: { id: "work", label: "Work" },
    projection: replay.projection,
    transcript: [
      {
        id: "retained",
        kind: "assistant",
        status: "completed",
        content: "Queue transcript retained",
      },
    ],
    selectionRevision: "selection",
    queue: initial,
  };
  const catalog = new ProfileDraftCatalog({
    profiles: new Map([
      [
        "work",
        {
          status: "available",
          definition: { id: "work", displayName: "Work", revision: "1", sections: {} },
        },
      ],
    ]),
    schemas: {
      authReferences: { kind: "object", fields: {} },
      appearance: { kind: "object", fields: {} },
      permissionRequests: { kind: "object", fields: {} },
      pluginConfiguration: { kind: "namespaces" },
    },
    builtin: {
      revision: "1",
      sections: {
        authReferences: {},
        appearance: {},
        permissionRequests: {},
        pluginConfiguration: {},
      },
    },
    bindings: { credential: new Set(), model: new Set() },
  });
  const calls: string[] = [];
  const removed: string[] = [];
  let queue = initial;
  const workspace = createClientWorkspace({
    presentationMode: mode,
    ...(stopContinueKey === undefined ? {} : { stopContinueKey }),
    initialSnapshot: snapshot,
    initialSnapshotFrame: frame,
    initialStopTarget: { identity, execution, submissionId: "running", status: "active" },
    profilePeer: {
      ...createProfileEditorPeer(catalog, "queue-client"),
      async listReportedModels() {
        throw new Error("Unexpected models request");
      },
    },
    requestResync(reason) {
      throw new Error(reason);
    },
    sendFrame: async () => {
      calls.push("provider");
    },
    approvalPeer: {
      async decideApproval() {},
      async stopSession() {
        calls.push("stop");
        publish({ ...queue, paused: true });
      },
    },
    queuePeer: {
      async stopAndContinue() {
        calls.push("continue");
        publish({ ...queue, paused: false });
      },
      async mutateQueue(action, row) {
        if (action === "resume") throw new Error("Admitted profile was deleted");
        if (row) removed.push(row.scope.submissionId);
        const next = {
          ...queue,
          paused: action === "continue" ? false : queue.paused,
          rows: row
            ? queue.rows.filter((entry) => entry.scope.submissionId !== row.scope.submissionId)
            : queue.rows,
        };
        publish(next);
        return queue;
      },
    },
  });
  function publish(next: Queue) {
    queue = { ...next, cursor: String(Number(queue.cursor) + 1) };
    workspace.receiveNotification(encodeRpcNotification("runtime.queue.changed", queue as never));
  }
  const renderer = renderNode(createElement(workspace.Frame), {
    viewport: { columns, rows },
    actions: workspace.actions,
    keymap: workspace.keymap,
  });
  return {
    workspace,
    renderer,
    calls,
    removed,
    snapshot,
    frame,
    publish,
    async click(name: string) {
      const result = await renderer.user.clickTarget(renderer.screen.getByRole("button", { name }));
      assert.ok(
        result.ok,
        result.ok
          ? ""
          : `${name}: ${JSON.stringify(result.error)}\n${renderer.screen.captureText()}`,
      );
      await renderer.user.idle();
    },
    dispose() {
      assert.ok(renderer.dispose().ok);
      workspace.dispose();
    },
  };
}

for (const mode of ["full", "minimal"] as const) {
  void test(`${mode} children remain under their parent with handoff and recovered truth`, async () => {
    const queue = queued();
    const parent = queue.rows[0];
    assert.ok(parent);
    const children: NonNullable<Queue["children"]> = [
      {
        parent: { identity, submissionId: parent.scope.submissionId, execution },
        child: {
          identity: { ...identity, sessionId: "child" },
          submissionId: "child",
          execution: { ...execution, runId: "child-run" },
        },
        roleLabel: "Reviewer",
        lifecycle: "running",
        outcome: null,
        retirement: "active",
        handoff: null,
      },
    ];
    const f = fixture(
      mode,
      110,
      { ...queue, rows: [{ ...parent, state: "running" }], children },
      60,
    );
    try {
      await f.renderer.user.idle();
      let text = f.renderer.screen.captureText();
      assert.match(text, /Draft 1[\s\S]*Child Reviewer · running · handoff none/u);
      f.publish({
        ...queue,
        cursor: "2",
        rows: [{ ...parent, state: "completed", version: "2" }],
        children: children.map((child) => ({
          ...child,
          lifecycle: "terminal",
          outcome: "completed",
          retirement: "quiescent",
          handoff: "accepted",
        })),
      });
      await f.renderer.user.idle();
      text = f.renderer.screen.captureText();
      assert.match(text, /Child Reviewer · completed · handoff accepted/u);
      f.publish({
        ...queue,
        cursor: "3",
        rows: [{ ...parent, state: "suspended", version: "3" }],
        children: children.map((child) => ({
          ...child,
          lifecycle: "terminal",
          outcome: "interrupted",
          retirement: "unknown",
        })),
      });
      await f.renderer.user.idle();
      assert.match(
        f.renderer.screen.captureText(),
        /Child Reviewer · stopped · retirement unknown/u,
      );
      assert.deepEqual(f.calls, []);
    } finally {
      f.dispose();
    }
  });
}
for (const mode of ["full", "minimal"] as const) {
  void test(`${mode} queue readback merges terminal receipts after concurrent workspace notifications`, async () => {
    const initial = queued();
    const active = initial.rows[0];
    const pending = initial.rows[1];
    assert.ok(active && pending);
    const f = fixture(mode, 110, initial);
    const terminal = { ...active, state: "completed" as const, version: "3" };
    const cut: Queue = { ...initial, cursor: "200", rows: [pending] };
    const newer: Queue = {
      ...cut,
      cursor: "201",
      paused: true,
      rows: [{ ...pending, state: "running", version: "2" }],
    };
    let following = false;
    let read = false;
    const peer = createRemoteProfilePeer({
      async sendFrame(frame) {
        const request = parseRpcEnvelope(frame);
        assert.equal(request.kind, "request");
        if (request.kind !== "request") throw new Error("Expected request");
        if (request.method === "client.queue.read") {
          assert.deepEqual(JSON.parse(JSON.stringify(request.params)), { scope: active.scope });
          read = true;
          // A publication lands while targeted receipt readback is in flight.
          f.workspace.receiveNotification(
            encodeRpcNotification("runtime.queue.changed", newer as never),
          );
          return encodeRpcResponse(request.id, { result: terminal as never });
        }
        assert.equal(request.method, "client.queue.follow");
        if (!following) {
          following = true;
          return encodeRpcResponse(request.id, {
            result: { status: "resync-required", snapshot: cut } as never,
          });
        }
        assert.ok(read);
        f.workspace.receiveNotification(
          encodeRpcNotification("runtime.queue.changed", newer as never),
        );
        return encodeRpcResponse(request.id, { result: { status: "following" } });
      },
      onFrame: () => () => {},
      async close() {},
    });
    try {
      if (!peer.followQueue) throw new Error("Queue following unavailable");
      f.workspace.updateQueue(await peer.followQueue(initial));
      const recovered = f.workspace.session.snapshot?.queue;
      assert.equal(recovered?.cursor, "201");
      assert.equal(recovered?.paused, true);
      assert.deepEqual(JSON.parse(JSON.stringify(recovered?.rows)), [newer.rows[0], terminal]);
      // An older receipt for the same identity cannot roll its terminal version back.
      f.workspace.updateQueue({
        ...initial,
        rows: [{ ...terminal, state: "cancelled", version: "2" }],
      });
      assert.deepEqual(f.workspace.session.snapshot?.queue, recovered);
      // The same submission string in another history is a different identity.
      const other = {
        ...terminal,
        scope: { ...terminal.scope, identity: { ...terminal.scope.identity, historyId: "other" } },
      };
      f.workspace.updateQueue({ ...initial, rows: [other] });
      assert.deepEqual(JSON.parse(JSON.stringify(f.workspace.session.snapshot?.queue?.rows)), [
        newer.rows[0],
        terminal,
        other,
      ]);
    } finally {
      f.dispose();
    }
  });
}

void test("both clients show queued order and targeted remove by keyboard and pointer", async () => {
  for (const mode of ["full", "minimal"] as const) {
    const a = fixture(mode);
    const b = fixture(mode);
    try {
      for (const f of [a, b]) {
        await f.renderer.user.idle();
        const text = f.renderer.screen.captureText();
        assert.match(text, /1\. queued.*work.*Draft 1/u);
        assert.match(text, /2\. queued.*personal.*Draft 2/u);
      }
      await a.click("Remove 2");
      assert.deepEqual(a.removed, ["message-1"]);
      const button = b.renderer.screen.getByRole("button", { name: "Remove 1" });
      for (let tabs = 0; tabs < 32 && b.renderer.screen.queryFocused() !== button.nodeId; tabs++) {
        assert.ok((await b.renderer.user.keyboard({ key: "Tab" })).ok);
        await b.renderer.user.idle();
      }
      assert.equal(b.renderer.screen.queryFocused(), button.nodeId);
      assert.ok((await b.renderer.user.keyboard({ key: "Enter" })).ok);
      await b.renderer.user.idle();
      assert.deepEqual(b.removed, ["message-0"]);
      assert.deepEqual(a.calls, []);
      assert.deepEqual(b.calls, []);
    } finally {
      a.dispose();
      b.dispose();
    }
  }
});
for (const mode of ["full", "minimal"] as const) {
  void test(`${mode} Escape stops running work while queued rows remain explicitly paused`, async () => {
    const f = fixture(mode);
    try {
      await f.renderer.user.idle();
      await f.renderer.user.clickTarget(
        f.renderer.screen.getByRole("textbox", { name: "Message input" }),
      );
      assert.ok((await f.renderer.user.keyboard({ key: "Escape" })).ok);
      await f.renderer.user.idle();
      assert.deepEqual(f.calls, ["stop"]);
      assert.match(f.renderer.screen.captureText(), /Queue PAUSED/u);
      assert.match(f.renderer.screen.captureText(), /1\. paused/u);
      await f.click("Resume queue");
      assert.doesNotMatch(f.renderer.screen.captureText(), /Queue PAUSED/u);
    } finally {
      f.dispose();
    }
  });
  void test(`${mode} shift escape stops and continues the queue`, async () => {
    const f = fixture(mode);
    try {
      const queue = queued();
      f.publish({
        ...queue,
        rows: queue.rows.map((row, index) => (index === 0 ? { ...row, state: "running" } : row)),
      });
      await f.renderer.user.idle();
      await f.renderer.user.clickTarget(
        f.renderer.screen.getByRole("textbox", { name: "Message input" }),
      );
      assert.ok((await f.renderer.user.keyboard({ key: "Escape", modifiers: ["shift"] })).ok);
      await f.renderer.user.idle();
      assert.deepEqual(f.calls, ["continue"]);
      assert.doesNotMatch(f.renderer.screen.captureText(), /Queue PAUSED/u);
    } finally {
      f.dispose();
    }
  });
}
void test("narrow terminal shows queue count and expands", async () => {
  for (const mode of ["full", "minimal"] as const) {
    const f = fixture(mode, 48);
    try {
      await f.renderer.user.idle();
      assert.match(f.renderer.screen.captureText(), /2 items/u);
      assert.doesNotMatch(f.renderer.screen.captureText(), /Draft 2/u);
      await f.click("Expand queue");
      assert.match(f.renderer.screen.captureText(), /Draft 2/u);
      await f.click("Remove 2");
      assert.deepEqual(f.removed, ["message-1"]);
    } finally {
      f.dispose();
    }
  }
});
for (const mode of ["full", "minimal"] as const) {
  void test(`${mode} reopen shows suspended queued items without sending a provider request`, async () => {
    const initial = queued();
    const f = fixture(mode, 110, {
      ...initial,
      rows: initial.rows.map((row) => ({ ...row, state: "suspended" })),
    });
    try {
      await f.renderer.user.idle();
      assert.match(f.renderer.screen.captureText(), /suspended/u);
      assert.deepEqual(f.calls, []);
      await f.click("Resume 2");
      assert.match(f.renderer.screen.captureText(), /profile was deleted/u);
      assert.deepEqual(f.calls, []);
      await f.click("Remove 2");
      assert.deepEqual(f.removed, ["message-1"]);
    } finally {
      f.dispose();
    }
  });
  void test(`${mode} late old-profile terminal events preserve selected profile and queued ownership`, async () => {
    const f = fixture(mode);
    try {
      await f.renderer.user.idle();
      f.workspace.updateSnapshot(
        { ...f.snapshot, profile: { id: "personal", label: "Personal" } },
        f.frame,
        undefined,
        undefined,
      );
      f.workspace.receiveNotification(
        encodeRpcNotification("runtime.session.terminal", {
          identity: { ...identity, sessionId: "old" },
          execution,
          submissionId: "old",
          status: "completed",
          text: "OLD RESULT",
          snapshot: {},
        }),
      );
      await f.renderer.user.idle();
      assert.equal(f.workspace.session.snapshot?.profile.id, "personal");
      assert.deepEqual(
        f.workspace.session.snapshot?.queue?.rows.map((row) => row.profileId),
        ["work", "personal"],
      );
      assert.doesNotMatch(f.renderer.screen.captureText(), /OLD RESULT/u);
    } finally {
      f.dispose();
    }
  });
}

void test("short narrow queue preserves the composer and scrolls to queued controls", async () => {
  for (const mode of ["full", "minimal"] as const) {
    const initial = queued();
    const first = initial.rows[0];
    assert.ok(first);
    const f = fixture(
      mode,
      60,
      {
        ...initial,
        rows: Array.from({ length: 12 }, (_, index) => ({
          ...first,
          scope: { ...first.scope, submissionId: `short-${index}` },
          text: `Short draft ${index + 1}`,
        })),
      },
      16,
    );
    try {
      await f.renderer.user.idle();
      const editor = f.renderer.screen.getByRole("textbox", { name: "Message input" }).node?.bounds;
      assert.ok(
        editor && editor.width > 0 && editor.height > 0 && editor.row + editor.height <= 16,
        f.renderer.screen.captureText(),
      );
      assert.match(f.renderer.screen.captureText(), /Queue transcript retained/u);
      const focusRegion = async () => {
        const region = f.renderer.screen.getByRole("region", { name: "queue items" });
        for (
          let tabs = 0;
          tabs < 32 && f.renderer.screen.queryFocused() !== region.nodeId;
          tabs++
        ) {
          assert.ok((await f.renderer.user.keyboard({ key: "Tab" })).ok);
          await f.renderer.user.idle();
        }
        assert.equal(f.renderer.screen.queryFocused(), region.nodeId);
        assert.ok((await f.renderer.user.keyboard({ key: "End" })).ok);
        await f.renderer.user.idle();
      };
      await focusRegion();
      // A collapsed queue shows its Expand control only once scrolled into view.
      if (f.renderer.screen.queryByRole("button", { name: "Expand queue" })) {
        assert.doesNotMatch(f.renderer.screen.captureText(), /Remove 12/u);
        await f.click("Expand queue");
        await f.renderer.user.idle();
        await focusRegion();
      }
      assert.match(f.renderer.screen.captureText(), /Remove 12/u);
      await f.click("Remove 12");
      await f.renderer.user.idle();
      assert.deepEqual(f.removed, ["short-11"]);
    } finally {
      f.dispose();
    }
  }
});

for (const mode of ["full", "minimal"] as const) {
  void test(`${mode} stop shortcut rejects reserved keys and takes precedence over focused composer editing`, async () => {
    const base = ["--state-directory", "/tmp/sypi-keymap-state"];
    for (const keys of ["Escape", "Esc", "Enter", "Ctrl+Enter", "Tab", "Shift+Tab", "F4"]) {
      assert.throws(
        () => parsePrivateNativeArguments([...base, "--stop-continue-key", keys]),
        /conflicts.*composer\/navigation/u,
      );
      assert.throws(
        () => fixture(mode, 110, queued(), 50, keys),
        /conflicts.*composer\/navigation/u,
      );
    }
    const f = fixture(mode, 110, queued(), 50, "Shift+Enter");
    try {
      await f.renderer.user.idle();
      assert.ok(
        (
          await f.renderer.user.clickTarget(
            f.renderer.screen.getByRole("textbox", { name: "Message input" }),
          )
        ).ok,
      );
      assert.ok((await f.renderer.user.keyboard({ key: "Enter", modifiers: ["shift"] })).ok);
      await f.renderer.user.idle();
      assert.deepEqual(f.calls, ["continue"]);
    } finally {
      f.dispose();
    }
  });
}

void test(
  "two private-runtime clients converge on FIFO order and remote removal",
  { timeout: 80_000 },
  async () => {
    const root = mkdtempSync(join(realpathSync(tmpdir()), "sq-"));
    const directory = join(root, "w");
    mkdirSync(directory, { mode: 0o700 });
    mkdirSync(join(root, "s"), { mode: 0o700 });
    let started!: () => void;
    const entered = new Promise<void>((resolve) => {
      started = resolve;
    });
    const application = await startPrivateRuntimeApplication({
      stateDirectory: join(root, "s"),
      workspaceDirectory: directory,
      provider: {
        kind: "responses",
        label: "Held queue",
        credentialReference: "credential",
        modelReference: "model",
        selection: { accountId: "account", apiKey: "synthetic-queue-key", model: "model" },
        fetcher: async (_url, init) => {
          started();
          return new Promise<Response>((_resolve, reject) => {
            const abort = () => reject(new Error("stopped"));
            if (init?.signal?.aborted) abort();
            else init?.signal?.addEventListener("abort", abort, { once: true });
          });
        },
      },
    });
    const clients: Awaited<ReturnType<typeof connectPrivateLocalService>>[] = [];
    const views: ReturnType<typeof fixture>["renderer"][] = [];
    const workspaces: ReturnType<typeof createClientWorkspace>[] = [];
    const detach: (() => void)[] = [];
    try {
      // test-lint-allow vacuous-universal: iterates a fixed two-mode literal.
      for (const [index, mode] of (["full", "minimal"] as const).entries()) {
        const connection = await connectPrivateLocalService({
          socketPath: application.socketPath,
          credentialPath: application.credentialPaths.user,
          clientInstanceId: `native-${index}`,
        });
        clients.push(connection);
        const peer = createRemoteProfilePeer(connection);
        const opened = await peer.openWorkspace();
        const workspace = createClientWorkspace({
          presentationMode: mode,
          initialSnapshot: opened.runtime,
          initialSnapshotFrame: opened.snapshotFrame,
          profilePeer: peer,
          queuePeer: peer,
          sendFrame: async (frame) => {
            await connection.sendFrame(frame);
          },
          requestResync: (reason) => {
            throw new Error(reason);
          },
        });
        workspaces.push(workspace);
        detach.push(connection.onFrame((frame) => workspace.receiveNotification(frame)));
        views.push(
          renderNode(createElement(workspace.Frame), {
            viewport: { columns: 160, rows: 50 },
            actions: workspace.actions,
            keymap: workspace.keymap,
          }),
        );
        assert.ok(opened.runtime.queue);
        const followed = await peer.followQueue?.(opened.runtime.queue);
        assert.ok(followed);
        workspace.updateQueue(followed);
      }
      let request = 0;
      const submit = async (index: number, text: string) => {
        const connection = clients[index];
        assert.ok(connection);
        const opened = await createRemoteProfilePeer(connection).openWorkspace();
        assert.ok(opened.runtime.selectionRevision);
        const reply = parseRpcEnvelope(
          await connection.sendFrame(
            encodeRpcRequest("client.session.submit", `native-submit-${++request}`, {
              sequenceId: text,
              payload: { text },
              selectionRevision: opened.runtime.selectionRevision,
            }),
          ),
        );
        assert.ok(reply.kind === "response" && "result" in reply, JSON.stringify(reply));
        assert.ok(reply.result && typeof reply.result === "object" && "status" in reply.result);
        assert.equal(reply.result["status"], "admitted");
      };
      await submit(0, "Held active");
      await entered;
      await submit(0, "From first");
      await submit(1, "From second");
      assert.equal(views.length, 2, "both clients rendered");
      // test-lint-allow vacuous-universal: views.length is asserted to be 2 above.
      for (const [index, view] of views.entries()) {
        const workspace = workspaces[index];
        assert.ok(workspace);
        await waitForNativeWorkspace(
          workspace,
          view,
          () => view.screen.captureText().includes("From second"),
          "shared queued rows",
        );
        const text = view.screen.captureText();
        assert.match(text, /2\. queued.*From first/u);
        assert.match(text, /3\. queued.*From second/u);
        assert.deepEqual(
          workspace.session.snapshot?.queue?.rows.map((row) => row.text),
          ["Held active", "From first", "From second"],
        );
      }
      const second = views[1];
      assert.ok(second);
      assert.ok(
        (await second.user.clickTarget(second.screen.getByRole("button", { name: "Remove 2" }))).ok,
      );
      // test-lint-allow vacuous-universal: views.length is asserted to be 2 above.
      for (const [index, view] of views.entries()) {
        const workspace = workspaces[index];
        assert.ok(workspace);
        await waitForNativeWorkspace(
          workspace,
          view,
          () =>
            workspace.session.snapshot?.queue?.rows.find((row) => row.text === "From first")
              ?.state === "removed",
          "shared remote removal",
        );
        assert.doesNotMatch(view.screen.captureText(), /From first/u);
        assert.match(view.screen.captureText(), /2\. queued.*From second/u);
      }
    } finally {
      for (const unsubscribe of detach) unsubscribe();
      // test-lint-allow vacuous-universal: cleanup in finally; views is legitimately empty when setup failed early.
      for (const view of views) assert.ok(view.dispose().ok);
      for (const workspace of workspaces) workspace.dispose();
      for (const client of clients) await client.close();
      await application.close();
      rmSync(root, { recursive: true, force: true });
    }
  },
);
