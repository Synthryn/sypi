import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { eventually } from "../../../helpers/eventually.ts";
import { connectPrivateLocalService } from "../../../../packages/client/src/local-connection.ts";
import { createPluginClient } from "../../../../packages/client/src/plugin-client.ts";
import { replayEventProjection } from "../../../../packages/protocol/src/event-projection.ts";
import type { PublicResult } from "../../../../packages/protocol/src/public-session-methods.ts";
import { startPrivateRuntimeApplication } from "../../../../packages/runtime/src/service/application.ts";
import type { PrivateRuntimeSnapshot } from "../../../../packages/runtime/src/service/application/types.ts";
import {
  encodeRpcRequest,
  parseRpcEnvelope,
} from "../../../../packages/protocol/src/rpc-envelope.ts";
import type { PluginHostInstance } from "../../../../packages/protocol/src/plugin-host-contract.ts";
import { portableContributionMode } from "../../../../packages/protocol/src/plugin-contribution-contract.ts";
import type { PluginCommandDispatcher } from "../../../../packages/runtime/src/plugins/dispatch.ts";
import type {
  PluginPresentationBackend,
  PresentationDelivery,
} from "../../../../packages/runtime/src/plugins/dispatch-presentation.ts";
import { ProcessPluginHost } from "../../../../packages/runtime/src/plugins/process-host.ts";
import { AttachmentContributions } from "../../../../packages/runtime/src/service/plugin-contributions.ts";
import { makePluginFixtureWritable } from "../../../helpers/plugin-activation.ts";
import { managedFixture } from "../../../helpers/plugin-management-fixture.ts";

const identity = { runtimeId: "runtime", historyId: "history", sessionId: "session" };
// The instance a host runs is private to it; the idle test reaches its internals the same way.
const instanceOf = (host: ProcessPluginHost) =>
  (host as unknown as { input: { instance: PluginHostInstance } }).input.instance;
const noop = (): void => undefined;
// A host's own awake clock; a raw clock jump would count as a runtime freeze and be left out.
const clockOf = (host: ProcessPluginHost) =>
  (host as unknown as { clock: { now: () => number } }).clock;
// A jump also runs out the few seconds the worker has for an open request, so none may be waiting.
const settled = (host: ProcessPluginHost) =>
  eventually(() =>
    expect(
      (host as unknown as { live: { model: { hasLiveDeadlines: boolean } } }).live.model
        .hasLiveDeadlines,
    ).toBe(false),
  );

it("an open panel keeps the host from parking; closing it lets the host park", async () => {
  const hosts: ProcessPluginHost[] = [];
  const real = ProcessPluginHost.start.bind(ProcessPluginHost);
  // The shortest setting is a minute; the hosts' awake clocks skip it instead of the test waiting.
  let skipped = 0;
  const started = vi.spyOn(ProcessPluginHost, "start").mockImplementation(async (input) => {
    const host = await real(input);
    const clock = clockOf(host);
    const awake = clock.now.bind(clock);
    vi.spyOn(clock, "now").mockImplementation(() => awake() + skipped);
    hosts.push(host);
    return host;
  });
  const holds = vi.spyOn(AttachmentContributions.prototype, "holdsInstance");
  try {
    await managedFixture(async ({ artifactPath, sha256, workspace }) => {
      const state = mkdtempSync(join(realpathSync(tmpdir()), "sypi-hold-"));
      try {
        const app = await startPrivateRuntimeApplication({
          stateDirectory: state,
          workspaceDirectory: workspace,
        });
        const connection = await connectPrivateLocalService({
          socketPath: app.socketPath,
          credentialPath: app.credentialPaths.user,
        });
        const plugins = createPluginClient(connection, portableContributionMode);
        const replacements: PublicResult<"client.contributions.snapshot">[] = [];
        let detach: (() => Promise<void>) | undefined;
        try {
          const opened = parseRpcEnvelope(
            await connection.sendFrame(encodeRpcRequest("client.runtime.open", "open", {})),
          );
          if (opened.kind !== "response" || !("result" in opened)) throw new Error("open failed");
          const snapshot = opened.result as unknown as PrivateRuntimeSnapshot;
          const profileId = snapshot.profile.id;
          const replay = replayEventProjection(new TextEncoder().encode(snapshot.frame), []);
          if (replay.status !== "applied") throw new Error("snapshot invalid");
          expect(
            parseRpcEnvelope(
              await connection.sendFrame(
                encodeRpcRequest("client.runtime.policy.set", "policy", {
                  resumeJitterSeconds: 15,
                  redaction: { transcript: true, log: true, patterns: [], secretFiles: [] },
                  plugins: { idleStopMinutes: 1 },
                }),
              ),
            ),
          ).toMatchObject({ result: { invalidPatterns: [] } });
          detach = await plugins.subscribeContributions(
            { attachmentId: "attachment", identity: replay.projection.identity, afterCursor: "0" },
            (replacement) => replacements.push(replacement),
            () => undefined,
          );
          await plugins.approvePlugin((await plugins.reviewPlugin(artifactPath, sha256)).reviewId);
          await eventually(() =>
            expect(
              replacements.at(-1)?.snapshot.records.some((r) => r.descriptor.kind === "command"),
            ).toBe(true),
          );
          const latest = replacements.at(-1);
          const record = latest?.snapshot.records.find((r) => r.descriptor.kind === "command");
          const host = hosts.find((item) => instanceOf(item).profileId === profileId);
          if (!latest || !record || !host) throw new Error("managed plugin did not start");
          // The package's command publishes its view as a panel in this session.
          expect(
            await plugins.invokePluginCommand({
              attachmentId: "attachment",
              command: { registrationId: record.registrationId, expectedRevision: record.revision },
              profileId,
              expectedConfigRevision: latest.snapshot.configRevision,
              submissionId: "open-panel",
              arguments: { publishPanel: true },
            }),
          ).toMatchObject({ status: "admitted" });
          await eventually(() =>
            expect(
              replacements
                .at(-1)
                ?.snapshot.deliveries.some(({ delivery }) => delivery.kind === "panel"),
            ).toBe(true),
          );

          await settled(host);
          // The next quiet check finds the minute gone but the panel holding the host.
          skipped += 61_000;
          holds.mockClear();
          await eventually(() => expect(holds).toHaveBeenCalledWith(instanceOf(host).instanceId));
          expect(host.isParked).toBe(false);

          await detach();
          detach = undefined;
          // The first jump made the host ping its worker.
          await settled(host);
          skipped += 61_000;
          await eventually(() => expect(host.isParked).toBe(true));
        } finally {
          await detach?.();
          await connection.close();
          await app.close();
        }
      } finally {
        makePluginFixtureWritable(state);
        rmSync(state, { recursive: true, force: true });
      }
    });
  } finally {
    started.mockRestore();
    holds.mockRestore();
  }
});

