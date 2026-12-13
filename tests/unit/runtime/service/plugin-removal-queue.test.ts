import { join } from "node:path";
import { createHash } from "node:crypto";
import { mkdirSync } from "node:fs";
import { expect, it, vi } from "vitest";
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

it.each([
  { mode: "cancel", paused: true },
  { mode: "cancel", paused: false },
  { mode: "drain", paused: false },
] as const)(
  "$mode removal settles queued owners and active provider transport (paused=$paused)",
  async ({ mode, paused }) => {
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
    const app = await startPrivateRuntimeApplication({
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
    });
    const client = await connectPrivateLocalService({
      socketPath: app.socketPath,
      credentialPath: app.credentialPaths.user,
    });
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
      const before = await rpc("client.queue.snapshot");
      expect(before["pausedSessions"]).toHaveLength(paused ? 1 : 0);
      expect(requests).toBe(1);
      expect(aborted).toBe(paused);
      if (!fixture.management.remove) throw new Error("removal unavailable");
      const removal = fixture.management.remove("fixture", "route", mode, true);
      expect(fixture.dispatcher.discover("profile")).toEqual([]);
      if (mode === "drain") release();
      expect(await removal).toEqual({ status: "removed", remaining: [] });
      const after = await rpc("client.queue.snapshot");
      const rows = after["rows"];
      if (!Array.isArray(rows)) throw new Error("queue rows missing");
      expect(
        rows.map(object).find((row) => object(row["scope"])["submissionId"] === "queued"),
      ).toMatchObject({ state: mode === "cancel" ? "removed" : "completed" });
      expect(aborted).toBe(mode === "cancel");
      expect(requests).toBe(mode === "cancel" ? 1 : 2);
    } finally {
      release();
      invoke.mockRestore();
      await client.close();
      await app.close();
      await fixture.close();
    }
  },
);
