import { MAX_ACTIVITY_TEXT } from "./event-contract.ts";
import { MODEL_ROLES } from "./model-controls.ts";
import { isChildWorkEffect } from "./child-work-contract.ts";
import { isPluginTurnEffectSpec } from "./plugin-turn-validation.ts";
import {
  isPluginObserveParams,
  isPluginObserveResult,
  isPluginObserveCancelParams,
  isPluginObserveCancelResult,
} from "./plugin-hooks-contract.ts";
import {
  isContributionDescriptor,
  isContributionPlacement,
  negotiateContributions,
} from "./plugin-contribution-validation.ts";
import { type ContributionMode } from "./plugin-contribution-contract.ts";
import { captureContributionDelivery } from "./plugin-contribution-snapshot.ts";
import { isPublicClientInteraction } from "./public-session-nodes.ts";
import { PUBLIC_INTERACTION_KINDS } from "./public-session-schema.ts";
import {
  PLUGIN_HOST_BOOTSTRAP_LIMITS,
  PLUGIN_HOST_MAX_DEADLINE_MS,
  SESSION_LIST_MAX,
  SESSION_READ_MAX_CHARS,
  type PluginHostFeature,
  type PluginHostMethod,
  type PluginHostDecodeContext,
} from "./plugin-host-contract.ts";
import {
  type Guard,
  text,
  object,
  shape,
  integer,
  oneOf,
  list,
  isPluginHostId,
  isPluginHostRevision,
  version,
  protocol,
  isPluginHostPackage,
  isPluginHostScope,
  isPluginHostHandler,
  isPluginHostInstance,
  isPluginHostLimits,
  isPluginHostGrants,
  features,
  label,
  effects,
  json,
  occurrence,
  actionReference,
  nullableId,
  hostJson,
  effectResultJson,
  sequence,
  actionValue,
} from "./plugin-host-guards.ts";

/** A `dialog.ask` effect whose parts fit its kind: select has distinct options, the others none. */
function isDialogAsk(value: unknown): boolean {
  if (
    !shape(
      value,
      {
        kind: oneOf("dialog.ask"),
        dialog: oneOf("select", "confirm", "input"),
        title: (item) => text(item, 256, 1),
      },
      {
        message: (item) => text(item, 768),
        options: (item) =>
          list(
            item,
            (option) =>
              shape(
                option,
                { label: (name) => text(name, 200, 1) },
                { description: (description) => text(description, 400) },
              ),
            16,
          ),
        multiple: (item) => typeof item === "boolean",
        confirmLabel: (item) => text(item, 60, 1),
        declineLabel: (item) => text(item, 60, 1),
        timeoutSeconds: integer(1, 600),
      },
    )
  )
    return false;
  const { title, message } = value;
  // Both go on one question card, the message on the line under the title.
  if (
    typeof title === "string" &&
    typeof message === "string" &&
    title.length + 1 + message.length > MAX_ACTIVITY_TEXT
  )
    return false;
  const options = Array.isArray(value["options"])
    ? (value["options"] as readonly { label: string }[])
    : [];
  const labels = options.map((option) => option.label);
  if (new Set(labels).size !== labels.length) return false;
  if (value["dialog"] === "select")
    return (
      labels.length > 0 &&
      value["confirmLabel"] === undefined &&
      value["declineLabel"] === undefined
    );
  if (labels.length > 0 || value["multiple"] !== undefined) return false;
  if (value["dialog"] === "input")
    return value["confirmLabel"] === undefined && value["declineLabel"] === undefined;
  return (value["confirmLabel"] ?? "Yes") !== (value["declineLabel"] ?? "No");
}

