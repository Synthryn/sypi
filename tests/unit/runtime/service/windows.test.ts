import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import {
  connectPrivateLocalService,
  type PrivateLocalConnection,
} from "../../../../packages/client/src/local-connection.ts";
import {
  encodeRpcRequest,
  parseRpcEnvelope,
} from "../../../../packages/protocol/src/rpc-envelope.ts";
import type { ControlObject } from "../../../../packages/protocol/src/session-contract.ts";
import {
  startPrivateRuntimeApplication,
  type PrivateRuntimeApplication,
} from "../../../../packages/runtime/src/service/application.ts";

// Several windows on one runtime: each keeps its own profile and session.

function object(value: unknown): ControlObject {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("expected object");
  return value as ControlObject;
}
const id = (value: unknown): string => object(value)["id"] as string;

function gate() {
  let open!: () => void;
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { open, opened };
}

function event(type: string, fields: ControlObject): string {
  return `event: ${type}\ndata: ${JSON.stringify({ type, ...fields })}\n\n`;
}
function answer(text: string): Response {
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
      event("content_block_start", { index: 0, content_block: { type: "text", text } }) +
      event("content_block_stop", { index: 0 }) +
      event("message_delta", {
        delta: { stop_reason: "end_turn", stop_sequence: null },
        usage: { output_tokens: 1 },
      }) +
      event("message_stop", {}),
    { headers: { "content-type": "text/event-stream" } },
  );
}

interface Window {
  readonly connection: PrivateLocalConnection;
  readonly notices: { method: string; params: ControlObject }[];
  rpc(method: string, params?: ControlObject): Promise<ControlObject>;
  /** Submits under this window's current selection; resolves with the admission. */
  send(sequenceId: string): Promise<ControlObject>;
  /** Resolves once the queue reports the submission in `state`. */
  reaches(submissionId: string, state: string): Promise<void>;
  /** The session ids this window was sent `runtime.session.event` frames about. */
  eventSessions(): Set<string>;
}

async function fixture() {
  const root = realpathSync(mkdtempSync(join(realpathSync(tmpdir()), "sypi-windows-")));
  const stateDirectory = join(root, "state");
  const workspaceDirectory = join(root, "workspace");
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(workspaceDirectory);
  const holds: Promise<void>[] = [];
  const started: (() => void)[] = [];
  let requests = 0;
  const application: PrivateRuntimeApplication = await startPrivateRuntimeApplication({
    stateDirectory,
    workspaceDirectory,
    provider: {
      kind: "messages",
      label: "Offline windows",
      credentialReference: "windows-credential",
      modelReference: "windows-model",
      selection: {
        accountId: "windows-account",
        apiKey: "synthetic-key",
        model: "synthetic-model",
      },
      maxOutputTokens: 32,
      fetcher: async (_input, init) => {
        const index = requests++;
        started[index]?.();
        const aborted = new Promise<never>((_resolve, reject) =>
          init?.signal?.addEventListener("abort", () => reject(new Error("aborted")), {
            once: true,
          }),
        );
        await Promise.race([holds[index] ?? Promise.resolve(), aborted]);
        return answer(`answer-${index + 1}`);
      },
    },
  });
  const windows: Window[] = [];
  let serial = 0;
  async function open(clientInstanceId: string): Promise<Window> {
    const connection = await connectPrivateLocalService({
      socketPath: application.socketPath,
      credentialPath: application.credentialPaths.user,
      clientInstanceId,
    });
    const notices: Window["notices"] = [];
    const listeners = new Set<() => void>();
    connection.onFrame((frame) => {
      const notice = parseRpcEnvelope(frame);
      if (notice.kind !== "notification") return;
      notices.push({ method: notice.method, params: object(notice.params) });
      for (const listener of listeners) listener();
    });
    const rpc = async (method: string, params: ControlObject = {}) => {
      const reply = parseRpcEnvelope(
        await connection.sendFrame(encodeRpcRequest(method, `w-${++serial}`, params)),
      );
      if (reply.kind !== "response" || "error" in reply) throw new Error(JSON.stringify(reply));
      return object(reply.result);
    };
    const until = (found: () => boolean) =>
      new Promise<void>((resolve) => {
        const check = () => {
          if (!found()) return;
          listeners.delete(check);
          resolve();
        };
        listeners.add(check);
        check();
      });
    const queueHas = (submissionId: string, state: string) =>
      notices.some(
        ({ method, params }) =>
          method === "runtime.queue.changed" &&
          Array.isArray(params["rows"]) &&
          params["rows"].some(
            (row) =>
              object(object(row)["scope"])["submissionId"] === submissionId &&
              object(row)["state"] === state,
          ),
      );
    await rpc("client.runtime.open");
    const snapshot = await rpc("client.queue.snapshot");
    await rpc("client.queue.follow", { epoch: snapshot["epoch"], cursor: snapshot["cursor"] });
    const window: Window = {
      connection,
      notices,
      rpc,
      async send(sequenceId) {
        const selected = await rpc("client.runtime.open");
        return rpc("client.session.submit", {
          sequenceId,
          payload: { text: sequenceId },
          selectionRevision: selected["selectionRevision"],
        });
      },
      reaches: (submissionId, state) => until(() => queueHas(submissionId, state)),
      eventSessions() {
        const seen = new Set<string>();
        for (const { method, params } of notices) {
          if (method !== "runtime.session.event" || typeof params["frame"] !== "string") continue;
          const envelope = object(JSON.parse(params["frame"]));
          seen.add(object(envelope["identity"])["sessionId"] as string);
        }
        return seen;
      },
    };
    windows.push(window);
    return window;
  }
  function hold(index: number) {
    const release = gate();
    const began = gate();
    holds[index] = release.opened;
    started[index] = began.open;
    return { release: release.open, started: began.opened };
  }
  return {
    open,
    hold,
    async close() {
      for (const window of windows) await window.connection.close();
      await application.waitForActiveDispatches();
      await application.close();
      rmSync(root, { recursive: true, force: true });
    },
  };
}

