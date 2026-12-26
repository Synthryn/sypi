import { builtArtifact } from "../../../tests/helpers/built-artifact.ts";
import { version } from "../../../packages/runtime/src/package-version.ts";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, it, vi } from "vitest";
import { listSync } from "tar";
import {
  startPrivateRuntimeApplication,
  type PrivateRuntimeApplication,
} from "../../../packages/runtime/src/service/application.ts";
import type { PrivateRuntimeSnapshot } from "../../../packages/runtime/src/service/application/types.ts";
import {
  connectPrivateLocalService,
  type PrivateLocalConnection,
} from "../../../packages/client/src/local-connection.ts";
import { createPluginClient } from "../../../packages/client/src/plugin-client.ts";
import { createRemoteProfilePeer } from "../../../packages/client/src/remote-profile-peer.ts";
import { portableContributionMode } from "../../../packages/protocol/src/plugin-contribution-contract.ts";
import { ProcessPluginHost } from "../../../packages/runtime/src/plugins/process-host.ts";
import { PluginEffectLedger } from "../../../packages/runtime/src/plugins/effects.ts";
import { encodeRpcRequest, parseRpcEnvelope } from "../../../packages/protocol/src/rpc-envelope.ts";
import { replayEventProjection } from "../../../packages/protocol/src/event-projection.ts";
import type { PublicParams } from "../../../packages/protocol/src/public-session-methods.ts";
import { makePluginFixtureWritable } from "../../../tests/helpers/plugin-activation.ts";
import { openPrivateProfileStore } from "../../../packages/runtime/src/profiles/private-store.ts";

