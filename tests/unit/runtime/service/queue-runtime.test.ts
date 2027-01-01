import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import {
  connectPrivateLocalService,
  type PrivateLocalConnection,
} from "../../../../packages/client/src/local-connection.ts";
import {
  encodeRpcRequest,
  parseRpcEnvelope,
} from "../../../../packages/protocol/src/rpc-envelope.ts";
import { createRemoteProfilePeer } from "../../../../packages/client/src/remote-profile-peer.ts";
import { privateRuntimeQueue } from "../../../../packages/client/src/remote-profile-peer/queue-wire.ts";
import type {
  ControlObject,
  ControlValue,
} from "../../../../packages/protocol/src/session-contract.ts";
import {
  startPrivateRuntimeApplication,
  type PrivateRuntimeApplication,
} from "../../../../packages/runtime/src/service/application.ts";
import type { PrivateRuntimeProvider } from "../../../../packages/runtime/src/service/application/types.ts";
import { MAX_PROJECTION_ENTRIES } from "../../../../packages/protocol/src/event-contract.ts";
import { object } from "../../../helpers/service-provider-rpc.ts";

/** Holds a message while its attachments are read, which is after its selection was looked up. */
const admission = vi.hoisted((): { hold?: (() => Promise<void>) | undefined } => ({}));
vi.mock(import("../../../../packages/runtime/src/sessions/attachments.ts"), async (actual) => {
  const real = await actual();
  return {
    ...real,
    resolveAttachments: async (...input: Parameters<typeof real.resolveAttachments>) => {
      await admission.hold?.();
      return real.resolveAttachments(...input);
    },
  };
});

interface Deferred<T> {
  readonly promise: Promise<T>;
  resolve(value: T): void;
  reject(reason: unknown): void;
}
function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((accept, refuse) => {
    resolve = accept;
    reject = refuse;
  });
  return { promise, resolve, reject };
}

function rows(snapshot: ControlObject): ControlObject[] {
  if (!Array.isArray(snapshot["rows"])) throw new Error("missing queue rows");
  return snapshot["rows"].map(object);
}
function event(type: string, fields: ControlObject): string {
  return `event: ${type}\ndata: ${JSON.stringify({ type, ...fields })}\n\n`;
}
function reply(block: ControlObject): Response {
  return new Response(
    event("message_start", {
      message: {
        id: "message",
        type: "message",
        role: "assistant",
        model: "synthetic-model",
        content: [],
        usage: { input_tokens: 1, output_tokens: 0 },
      },
    }) +
      event("content_block_start", { index: 0, content_block: block }) +
      event("content_block_stop", { index: 0 }) +
      event("message_delta", {
        delta: {
          stop_reason: block["type"] === "tool_use" ? "tool_use" : "end_turn",
          stop_sequence: null,
        },
        usage: { output_tokens: 1 },
      }) +
      event("message_stop", {}),
    { headers: { "content-type": "text/event-stream" } },
  );
}

