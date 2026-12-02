import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { portableContributionMode as mode } from "../../../../packages/protocol/src/plugin-contribution-contract.ts";
import type { ContributionRecord } from "../../../../packages/protocol/src/plugin-contribution-snapshot.ts";
import { ContributionRegistry } from "../../../../packages/runtime/src/plugins/contribution-registry.ts";
import { PluginCommandDispatcher } from "../../../../packages/runtime/src/plugins/dispatch.ts";
import type {
  PluginPresentationBackend,
  PresentationDelivery,
} from "../../../../packages/runtime/src/plugins/dispatch-presentation.ts";
import { PluginGenerationRegistry } from "../../../../packages/runtime/src/plugins/generations.ts";
import { PluginEventPublisher } from "../../../../packages/runtime/src/plugins/hooks.ts";
import {
  startPrivateRuntimeApplication,
  type PrivateRuntimeApplication,
} from "../../../../packages/runtime/src/service/application.ts";
import { startWakeHost } from "../../../../packages/runtime/src/wake/host.ts";
import { openWakeViews } from "../../../../packages/runtime/src/wake/views.ts";

const command = {
  key: { origin: "fixture", packageId: "scheduler", contributionId: "schedule", generation: "g" },
  package: {
    origin: "fixture",
    id: "scheduler",
    digest: `sha256:${"a".repeat(64)}`,
    version: { major: 1, minor: 0, patch: 0 },
  },
  registrationId: "scheduler-schedule",
  revision: "1",
  state: "eligible",
  descriptor: {
    kind: "command",
    contributionId: "schedule",
    name: "schedule",
    description: "Schedule",
    placement: { surface: "command-palette", position: 0 },
    handler: { id: "schedule", inputContract: "json-v1", outputContract: "json-v1" },
  },
} as unknown as ContributionRecord;

const roots: string[] = [];
const apps: PrivateRuntimeApplication[] = [];
afterEach(async () => {
  for (const app of apps.splice(0)) await app.close();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

/** A runtime with one scheduler-like package whose published view the test controls. */
async function runtimeWithPackage() {
  const root = realpathSync(mkdtempSync(join(realpathSync(tmpdir()), "sypi-wake-")));
  roots.push(root);
  const stateDirectory = join(root, "state");
  const workspaceDirectory = join(root, "workspace");
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(workspaceDirectory);
  const generations = new PluginGenerationRegistry();
  const graph = { revision: "wake-generation", packages: [] };
  generations.commit(graph, [], () => graph);
  const registry = new ContributionRegistry("wake", mode);
  const dispatcher = new PluginCommandDispatcher(registry, generations);
  vi.spyOn(dispatcher, "discover").mockReturnValue([command] as never);
  const ran: unknown[] = [];
  vi.spyOn(dispatcher, "invoke").mockImplementation((_reference, input) => {
    ran.push(input);
    return {
      operationId: "operation",
      invocationId: `invocation-${ran.length}`,
      status: "admitted",
      completed: Promise.resolve({
        instanceId: "instance",
        invocationId: "invocation",
        status: "completed",
        output: null,
      }),
    } as never;
  });
  let deliveries: readonly PresentationDelivery[] = [];
  const listeners = new Set<() => void>();
  const presentation = {
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    subscribeDelivery: () => () => undefined,
    snapshot: () => deliveries,
  } as unknown as PluginPresentationBackend;
  const app = await startPrivateRuntimeApplication({
    stateDirectory,
    workspaceDirectory,
    pluginRoute: {
      dispatcher,
      events: new PluginEventPublisher(),
      contributions: { mode, presentation },
      authenticateAttachment: () => true,
      permissions: () => [],
    },
  });
  apps.push(app);
  const session = app.openWakeSession();
  /** The package publishes its view, asking to be woken at `at` (or at no time). */
  const publish = (at: number | undefined, id: string) => {
    const identity = session.identity();
    deliveries = [
      {
        deliveryId: id,
        registrationId: "scheduler-view",
        revision: id,
        occurrence: { identity, instance: { profileId: session.profileId() } },
        delivery: {
          kind: "panel",
          view: {
            target: { identity, operationId: "operation" },
            execution: {
              profileId: session.profileId(),
              configRevision: "config",
              generation: "g",
              runId: "run",
            },
            scope: {
              pluginId: "scheduler",
              pluginGeneration: "g",
              viewId: "scheduler",
              viewRevision: id,
            },
            requiredInteractions: ["text", "group"],
            fallback: { kind: "text", text: "schedules" },
            root: {
              kind: "group",
              nodeId: "root",
              label: "Schedules",
              children:
                at === undefined
                  ? []
                  : [{ kind: "text", nodeId: `wake:${at}:schedule`, text: "fire" }],
            },
          },
        },
      },
    ] as unknown as PresentationDelivery[];
    for (const listener of listeners) listener();
  };
  return { root, session, publish, ran };
}

const settled = (check: () => boolean) =>
  vi.waitFor(() => expect(check()).toBe(true), { timeout: 5000 });

it("fires a wake in the runtime with no client attached, then keeps no timer", async () => {
  const { root, session, publish, ran } = await runtimeWithPackage();
  const views = await openWakeViews(session);
  const file = join(root, "state", "wakes.json");
  const stop = startWakeHost({ views, file });
  // Nothing attached to the runtime but its own wake session: no client socket is open.
  // A real platform timer: a few milliseconds is enough, and the runtime has no client to wait for.
  publish(Date.now() + 150, "d1");
  await settled(() => ran.length === 1);
  expect(ran).toEqual([{ text: "fire" }]);
  expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({});
  stop();
  await views.close();
});

it("fires a wake that was due while the runtime was down, once, after a restart", async () => {
  const { root, session, publish, ran } = await runtimeWithPackage();
  const file = join(root, "state", "wakes.json");
  writeFileSync(
    file,
    JSON.stringify({
      [JSON.stringify(["scheduler", "scheduler"])]: {
        at: Date.now() - 3_600_000,
        command: "schedule",
        text: "fire",
      },
    }),
  );
  const views = await openWakeViews(session);
  const late: string[] = [];
  const stop = startWakeHost({ views, file, onLate: (id, name) => late.push(`${id}/${name}`) });
  // The package is not heard from yet: the held wake runs as soon as its command is offered.
  await settled(() => ran.length === 1);
  expect(late).toEqual(["scheduler/schedule"]);
  expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({});
  publish(undefined, "d2");
  expect(ran).toHaveLength(1);
  stop();
  await views.close();
});
