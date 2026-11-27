import { managedFixture } from "../../../../tests/helpers/plugin-management-fixture.ts";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, it, vi } from "vitest";
import { pluginManagementMethods } from "../../../client/src/plugins.ts";
import { connectPrivateLocalService } from "../../../client/src/local-connection.ts";
import { encodeRpcRequest, parseRpcEnvelope } from "../../../protocol/src/rpc-envelope.ts";
import type { ControlObject } from "../../../protocol/src/session-contract.ts";
import { applyGrantCommand, type AuthoritySnapshot } from "../permissions/grants.ts";
import { ProcessPluginHost } from "../plugins/process-host.ts";
import { PLUGIN_HOST_MODEL_CAPACITY } from "../plugins/host-state.ts";
import { startPrivateRuntimeApplication } from "./application.ts";

const commands = (
  runtime: {
    dispatcher: {
      discover(
        profile: string,
      ): readonly { descriptor: { kind: string }; registrationId: string; revision: string }[];
    };
  },
  id: string,
) => runtime.dispatcher.discover(id).filter(({ descriptor }) => descriptor.kind === "command");

it("only the hosted profile runs plugin hosts; moving the selection moves them", async () => {
  await managedFixture(async ({ management, runtime, hosting, artifactPath, sha256 }) => {
    hosting.only = new Set(["profile"]);
    const started = vi.spyOn(ProcessPluginHost, "start");
    try {
      const review = await management.review("user", artifactPath, sha256);
      await management.approve("user", review.reviewId);
      expect(commands(runtime, "profile").length).toBeGreaterThan(0);
      expect(commands(runtime, "other")).toEqual([]);
      expect(started).toHaveBeenCalledTimes(1);
      const instances = () => started.mock.calls[0]?.[0].ledger.snapshot().instances;
      expect(instances()).toBe(1);

      hosting.only = new Set(["other"]);
      await runtime.refresh({ retainUnchangedHosts: true });
      expect(commands(runtime, "other").length).toBeGreaterThan(0);
      await vi.waitFor(() => expect(commands(runtime, "profile")).toEqual([]));
      await vi.waitFor(() => expect(instances()).toBe(1));

      // Refreshing again with nothing changed starts nothing.
      await runtime.refresh({ retainUnchangedHosts: true });
      await runtime.refresh({ retainUnchangedHosts: true });
      expect(started).toHaveBeenCalledTimes(2);
    } finally {
      started.mockRestore();
    }
  });
}, 30000);

it("a finished command holds no generation lease until its deadline", async () => {
  await managedFixture(async ({ management, runtime, artifactPath, sha256 }) => {
    await management.approve(
      "user",
      (await management.review("user", artifactPath, sha256)).reviewId,
    );
    const record = commands(runtime, "profile")[0];
    if (!record) throw new Error("installed command missing");
    const generation = runtime.generations.current().graph.revision;
    const invoked = runtime.dispatcher.invoke(
      { registrationId: record.registrationId, expectedRevision: record.revision },
      {},
      {
        identity: { runtimeId: "runtime", historyId: "history", sessionId: "session" },
        profileId: "profile",
        configRevision: "config",
        submissionId: "release",
        clientId: "user",
        admittedConfig: {},
        permissionCeiling: ["state.read"],
      },
    );
    expect(await invoked.completed).toMatchObject({ status: "completed" });
    expect(
      runtime.generations
        .drainStatus(generation)
        .leases.filter(({ purpose }) => purpose === "resource"),
    ).toEqual([]);
  });
}, 30000);

it("new sessions keep one host per package and the plugin approvals of their profile", async () => {
  await managedFixture(async ({ workspace, artifactPath, sha256 }) => {
    const stateDirectory = join(workspace, "..", "many-sessions");
    mkdirSync(stateDirectory, { mode: 0o700 });
    const application = await startPrivateRuntimeApplication({
      stateDirectory,
      workspaceDirectory: workspace,
      provider: {
        kind: "messages",
        label: "Offline model",
        credentialReference: "credential",
        modelReference: "model",
        selection: { accountId: "account", apiKey: "synthetic-key", model: "fixture-model" },
        maxOutputTokens: 32,
        fetcher: vi.fn<typeof fetch>(async () => {
          throw new Error("no model transport expected");
        }),
      },
    });
    const started = vi.spyOn(ProcessPluginHost, "start");
    const connection = await connectPrivateLocalService({
      socketPath: application.socketPath,
      credentialPath: application.credentialPaths.user,
    });
    try {
      let sequence = 0;
      const call = async (method: string, params: ControlObject) => {
        const reply = parseRpcEnvelope(
          await connection.sendFrame(encodeRpcRequest(method, `sessions-${++sequence}`, params)),
        );
        if (reply.kind !== "response" || !("result" in reply))
          throw new Error(`private call refused: ${JSON.stringify(reply)}`);
        return reply.result as ControlObject;
      };
      const opened = await call("client.runtime.open", {});
      const original = (opened["profile"] as ControlObject)["id"] as string;
      let current = original;
      const peer = pluginManagementMethods(call);
      await peer.approvePlugin((await peer.reviewPlugin(artifactPath, sha256)).reviewId);
      const instances = () => started.mock.calls[0]?.[0].ledger.snapshot().instances;
      expect(instances()).toBe(1);
      // Each new session is a profile; hosting every one of them would pass the instance capacity.
      for (let index = 0; index < PLUGIN_HOST_MODEL_CAPACITY.instances + 2; index++) {
        const copied = (await call("client.profile.copy", {
          profileId: current,
          displayName: `session ${index}`,
        })) as { result: { status: string; profile: { id: string } } };
        expect(copied.result.status).toBe("copied");
        current = copied.result.profile.id;
        await call("client.profile.select", { profileId: current, whileIdle: true });
        await vi.waitFor(() => expect(instances()).toBe(1));
      }
      expect(started.mock.calls.length).toBeGreaterThan(PLUGIN_HOST_MODEL_CAPACITY.instances);
      // The session at the end of the chain of copies can still use what the install approved.
      const approved = (profileId: string) => {
        const database = new DatabaseSync(join(stateDirectory, "journal.sqlite"), {
          readOnly: true,
        });
        try {
          const { grants } = applyGrantCommand(database, {
            kind: "read",
            profileId,
          }) as AuthoritySnapshot;
          return grants.filter(({ family, status }) => family === "plugin" && status === "active");
        } finally {
          database.close();
        }
      };
      expect(approved(original).length).toBeGreaterThan(0);
      expect(approved(current).map(({ selector }) => selector)).toEqual(
        approved(original).map(({ selector }) => selector),
      );
    } finally {
      started.mockRestore();
      await connection.close();
      await application.close();
    }
  });
}, 120000);