async function fixture() {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-queue-contract-"));
  const stateDirectory = join(temporary, "state");
  const workspaceDirectory = join(temporary, "workspace");
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(join(workspaceDirectory, "allowed"), { recursive: true });
  writeFileSync(join(workspaceDirectory, "allowed/file.txt"), "before\n");
  const requests: ControlObject[] = [];
  const gates: Deferred<void>[] = [];
  const started: Deferred<void>[] = [];
  const responses: ControlObject[] = [];
  let active = 0;
  let maximumActive = 0;
  let application: PrivateRuntimeApplication;
  const clients: PrivateLocalConnection[] = [];
  const notices = new Map<PrivateLocalConnection, ControlObject[]>();
  const listeners = new Map<PrivateLocalConnection, Set<() => void>>();
  let requestId = 0;
  let provider: Extract<PrivateRuntimeProvider, { readonly kind: "messages" }> = {
    kind: "messages",
    label: "Offline queue",
    credentialReference: "queue-credential",
    modelReference: "queue-model",
    selection: { accountId: "queue-account", apiKey: "synthetic-key", model: "synthetic-model" },
    maxOutputTokens: 32,
    fetcher: async (_input, init) => {
      const index = requests.length;
      if (typeof init?.body !== "string") throw new Error("expected JSON request");
      requests.push(JSON.parse(init.body) as ControlObject);
      active++;
      maximumActive = Math.max(maximumActive, active);
      started[index]?.resolve();
      const aborted = deferred<void>();
      const abort = () => aborted.reject(new Error("queue request aborted"));
      init?.signal?.addEventListener("abort", abort, { once: true });
      try {
        if (init?.signal?.aborted) abort();
        await Promise.race([gates[index]?.promise ?? Promise.resolve(), aborted.promise]);
        return reply(responses[index] ?? { type: "text", text: `answer-${index + 1}` });
      } finally {
        init?.signal?.removeEventListener("abort", abort);
        active--;
      }
    },
  };
  const start = async (commandPolicyConfigured = false) => {
    application = await startPrivateRuntimeApplication({
      stateDirectory,
      workspaceDirectory,
      provider,
      ...(commandPolicyConfigured ? { commandPolicy: { grants: [] } } : {}),
      additionalProviders: [
        { ...provider, credentialReference: "other-credential", modelReference: "other-model" },
      ],
      grants: [{ id: "files", directory: "allowed", operations: ["read", "edit"] }],
    });
  };
  await start();
  async function raw(client: PrivateLocalConnection, method: string, params: ControlObject = {}) {
    return parseRpcEnvelope(
      await client.sendFrame(encodeRpcRequest(method, `queue-${++requestId}`, params)),
    );
  }
  async function rpc(
    client: PrivateLocalConnection,
    method: string,
    params: ControlObject = {},
  ): Promise<ControlObject> {
    const value = await raw(client, method, params);
    if (value.kind !== "response" || "error" in value) throw new Error(JSON.stringify(value));
    return object(value.result);
  }
  async function connect(id: string) {
    const client = await connectPrivateLocalService({
      socketPath: application.socketPath,
      credentialPath: application.credentialPaths.user,
      clientInstanceId: id,
    });
    clients.push(client);
    notices.set(client, []);
    listeners.set(client, new Set());
    client.onFrame((frame) => {
      const notice = parseRpcEnvelope(frame);
      if (notice.kind !== "notification") return;
      notices.get(client)?.push({ method: notice.method, params: notice.params });
      for (const listener of listeners.get(client) ?? []) listener();
    });
    await rpc(client, "client.runtime.open");
    const snapshot = await rpc(client, "client.queue.snapshot");
    await rpc(client, "client.queue.follow", {
      epoch: snapshot["epoch"],
      cursor: snapshot["cursor"],
    });
    return client;
  }
  async function waitForNotice(
    client: PrivateLocalConnection,
    predicate: (notice: ControlObject) => boolean,
  ): Promise<ControlObject> {
    const match = notices.get(client)?.find(predicate);
    if (match) return match;
    const pending = deferred<ControlObject>();
    const check = () => {
      const found = notices.get(client)?.find(predicate);
      if (found) {
        listeners.get(client)?.delete(check);
        pending.resolve(found);
      }
    };
    listeners.get(client)?.add(check);
    return pending.promise;
  }
  async function state(
    client: PrivateLocalConnection,
    submissionId: string,
    expected: string,
    clientId?: string,
  ) {
    await waitForNotice(
      client,
      (notice) =>
        notice["method"] === "runtime.queue.changed" &&
        rows(object(notice["params"])).some((row) => {
          const scope = object(row["scope"]);
          return (
            scope["submissionId"] === submissionId &&
            (!clientId || scope["clientId"] === clientId) &&
            row["state"] === expected
          );
        }),
    );
  }
  async function submit(client: PrivateLocalConnection, sequenceId: string, text = sequenceId) {
    const selected = await rpc(client, "client.runtime.open");
    const result = await rpc(client, "client.session.submit", {
      sequenceId,
      payload: { text },
      selectionRevision: selected["selectionRevision"],
    });
    expect(result["status"], JSON.stringify(result)).toBe("admitted");
    return object(result["receipt"]);
  }
  function hold(index: number) {
    const gate = deferred<void>();
    gates[index] = gate;
    const began = deferred<void>();
    started[index] = began;
    return { release: () => gate.resolve(), started: began.promise };
  }
  async function target(client: PrivateLocalConnection) {
    return object((await rpc(client, "client.runtime.open"))["activeStop"]);
  }
  async function stop(client: PrivateLocalConnection, method = "client.session.stop") {
    const current = await target(client);
    const { status: _status, ...exact } = current;
    await rpc(client, method, exact);
    return current;
  }
  async function queueRow(client: PrivateLocalConnection, id: string) {
    const entry = rows(await rpc(client, "client.queue.snapshot")).find(
      (candidate) => object(candidate["scope"])["submissionId"] === id,
    );
    if (!entry) throw new Error("queue row missing");
    return entry;
  }
  async function remove(client: PrivateLocalConnection, id: string) {
    const entry = await queueRow(client, id);
    return rpc(client, "client.queue.remove", {
      scope: entry["scope"],
      expectedVersion: entry["version"],
    });
  }
  /** Queues and removes each message behind a held turn; returns the first receipt. */
  async function retire(client: PrivateLocalConnection, ids: readonly string[]) {
    const { selectionRevision } = await rpc(client, "client.runtime.open");
    let first: ControlObject | undefined;
    for (const sequenceId of ids) {
      const admitted = await rpc(client, "client.session.submit", {
        sequenceId,
        payload: { text: sequenceId },
        selectionRevision,
      });
      const receipt = object(admitted["receipt"]);
      first ??= receipt;
      const { version } = await rpc(client, "client.queue.read", { scope: receipt["scope"] });
      await rpc(client, "client.queue.remove", {
        scope: receipt["scope"],
        expectedVersion: version as string,
      });
    }
    return first;
  }
  async function reopen(commandPolicyConfigured = false) {
    for (const client of clients) await client.close();
    for (const gate of gates) gate?.resolve();
    await application.waitForActiveDispatches();
    await application.close();
    await start(commandPolicyConfigured);
  }
  async function close() {
    for (const gate of gates) gate?.resolve();
    for (const client of clients) await client.close();
    await application.waitForActiveDispatches();
    await application.close();
    rmSync(temporary, { recursive: true, force: true });
  }
  return {
    connect,
    rpc,
    raw,
    notice: waitForNotice,
    state,
    submit,
    hold,
    target,
    stop,
    row: queueRow,
    remove,
    retire,
    reopen,
    rebindAccount(accountId: string) {
      provider = { ...provider, selection: { ...provider.selection, accountId } };
    },
    close,
    requests,
    responses,
    notices,
    workspaceDirectory,
    maximumActive: () => maximumActive,
  };
}