function effectSpec(value: unknown, mode?: ContributionMode): boolean {
  return (
    isPluginTurnEffectSpec(value) ||
    shape(value, {
      kind: oneOf("original.read"),
      submissionId: isPluginHostId,
      effectId: isPluginHostId,
      offset: integer(0, Number.MAX_SAFE_INTEGER - 8192),
      length: integer(1, 8192),
    }) ||
    shape(
      value,
      {
        kind: oneOf("model.submit"),
        text: (item) => text(item, 16384, 1),
        admission: oneOf("read-only"),
      },
      { role: oneOf(...MODEL_ROLES) },
    ) ||
    shape(
      value,
      { kind: oneOf("model.background"), text: (item) => text(item, 16384, 1) },
      { role: oneOf(...MODEL_ROLES), maxOutputTokens: integer(1, 4096) },
    ) ||
    isChildWorkEffect(value) ||
    shape(value, { kind: oneOf("tool.catalog") }) ||
    shape(
      value,
      { kind: oneOf("session.read") },
      {
        sessionId: (item) => text(item, 256, 1),
        limit: integer(1, SESSION_LIST_MAX),
        maxChars: integer(256, SESSION_READ_MAX_CHARS),
      },
    ) ||
    shape(
      value,
      { kind: oneOf("session.compact") },
      { instructions: (item) => text(item, 1024) },
    ) ||
    shape(value, { kind: oneOf("session.name") }, { name: (item) => text(item, 512, 1) }) ||
    shape(value, {
      kind: oneOf("tool.nested"),
      name: (item) => text(item, 128, 1),
      argumentsJson: (item) => text(item, 32768),
    }) ||
    shape(value, { kind: oneOf("state.read"), key: isPluginHostId }) ||
    shape(value, {
      kind: oneOf("state.compare-exchange"),
      key: isPluginHostId,
      expectedRevision: nullableId,
      value: hostJson,
    }) ||
    shape(value, {
      kind: oneOf("presentation.publish"),
      registrationId: isPluginHostId,
      expectedRevision: isPluginHostRevision,
      delivery: (item) => !!mode && captureContributionDelivery(item, mode) !== undefined,
    }) ||
    shape(value, {
      kind: oneOf("desktop.submit"),
      title: (item) => text(item, 128),
      body: (item) => text(item, 512),
    }) ||
    shape(
      value,
      {
        kind: oneOf("job.register"),
        jobId: isPluginHostId,
        title: (item) => text(item, 128, 1),
        stoppable: (item) => typeof item === "boolean",
      },
      { takesInput: (item) => typeof item === "boolean" },
    ) ||
    shape(
      value,
      { kind: oneOf("workspace.open"), path: (item) => text(item, 4096, 1) },
      { line: integer(1, 10_000_000) },
    ) ||
    shape(value, { kind: oneOf("url.open"), url: (item) => text(item, 2048, 1) }) ||
    shape(value, {
      kind: oneOf("command.prepare"),
      argv: (item) =>
        Array.isArray(item) &&
        item.length > 0 &&
        item.length <= 1024 &&
        item.every((word) => text(word, 8192)),
      cwd: (item) => text(item, 4096, 1),
    }) ||
    shape(value, { kind: oneOf("session.handoff"), note: (item) => text(item, 8192, 1) }) ||
    isDialogAsk(value) ||
    shape(
      value,
      {
        kind: oneOf("workspace.write"),
        path: (item) => text(item, 4096, 1),
        expectedDigest: (item) =>
          item === null || (typeof item === "string" && /^[0-9a-f]{64}$/u.test(item)),
        newText: (item) => text(item, 24576),
      },
      { oldText: (item) => text(item, 16384, 1) },
    ) ||
    shape(value, {
      kind: oneOf("secret.read"),
      secretId: isPluginHostId,
      name: (item) => text(item, 128),
    }) ||
    shape(
      value,
      {
        kind: oneOf("network.request"),
        destinationId: isPluginHostId,
        destinationRevision: isPluginHostRevision,
        method: oneOf("POST", "GET", "PATCH", "PUT", "DELETE"),
        headers: (item) =>
          object(item) &&
          Object.entries(item).every(([key, entry]) => text(key, 256, 1) && text(entry, 16384)),
        body: (item) => text(item, 16384),
      },
      {
        url: (item) => text(item, 4096, 1),
        bodyFile: (item) => text(item, 4096, 1),
        saveTo: (item) => text(item, 4096, 1),
        responseHeaders: (item) => item === true,
      },
    )
  );
}
function mutation(value: unknown, mode?: ContributionMode): boolean {
  if (!object(value) || !mode) return false;
  const descriptor: Guard = (item) => isContributionDescriptor(item, mode, true);
  const reference = { registrationId: isPluginHostId, expectedRevision: isPluginHostRevision };
  return (
    shape(value, { kind: oneOf("add"), descriptor }) ||
    shape(value, { kind: oneOf("replace"), ...reference, descriptor }) ||
    shape(value, { kind: oneOf("remove", "dispose"), ...reference }) ||
    shape(value, {
      kind: oneOf("move"),
      ...reference,
      placement: (item) =>
        isContributionPlacement(item, "view") ||
        isContributionPlacement(item, "component") ||
        isContributionPlacement(item, "command"),
    })
  );
}
const contributionFeature: Guard = oneOf(
  "contribution.registry.v1",
  "contribution.portable.v1",
  "contribution.observers.v1",
  "contribution.hooks.v1",
  "contribution.metadata.v1",
  "contribution.workflow-reviewer.v1",
  "contribution.ui-composition.v1",
);
const contributionLimits: Guard = (value) =>
  shape(value, {
    frameBytes: integer(1024, 65536),
    nesting: integer(4, 16),
    collectionEntries: integer(1, 128),
    queueEvents: integer(1, 32),
  });
