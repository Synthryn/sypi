import { join } from "node:path";
import { createHash } from "node:crypto";
import { mkdirSync } from "node:fs";
import { setImmediate as nextTurn } from "node:timers/promises";
import { expect, it, vi } from "vitest";
import { eventually } from "../../../helpers/eventually.ts";
import { managedPluginToolFixture } from "../../../helpers/plugin-tools.ts";
import { notification, object } from "../../../helpers/service-provider-rpc.ts";
import { connectPrivateLocalService } from "../../../../packages/client/src/local-connection.ts";
import {
  encodeRpcRequest,
  parseRpcEnvelope,
} from "../../../../packages/protocol/src/rpc-envelope.ts";
import type { ControlObject } from "../../../../packages/protocol/src/session-contract.ts";
import { openPrivateProfileStore } from "../../../../packages/runtime/src/profiles/private-store.ts";
import { startPrivateRuntimeApplication } from "../../../../packages/runtime/src/service/application.ts";
import type * as Journal from "../../../../packages/runtime/src/storage/journal.ts";

// Timing control only: the real journal, with one owner's final queue write held open.
const finalWrite = vi.hoisted(() => {
  const state = {
    submissionId: undefined as string | undefined,
    reached: Promise.resolve(),
    opened: Promise.resolve(),
    reach: () => undefined as void,
    open: () => undefined as void,
    arm: (submissionId: string | undefined) => {
      state.submissionId = submissionId;
      state.reached = new Promise<void>((resolve) => {
        state.reach = resolve;
      });
      state.opened = new Promise<void>((resolve) => {
        state.open = resolve;
      });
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
      const transition = journal.transitionQueue.bind(journal);
      journal.transitionQueue = async (input) => {
        if (
          input.scope.submissionId === finalWrite.submissionId &&
          ["completed", "cancelled", "failed"].includes(input.state)
        ) {
          finalWrite.reach();
          await finalWrite.opened;
        }
        return transition(input);
      };
      return journal;
    },
  };
});