// The runtime keeps this many retired rows in a snapshot.
const RETIRED_ROWS = 64;
const removals = (count: number) => Array.from({ length: count }, (_, index) => `removed-${index}`);

it("queue snapshots bound retired rows without dropping pending work or replay identity", async () => {
  const f = await fixture();
  const gate = f.hold(0);
  try {
    const client = await f.connect("bounded");
    await f.submit(client, "running");
    await gate.started;
    await f.submit(client, "pending");
    const firstReceipt = await f.retire(client, removals(RETIRED_ROWS + 1));
    const snapshot = await f.rpc(client, "client.queue.snapshot");
    const visible = rows(snapshot);
    expect(visible.map((row) => object(row["scope"])["submissionId"])).toEqual([
      "running",
      "pending",
      ...removals(RETIRED_ROWS + 1).slice(1),
    ]);
    const replay = await f.rpc(client, "client.queue.follow", { epoch: "expired", cursor: "0" });
    expect(replay["status"]).toBe("resync-required");
    expect(rows(object(replay["snapshot"]))).toEqual(visible);
    expect(await f.submit(client, "removed-0")).toEqual(firstReceipt);
    expect(f.requests).toHaveLength(1);
    const originalScope = firstReceipt?.["scope"];
    expect(await f.rpc(client, "client.queue.read", { scope: originalScope })).toMatchObject({
      state: "removed",
    });
    await f.reopen();
    const reopened = await f.connect("bounded");
    expect(await f.rpc(reopened, "client.queue.read", { scope: originalScope })).toMatchObject({
      state: "removed",
    });
  } finally {
    await f.close();
  }
  // Dozens of submit-and-remove round trips against a real runtime outlast the default timeout.
});

it("a follower behind the retired rows still learns that the running turn completed", async () => {
  const f = await fixture();
  const gate = f.hold(0);
  const pendingGate = f.hold(1);
  try {
    const client = await f.connect("bounded");
    await f.submit(client, "running");
    await gate.started;
    await f.submit(client, "pending");
    const snapshot = await f.rpc(client, "client.queue.snapshot");
    gate.release();
    await pendingGate.started;
    const completed = expect.objectContaining({
      scope: expect.objectContaining({ submissionId: "running" }),
      state: "completed",
    });
    expect(rows(await f.rpc(client, "client.queue.snapshot"))).toContainEqual(completed);
    await f.retire(client, removals(RETIRED_ROWS));
    const reconciled = await f.rpc(client, "client.queue.follow", {
      epoch: snapshot["epoch"],
      cursor: "0",
    });
    expect(reconciled["status"]).toBe("resync-required");
    expect(
      rows(object(reconciled["snapshot"])).some(
        (row) => object(row["scope"])["submissionId"] === "running",
      ),
    ).toBe(false);
    const peer = createRemoteProfilePeer(client);
    if (!peer.followQueue) throw new Error("queue following unavailable");
    const caughtUp = await peer.followQueue(privateRuntimeQueue({ ...snapshot, cursor: "0" }));
    expect(caughtUp.rows).toContainEqual(completed);
  } finally {
    await f.close();
  }
  // Dozens of submit-and-remove round trips against a real runtime outlast the default timeout.
});

it.each([0, 2])(
  "new submission after Stop continues context without resuming %i paused entries",
  async (queuedCount) => {
    const f = await fixture();
    const original = f.hold(1);
    const next = f.hold(2);
    try {
      const client = await f.connect("continuity");
      await f.submit(client, "completed-context");
      await f.state(client, "completed-context", "completed");
      await f.submit(client, "interrupted-context");
      await original.started;
      for (let index = 0; index < queuedCount; index++) await f.submit(client, `paused-${index}`);
      await f.stop(client);
      await f.state(client, "interrupted-context", "cancelled");
      await f.submit(client, "continue-context");
      await next.started;
      // The hold is shown only while it holds something: never over the running message alone.
      expect((await f.rpc(client, "client.queue.snapshot"))["pausedSessions"]).toHaveLength(
        queuedCount > 0 ? 1 : 0,
      );
      const context = JSON.stringify(f.requests[2]);
      expect(context).toContain("completed-context");
      expect(context).toContain("answer-1");
      expect(context).toContain("interrupted-context");
      expect(context).toContain("continue-context");
      expect(context).not.toContain("paused-");
      next.release();
      await f.state(client, "continue-context", "completed");
      expect(f.requests).toHaveLength(3);
      expect((await f.rpc(client, "client.queue.snapshot"))["pausedSessions"]).toHaveLength(
        queuedCount > 0 ? 1 : 0,
      );
      for (let index = 0; index < queuedCount; index++)
        expect((await f.row(client, `paused-${index}`))["state"]).toBe("queued");
      await f.rpc(client, "client.queue.continue");
      if (queuedCount > 0) await f.state(client, `paused-${queuedCount - 1}`, "completed");
      expect(f.requests).toHaveLength(3 + queuedCount);
      for (let index = 0; index < queuedCount; index++) {
        const serialized = JSON.stringify(f.requests[3 + index]);
        expect(serialized).toContain("continue-context");
        expect(serialized).toContain("answer-3");
        expect(serialized.indexOf("continue-context")).toBeLessThan(
          serialized.indexOf(`paused-${index}`),
        );
        expect(serialized.match(/continue-context/gu)).toHaveLength(1);
        expect(serialized.match(/answer-3/gu)).toHaveLength(1);
      }
      expect((await f.rpc(client, "client.queue.snapshot"))["pausedSessions"]).toHaveLength(0);
      expect(f.maximumActive()).toBe(1);
    } finally {
      await f.close();
    }
  },
);

