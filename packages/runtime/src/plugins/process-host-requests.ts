import { PluginRefusal } from "./refusal.ts";
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { ObserverConnection } from "./hooks.ts";
import type { ContributionRecord } from "./contribution-registry.ts";
import type { HostCore } from "./process-host-state.ts";
import {
  type PluginHostRequest,
  type PluginHostHandler,
} from "../../../protocol/src/plugin-host-contract.ts";
import { effectResultJson, isPluginHostJson } from "../../../protocol/src/plugin-host-guards.ts";
import { EffectRefusal } from "./effects.ts";
import {
  negotiateContributions,
  fitsContributionEnvelope,
} from "../../../protocol/src/plugin-contribution-validation.ts";
import type { ContributionDescriptor } from "../../../protocol/src/plugin-contribution-contract.ts";

/** One hold covers one child, listener or state that must live; as many as a worker's open actions. */
const MAX_HOLDS = 128;

/** One handler per id; a clash of contracts is refused. */
export function reviewedHandlers(
  descriptors: readonly ContributionDescriptor[],
): Map<string, PluginHostHandler> {
  const handlers = new Map<string, PluginHostHandler>();
  for (const descriptor of descriptors) {
    const discovered =
      descriptor.kind === "provider"
        ? [descriptor.prepare, descriptor.complete]
        : descriptor.kind === "tool" && descriptor.preview
          ? [descriptor.handler, descriptor.preview]
          : "handler" in descriptor
            ? [descriptor.handler]
            : "actionHandler" in descriptor && descriptor.actionHandler
              ? [descriptor.actionHandler]
              : [];
    for (const handler of discovered) {
      const previous = handlers.get(handler.id);
      if (
        previous &&
        (previous.inputContract !== handler.inputContract ||
          previous.outputContract !== handler.outputContract)
      )
        throw new EffectRefusal("undeclared-contribution");
      handlers.set(handler.id, handler);
    }
  }
  return handlers;
}

export function registerHandlers(host: HostCore, handlers: Map<string, PluginHostHandler>): void {
  for (const handler of handlers.values()) {
    const validators = { input: isPluginHostJson, output: effectResultJson };
    host.model.registerHandlerModel(handler, validators);
    host.handlerValidators.set(handler.id, validators);
  }
}

const contributionKeys = (items: readonly ContributionDescriptor[]) =>
  items.map((item) => JSON.stringify(item)).sort();

/** A woken package must describe exactly the contributions it was reviewed with. */
function sameContributions(
  reviewed: readonly ContributionDescriptor[],
  mutations: readonly { readonly kind: string; readonly descriptor?: ContributionDescriptor }[],
): boolean {
  const described = mutations.flatMap((mutation) =>
    mutation.kind === "add" && mutation.descriptor ? [mutation.descriptor] : [],
  );
  return (
    described.length === mutations.length &&
    isDeepStrictEqual(contributionKeys(described), contributionKeys(reviewed))
  );
}

export function observerConnection(
  host: HostCore,
  subscriptionRecord: ContributionRecord,
): ObserverConnection {
  const contributions = host.input.contributions;
  const mode = host.contributionMode;
  if (!contributions || !mode) throw new EffectRefusal("unavailable");
  const { generation } = host.input.instance;
  return {
    instance: host.input.instance,
    queueEvents: mode.limits.queueEvents,
    eligible: (record) => contributions.eligible(record),
    belongsTo: (graphRevision) =>
      host.input.generations?.belongsTo(host.input.instance, graphRevision) ?? false,
    prepared: () => host.input.generations?.isPrepared(generation) ?? false,
    associated: (history, session) => contributions.associated(history, session),
    retain: () => {
      const lease = host.input.generations?.acquire(
        host.input.instance.generation,
        "callback",
        subscriptionRecord.registrationId,
      );
      return () => lease?.release();
    },
    observe: (params, admittedConfig) => host.ops.observe(params, admittedConfig),
    cancel: (id, reason) => host.ops.cancelObservation(id, reason),
    wake: () => host.ops.wake(),
    parking: host.parking,
    fence: (id) => {
      for (const [key, occurrence] of host.occurrences)
        if (occurrence.subscriptionId === id) host.ops.closeOccurrence(key);
    },
    closed: (params) =>
      host.ops.write({
        jsonrpc: "2.0",
        method: "host.events.closed",
        params,
      }),
    reserve: (id, bytes) =>
      host.input.ledger.allocate(
        host.input.instance.instanceId,
        `observer:${id}`,
        "observer",
        bytes,
      ),
    release: (id) =>
      host.input.ledger.releaseAllocation(host.input.instance.instanceId, `observer:${id}`),
  };
}