const contributionFeatures: Guard = (items) => list(items, contributionFeature, 7, true);
const disjoint = (left: unknown, right: unknown): boolean =>
  Array.isArray(left) && Array.isArray(right) && !left.some((item) => right.includes(item));
function contributionHandshake(value: unknown): boolean {
  return (
    shape(value, {
      protocols: (items) => list(items, protocol, 16, true) && items.length > 0,
      requiredFeatures: contributionFeatures,
      optionalFeatures: contributionFeatures,
      requiredInteractions: (items) =>
        list(items, isPublicClientInteraction, PUBLIC_INTERACTION_KINDS, true),
      optionalInteractions: (items) =>
        list(items, isPublicClientInteraction, PUBLIC_INTERACTION_KINDS, true),
      limits: contributionLimits,
    }) &&
    disjoint(value["requiredFeatures"], value["optionalFeatures"]) &&
    disjoint(value["requiredInteractions"], value["optionalInteractions"])
  );
}
export function routeParams(context: PluginHostDecodeContext): Record<string, Guard> {
  const mode = context.contributionMode;
  return {
    "host.configuration.read": (value) =>
      shape(value, occurrence, { includeInstalledTools: (item) => item === true }),
    "host.effect.admit": (value) =>
      shape(value, {
        ...occurrence,
        remainingMs: integer(1, 120000),
        effect: (item) => effectSpec(item, mode),
      }),
    "host.effect.execute": (value) =>
      shape(value, {
        ...actionReference,
        actionRevision: isPluginHostRevision,
        remainingMs: integer(1, 120000),
      }),
    "host.effect.cancel": (value) =>
      shape(value, { ...actionReference, reason: oneOf("user", "deadline") }),
    "host.events.subscribe": (value) =>
      shape(value, {
        instanceId: isPluginHostId,
        registrationId: isPluginHostId,
        expectedRevision: isPluginHostRevision,
        remainingMs: integer(1, 120000),
      }),
    "host.events.unsubscribe": (value) =>
      shape(value, { instanceId: isPluginHostId, subscriptionId: isPluginHostId }),
    "host.keepAlive": (value) =>
      shape(value, { instanceId: isPluginHostId, reason: (item) => text(item, 128, 1) }),
    "host.keepAlive.release": (value) =>
      shape(value, { instanceId: isPluginHostId, holdId: isPluginHostId }),
    "plugin.observe": (value) => {
      if (
        !shape(value, {
          ...occurrence,
          observationId: isPluginHostId,
          subscriptionId: isPluginHostId,
          streamId: isPluginHostId,
          sequence: (item) => sequence(item) && item !== "0",
          handler: isPluginHostHandler,
          remainingMs: integer(1, 30000),
          origin: (item) =>
            shape(item, {
              profileId: isPluginHostId,
              configRevision: isPluginHostRevision,
              submissionId: nullableId,
            }),
          event: (item) => hostJson(item),
        })
      )
        return false;
      return isPluginObserveParams({
        instanceId: value["instanceId"],
        observationId: value["observationId"],
        handler: value["handler"],
        remainingMs: value["remainingMs"],
        event: value["event"],
      });
    },
    "plugin.observe.cancel": isPluginObserveCancelParams,
    "host.contributions.negotiate": (value) =>
      shape(value, { instanceId: isPluginHostId, handshake: contributionHandshake }),
    "host.contributions.describe": (value) =>
      shape(value, {
        instanceId: isPluginHostId,
        expectedRegistryRevision: isPluginHostRevision,
        mutations: (items) =>
          list(items, (item) => mutation(item, mode), mode?.limits.collectionEntries ?? 0),
      }),
    "plugin.view.action": (value) =>
      shape(value, {
        ...occurrence,
        invocationId: isPluginHostId,
        scope: isPluginHostScope,
        registrationId: isPluginHostId,
        expectedRevision: isPluginHostRevision,
        handler: isPluginHostHandler,
        remainingMs: integer(1, 120000),
        viewId: isPluginHostId,
        viewRevision: isPluginHostRevision,
        nodeId: isPluginHostId,
        value: actionValue,
      }),
  };
}
const registryReason = oneOf(
  "revision-conflict",
  "identity-conflict",
  "unknown-registration",
  "stale-generation",
  "not-authorized",
  "undeclared-contribution",
  "unsupported-family",
  "limit-exceeded",
  "already-disposed",
  "invalid-descriptor",
);
export function routeResults(context: PluginHostDecodeContext): Record<string, Guard> {
  const mode = context.contributionMode;
  return {
    "host.configuration.read": (value) =>
      shape(
        value,
        { ...occurrence, configRevision: isPluginHostRevision, configuration: hostJson },
        {
          installedTools: (item) =>
            Array.isArray(item) && item.length <= 256 && item.every((name) => text(name, 128, 1)),
        },
      ),
    "host.effect.admit": (value) =>
      shape(value, {
        ...actionReference,
        actionRevision: isPluginHostRevision,
        remainingMs: integer(1, 120000),
      }),
    "host.effect.execute": (value) =>
      shape(value, {
        ...actionReference,
        status: oneOf("completed", "refused", "failed", "cancelled", "unknown"),
        effects,
        value: effectResultJson,
        reason: nullableId,
      }),
    "host.effect.cancel": (value) =>
      shape(value, {
        instanceId: isPluginHostId,
        actionId: isPluginHostId,
        status: oneOf("accepted", "already-terminal"),
      }),
    "host.events.subscribe": (value) =>
      shape(value, {
        instanceId: isPluginHostId,
        subscriptionId: isPluginHostId,
        streamId: isPluginHostId,
        sequence: oneOf("0"),
      }),
    "host.events.unsubscribe": (value) =>
      shape(value, {
        instanceId: isPluginHostId,
        subscriptionId: isPluginHostId,
        status: oneOf("unsubscribed", "already-terminal"),
      }),
    "host.keepAlive": (value) =>
      shape(value, { instanceId: isPluginHostId, holdId: isPluginHostId }),
    "host.keepAlive.release": (value) =>
      shape(value, {
        instanceId: isPluginHostId,
        holdId: isPluginHostId,
        status: oneOf("released", "already-released"),
      }),
    "plugin.observe": isPluginObserveResult,
    "plugin.observe.cancel": isPluginObserveCancelResult,
    "host.contributions.negotiate": (value) =>
      shape(value, {
        instanceId: isPluginHostId,
        negotiation: (item) =>
          shape(item, {
            status: oneOf("rejected"),
            reason: oneOf(
              "invalid-descriptor",
              "unsupported-version",
              "unsupported-required-feature",
              "unsupported-required-interaction",
              "unsupported-family",
              "limit-exceeded",
            ),
          }) ||
          shape(item, {
            status: oneOf("selected"),
            mode: (selected) => {
              if (
                !shape(selected, {
                  protocol: (candidate) => shape(candidate, { major: oneOf(1), minor: oneOf(1) }),
                  features: contributionFeatures,
                  interactions: (items) =>
                    list(items, isPublicClientInteraction, PUBLIC_INTERACTION_KINDS, true),
                  limits: contributionLimits,
                }) ||
                !Array.isArray(selected["features"]) ||
                !selected["features"].includes("contribution.registry.v1")
              )
                return false;
              const result = negotiateContributions(
                {
                  protocols: [selected["protocol"]],
                  requiredFeatures: selected["features"],
                  optionalFeatures: [],
                  requiredInteractions: selected["interactions"],
                  optionalInteractions: [],
                  limits: selected["limits"],
                },
                // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- without a configured mode the peer's own mode is checked against itself; negotiateContributions re-validates it
                mode ?? (selected as unknown as ContributionMode),
                "plugin",
              );
              const limits = selected["limits"];
              return (
                result.status === "selected" &&
                Array.isArray(selected["interactions"]) &&
                selected["interactions"].length === result.mode.interactions.length &&
                object(limits) &&
                Object.entries(result.mode.limits).every(([key, entry]) => limits[key] === entry) &&
                Array.isArray(selected["features"]) &&
                selected["features"].length === result.mode.features.length &&
                selected["features"].every((entry) => result.mode.features.includes(entry))
              );
            },
          }),
      }),
    "host.contributions.describe": (value) =>
      shape(value, { status: oneOf("rejected"), reason: registryReason }) ||
      shape(value, {
        status: oneOf("described"),
        registryRevision: isPluginHostRevision,
        results: (items) =>
          list(
            items,
            (item) =>
              shape(item, {
                kind: oneOf("added", "replaced", "moved", "removed", "disposed", "unchanged"),
                registrationId: isPluginHostId,
                revision: isPluginHostRevision,
                state: oneOf("described", "eligible", "draining", "detached", "disposed"),
              }),
            mode?.limits.collectionEntries ?? 0,
          ),
      }),
    "plugin.view.action": (value) =>
      shape(value, {
        instanceId: isPluginHostId,
        invocationId: isPluginHostId,
        status: oneOf("completed", "cancelled", "failed"),
        output: hostJson,
      }),
  };
}
export function routeFeature(method: string): PluginHostFeature | undefined {
  if (method === "host.configuration.read") return "host.configuration.v1";
  if (method.startsWith("host.effect.")) return "host.effects.v1";
  if (method.startsWith("host.events.") || method.startsWith("plugin.observe"))
    return "host.observation.v1";
  if (method.startsWith("host.contributions.") || method === "plugin.view.action")
    return "host.contributions.v1";
  return undefined;
}
export const params: Partial<Record<PluginHostMethod, Guard>> = {
  "host.handshake": (value) => {
    const offeredFeatures: Guard =
      object(value) &&
      Array.isArray(value["protocols"]) &&
      value["protocols"].some((item) => object(item) && item["major"] === 1 && item["minor"] === 1)
        ? (items) => list(items, isPluginHostId, 128, true)
        : features;
    return shape(value, {
      protocols: (items) => list(items, protocol, 16, true),
      applicationVersion: version,
      package: isPluginHostPackage,
      requiredFeatures: offeredFeatures,
      optionalFeatures: offeredFeatures,
      limits: isPluginHostLimits,
    });
  },
  "host.ready": (value) =>
    shape(value, { instanceId: isPluginHostId, status: oneOf("ready") }) ||
    shape(value, { instanceId: isPluginHostId, status: oneOf("failed"), reason: label }),
  "plugin.invoke": (value) =>
    shape(
      value,
      {
        instanceId: isPluginHostId,
        invocationId: isPluginHostId,
        scope: isPluginHostScope,
        handler: isPluginHostHandler,
        remainingMs: integer(1, PLUGIN_HOST_MAX_DEADLINE_MS),
        input: (input) => json(input, PLUGIN_HOST_BOOTSTRAP_LIMITS, 1),
      },
      { occurrenceId: isPluginHostId },
    ),
  "plugin.cancel": (value) =>
    shape(value, {
      instanceId: isPluginHostId,
      invocationId: isPluginHostId,
      scope: isPluginHostScope,
      reason: oneOf("user", "revoked", "disabled", "deadline"),
    }),
  "plugin.ping": (value) => shape(value, { instanceId: isPluginHostId, nonce: isPluginHostId }),
  "plugin.shutdown": (value) =>
    shape(value, { instanceId: isPluginHostId, reason: oneOf("drained", "failed", "revoked") }),
};
export const results: Partial<Record<PluginHostMethod, Guard>> = {
  "host.handshake": (value) =>
    shape(value, {
      protocol,
      hostVersion: version,
      instance: isPluginHostInstance,
      features,
      limits: isPluginHostLimits,
      grants: isPluginHostGrants,
    }) &&
    object(value["protocol"]) &&
    value["protocol"]["major"] === 1 &&
    (value["protocol"]["minor"] === 0 || value["protocol"]["minor"] === 1) &&
    Array.isArray(value["features"]) &&
    (value["features"].every((item) => item === "host.supervision.v1") ||
      (value["protocol"]["minor"] === 1 && value["features"].includes("host.supervision.v1"))),
  "host.ready": (value) =>
    shape(value, { instanceId: isPluginHostId, status: oneOf("validated", "rejected") }),
  "plugin.invoke": (value) =>
    shape(value, {
      instanceId: isPluginHostId,
      invocationId: isPluginHostId,
      status: oneOf("completed"),
      output: effectResultJson,
    }) ||
    shape(value, {
      instanceId: isPluginHostId,
      invocationId: isPluginHostId,
      status: oneOf("cancelled"),
      effects,
    }) ||
    shape(
      value,
      {
        instanceId: isPluginHostId,
        invocationId: isPluginHostId,
        status: oneOf("failed"),
        effects,
        reason: label,
      },
      { outputLost: (lost) => lost === true },
    ),
  "plugin.cancel": (value) =>
    shape(value, {
      instanceId: isPluginHostId,
      invocationId: isPluginHostId,
      status: oneOf("accepted", "already-terminal"),
    }),
  "plugin.ping": (value) =>
    shape(value, { instanceId: isPluginHostId, nonce: isPluginHostId, status: oneOf("alive") }),
  "plugin.shutdown": (value) =>
    shape(value, { instanceId: isPluginHostId, status: oneOf("accepted") }),
};