const packageRoot = resolve(import.meta.dirname, "..");
it.each(["allow-once", "always-workspace"] as const)(
  "managed plan command, stages and actions survive restart and keep-data reinstall with %s read consent",
  async (readDecision) => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "sypi-plan-")));
    const workspaceDirectory = join(root, "workspace");
    const stateDirectory = join(root, "state");
    mkdirSync(workspaceDirectory);
    mkdirSync(stateDirectory, { mode: 0o700 });
    const fixtureText = "export const unsafe = (input) => eval(input);\n";
    writeFileSync(join(workspaceDirectory, "change.ts"), fixtureText);
    expect(
      openPrivateProfileStore({ stateDirectory, workspaceDirectory }).create(
        {
          id: "review-profile",
          displayName: "Review",
          revision: "saved",
          sections: {
            authReferences: {
              local: { credentialReference: "credential", modelReference: "model" },
            },
            pluginConfiguration: {
              local: {
                hostSelections: {
                  loop: { kind: "core" },
                  tools: [],
                },
              },
            },
          },
        },
        [],
      ),
    ).toEqual([]);
    let providerCalls = 0;
    let reviewToolNames: string[] = [];
    let readText = "";
    let coreRead: unknown;
    const artifact = builtArtifact(join(packageRoot, `sypi-plan-${version()}.tgz`));
    const digest = `sha256:${createHash("sha256").update(readFileSync(artifact)).digest("hex")}`;
    let app: PrivateRuntimeApplication | undefined;
    let connection: PrivateLocalConnection | undefined;
    let detach: (() => Promise<void>) | undefined;
    let serial = 0;
    const calls = vi.spyOn(ProcessPluginHost.prototype, "invoke");
    const effects = vi.spyOn(PluginEffectLedger.prototype, "execute");
    let refusalCount = 0;
    // oxlint-disable-next-line typescript/unbound-method -- Preserve the real admission method; every use below supplies the production ledger via .call.
    const originalAdmit = PluginEffectLedger.prototype.admit;
    const admission = vi.spyOn(PluginEffectLedger.prototype, "admit").mockImplementation(function (
      this: PluginEffectLedger,
      params,
    ) {
      if (params.effect.kind === "state.read") {
        // Workspace writes are not a managed effect: the closed host schema refuses them.
        expect(() =>
          originalAdmit.call(this, {
            ...params,
            effect: {
              kind: "file.write",
              path: join(workspaceDirectory, "forbidden.txt"),
              text: "not written",
            },
          } as unknown as Parameters<PluginEffectLedger["admit"]>[0]),
        ).toThrow("invalid plugin host frame");
        expect(() =>
          originalAdmit.call(this, {
            ...params,
            effect: {
              kind: "network.request",
              destinationId: "forbidden",
              destinationRevision: "1",
              method: "POST",
              headers: {},
              body: "not sent",
            },
          }),
        ).toThrow("not-authorized");
        refusalCount++;
      }
      return originalAdmit.call(this, params);
    });
    async function connect() {
      app = await startPrivateRuntimeApplication({
        stateDirectory,
        workspaceDirectory,
        grants: [{ id: "fixture-read", directory: ".", operations: ["read"] }],
        provider: {
          kind: "messages",
          label: "Fixture review",
          credentialReference: "credential",
          modelReference: "model",
          selection: { accountId: "fixture", apiKey: "synthetic", model: "fixture" },
          maxOutputTokens: 512,
          fetcher: async (_url, init) => {
            if (typeof init?.body !== "string") throw new Error("Expected JSON provider request");
            const body = JSON.parse(init.body) as {
              tools: { name: string; description: string }[];
              messages: { content: unknown }[];
            };
            reviewToolNames = body.tools.map((tool) => tool.name);
            expect(reviewToolNames).toEqual(["read", "workspace_search", "glob"]);
            expect(JSON.stringify(body.messages)).toContain("[Package local:sypi-plan/plan]");
            const round = providerCalls++;
            if (round === 1) {
              const blocks = body.messages.flatMap((message) =>
                Array.isArray(message.content) ? message.content : [],
              ) as { type: string; tool_use_id?: string; content?: string }[];
              const read = blocks.find(
                (block) => block.type === "tool_result" && block.tool_use_id === "read-fixture",
              );
              if (!read?.content) throw new Error("Missing core read result");
              const readResult = JSON.parse(read.content) as {
                status: string;
                operation: string;
                text: string;
              };
              coreRead = readResult;
              readText = readResult.text;
            }
            const findings = {
              files: [{ path: "change.ts", text: readText }],
              stages: ["Inspect", "Check risks"].map((stage) => ({
                stage,
                findings: [
                  {
                    severity: "error",
                    location: "change.ts:1",
                    text: `${stage}: untrusted input reaches eval`,
                  },
                ],
              })),
            };
            const events = [
              {
                type: "message_start",
                message: {
                  id: `review-${round}`,
                  type: "message",
                  role: "assistant",
                  model: "fixture",
                  content: [],
                  usage: { input_tokens: 1, output_tokens: 0 },
                },
              },
              ...(round === 1
                ? [
                    {
                      type: "content_block_start",
                      index: 0,
                      content_block: { type: "text", text: "" },
                    },
                    {
                      type: "content_block_delta",
                      index: 0,
                      delta: { type: "text_delta", text: JSON.stringify(findings) },
                    },
                    { type: "content_block_stop", index: 0 },
                  ]
                : []),
              ...(round === 0
                ? [
                    {
                      type: "content_block_start",
                      index: 0,
                      content_block: {
                        type: "tool_use",
                        id: "read-fixture",
                        name: "read",
                        input: {},
                      },
                    },
                    {
                      type: "content_block_delta",
                      index: 0,
                      delta: {
                        type: "input_json_delta",
                        partial_json: JSON.stringify({ path: "change.ts" }),
                      },
                    },
                    { type: "content_block_stop", index: 0 },
                  ]
                : []),
              {
                type: "message_delta",
                delta: { stop_reason: round === 0 ? "tool_use" : "end_turn", stop_sequence: null },
                usage: { output_tokens: 1 },
              },
              { type: "message_stop" },
            ];
            return new Response(
              events
                .map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`)
                .join(""),
              { headers: { "content-type": "text/event-stream" } },
            );
          },
        },
      });
      connection = await connectPrivateLocalService({
        socketPath: app.socketPath,
        credentialPath: app.credentialPaths.user,
        clientInstanceId: "plan-user",
      });
      const opened = parseRpcEnvelope(
        await connection.sendFrame(encodeRpcRequest("client.runtime.open", `open-${++serial}`, {})),
      );
      if (opened.kind !== "response" || !("result" in opened))
        throw new Error(JSON.stringify(opened));
      const snapshot = opened.result as unknown as PrivateRuntimeSnapshot;
      const replay = replayEventProjection(new TextEncoder().encode(snapshot.frame), []);
      if (replay.status !== "applied") throw new Error("Invalid runtime snapshot");
      const peer = createPluginClient(connection, portableContributionMode);
      detach = await peer.subscribeContributions(
        { attachmentId: "plan-panel", identity: replay.projection.identity, afterCursor: "0" },
        () => {},
        (error) => {
          throw error;
        },
      );
      let operationId: string | undefined;
      const command = async (text?: string, name = "plan") => {
        const current = await peer.contributionSnapshot("plan-panel");
        const record = current.snapshot.records.find(
          (entry) => entry.descriptor.kind === "command" && entry.descriptor.name === name,
        );
        if (!record) throw new Error("Plan command missing");
        const before = calls.mock.results.length;
        const admitted = await peer.invokePluginCommand({
          attachmentId: "plan-panel",
          command: { registrationId: record.registrationId, expectedRevision: record.revision },
          profileId: snapshot.profile.id,
          expectedConfigRevision: current.snapshot.configRevision,
          submissionId: `plan-${++serial}`,
          arguments:
            name !== "plan"
              ? text === undefined
                ? null
                : { text }
              : { text: text === undefined ? "checklist" : `checklist ${text}` },
        });
        expect(admitted).toMatchObject({ status: "admitted" });
        operationId = admitted.operationId;
        expect(calls.mock.results.length).toBe(before + 1);
        const result: unknown = await calls.mock.results[before]?.value;
        expect(
          result,
          JSON.stringify({
            providerCalls,
            reviewToolNames,
            effects: (
              await Promise.all(
                effects.mock.results.map((entry) => entry.value as Promise<{ status: string }>),
              )
            ).filter((entry) => entry.status !== "completed"),
          }),
        ).toMatchObject({ status: "completed" });
        return result;
      };
      const action = async (
        nodeId: string,
        value: PublicParams<"client.view.action">["value"] = { kind: "press" },
        targetOperation = operationId,
      ) => {
        const current = await peer.contributionSnapshot("plan-panel");
        const binding = current.viewBindings.find(
          (entry) => entry.scope.viewId === "plan" && entry.target.operationId === targetOperation,
        );
        const handle = binding?.actions.find((entry) => entry.nodeId === nodeId)?.handle;
        if (!binding || !handle) throw new Error(`Missing action ${nodeId}`);
        expect(
          await peer.pluginViewAction({
            attachmentId: "plan-panel",
            target: binding.target,
            execution: binding.execution,
            scope: binding.scope,
            nodeId,
            ...handle,
            value,
          }),
        ).toMatchObject({ status: "accepted" });
      };
      return { peer, command, action };
    }
    async function close() {
      await detach?.();
      detach = undefined;
      await connection?.close();
      connection = undefined;
      await app?.close();
      app = undefined;
    }
    try {
      let route = await connect();
      expect(await route.peer.listPluginCommands("plan-panel")).toEqual([]);
      const review = await route.peer.reviewPlugin(artifact, digest);
      expect(review.binding.manifest.requestedCapabilities).toEqual([
        "state.read",
        "state.write",
        "presentation.publish",
        "model.submit",
        "workspace.write",
      ]);
      expect((await route.peer.approvePlugin(review.reviewId)).packages[0]).toMatchObject({
        state: "active",
      });
      expect(await route.command("Inspect the migration before editing")).toMatchObject({
        output: {
          state: {
            plans: [{ text: "Inspect the migration before editing", completed: 0, done: false }],
          },
        },
      });
      await route.action("advance");
      expect(
        JSON.stringify((await route.peer.contributionSnapshot("plan-panel")).snapshot),
      ).toContain("[x] Outline");
      await route.action("stages", { kind: "input", text: '["Inspect", "Check risks"]' });
      await route.action("save");
      const oldOperation = (await route.peer.contributionSnapshot("plan-panel")).viewBindings.find(
        (entry) => entry.scope.viewId === "plan",
      )?.target.operationId;
      if (!oldOperation) throw new Error("Missing original plan view");
      expect(await route.command("Second plan")).toMatchObject({
        output: {
          state: {
            stages: ["Inspect", "Check risks"],
            plans: [
              { stages: ["Outline", "Review", "Verify"], completed: 1 },
              { text: "Second plan", stages: ["Inspect", "Check risks"] },
            ],
          },
        },
      });
      await route.action("advance", { kind: "press" }, oldOperation);
      expect(
        JSON.stringify((await route.peer.contributionSnapshot("plan-panel")).snapshot),
      ).toContain("revision-conflict");
      await route.action("done");
      expect(await route.command()).toMatchObject({
        output: {
          state: {
            plans: [
              { completed: 1, done: false },
              { completed: 2, done: true },
            ],
          },
        },
      });
      await route.action("review-files", { kind: "input", text: "change.ts" });
      await route.action("review");
      expect(
        JSON.stringify((await route.peer.contributionSnapshot("plan-panel")).snapshot),
      ).toContain("Review requested");
      const activeConnection = connection;
      if (!activeConnection) throw new Error("Missing active connection");
      const { promise: terminal, resolve: terminalResolve } = Promise.withResolvers<unknown>();
      const detachNotifications = activeConnection.onFrame((frame) => {
        const envelope = parseRpcEnvelope(frame);
        if (envelope.kind === "notification" && envelope.method === "runtime.session.terminal")
          terminalResolve(envelope);
        if (envelope.kind === "notification" && envelope.method === "runtime.approval.pending")
          void (async () => {
            const peer = createRemoteProfilePeer(activeConnection);
            const approval = envelope.params as unknown as Parameters<
              typeof peer.getApprovalOffers
            >[0];
            const displayed = await peer.getApprovalOffers(approval);
            const offer = displayed.offers.find((item) => item.scope.kind === "workspace");
            if (!offer) throw new Error("Missing persistent read offer");
            await peer.decideApproval(approval, readDecision, {
              displayed,
              offerId: offer.id,
              highRiskConfirmed: offer.highRisk,
            });
          })();
      });
      try {
        expect(await route.command("change.ts", "plan-review")).toMatchObject({
          output: { status: "Model review retained (advisory, not approval)" },
        });
        const finished = await terminal;
        const lastInvocation: unknown = await calls.mock.results.at(-1)?.value;
        expect(
          finished,
          JSON.stringify({ finished, providerCalls, lastInvocation }, (key, value: unknown) =>
            key === "snapshot" ? undefined : value,
          ),
        ).toMatchObject({
          params: { status: "completed" },
        });
        const reopened = parseRpcEnvelope(
          await activeConnection.sendFrame(
            encodeRpcRequest("client.runtime.open", `attribution-${++serial}`, {}),
          ),
        );
        if (reopened.kind !== "response" || !("result" in reopened))
          throw new Error("Missing transcript snapshot");
        const reopenedSnapshot = reopened.result as unknown as PrivateRuntimeSnapshot;
        const reopenedReplay = replayEventProjection(
          new TextEncoder().encode(reopenedSnapshot.frame),
          [],
        );
        if (reopenedReplay.status !== "applied") throw new Error("Invalid runtime snapshot");
        const transcript = reopenedSnapshot.transcript;
        expect(JSON.stringify(transcript)).toContain("[Package local:sypi-plan/plan]");
        const submissionId = (finished as { params: { submissionId: string } }).params.submissionId;
        expect(
          parseRpcEnvelope(
            await activeConnection.sendFrame(
              encodeRpcRequest("client.session.usage.get", `usage-${++serial}`, {
                sessionId: reopenedReplay.projection.identity.sessionId,
                submissionId,
              }),
            ),
          ),
        ).toMatchObject({
          result: {
            status: "available",
            calls: [{ outcome: "completed" }, { outcome: "completed" }],
          },
        });
        expect(providerCalls).toBe(2);
        expect(coreRead).toMatchObject({
          status: "completed",
          operation: "read",
          text: fixtureText,
          revision: `sha256:${createHash("sha256").update(fixtureText).digest("hex")}`,
        });
        expect(readText).toBe(fixtureText);
        expect(
          JSON.stringify((await route.peer.contributionSnapshot("plan-panel")).snapshot),
        ).toContain("untrusted input reaches eval");
      } finally {
        detachNotifications();
      }
      const retainedReview = {
        paths: ["change.ts"],
        stages: ["Inspect", "Check risks"],
        result: {
          files: [{ path: "change.ts", text: fixtureText }],
          stages: ["Inspect", "Check risks"].map((stage) => ({
            stage,
            findings: [
              {
                severity: "error",
                location: "change.ts:1",
                text: `${stage}: untrusted input reaches eval`,
              },
            ],
          })),
        },
      };
      expect(await route.command()).toMatchObject({
        output: { state: { plans: [{}, { review: retainedReview }] } },
      });
      expect(
        JSON.stringify((await route.peer.contributionSnapshot("plan-panel")).snapshot),
      ).toContain("untrusted input reaches eval");
      expect(readFileSync(join(workspaceDirectory, "change.ts"), "utf8")).toBe(fixtureText);
      await close();
      route = await connect();
      expect(await route.command()).toMatchObject({
        output: {
          state: {
            stages: ["Inspect", "Check risks"],
            plans: [
              { text: "Inspect the migration before editing", completed: 1 },
              { text: "Second plan", done: true, review: retainedReview },
            ],
          },
        },
      });
      expect(await route.peer.removePlugin("local:sypi-plan", "plan", "drain", true)).toMatchObject(
        {
          status: "removed",
        },
      );
      expect(await route.peer.listPluginCommands("plan-panel")).toEqual([]);
      const reinstall = await route.peer.reviewPlugin(artifact, digest);
      await route.peer.approvePlugin(reinstall.reviewId);
      expect(await route.command()).toMatchObject({
        output: {
          state: {
            stages: ["Inspect", "Check risks"],
            plans: [{ completed: 1 }, { text: "Second plan", done: true, review: retainedReview }],
          },
        },
      });
      await route.action("previous");
      expect(
        JSON.stringify((await route.peer.contributionSnapshot("plan-panel")).snapshot),
      ).toContain("Inspect the migration before editing");
      expect(refusalCount).toBeGreaterThan(0);
      expect(existsSync(join(workspaceDirectory, "forbidden.txt"))).toBe(false);
    } finally {
      admission.mockRestore();
      effects.mockRestore();
      calls.mockRestore();
      await close();
      makePluginFixtureWritable(root);
      rmSync(root, { recursive: true, force: true });
    }
  },
);

it("packed core excludes the optional plan package", () => {
  const entries: string[] = [];
  listSync({
    file: builtArtifact(
      resolve(packageRoot, `../../.cache/package/synthryn-sypi-${version()}.tgz`),
    ),
    onEntry: (entry) => {
      entries.push(entry.path);
    },
  });
  expect(entries).toContain("package/dist/packages/runtime/src/main.js");
  // Core's provisioning plan (runtime/src/provisioning/plan.js) is unrelated to the optional package.
  expect(
    entries.filter(
      (entry) => !entry.includes("/provisioning/") && /(?:^|\/)plan(?:\/|\.js$)/u.test(entry),
    ),
  ).toEqual([]);
});