it("head context includes predecessor results but excludes later queued messages", async () => {
  const f = await fixture();
  const gate = f.hold(0);
  const second = f.hold(1);
  try {
    const a = await f.connect("a");
    const b = await f.connect("b");
    await f.submit(a, "first");
    await gate.started;
    await f.submit(b, "second");
    await f.submit(a, "later");
    expect(f.requests).toHaveLength(1);
    gate.release();
    await second.started;
    const context = JSON.stringify(f.requests[1]);
    expect(context).toContain("first");
    expect(context).toContain("answer-1");
    expect(context).toContain("second");
    expect(context).not.toContain("later");
    second.release();
    await f.state(a, "later", "completed");
    expect(f.maximumActive()).toBe(1);
  } finally {
    await f.close();
  }
});

it("two client instances with equal sequence ids project distinct submissions", async () => {
  const f = await fixture();
  const gate = f.hold(0);
  try {
    const a = await f.connect("a");
    const b = await f.connect("b");
    await f.submit(a, "same", "from a");
    await gate.started;
    await f.submit(b, "same", "from b");
    gate.release();
    await f.state(a, "same", "completed", "b");
    const snapshot = await f.rpc(a, "client.runtime.open");
    if (typeof snapshot["frame"] !== "string") throw new Error("missing lifecycle snapshot");
    const wire = JSON.parse(snapshot["frame"]) as {
      state: { submissions: { clientId: string; submissionId: string; terminal: string | null }[] };
    };
    expect(
      wire.state.submissions
        .filter((row) => row.submissionId === "same")
        .map((row) => [row.clientId, row.terminal]),
    ).toEqual([
      ["a", "completed"],
      ["b", "completed"],
    ]);
    expect(f.requests).toHaveLength(2);
  } finally {
    await f.close();
  }
});

it("removed never-started admission does not block later request cuts", async () => {
  const f = await fixture();
  const gate = f.hold(0);
  try {
    const a = await f.connect("a");
    await f.submit(a, "first");
    await gate.started;
    await f.submit(a, "removed");
    await f.submit(a, "last");
    await f.remove(a, "removed");
    gate.release();
    await f.state(a, "last", "completed");
    expect(f.requests).toHaveLength(2);
    expect(JSON.stringify(f.requests[1])).not.toContain('"text":"removed"');
    expect(JSON.stringify(f.requests[1])).toContain("answer-1");
  } finally {
    await f.close();
  }
});

it("removing with a stale version is refused and leaves the replacement to run", async () => {
  const f = await fixture();
  const gate = f.hold(0);
  try {
    const a = await f.connect("a");
    await f.submit(a, "first");
    await gate.started;
    await f.submit(a, "replace");
    const old = await f.row(a, "replace");
    await f.remove(a, "replace");
    await f.submit(a, "replacement");
    gate.release();
    expect(
      await f.raw(a, "client.queue.remove", {
        scope: old["scope"],
        expectedVersion: old["version"],
      }),
    ).toMatchObject({ error: { code: -32007 } });
    await f.state(a, "replacement", "completed");
    expect((await f.row(a, "replace"))["state"]).toBe("removed");
    expect(f.requests).toHaveLength(2);
  } finally {
    await f.close();
  }
});

it("policy change never reassigns old admissions", async () => {
  const f = await fixture();
  const gate = f.hold(0);
  try {
    const a = await f.connect("a");
    const b = await f.connect("b");
    await f.submit(a, "first");
    await gate.started;
    const old = await f.submit(b, "old");
    await f.rpc(a, "client.queue.policy.set", { mode: "single-controller", controller: "a" });
    expect(object(old["scope"])["clientId"]).toBe("b");
    gate.release();
    await f.state(a, "old", "completed", "b");
    expect(object((await f.row(a, "old"))["scope"])["clientId"]).toBe("b");
  } finally {
    await f.close();
  }
});