export async function answerHostRequest(host: HostCore, request: PluginHostRequest): Promise<void> {
  const control =
    request.method === "host.effect.cancel" ||
    request.method === "host.events.unsubscribe" ||
    request.method === "host.keepAlive.release";
  const awaits =
    request.method === "host.effect.execute" &&
    host.input.effects?.awaitsChild(request.params) === true;
  let admitted = false;
  try {
    admitted = host.model.admitPeerRequest(request.id, control, awaits);
    if (!admitted) throw new EffectRefusal("limit-exceeded");
    // A worker told to park may still be making its startup subscriptions; those are kept.
    const keepable = request.method === "host.events.subscribe";
    if (!control && (host.fenced || (host.parking && !keepable)))
      throw new EffectRefusal("stale-instance");
    if (
      !("instanceId" in request.params) ||
      request.params.instanceId !== host.input.instance.instanceId
    )
      throw new EffectRefusal("stale-instance");
    const ledger = host.input.effects;
    let result;
    if (request.method === "host.configuration.read") {
      if (!ledger) throw new EffectRefusal("unavailable");
      result = ledger.readConfiguration(request.params);
    } else if (request.method === "host.effect.admit") {
      if (!ledger) throw new EffectRefusal("unavailable");
      result = ledger.admit(request.params);
    } else if (request.method === "host.effect.execute") {
      if (!ledger) throw new EffectRefusal("unavailable");
      result = await ledger.execute(request.params);
    } else if (request.method === "host.effect.cancel") {
      if (!ledger) throw new EffectRefusal("unavailable");
      result = ledger.cancel(request.params);
    } else if (request.method === "host.contributions.negotiate") {
      if (!host.input.contributionMode || !host.input.contributions || host.contributionMode)
        throw new EffectRefusal("unavailable");
      const negotiation = negotiateContributions(
        request.params.handshake,
        host.input.contributionMode,
        "plugin",
      );
      if (negotiation.status === "selected") {
        host.model.setContributionMode(negotiation.mode);
        host.contributionMode = negotiation.mode;
      }
      result = { instanceId: host.input.instance.instanceId, negotiation };
    } else if (request.method === "host.contributions.describe") {
      if (!host.contributionMode || !host.input.contributions)
        throw new EffectRefusal("unavailable");
      if (!fitsContributionEnvelope(request, host.contributionMode))
        throw new EffectRefusal("limit-exceeded");
      const { instanceId, generation, package: pkg } = host.input.instance;
      if (!host.input.generations) throw new EffectRefusal("undeclared-contribution");
      if (!host.input.contributions.reviewed && host.reviewed.length === 0) {
        const descriptors = request.params.mutations.map((mutation) => {
          if (mutation.kind !== "add") throw new EffectRefusal("undeclared-contribution");
          return mutation.descriptor;
        });
        host.input.generations.freeze(host.input.instance, descriptors);
        registerHandlers(host, reviewedHandlers(descriptors));
        host.reviewed = structuredClone(descriptors);
        host.input.recorder?.described(host.reviewed);
      }
      const changed = () => {
        if (host.resumed) {
          host.input.recorder?.invalidate();
          host.registrationGate.reject(
            new Error("its contributions changed since they were reviewed"),
          );
        }
        return new EffectRefusal("undeclared-contribution");
      };
      if (host.resumed && !sameContributions(host.reviewed, request.params.mutations))
        throw changed();
      if (
        !host.reviewed.every((descriptor) =>
          host.input.generations?.declares(host.input.instance, descriptor),
        )
      )
        throw changed();
      const { registry } = host.input.contributions;
      // A worker knows the registry only by the revision it was started with; other plugins'
      // changes since then do not conflict with its first description of its own contributions.
      const params =
        request.params.expectedRegistryRevision === host.launchRevision
          ? { ...request.params, expectedRegistryRevision: registry.revision }
          : request.params;
      host.launchRevision = undefined;
      result = registry.describe({ instanceId, generation, package: pkg }, host.reviewed, params);
      if (result.status !== "described") throw changed();
      host.registrationGate.resolve();
    } else if (request.method === "host.events.subscribe") {
      const contributions = host.input.contributions;
      if (!contributions || !host.input.events || !host.contributionMode)
        throw new EffectRefusal("unavailable");
      const { instanceId, generation, package: pkg } = host.input.instance;
      const owner = { instanceId, generation, package: pkg };
      const reference = {
        registrationId: request.params.registrationId,
        expectedRevision: request.params.expectedRevision,
      };
      const retained = contributions.registry.retainMetadata(owner, reference);
      if (!retained) throw new EffectRefusal("undeclared-contribution");
      const subscriptionRecord = contributions.registry.readRetainedMetadata(owner, retained);
      contributions.registry.releaseMetadata(owner, retained);
      if (!subscriptionRecord) throw new EffectRefusal("undeclared-contribution");
      if (!host.input.generations?.declares(host.input.instance, subscriptionRecord.descriptor))
        throw new EffectRefusal("undeclared-contribution");
      result = host.input.events.subscribe(
        observerConnection(host, subscriptionRecord),
        subscriptionRecord,
      );
      host.input.recorder?.subscribed(subscriptionRecord.descriptor.contributionId);
    } else if (request.method === "host.events.unsubscribe") {
      if (!host.input.events) throw new EffectRefusal("unavailable");
      result = host.input.events.unsubscribe(
        host.input.instance.instanceId,
        request.params.subscriptionId,
      );
    } else if (request.method === "host.keepAlive") {
      if (host.holds.size >= MAX_HOLDS) throw new EffectRefusal("limit-exceeded");
      const holdId = randomUUID();
      host.holds.set(holdId, request.params.reason);
      result = { instanceId: host.input.instance.instanceId, holdId };
    } else if (request.method === "host.keepAlive.release") {
      const status: "released" | "already-released" = host.holds.delete(request.params.holdId)
        ? "released"
        : "already-released";
      result = {
        instanceId: host.input.instance.instanceId,
        holdId: request.params.holdId,
        status,
      };
    } else throw new EffectRefusal("unavailable");
    if (!host.failed) host.ops.write({ jsonrpc: "2.0", id: request.id, result }, request.method);
  } catch (error) {
    // Ends the start with the reason; the plugin exiting over the reply below would name none.
    if (error instanceof PluginRefusal) host.registrationGate.reject(error);
    if (!host.failed)
      host.ops.write(
        {
          jsonrpc: "2.0",
          id: request.id,
          error: {
            code: -32000,
            message: error instanceof EffectRefusal ? error.message : "unavailable",
            data: {
              kind: error instanceof EffectRefusal ? error.kind : "unavailable",
            },
          },
        },
        request.method,
      );
  } finally {
    if (admitted) host.model.settlePeerRequest(request.id, control, awaits);
  }
}
