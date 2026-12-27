import { bindRequestTransforms } from "../../plugins/request-transforms.ts";
import { bindResultProjection } from "../../plugins/result-projection.ts";
import { selectPluginTools } from "../../plugins/tools.ts";
import { createOriginalStore } from "../../artifacts/originals.ts";
import { join } from "node:path";
import type { PluginHostJson } from "../../../../protocol/src/plugin-host-contract.ts";
import type { SessionContext } from "./runtime-state.ts";
import { appendEvent } from "./session-state.ts";
import { controlValue } from "./rpc-frames.ts";
import type { RuntimeContext } from "./context.ts";
import { runHostScope } from "./folder-owners.ts";

/** Where an admitted run's plugin tools keep originals, and whom their calls answer to. */
export function pluginToolOwner(
  ctx: RuntimeContext,
  admitted: Parameters<RuntimeContext["executeQueued"]>[1],
  route: NonNullable<RuntimeContext["options"]["pluginRoute"]>,
) {
  return {
    originals: createOriginalStore({
      directory: join(ctx.stateDirectory, "originals"),
      scope: admitted.admission.scope,
      journal: ctx.journal,
    }),
    scope: {
      ...admitted.admission.scope.identity,
      ...admitted.execution,
      operationId: admitted.admission.scope.submissionId,
    },
    owner: {
      identity: admitted.admission.scope.identity,
      ...runHostScope(ctx, admitted),
      configRevision: admitted.execution.configRevision,
      submissionId: admitted.admission.scope.submissionId,
      clientId: admitted.admission.scope.clientId,
      admittedConfig: controlValue(admitted.admission.profile) as PluginHostJson,
      permissionCeiling: route.permissions(runHostScope(ctx, admitted)),
    },
  };
}

export function installQueuedPlugins(ctx: RuntimeContext): void {
  const prepareQueuedPlugins = (
    admitted: Parameters<typeof ctx.executeQueued>[1],
    retained: SessionContext,
  ) => {
    const key = JSON.stringify(admitted.admission.scope);
    const route = ctx.options.pluginRoute;
    let releaseOriginals: (() => void) | undefined;
    const releaseRetainedCustomization = route?.dispatcher.retainCustomizationRun(
      admitted.execution.runId,
      runHostScope(ctx, admitted),
      admitted.customization?.bindings ?? [],
      () =>
        ctx.serializeQueue(async () => {
          const entry = ctx.queue.get(key);
          if (!entry || entry.receipt.state !== "queued") return;
          entry.receipt = await ctx.journal.transitionQueue({
            scope: entry.receipt.scope,
            expectedVersion: entry.receipt.version,
            state: "removed",
          });
          ctx.indexQueue(entry.receipt);
          entry.lease?.release();
          entry.releaseCustomization?.();
          delete entry.releaseCustomization;
          delete entry.lease;
          delete entry.run;
          ctx.pluginOwners.delete(key);
          appendEvent(
            retained,
            {
              kind: "submission.removed",
              submissionId: admitted.admission.scope.submissionId,
              clientId: admitted.admission.scope.clientId,
            },
            ctx.fanout,
          );
          ctx.publishQueue();
        }),
      undefined,
      admitted.admission.generationLease,
    );
    let released = false;
    const releaseCustomization = () => {
      if (released) return;
      released = true;
      releaseOriginals?.();
      releaseRetainedCustomization?.();
    };
    try {
      if (route) {
        for (const binding of admitted.customization?.bindings ?? []) {
          const descriptor = route.dispatcher.customizationDescriptor(admitted.execution.runId, {
            registrationId: binding.registrationId,
            expectedRevision: binding.revision,
          });
          const layout = admitted.customization?.layout.some((slot) =>
            slot.contents.some(
              (selector) =>
                selector.origin === binding.key.origin &&
                selector.packageId === binding.key.packageId &&
                selector.contributionId === binding.key.contributionId,
            ),
          );
          if (!descriptor && !layout) throw new Error("captured execution binding is unavailable");
        }
      }
      if (
        route &&
        admitted.customization?.bindings.some((binding) => {
          const descriptor = route.dispatcher.customizationDescriptor(admitted.execution.runId, {
            registrationId: binding.registrationId,
            expectedRevision: binding.revision,
          });
          return (
            descriptor?.kind === "transforming-hook" && descriptor.phase === "tool.after_result"
          );
        })
      ) {
        const captured = {
          identity: admitted.admission.scope.identity,
          profileId: admitted.execution.profileId,
        };
        releaseOriginals = route.dispatcher.turns.bindOriginals(
          admitted.execution.runId,
          admitted.execution.profileId,
          admitted.execution.configRevision,
          async (effect) => {
            const original = await ctx.readRetainedOriginal(
              effect.submissionId,
              effect.effectId,
              captured,
            );
            if (original?.expired) return { status: "expired" };
            if (!original || effect.offset > original.bytes.length || !original.isCurrent())
              return { status: "unavailable" };
            const end = Math.min(effect.offset + effect.length, original.bytes.length);
            const bytes = await original.bytes.read(effect.offset, end);
            return {
              status: "available",
              format: "stored-json",
              encoding: "base64",
              offset: effect.offset,
              byteLength: bytes.length,
              totalBytes: original.bytes.length,
              ...(original.captureStatus
                ? {
                    captureStatus: original.captureStatus,
                    storageLimitBytes: original.storageLimitBytes ?? null,
                  }
                : {}),
              partial: effect.offset !== 0 || end < original.bytes.length,
              final: end === original.bytes.length,
              base64: bytes.toString("base64"),
              reference: original.reference,
              origin: original.origin as PluginHostJson,
            };
          },
        );
        bindResultProjection(admitted, route.dispatcher, async (effectId) => {
          const original = await ctx.readRetainedOriginal(
            admitted.admission.scope.submissionId,
            effectId,
            captured,
          );
          return original !== undefined && !original.expired && original.isCurrent();
        });
      }
      if (route)
        bindRequestTransforms(
          admitted,
          route.dispatcher,
          route.events,
          !ctx.packageSubmissions.has(admitted.admission.scope.submissionId),
        );
      const pluginTools =
        route && admitted.customization
          ? selectPluginTools({
              dispatcher: route.dispatcher,
              selectors: admitted.customization.tools,
              bindings: admitted.customization.bindings,
              ...pluginToolOwner(ctx, admitted, route),
            })
          : [];
      return { release: releaseCustomization, tools: pluginTools };
    } catch (error) {
      releaseCustomization();
      throw error;
    }
  };
  ctx.prepareQueuedPlugins = prepareQueuedPlugins;
}