it("single controller mode refuses enqueue from other clients with permitted controller control", async () => {
  const f = await fixture();
  try {
    const a = await f.connect("a");
    const b = await f.connect("b");
    const before = await f.rpc(b, "client.runtime.open");
    const intent = {
      sequenceId: "existing",
      payload: { text: "existing" },
      selectionRevision: before["selectionRevision"],
    };
    const original = await f.rpc(b, "client.session.submit", intent);
    await f.state(b, "existing", "completed");
    await f.rpc(a, "client.queue.policy.set", { mode: "single-controller", controller: "a" });
    expect(await f.rpc(b, "client.session.submit", intent)).toEqual(original);
    expect(
      await f.rpc(b, "client.session.submit", {
        ...intent,
        payload: { text: "changed" },
      }),
    ).toEqual({ status: "conflict" });
    const selected = await f.rpc(b, "client.runtime.open");
    expect(
      await f.raw(b, "client.session.submit", {
        sequenceId: "refused",
        payload: { text: "refused" },
        selectionRevision: selected["selectionRevision"],
      }),
    ).toMatchObject({ error: { code: -32006 } });
    await f.submit(a, "permitted");
    await f.state(a, "permitted", "completed");
    expect(f.requests).toHaveLength(2);
    expect(rows(await f.rpc(a, "client.queue.snapshot"))).toHaveLength(2);
  } finally {
    await f.close();
  }
});

it("stale connection resynchronizes without resubmitting", async () => {
  const f = await fixture();
  try {
    const a = await f.connect("stable");
    await f.submit(a, "once");
    await f.state(a, "once", "completed");
    await a.close();
    const reconnected = await f.connect("stable");
    const follow = await f.rpc(reconnected, "client.queue.follow", {
      epoch: "old-runtime",
      cursor: "0",
    });
    expect(follow["status"]).toBe("resync-required");
    expect(rows(object(follow["snapshot"]))).toHaveLength(1);
    expect(f.requests).toHaveLength(1);
  } finally {
    await f.close();
  }
});

it("last client detach cannot promote a stopped queue", async () => {
  const f = await fixture();
  const gate = f.hold(0);
  try {
    const a = await f.connect("a");
    await f.submit(a, "stopped");
    await gate.started;
    await f.submit(a, "waiting");
    await f.stop(a);
    await f.state(a, "stopped", "cancelled");
    await a.close();
    const b = await f.connect("b");
    expect((await f.rpc(b, "client.queue.snapshot"))["pausedSessions"]).toHaveLength(1);
    expect((await f.row(b, "waiting"))["state"]).toBe("queued");
    expect(f.requests).toHaveLength(1);
  } finally {
    await f.close();
  }
});

it("stop and continue resumes queue promotion after confirmed stop", async () => {
  const f = await fixture();
  const gate = f.hold(0);
  try {
    const a = await f.connect("a");
    await f.submit(a, "stopped");
    await gate.started;
    await f.submit(a, "waiting");
    await f.stop(a, "client.session.stopAndContinue");
    await f.state(a, "stopped", "cancelled");
    await f.state(a, "waiting", "completed");
    expect((await f.rpc(a, "client.queue.snapshot"))["pausedSessions"]).toHaveLength(0);
    expect(f.requests).toHaveLength(2);
  } finally {
    await f.close();
  }
});

it("explicit resume of a suspended row rehydrates its frozen selection", async () => {
  const f = await fixture();
  const gate = f.hold(0);
  try {
    let a = await f.connect("a");
    const opened = await f.rpc(a, "client.runtime.open");
    const profileId = object(opened["profile"])["id"];
    await f.rpc(a, "client.profile.instructions.set", { profileId, text: "Frozen instructions" });
    await f.submit(a, "first");
    await gate.started;
    await f.submit(a, "resume");
    await f.stop(a);
    await f.state(a, "first", "cancelled");
    await f.rpc(a, "client.profile.instructions.set", { profileId, text: "Later instructions" });
    await f.rpc(a, "client.profile.save", { profileId });
    await f.reopen();
    a = await f.connect("different-instance");
    const row = await f.row(a, "resume");
    expect(row["state"]).toBe("suspended");
    expect(f.requests).toHaveLength(1);
    await f.rpc(a, "client.queue.resume", { scope: row["scope"], expectedVersion: row["version"] });
    await f.state(a, "resume", "completed");
    expect(JSON.stringify(f.requests[1])).toContain("Frozen instructions");
    expect(JSON.stringify(f.requests[1])).not.toContain("Later instructions");
  } finally {
    await f.close();
  }
});

it("enabling command policy after restart never widens a suspended admission", async () => {
  const f = await fixture();
  const gate = f.hold(0);
  try {
    let client = await f.connect("authority-free");
    await f.submit(client, "first");
    await gate.started;
    await f.submit(client, "frozen-without-command");
    await f.stop(client);
    await f.state(client, "first", "cancelled");
    await f.reopen(true);
    client = await f.connect("after-policy-enabled");
    const row = await f.row(client, "frozen-without-command");
    expect(row["state"]).toBe("suspended");
    await f.rpc(client, "client.queue.resume", {
      scope: row["scope"],
      expectedVersion: row["version"],
    });
    await f.state(client, "frozen-without-command", "completed");
    expect(
      (object(f.requests[1])["tools"] as ControlObject[]).map((tool) => tool["name"]),
    ).not.toContain("command");
    await f.submit(client, "new-with-command");
    await f.state(client, "new-with-command", "completed");
    expect(
      (object(f.requests[2])["tools"] as ControlObject[]).map((tool) => tool["name"]),
    ).toContain("command");
  } finally {
    await f.close();
  }
});