it("a window's profile select, new chat and chat switch never move another window", async () => {
  const f = await fixture();
  try {
    const first = await f.open("first");
    const second = await f.open("second");
    const opened = await first.rpc("client.runtime.open");
    const home = id(opened["profile"]);
    const shared = id(opened["session"]);
    // A new window in the same workspace and profile joins the session already open there.
    expect(id((await second.rpc("client.runtime.open"))["session"])).toBe(shared);

    const created = await second.rpc("client.profile.create", { displayName: "Second" });
    const other = id(object(created["result"])["profile"]);
    const selected = await second.rpc("client.profile.select", { profileId: other });
    expect(id(selected["profile"])).toBe(other);
    let stays = await first.rpc("client.runtime.open");
    expect([id(stays["profile"]), id(stays["session"])]).toEqual([home, shared]);

    await second.rpc("client.profile.select", { profileId: home });
    const fresh = id(
      (await second.rpc("client.session.create", { profileId: home, whileIdle: true }))["session"],
    );
    expect(fresh).not.toBe(shared);
    stays = await first.rpc("client.runtime.open");
    expect(id(stays["session"])).toBe(shared);

    // The first window still sends into its own session, under its own selection.
    expect((await first.send("first-sends"))["status"]).toBe("admitted");
    await first.reaches("first-sends", "completed");
    await second.rpc("client.session.open", { sessionId: shared });
    await second.rpc("client.session.open", { sessionId: fresh });
    expect(id((await first.rpc("client.runtime.open"))["session"])).toBe(shared);
  } finally {
    await f.close();
  }
});

it("a session's events reach only the windows showing it", async () => {
  const f = await fixture();
  try {
    const first = await f.open("first");
    const second = await f.open("second");
    const opened = await first.rpc("client.runtime.open");
    const shared = id(opened["session"]);
    const own = id(
      (
        await second.rpc("client.session.create", {
          profileId: id(opened["profile"]),
          whileIdle: true,
        })
      )["session"],
    );

    await first.send("in-shared");
    await first.reaches("in-shared", "completed");
    await second.send("in-own");
    await second.reaches("in-own", "completed");
    await first.reaches("in-own", "completed");
    expect(first.eventSessions()).toEqual(new Set([shared]));
    expect(second.eventSessions()).toEqual(new Set([own]));
  } finally {
    await f.close();
  }
});

it("closing a window mid-run leaves the run to finish for the window still showing it", async () => {
  const f = await fixture();
  const running = f.hold(0);
  try {
    const first = await f.open("first");
    const second = await f.open("second");
    expect((await first.send("outlives-window"))["status"]).toBe("admitted");
    await running.started;
    await first.connection.close();
    running.release();
    await second.reaches("outlives-window", "completed");
    // Delivery and host reconcile carried on without the closed window.
    const opened = await second.rpc("client.runtime.open");
    await second.rpc("client.session.create", {
      profileId: id(opened["profile"]),
      whileIdle: true,
    });
    expect((await second.send("after-close"))["status"]).toBe("admitted");
    await second.reaches("after-close", "completed");
  } finally {
    await f.close();
  }
});

it("a window cannot delete the session another window is showing until that window leaves it", async () => {
  const f = await fixture();
  try {
    const first = await f.open("first");
    const second = await f.open("second");
    const opened = await first.rpc("client.runtime.open");
    const profileId = id(opened["profile"]);
    const shown = id(opened["session"]);
    await first.send("keeps-history");
    await first.reaches("keeps-history", "completed");
    await second.rpc("client.session.create", { profileId, whileIdle: true });

    expect(await second.rpc("client.session.delete", { sessionId: shown })).toEqual({
      status: "refused",
      reason: "this session is open in another window; close it there first",
    });
    const kept = await first.rpc("client.runtime.open");
    expect(id(kept["session"])).toBe(shown);
    expect((await first.send("still-writable"))["status"]).toBe("admitted");
    await first.reaches("still-writable", "completed");

    // Once the showing window moves on, the same delete goes through.
    await first.rpc("client.session.create", { profileId, whileIdle: true });
    expect(await second.rpc("client.session.delete", { sessionId: shown })).toMatchObject({
      status: "deleted",
    });
  } finally {
    await f.close();
  }
});
