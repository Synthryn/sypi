import { expect, it } from "vitest";
import { ProfileDraftCatalog } from "../../../../packages/runtime/src/profiles/drafts.ts";
import {
  PluginEventPublisher,
  type CommittedPluginEvent,
  type ObserverConnection,
} from "../../../../packages/runtime/src/plugins/hooks.ts";
import type { ContributionRecord } from "../../../../packages/runtime/src/plugins/contribution-registry.ts";
import { resolvePluginExecutionOrder } from "../../../../packages/runtime/src/profiles/plugin-order.ts";

it("profile order inherits and changes only new admissions while observers retain captured order", async () => {
  const first = { origin: "fixture", packageId: "first" };
  const second = { origin: "fixture", packageId: "second" };
  const catalog = new ProfileDraftCatalog({
    profiles: new Map([
      [
        "parent",
        {
          status: "available",
          definition: {
            id: "parent",
            displayName: "Parent",
            revision: "1",
            sections: { pluginConfiguration: { local: { hostExecutionOrder: [second, first] } } },
          },
        },
      ],
      [
        "child",
        {
          status: "available",
          definition: {
            id: "child",
            displayName: "Child",
            revision: "1",
            sections: {
              pluginConfiguration: {
                source: { kind: "follow", profileId: "parent", section: "pluginConfiguration" },
              },
            },
          },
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
  const admitted = catalog.admit("runner", "child");
  if (admitted.status !== "admitted") throw new Error("missing admission");
  catalog.openDraft("editor", "parent");
  catalog.updateDraft("editor", "parent", {
    pluginConfiguration: { local: { hostExecutionOrder: [first, second] } },
  });
  const beforeSave = catalog.admit("other", "child");
  expect(
    beforeSave.status === "admitted" &&
      beforeSave.snapshot.profile.sections.pluginConfiguration.values["hostExecutionOrder"],
  ).toEqual([second, first]);
  expect(catalog.saveDraft("editor", "parent").status).toBe("saved");
  const next = catalog.admit("runner", "child");
  if (next.status !== "admitted") throw new Error("missing next admission");
  expect(next.snapshot.profile.sections.pluginConfiguration.values["hostExecutionOrder"]).toEqual([
    first,
    second,
  ]);
  expect(
    admitted.snapshot.profile.sections.pluginConfiguration.values["hostExecutionOrder"],
  ).toEqual([second, first]);

  const publisher = new PluginEventPublisher();
  const seen: string[] = [];
  let complete!: () => void;
  const completed = new Promise<void>((resolve) => {
    complete = resolve;
  });
  let enter!: () => void;
  const entered = new Promise<void>((resolve) => {
    enter = resolve;
  });
  let release!: () => void;
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  const records: ContributionRecord[] = [];
  for (const packageId of ["first", "second"]) {
    const instance = {
      runtimeId: "runtime",
      instanceId: packageId,
      profileId: "child",
      configRevision: "config",
      generation: "generation",
      stateNamespace: packageId,
      package: {
        origin: "fixture",
        id: packageId,
        digest: "digest",
        version: { major: 1, minor: 0, patch: 0 },
      },
    };
    const record: ContributionRecord = {
      key: { origin: "fixture", packageId, contributionId: "closed", generation: "generation" },
      package: instance.package,
      registrationId: packageId,
      revision: "1",
      state: "eligible",
      descriptor: {
        kind: "session-event",
        contributionId: "closed",
        phase: "session.closed",
        handler: { id: "observe", inputContract: "observer-v1", outputContract: "observed-v1" },
      },
    };
    records.push(record);
    const connection: ObserverConnection = {
      instance,
      queueEvents: 4,
      eligible: () => true,
      belongsTo: (graphRevision) => graphRevision === instance.generation,
      associated: () => true,
      reserve: () => {},
      release: () => {},
      cancel: () => {},
      fence: () => {},
      closed: () => {},
      observe: async (params) => {
        seen.push(`${params.event.eventId}:${packageId}`);
        if (seen.length === 1) {
          enter();
          await released;
        }
        if (seen.length === 4) complete();
        return {
          status: "observed",
          instanceId: instance.instanceId,
          observationId: params.observationId,
        };
      },
    };
    publisher.subscribe(connection, record);
  }
  const event = (eventId: string, snapshot: typeof admitted.snapshot): CommittedPluginEvent => ({
    origin: {
      profileId: admitted.snapshot.profile.profileId,
      configRevision: "config",
      submissionId: eventId,
    },
    admittedConfig: JSON.parse(JSON.stringify(snapshot)),
    event: {
      phase: "session.closed",
      eventId,
      revision: "1",
      outcome: "completed",
      relatedId: null,
      subject: { kind: "none" },
      context: {
        kind: "session",
        runtimeId: "runtime",
        historyId: "history",
        sessionId: "session",
      },
    },
  });
  publisher.publish(event("old", admitted.snapshot));
  await entered;
  publisher.publish(event("new", next.snapshot));
  expect(seen).toEqual(["old:second"]);
  release();
  await completed;
  expect(seen).toEqual(["old:second", "old:first", "new:first", "new:second"]);
  expect(
    resolvePluginExecutionOrder(
      [second, second, { origin: "fixture", packageId: "gone" }],
      records,
    ),
  ).toEqual({
    order: [second, first],
    conflicts: ["Duplicate order entry: fixture/second", "Unavailable plugin: fixture/gone"],
  });
});