it("queued selection survives profile switch draft edit and deletion", async () => {
  const f = await fixture();
  const gate = f.hold(0);
  try {
    const a = await f.connect("a");
    const initial = await f.rpc(a, "client.runtime.open");
    const profileId = object(initial["profile"])["id"];
    await f.rpc(a, "client.profile.instructions.set", { profileId, text: "Original selection" });
    await f.submit(a, "first");
    await gate.started;
    await f.submit(a, "frozen");
    await f.rpc(a, "client.profile.instructions.set", { profileId, text: "Later draft" });
    const created = await f.rpc(a, "client.profile.create", { displayName: "Replacement" });
    const otherId = object(object(created["result"])["profile"])["id"];
    await f.rpc(a, "client.profile.select", { profileId: otherId });
    await f.rpc(a, "client.profile.delete", { profileId });
    gate.release();
    await f.state(a, "frozen", "completed");
    expect(JSON.stringify(f.requests[1])).toContain("Original selection");
    expect(JSON.stringify(f.requests[1])).not.toContain("Later draft");
  } finally {
    await f.close();
  }
});

it("refuses a profile switch that asks to wait for idle while a run is active", async () => {
  const f = await fixture();
  const gate = f.hold(0);
  try {
    const a = await f.connect("a");
    await f.rpc(a, "client.runtime.open");
    const created = await f.rpc(a, "client.profile.create", { displayName: "Elsewhere" });
    const otherId = object(object(created["result"])["profile"])["id"];
    await f.submit(a, "busy");
    await gate.started;
    expect(
      await f.raw(a, "client.profile.select", { profileId: otherId, whileIdle: true }),
    ).toMatchObject({
      error: { code: -32009, message: "a run is active; stop it before switching sessions" },
    });
    gate.release();
    await f.state(a, "busy", "completed");
    const selected = await f.rpc(a, "client.profile.select", {
      profileId: otherId,
      whileIdle: true,
    });
    expect(object(selected["profile"])["id"]).toBe(otherId);
  } finally {
    await f.close();
  }
});

it("reopen lists suspended rows across client instances and deleted profiles", async () => {
  const f = await fixture();
  const gate = f.hold(0);
  try {
    let a = await f.connect("a");
    const b = await f.connect("b");
    const initial = await f.rpc(a, "client.runtime.open");
    const profileId = object(initial["profile"])["id"];
    await f.submit(a, "first");
    await gate.started;
    await f.submit(a, "queued-a");
    await f.submit(b, "queued-b");
    await f.stop(a);
    await f.state(a, "first", "cancelled");
    await f.rpc(a, "client.profile.create", { displayName: "Survivor" });
    await f.rpc(a, "client.profile.delete", { profileId });
    await f.reopen();
    a = await f.connect("new-instance");
    const suspended = rows(await f.rpc(a, "client.queue.snapshot")).filter(
      (row) => row["state"] === "suspended",
    );
    expect(suspended.map((row) => object(row["scope"])["clientId"])).toEqual(["a", "b"]);
    const row = suspended[0];
    if (!row) throw new Error("missing suspended admission");
    expect(
      await f.raw(a, "client.queue.resume", {
        scope: row["scope"],
        expectedVersion: row["version"],
      }),
    ).toMatchObject({ error: { code: -32004 } });
    await f.remove(a, "queued-a");
    expect((await f.row(a, "queued-a"))["state"]).toBe("removed");
    expect(f.requests).toHaveLength(1);
  } finally {
    await f.close();
  }
});

it("duplicate approvals produce one execution", async () => {
  const f = await fixture();
  f.responses[0] = {
    type: "tool_use",
    id: "edit-call",
    name: "edit",
    input: {
      path: "allowed/file.txt",
      expectedRevision: `sha256:${createHash("sha256").update("before\n").digest("hex")}`,
      replacement: "after\n",
    },
  };
  try {
    const a = await f.connect("a");
    const b = await f.connect("b");
    await f.submit(a, "edit");
    const pending = await f.notice(a, (notice) => notice["method"] === "runtime.approval.pending");
    const approval = object(pending["params"]);
    const decisions = await Promise.all([
      f.raw(a, "client.approval.decide", { approval, decision: "allow-once" }),
      f.raw(b, "client.approval.decide", { approval, decision: "allow-once" }),
    ]);
    expect(decisions).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ result: expect.objectContaining({ decision: "allow-once" }) }),
      ]),
    );
    await f.state(a, "edit", "completed");
    expect(readFileSync(join(f.workspaceDirectory, "allowed/file.txt"), "utf8")).toBe("after\n");
    expect(f.requests).toHaveLength(2);
    expect((await f.rpc(a, "client.queue.snapshot"))["approvals"]).toHaveLength(1);
    const committed = (await f.rpc(a, "client.queue.snapshot"))["approvals"];
    await f.reopen();
    const reconnected = await f.connect("a");
    const recovered = await f.rpc(reconnected, "client.queue.snapshot");
    expect(recovered["approvals"]).toEqual(committed);
    expect(recovered["waitingApprovals"]).toEqual([]);
    expect(
      await f.rpc(reconnected, "client.approval.decide", {
        approval,
        decision: "allow-once",
      }),
    ).toMatchObject({ decision: "allow-once" });
    expect(
      await f.raw(reconnected, "client.approval.decide", {
        approval,
        decision: "deny",
      }),
    ).toMatchObject({ error: { code: -32007 } });
    expect(f.requests).toHaveLength(2);
    expect(readFileSync(join(f.workspaceDirectory, "allowed/file.txt"), "utf8")).toBe("after\n");
  } finally {
    await f.close();
  }
});

