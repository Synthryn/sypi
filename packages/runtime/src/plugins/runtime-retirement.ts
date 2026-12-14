import type { PluginRuntimeContext } from "./runtime-context.ts";
import type { GraphRevision } from "./install-receipts.ts";

/** Stops hosts of generations no binding selects, and discards candidate generations that failed. */
export function createRetirement(ctx: PluginRuntimeContext) {
  const { generations, hosts, retirements, retirementFailures, presentation, events, dispatcher } =
    ctx;
  const { removal, retainedWriterPackages, endedHosts, hostsProfile } = ctx;
  const settleDrainedRetirements = () =>
    Promise.all(
      [...retirements.entries()]
        .filter(([generation]) =>
          [...hosts.values()]
            .filter(
              ({ instance }) =>
                instance.generation === generation && !generations.selects(instance),
            )
            .every(({ instance }) =>
              generations.instanceDrained(instance.instanceId, [...hosts.keys()]),
            ),
        )
        .map(([, retirement]) => retirement),
    );
  const retireObsolete = () => {
    presentation.retire();
    const selected = new Set(
      generations.current().bindings.map(({ instance }) => instance.instanceId),
    );
    for (const { instance } of hosts.values()) {
      const generation = instance.generation;
      // A candidate generation's hosts belong to its activation, which discards them if it fails.
      if (
        selected.has(instance.instanceId) ||
        retirements.has(generation) ||
        generations.isPrepared(generation)
      )
        continue;
      const targets = [...hosts.values()].filter(
        (target) =>
          target.instance.generation === generation && !selected.has(target.instance.instanceId),
      );
      for (const target of targets) events.withdrawConnection(target.instance.instanceId);
      const retirement = (async () => {
        const settled = await Promise.allSettled(
          targets.map((target) => dispatcher.settleLoops(target.instance.instanceId, false)),
        );
        // A child whose retirement is uncertain keeps its host up; the queue already reports the
        // child as unknown, and a later retirement tries again.
        if (settled.some(({ status }) => status === "rejected")) {
          retirements.delete(generation);
          return;
        }
        await Promise.all(
          targets.map((target) => events.settleConnection(target.instance.instanceId)),
        );
        await Promise.all(
          targets.map((target) =>
            generations.whenInstanceDrained(target.instance.instanceId, [...hosts.keys()]),
          ),
        );
        const failures: string[] = [];
        await Promise.all(
          targets.map(async (target) => {
            const { instance: retiredInstance } = target;
            try {
              const result = await target.host.shutdown("drained");
              if (!["complete", "not_started"].includes(result.cleanup.status))
                throw new Error(`obsolete host cleanup ${result.cleanup.status}`);
              retirementFailures.delete(retiredInstance.instanceId);
              hosts.delete(retiredInstance.instanceId);
              dispatcher.unbind(retiredInstance.instanceId);
              removal.unbind(retiredInstance.instanceId);
            } catch (error) {
              const failure = `${retiredInstance.package.origin}/${retiredInstance.package.id} ${retiredInstance.instanceId} generation ${retiredInstance.generation}: ${String(error)}`;
              retirementFailures.set(retiredInstance.instanceId, {
                instance: retiredInstance,
                failure,
              });
              failures.push(failure);
            }
          }),
        );
        if (failures.length) throw new Error(failures.join("; "));
        if (
          ![...hosts.values()].some((target) => target.instance.generation === generation) &&
          generations.drainStatus(generation).drained
        )
          generations.retire(generation);
        retirements.delete(generation);
        retireObsolete();
      })();
      retirements.set(generation, retirement);
      // Keep failed retirement observable at close without an unhandled rejection.
      void retirement.catch(() => {});
    }
  };
  /**
   * A package with one state writer cannot start for the session now in use while the host of the
   * session just left still holds that state, and the selected generation keeps the old host until
   * the new one is committed. Stopping the idle profile's host first frees the state at once; the
   * generation's own retirement removes it from the books later (stopping again is a no-op).
   */
  const retireIdleWriters = async (graph: GraphRevision) => {
    const idle = [...hosts.values()].filter(({ host, instance, folder }) => {
      const manifest = graph.packages.find(
        ({ review }) => review.sha256 === instance.package.digest,
      )?.review.manifest;
      return (
        !endedHosts.has(host) &&
        generations.selects(instance) &&
        manifest?.state.concurrentGenerationWrites === false &&
        !hostsProfile(manifest, folder.identity, instance.profileId)
      );
    });
    await Promise.allSettled(idle.map(({ host }) => host.shutdown("drained")));
  };
  const discard = async (graph: GraphRevision, created?: ReadonlySet<string>) => {
    retainedWriterPackages.delete(graph.revision);
    const targets = [...hosts.values()].filter(
      ({ instance }) =>
        instance.generation === graph.revision && (!created || created.has(instance.instanceId)),
    );
    for (const { host } of targets) host.fence();
    const results = await Promise.allSettled(
      targets.map(async ({ host, instance }) => {
        try {
          const result = await host.shutdown("failed");
          if (!["complete", "not_started"].includes(result.cleanup.status))
            throw new Error(`candidate host cleanup ${result.cleanup.status}`);
          hosts.delete(instance.instanceId);
          dispatcher.unbind(instance.instanceId);
          removal.unbind(instance.instanceId);
        } catch (error) {
          retirementFailures.set(instance.instanceId, { instance, failure: String(error) });
          throw error;
        }
      }),
    );
    generations.discard(graph.revision);
    const failures = results.flatMap((result) =>
      result.status === "rejected" ? [result.reason] : [],
    );
    if (failures.length) throw new AggregateError(failures, "candidate cleanup incomplete");
  };
  return { settleDrainedRetirements, retireObsolete, retireIdleWriters, discard };
}