const instanceNamed = (instanceId: string) => ({ instanceId, profileId: "profile" });
const item = (kind: "panel" | "notification", instanceId: string) =>
  ({
    deliveryId: `${kind}-${instanceId}`,
    registrationId: "registration",
    occurrence: { identity, instance: instanceNamed(instanceId) },
    delivery:
      kind === "panel"
        ? {
            kind,
            view: {
              target: { identity, operationId: "operation" },
              execution: {
                profileId: "profile",
                configRevision: "config",
                generation: "generation",
                runId: "run",
              },
              scope: {
                pluginId: "demo",
                pluginGeneration: "generation",
                viewId: "view",
                viewRevision: "r",
              },
              requiredInteractions: ["text"],
              fallback: { kind: "text", text: "panel" },
              root: { kind: "text", nodeId: "body", text: "body" },
            },
          }
        : {
            kind,
            target: { identity, operationId: "operation" },
            execution: {
              profileId: "profile",
              configRevision: "config",
              generation: "generation",
              runId: "run",
            },
            key: {
              origin: "local:demo",
              packageId: "demo",
              contributionId: "notice",
              generation: "generation",
            },
            severity: "info",
            text: "done",
          },
  }) as unknown as PresentationDelivery;

function attached(deliveries: PresentationDelivery[], subscribe: boolean) {
  const dispatcher = {
    registry: { revision: "registry", subscribe: () => noop, discover: () => [] },
    discover: () => [],
  } as unknown as PluginCommandDispatcher;
  const presentation = {
    subscribe: () => noop,
    subscribeDelivery: () => noop,
    snapshot: () => deliveries,
  } as unknown as PluginPresentationBackend;
  const joiner = new AttachmentContributions(
    dispatcher,
    presentation,
    portableContributionMode,
    () => "config",
  );
  joiner.attach("connection", "attachment", identity, "profile", () => true);
  joiner.snapshot("connection", "attachment");
  if (subscribe) joiner.subscribe("connection", "attachment");
  return joiner;
}

it("holds only the instance whose panel a subscribed attachment shows", () => {
  const panel = attached([item("panel", "a"), item("notification", "b")], true);
  expect(panel.holdsInstance("a")).toBe(true);
  // A notification is not a panel; another instance is not held at all.
  expect(panel.holdsInstance("b")).toBe(false);
  expect(panel.holdsInstance("c")).toBe(false);
  // An attachment nobody is subscribed to shows nothing a client needs.
  expect(attached([item("panel", "a")], false).holdsInstance("a")).toBe(false);
});