it("approve and stop race preserves exact target and truthful outcome", async () => {
  const f = await fixture();
  f.responses[0] = {
    type: "tool_use",
    id: "edit-call",
    name: "edit",
    input: {
      path: "allowed/file.txt",
      expectedRevision: `sha256:${createHash("sha256").update("before\n").digest("hex")}`,
      replacement: "after\n",
    },
  };
  try {
    const a = await f.connect("a");
    const b = await f.connect("b");
    const admitted = await f.submit(a, "edit");
    const pending = await f.notice(a, (notice) => notice["method"] === "runtime.approval.pending");
    const approval = object(pending["params"]);
    expect(
      await f.raw(b, "client.approval.decide", {
        approval: { ...approval, replacementDigest: `sha256:${"0".repeat(64)}` },
        decision: "allow-once",
      }),
    ).toMatchObject({ error: { code: -32007 } });
    const target = await f.target(a);
    const { status: _status, ...exact } = target;
    const outcomes = await Promise.all([
      f.raw(b, "client.approval.decide", { approval, decision: "allow-once" }),
      f.raw(a, "client.session.stop", exact),
    ]);
    expect(outcomes[1]).toMatchObject({
      result: { status: "pending", execution: exact["execution"] },
    });
    await f.state(a, "edit", "cancelled");
    const bytes = readFileSync(join(f.workspaceDirectory, "allowed/file.txt"), "utf8");
    expect(["before\n", "after\n"]).toContain(bytes);
    const decisions = (await f.rpc(a, "client.queue.snapshot"))["approvals"];
    expect(Array.isArray(decisions)).toBe(true);
    expect((decisions as ControlValue[]).map(object)).toHaveLength(1);
    const receipt = object((decisions as ControlValue[])[0]);
    expect(receipt["approvalId"]).toBe(approval["approvalId"]);
    expect(receipt["scope"]).toEqual(admitted["scope"]);
    expect(receipt["targetDigest"]).toMatch(/^[a-f0-9]{64}$/u);
    expect(["cancelled", "approved"]).toContain(receipt["decision"]);
    expect(receipt["decision"] !== "cancelled" || bytes === "before\n").toBe(true);
  } finally {
    await f.close();
  }
});

it("snapshot follow handoff replays queue and approval decisions to both clients", async () => {
  const f = await fixture();
  f.responses[0] = {
    type: "tool_use",
    id: "edit-call",
    name: "edit",
    input: {
      path: "allowed/file.txt",
      expectedRevision: `sha256:${createHash("sha256").update("before\n").digest("hex")}`,
      replacement: "after\n",
    },
  };
  try {
    const a = await f.connect("a");
    const b = await f.connect("b");
    const before = await f.rpc(a, "client.queue.snapshot");
    await f.submit(a, "edit");
    const pending = await f.notice(a, (notice) => notice["method"] === "runtime.approval.pending");
    await f.rpc(b, "client.approval.decide", {
      approval: pending["params"],
      decision: "allow-once",
    });
    await f.state(a, "edit", "completed");
    for (const client of [a, b]) {
      const offset = f.notices.get(client)?.length ?? 0;
      await f.rpc(client, "client.queue.follow", {
        epoch: before["epoch"],
        cursor: before["cursor"],
      });
      const replay = f.notices
        .get(client)
        ?.slice(offset)
        .filter((notice) => notice["method"] === "runtime.queue.changed");
      expect(replay?.length).toBeGreaterThan(1);
      expect(
        replay?.some(
          (notice) => (object(notice["params"])["approvals"] as ControlValue[]).length === 1,
        ),
      ).toBe(true);
      expect(rows(object(replay?.at(-1)?.["params"])).at(-1)?.["state"]).toBe("completed");
    }
    expect(f.requests).toHaveLength(2);
  } finally {
    await f.close();
  }
});

it("held admission rejects a selection changed by an intervening binding edit", async () => {
  const f = await fixture();
  const reached = deferred<void>();
  const released = deferred<void>();
  admission.hold = async () => {
    reached.resolve();
    await released.promise;
  };
  try {
    const a = await f.connect("a");
    const selected = await f.rpc(a, "client.runtime.open");
    const profileId = object(selected["profile"])["id"];
    const pending = f.rpc(a, "client.session.submit", {
      sequenceId: "stale-binding",
      payload: { text: "must not use the new binding" },
      selectionRevision: selected["selectionRevision"],
    });
    await reached.promise;
    admission.hold = undefined;
    await f.rpc(a, "client.profile.authReferences.select", {
      profileId,
      credentialReference: "other-credential",
      modelReference: "other-model",
    });
    released.resolve();
    expect(await pending).toEqual({ status: "conflict" });
    expect(rows(await f.rpc(a, "client.queue.snapshot"))).toEqual([]);
    expect(f.requests).toHaveLength(0);
    await f.submit(a, "fresh-binding");
    await f.state(a, "fresh-binding", "completed");
    expect(f.requests).toHaveLength(1);
  } finally {
    admission.hold = undefined;
    released.resolve();
    await f.close();
  }
});