it.each([
  { mode: "cancel", paused: true, hold: undefined, restart: false },
  { mode: "cancel", paused: false, hold: undefined, restart: false },
  { mode: "drain", paused: false, hold: undefined, restart: false },
  { mode: "cancel", paused: false, hold: "active", restart: false },
  { mode: "drain", paused: false, hold: "queued", restart: false },
  { mode: "drain", paused: true, hold: "queued", restart: true },
] as const)(
  "$mode removal settles queued owners and active provider transport (paused=$paused, final write held for $hold, resumed after restart=$restart)",
  async ({ mode, paused, hold, restart }) => {
    finalWrite.arm(hold);
    const fixture = await managedPluginToolFixture();
    // The fixture host is separate; translate only its runtime identity, not its lifecycle.
    const originalInvoke = fixture.dispatcher.invokeCustomization.bind(fixture.dispatcher);
    const invoke = vi
      .spyOn(fixture.dispatcher, "invokeCustomization")
      .mockImplementation((reference, input, owner, ...rest) =>
        originalInvoke(
          reference,
          input,
          {
            ...owner,
            identity: { ...owner.identity, runtimeId: fixture.scope.runtimeId },
          },
          ...rest,
        ),
      );
    const stateDirectory = join(fixture.root, "application");
    mkdirSync(stateDirectory, { mode: 0o700 });
    const workspaceDirectory = join(fixture.root, "workspace");
    const store = openPrivateProfileStore({ stateDirectory, workspaceDirectory });
    expect(
      store.create(
        {
          id: "profile",
          displayName: "Profile",
          revision: "saved",
          sections: {
            authReferences: {
              local: {
                credentialReference: "credential",
                modelReference: "model",
                providerChoice: {
                  kind: "extension",
                  bindingId: createHash("sha256")
                    .update(
                      JSON.stringify([
                        "messages",
                        "account",
                        "synthetic-model",
                        null,
                        null,
                        null,
                        null,
                        null,
                      ]),
                    )
                    .digest("hex"),
                  selector: { origin: "fixture", packageId: "route", contributionId: "provider" },
                },
              },
            },
            pluginConfiguration: {
              local: { hostSelections: { loop: { kind: "core" }, tools: [] } },
            },
          },
        },
        [],
      ),
    ).toEqual([]);
    let started!: () => void;
    const starting = new Promise<void>((resolve) => {
      started = resolve;
    });
    let release!: () => void;
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    let aborted = false;
    let requests = 0;
    const options: Parameters<typeof startPrivateRuntimeApplication>[0] = {
      stateDirectory,
      workspaceDirectory,
      pluginRoute: {
        dispatcher: fixture.dispatcher,
        events: fixture.events,
        authenticateAttachment: () => false,
        permissions: () => [],
      },
      provider: {
        kind: "messages",
        label: "Offline",
        credentialReference: "credential",
        modelReference: "model",
        selection: { accountId: "account", apiKey: "synthetic-key", model: "synthetic-model" },
        maxOutputTokens: 32,
        fetcher: async (_url, init) => {
          requests++;
          started();
          let resolve!: (response: Response) => void;
          let reject!: (reason: unknown) => void;
          const promise = new Promise<Response>((accept, refuse) => {
            resolve = accept;
            reject = refuse;
          });
          const cancel = () => {
            aborted = true;
            reject(new DOMException("cancelled", "AbortError"));
          };
          if (init?.signal?.aborted) cancel();
          else init?.signal?.addEventListener("abort", cancel, { once: true });
          void released.then(() => {
            init?.signal?.removeEventListener("abort", cancel);
            resolve(
              new Response(
                [
                  {
                    type: "message_start",
                    message: {
                      id: "reply",
                      type: "message",
                      role: "assistant",
                      model: "synthetic-model",
                      content: [],
                      usage: { input_tokens: 1, output_tokens: 0 },
                    },
                  },
                  {
                    type: "content_block_start",
                    index: 0,
                    content_block: { type: "text", text: "Finished" },
                  },
                  { type: "content_block_stop", index: 0 },
                  {
                    type: "message_delta",
                    delta: { stop_reason: "end_turn", stop_sequence: null },
                    usage: { output_tokens: 1 },
                  },
                  { type: "message_stop" },
                ]
                  .map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`)
                  .join(""),
                { headers: { "content-type": "text/event-stream" } },
              ),
            );
            return undefined;
          });
          return promise;
        },
      },
    };
    let app = await startPrivateRuntimeApplication(options);
    const connect = () =>
      connectPrivateLocalService({
        socketPath: app.socketPath,
        credentialPath: app.credentialPaths.user,
      });
    let client = await connect();
    let id = 0;
    const rpc = async (method: string, params: ControlObject = {}) => {
      const result = parseRpcEnvelope(
        await client.sendFrame(encodeRpcRequest(method, String(++id), params)),
      );
      if (result.kind !== "response" || "error" in result) throw new Error(JSON.stringify(result));
      return object(result.result);
    };
    try {
      await rpc("client.profile.select", { profileId: "profile" });
      const opened = await rpc("client.runtime.open");
      expect(
        await rpc("client.session.submit", {
          sequenceId: "active",
          payload: { text: "Wait in transport" },
          selectionRevision: opened["selectionRevision"],
        }),
      ).toMatchObject({ status: "admitted" });
      await starting;
      const next = await rpc("client.runtime.open");
      expect(
        await rpc("client.session.submit", {
          sequenceId: "queued",
          payload: { text: "Queued work" },
          selectionRevision: next["selectionRevision"],
        }),
      ).toMatchObject({ status: "admitted", receipt: { state: "queued" } });
      if (paused) {
        const snapshot = await rpc("client.queue.snapshot");
        await rpc("client.queue.follow", { epoch: snapshot["epoch"], cursor: snapshot["cursor"] });
        const stopped = notification(client, "runtime.queue.changed", (notice) => {
          const rows = object(notice.params)["rows"];
          // Stop closes the submission while preserving the interrupted provider effect as unknown.
          return (
            Array.isArray(rows) &&
            rows
              .map(object)
              .some(
                (row) =>
                  object(row["scope"])["submissionId"] === "active" && row["state"] === "cancelled",
              )
          );
        });
        const active = object(next["activeStop"]);
        await rpc("client.session.stop", {
          identity: active["identity"],
          submissionId: active["submissionId"],
          execution: active["execution"],
        });
        await stopped;
      }
      if (restart) {
        // Startup suspends the queued row; resuming it builds its run from the journal.
        await client.close();
        await app.waitForActiveDispatches();
        await app.close();
        app = await startPrivateRuntimeApplication(options);
        client = await connect();
        await rpc("client.profile.select", { profileId: "profile" });
        await rpc("client.runtime.open");
        const snapshot = await rpc("client.queue.snapshot");
        const rows = snapshot["rows"];
        if (!Array.isArray(rows)) throw new Error("queue rows missing");
        const row = rows.map(object).find((r) => object(r["scope"])["submissionId"] === "queued");
        if (row?.["state"] !== "suspended")
          throw new Error(`restored row is ${JSON.stringify(row?.["state"])}`);
        await rpc("client.queue.resume", {
          scope: row?.["scope"],
          expectedVersion: row?.["version"],
        });
        await eventually(() => {
          if (requests !== 2) throw new Error("the resumed run has not reached the provider");
        });
      }
      const before = await rpc("client.queue.snapshot");
      expect(before["pausedSessions"]).toHaveLength(paused && !restart ? 1 : 0);
      expect(requests).toBe(restart ? 2 : 1);
      expect(aborted).toBe(paused);
      if (!fixture.management.remove) throw new Error("removal unavailable");
      const drains = vi.spyOn(fixture.dispatcher, "settleLoops");
      const removal = fixture.management.remove("fixture", "route", mode, true);
      let removed = false;
      const settled = () => void (removed = true);
      void removal.then(settled, settled);
      expect(fixture.dispatcher.discover({ profileId: "profile" })).toEqual([]);
      if (mode === "drain") release();
      if (hold) {
        await finalWrite.reached;
        // The owner still holds its generation lease until that write lands.
        await eventually(() => {
          if (drains.mock.calls.length === 0) throw new Error("removal has not started draining");
        });
        const drained = Promise.all(drains.mock.results.map(({ value }) => value as Promise<void>));
        const outcome = await Promise.race([
          drained.then(() => "drained"),
          nextTurn().then(() => "held"),
        ]);
        if (outcome !== "held")
          throw new Error("removal finished draining before the final write landed");
        // A round trip gives a removal that stopped awaiting its drain the time to finish.
        await rpc("client.queue.snapshot");
        if (removed) throw new Error("removal finished before the final write landed");
        finalWrite.open();
      }
      expect(await removal).toEqual({ status: "removed", remaining: [] });
      const after = await rpc("client.queue.snapshot");
      const rows = after["rows"];
      if (!Array.isArray(rows)) throw new Error("queue rows missing");
      expect(
        rows.map(object).find((row) => object(row["scope"])["submissionId"] === "queued"),
      ).toMatchObject({ state: mode === "cancel" ? "removed" : "completed" });
      expect(aborted).toBe(paused || mode === "cancel");
      expect(requests).toBe(mode === "cancel" ? 1 : 2);
    } finally {
      finalWrite.open();
      release();
      vi.restoreAllMocks();
      invoke.mockRestore();
      await client.close();
      await app.close();
      await fixture.close();
    }
  },
);
