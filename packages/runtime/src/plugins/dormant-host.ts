import type { OwnedCommandResult } from "../commands/process-runner.ts";
import type { ContributionDescriptor } from "../../../protocol/src/plugin-contribution-contract.ts";
import type { PlacedSession } from "./placement.ts";
import type { HostCore } from "./process-host-state.ts";
import { observerConnection } from "./process-host-requests.ts";
import type { ReviewedRecord } from "./reviewed-record.ts";

/** What a host that has never run stands in for its stopped worker with: the same shape as a parked one. */
export function notStartedResult(): OwnedCommandResult {
  return {
    status: "exited",
    exitCode: 0,
    signal: null,
    stdout: Buffer.alloc(0),
    stderr: Buffer.alloc(0),
    stdoutTruncated: false,
    stderrTruncated: false,
    cleanup: {
      status: "not_started",
      scope: "none",
      groupEmpty: null,
      stdioClosed: true,
      detachedDescendants: "not_certified",
      signalSent: null,
    },
  };
}

/** A transport nobody ever opened: it holds no process, and its endings never come. */
export function notStartedSession(): PlacedSession {
  return {
    pid: undefined,
    exited: new Promise(() => {}),
    completed: new Promise(() => {}),
    write: () => Promise.resolve(),
    closeInput: () => {},
    stop: () => Promise.resolve(notStartedResult()),
  };
}

/** A dormant host is ready as it stands; its parked subscriptions are what an event will wake it by. */
export function restDormant(core: HostCore): void {
  core.parking = true;
  core.readyGate.resolve();
  core.registrationGate.resolve();
}

/**
 * Publishes a reviewed package's contributions and observer subscriptions without its worker.
 * `clean`: nothing was published, so the worker may describe them itself; `frozen`: the contract
 * is already fixed, so the worker must start as a woken one and describe exactly `descriptors`.
 */
export function publishDormant(
  core: HostCore,
  record: ReviewedRecord,
): "published" | "clean" | "frozen" {
  const { contributions, generations, events, contributionMode, instance } = core.input;
  if (!contributions || !generations || !events || !contributionMode) return "clean";
  const { registry } = contributions;
  const { instanceId, generation, package: pkg } = instance;
  const owner = { instanceId, generation, package: pkg };
  const described = registry.describe(owner, record.descriptors, {
    instanceId,
    expectedRegistryRevision: registry.revision,
    mutations: record.descriptors.map((descriptor) => ({ kind: "add", descriptor })),
  });
  if (described.status !== "described") return "clean";
  try {
    generations.freeze(instance, record.descriptors);
  } catch {
    registry.detachOwner(owner);
    return "clean";
  }
  core.contributionMode = contributionMode;
  try {
    for (const id of record.subscriptions) {
      const index = record.descriptors.findIndex(
        (descriptor: ContributionDescriptor) => descriptor.contributionId === id,
      );
      const result = described.results[index];
      const retained =
        result &&
        registry.retainMetadata(owner, {
          registrationId: result.registrationId,
          expectedRevision: result.revision,
        });
      const subscription = retained ? registry.readRetainedMetadata(owner, retained) : undefined;
      if (retained) registry.releaseMetadata(owner, retained);
      if (!subscription) throw new Error("subscription is not registered");
      events.subscribe(observerConnection(core, subscription), subscription);
    }
  } catch {
    events.closeConnection(instanceId, "disposed");
    registry.detachOwner(owner);
    return "frozen";
  }
  return "published";
}