it("resume rejects rebound reference strings and permits the original binding", async () => {
  const f = await fixture();
  const held = f.hold(0);
  try {
    let a = await f.connect("a");
    await f.submit(a, "first");
    await held.started;
    await f.submit(a, "saved-binding");
    await f.stop(a);
    await f.state(a, "first", "cancelled");
    f.rebindAccount("different-account");
    await f.reopen();
    a = await f.connect("a");
    const suspended = await f.row(a, "saved-binding");
    expect(
      await f.raw(a, "client.queue.resume", {
        scope: suspended["scope"],
        expectedVersion: suspended["version"],
      }),
    ).toMatchObject({ error: { code: -32004 } });
    expect(f.requests).toHaveLength(1);
    expect((await f.row(a, "saved-binding"))["state"]).toBe("suspended");
    f.rebindAccount("queue-account");
    await f.reopen();
    a = await f.connect("a");
    const unchanged = await f.row(a, "saved-binding");
    await f.rpc(a, "client.queue.resume", {
      scope: unchanged["scope"],
      expectedVersion: unchanged["version"],
    });
    await f.state(a, "saved-binding", "completed");
    expect(f.requests).toHaveLength(2);
  } finally {
    await f.close();
  }
});

it("full lifecycle capacity refuses before commit and removal permits another admission", async () => {
  const f = await fixture();
  const held = f.hold(0);
  try {
    const a = await f.connect("a");
    await f.submit(a, "running");
    await held.started;
    const { selectionRevision } = await f.rpc(a, "client.runtime.open");
    // Batches stay under the client's cap on requests in flight.
    for (let first = 0; first < MAX_PROJECTION_ENTRIES - 1; first += 32) {
      const batch = Math.min(32, MAX_PROJECTION_ENTRIES - 1 - first);
      await Promise.all(
        Array.from({ length: batch }, async (_, index) => {
          const admitted = await f.rpc(a, "client.session.submit", {
            sequenceId: `queued-${first + index}`,
            payload: { text: `queued-${first + index}` },
            selectionRevision,
          });
          expect(admitted["status"]).toBe("admitted");
        }),
      );
    }
    const intent = { sequenceId: "overflow", payload: { text: "overflow" }, selectionRevision };
    expect(await f.raw(a, "client.session.submit", intent)).toMatchObject({
      error: { code: -32006 },
    });
    expect(rows(await f.rpc(a, "client.queue.snapshot"))).toHaveLength(MAX_PROJECTION_ENTRIES);
    await f.remove(a, "queued-0");
    expect(await f.rpc(a, "client.session.submit", intent)).toMatchObject({ status: "admitted" });
    expect((await f.row(a, "overflow"))["state"]).toBe("queued");
    expect(f.requests).toHaveLength(1);
    await f.stop(a);
    await f.state(a, "running", "cancelled");
  } finally {
    await f.close();
  }
  // 128 admissions, each persisting a row, outlast the default timeout.
});

it("a stop holds only its own session's queue: a new session sends, and resume releases only that session", async () => {
  const f = await fixture();
  const firstA = f.hold(0);
  const firstB = f.hold(2);
  const pausedIn = async (client: PrivateLocalConnection) =>
    ((await f.rpc(client, "client.queue.snapshot"))["pausedSessions"] as ControlObject[]).map(
      (identity) => identity["sessionId"] as string,
    );
  try {
    const client = await f.connect("sessions");
    const opened = await f.rpc(client, "client.runtime.open");
    const profileA = object(opened["profile"])["id"] as string;
    const sessionA = object(opened["session"])["id"] as string;
    await f.submit(client, "a-running");
    await firstA.started;
    await f.submit(client, "a-held");
    await f.stop(client);
    await f.state(client, "a-running", "cancelled");
    expect(await pausedIn(client)).toEqual([sessionA]);

    const created = await f.rpc(client, "client.session.create", {
      profileId: profileA,
      whileIdle: true,
    });
    const sessionB = object(created["session"])["id"] as string;
    expect(sessionB).not.toBe(sessionA);
    await f.submit(client, "b-sent");
    await f.state(client, "b-sent", "completed");
    expect(f.requests).toHaveLength(2);
    expect((await f.row(client, "a-held"))["state"]).toBe("queued");
    expect(await pausedIn(client)).toEqual([sessionA]);

    await f.submit(client, "b-running");
    await firstB.started;
    await f.submit(client, "b-held");
    await f.stop(client);
    await f.state(client, "b-running", "cancelled");
    expect((await pausedIn(client)).toSorted((a, b) => a.localeCompare(b))).toEqual(
      [sessionA, sessionB].toSorted((a, b) => a.localeCompare(b)),
    );

    const identity = object(
      ((await f.rpc(client, "client.queue.snapshot"))["pausedSessions"] as ControlObject[]).find(
        (held) => held["sessionId"] === sessionA,
      ),
    );
    await f.rpc(client, "client.queue.continue", { identity });
    await f.state(client, "a-held", "completed");
    expect((await f.row(client, "b-held"))["state"]).toBe("queued");
    expect(await pausedIn(client)).toEqual([sessionB]);
    expect(f.requests).toHaveLength(4);

    await f.rpc(client, "client.queue.continue");
    await f.state(client, "b-held", "completed");
    expect(await pausedIn(client)).toEqual([]);
  } finally {
    await f.close();
  }
});
