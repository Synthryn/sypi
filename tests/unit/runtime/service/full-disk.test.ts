import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { connectPrivateLocalService } from "../../../../packages/client/src/local-connection.ts";
import {
  encodeRpcRequest,
  parseRpcEnvelope,
} from "../../../../packages/protocol/src/rpc-envelope.ts";
import type { ControlObject } from "../../../../packages/protocol/src/session-contract.ts";
import { startPrivateRuntimeApplication } from "../../../../packages/runtime/src/service/application.ts";
import type * as Journal from "../../../../packages/runtime/src/storage/journal.ts";
import type * as Views from "../../../../packages/runtime/src/storage/session-views.ts";
import { eventually } from "../../../helpers/eventually.ts";
import { reply } from "../../../helpers/messages-reply.ts";
import { object } from "../../../helpers/service-provider-rpc.ts";

// The real stores; while the disk is "full" their writes fail with SQLite's own error.
const disk = vi.hoisted(() => {
  const state = {
    full: false,
    refused: 0,
    /** Only the saved view of this message does not fit; smaller writes still do. */
    tooBig: undefined as string | undefined,
    check: () => {
      if (!state.full) return;
      state.refused++;
      throw new Error("database or disk is full");
    },
  };
  return state;
});
vi.mock("../../../../packages/runtime/src/storage/journal.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof Journal>();
  return {
    ...actual,
    openJournal: async (path: string) => {
      const journal = await actual.openJournal(path);
      const conversation = new Proxy(journal.conversation, {
        get(target, key, receiver) {
          const value: unknown = Reflect.get(target, key, receiver);
          if (typeof value !== "function" || String(key).startsWith("read")) return value;
          return async (...args: unknown[]) => {
            disk.check();
            return Reflect.apply(value, target, args) as unknown;
          };
        },
      });
      const writes = new Set(["recordIntent", "recordResult", "transitionQueue", "admit"]);
      return new Proxy(journal, {
        get(target, key, receiver) {
          if (key === "conversation") return conversation;
          const value: unknown = Reflect.get(target, key, receiver);
          if (typeof value !== "function" || !writes.has(String(key))) return value;
          return async (...args: unknown[]) => {
            disk.check();
            return Reflect.apply(value, target, args) as unknown;
          };
        },
      });
    },
  };
});
vi.mock("../../../../packages/runtime/src/storage/session-views.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof Views>();
  return {
    ...actual,
    openSessionViewStore: (...args: Parameters<typeof actual.openSessionViewStore>) => {
      const store = actual.openSessionViewStore(...args);
      const save = store.saveSessionView.bind(store);
      store.saveSessionView = (input) => {
        if (input.submissionId === disk.tooBig) {
          disk.refused++;
          throw new Error("database or disk is full");
        }
        disk.check();
        return save(input);
      };
      return store;
    },
  };
});

/** A runtime whose disk fills while the model answers the second message. */
async function filledDuringSecond(beforeSecond?: "stop all work", tooBig?: string) {
  disk.full = false;
  disk.tooBig = tooBig;
  disk.refused = 0;
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-full-disk-"));
  const stateDirectory = join(root, "state");
  const workspaceDirectory = join(root, "workspace");
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(workspaceDirectory);
  let requests = 0;
  const application = await startPrivateRuntimeApplication({
    stateDirectory,
    workspaceDirectory,
    provider: {
      kind: "messages",
      label: "Offline",
      credentialReference: "credential",
      modelReference: "model",
      selection: { accountId: "account", apiKey: "synthetic-key", model: "synthetic" },
      maxOutputTokens: 32,
      fetcher: async () => {
        requests++;
        if (requests === 2 && tooBig === undefined) disk.full = true;
        return reply({ type: "text", text: `answer-${requests}` });
      },
    },
    grants: [],
  });
  const client = await connectPrivateLocalService({
    socketPath: application.socketPath,
    credentialPath: application.credentialPaths.user,
    clientInstanceId: "full-disk",
  });
  const ended: string[] = [];
  client.onFrame((frame) => {
    const notice = parseRpcEnvelope(frame);
    if (notice.kind !== "notification" || notice.method !== "runtime.session.event") return;
    const text = JSON.stringify(notice.params);
    if (text.includes("submission.terminal")) ended.push(text.replaceAll("\\", ""));
  });
  let id = 0;
  const rpc = async (method: string, params: ControlObject = {}) => {
    const answer = parseRpcEnvelope(
      await client.sendFrame(encodeRpcRequest(method, `disk-${++id}`, params)),
    );
    if (answer.kind !== "response" || "error" in answer) throw new Error(JSON.stringify(answer));
    return object(answer.result);
  };
  const send = async (text: string) => {
    const opened = await rpc("client.runtime.open");
    const sent = await rpc("client.session.submit", {
      sequenceId: text,
      payload: { text },
      selectionRevision: opened["selectionRevision"],
    });
    expect(sent["status"]).toBe("admitted");
  };
  const snapshot = () => rpc("client.queue.snapshot");
  const stateOf = async (text: string) => {
    const rows = (await snapshot())["rows"] as ControlObject[];
    return rows.find((row) => object(row["scope"])["submissionId"] === text)?.["state"];
  };
  const settled = (text: string, state: string) =>
    eventually(async () => {
      expect(await stateOf(text)).toBe(state);
    });
  await rpc("client.runtime.open");
  await send("one");
  await settled("one", "completed");
  if (beforeSecond) {
    await rpc("client.runtime.quit", { behavior: "stop" });
    await rpc("client.queue.continue");
  }
  await send("two");
  await eventually(() => {
    expect(disk.refused).toBeGreaterThan(0);
  });
  const quit = async () => {
    await client.close();
    await application.stopActiveWork();
    await application.waitForActiveDispatches();
    await application.close();
  };
  return { ended, quit, root, rpc, send, settled, snapshot };
}

it.each([undefined, "stop all work"] as const)(
  "a session goes on by itself after the disk was full and has space again (before: %s)",
  async (before) => {
    const run = await filledDuringSecond(before);
    try {
      disk.full = false;
      await run.settled("two", "failed");
      // The client learns that the run ended, so it stops saying "a run is active".
      await eventually(() => {
        expect(run.ended.some((event) => event.includes('"submissionId":"two"'))).toBe(true);
      });
      expect((await run.snapshot())["pausedSessions"]).toEqual([]);
      await run.send("three");
      await run.settled("three", "completed");
      await run.send("four");
      await run.settled("four", "completed");
    } finally {
      disk.full = false;
      await run.quit();
      rmSync(run.root, { recursive: true, force: true });
    }
  },
);

it("another session's message starts while one session waits for disk space", async () => {
  const run = await filledDuringSecond(undefined, "two");
  try {
    const opened = await run.rpc("client.runtime.open");
    const profileId = object(opened["profile"])["id"] as string;
    await run.rpc("client.session.create", { profileId });
    await run.send("other");
    await run.settled("other", "completed");
    await run.settled("two", "running");
    disk.tooBig = undefined;
    await run.settled("two", "completed");
    expect(disk.refused).toBeGreaterThan(0);
  } finally {
    disk.tooBig = undefined;
    await run.quit();
    rmSync(run.root, { recursive: true, force: true });
  }
});

it("quitting does not wait for space on a full disk", async () => {
  const run = await filledDuringSecond();
  try {
    await run.quit().catch(() => undefined);
    expect(disk.full).toBe(true);
  } finally {
    disk.full = false;
    rmSync(run.root, { recursive: true, force: true });
  }
});
