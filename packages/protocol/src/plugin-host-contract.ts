import { MODEL_ROLES, type ModelRole } from "./model-controls.ts";
import { isChildWorkEffect, type ChildWorkEffect } from "./child-work-contract.ts";
import type {
  PluginTurnEffectSpec,
  PluginTurnEffectValue,
} from "./plugin-customization-contract.ts";
import { isPluginTurnEffectSpec } from "./plugin-turn-validation.ts";
import { types as runtimeTypes } from "node:util";
import { parseControlFrame } from "./session-contract.ts";
import {
  isPluginObserveParams,
  isPluginObserveResult,
  isPluginObserveCancelParams,
  isPluginObserveCancelResult,
  type PluginObserveParams,
  type PluginObserveResult,
  type PluginObserveCancelParams,
  type PluginObserveCancelResult,
  type PluginObservationOrigin,
} from "./plugin-hooks-contract.ts";
import {
  fitsContributionEnvelope,
  isContributionDescriptor,
  isContributionPlacement,
  negotiateContributions,
  type ContributionMode,
  type ContributionHandshake,
  type ContributionNegotiation,
  type ContributionMutation,
  type ContributionRegistryResult,
} from "./plugin-contribution-contract.ts";
import {
  captureContributionDelivery,
  type ContributionDelivery,
} from "./plugin-contribution-snapshot.ts";
import {
  isPublicClientInteraction,
  PUBLIC_INTERACTION_KINDS,
  type PublicActionValue,
} from "./public-session-contract.ts";

// These shape checks establish no authority, registration, or executable readiness.
export type PluginHostId = string;
export type PluginHostRevision = PluginHostId;
export interface PluginHostVersion {
  readonly major: number;
  readonly minor: number;
  readonly patch: number;
}
export interface PluginHostProtocol {
  readonly major: number;
  readonly minor: number;
}
export interface PluginHostPackage {
  readonly origin: PluginHostId;
  readonly id: PluginHostId;
  readonly version: PluginHostVersion;
  readonly digest: PluginHostRevision;
}
export interface PluginHostScope {
  readonly runtimeId: PluginHostId;
  readonly historyId: PluginHostId;
  readonly sessionId: PluginHostId;
  readonly profileId: PluginHostId;
  readonly runId: PluginHostId;
  readonly operationId: PluginHostId;
  readonly generation: PluginHostId;
  readonly configRevision: PluginHostRevision;
}
export interface PluginHostHandler {
  readonly id: PluginHostId;
  readonly inputContract: PluginHostRevision;
  readonly outputContract: PluginHostRevision;
}
export interface PluginHostInstance {
  readonly runtimeId: PluginHostId;
  readonly instanceId: PluginHostId;
  readonly profileId: PluginHostId;
  readonly generation: PluginHostId;
  readonly configRevision: PluginHostRevision;
  readonly stateNamespace: PluginHostId;
  readonly package: PluginHostPackage;
}
export interface PluginHostLimits {
  readonly frameBytes: number;
  readonly nesting: number;
  readonly identifierBytes: number;
  readonly collectionEntries: number;
}
export const PLUGIN_HOST_BOOTSTRAP_LIMITS: PluginHostLimits = Object.freeze({
  frameBytes: 65_536,
  nesting: 16,
  identifierBytes: 256,
  collectionEntries: 128,
});
/** Longest a plugin invocation may be given; effects inside it keep their own, shorter caps. */
export const PLUGIN_HOST_MAX_DEADLINE_MS = 1_800_000;
export type PluginHostAction =
  | "operation.read"
  | "operation.state.write"
  | "contribution.describe"
  | "handler.invoke"
  | "workspace.read-or-replace"
  | "command.execute"
  | "operation.cancel-own";
export interface PluginHostGrants {
  readonly revision: PluginHostRevision;
  readonly actions: readonly PluginHostAction[];
}
export type PluginHostFeature =
  | "host.supervision.v1"
  | "host.effects.v1"
  | "host.observation.v1"
  | "host.contributions.v1"
  | "host.child-work.v1"
  | "host.configuration.v1";
export type PluginHostJson =
  | null
  | boolean
  | string
  | number
  | readonly PluginHostJson[]
  | { readonly [key: string]: PluginHostJson };
export type PluginHostErrorKind =
  | "unsupported-version"
  | "unsupported-required-feature"
  | "not-ready"
  | "not-authorized"
  | "stale-instance"
  | "stale-scope"
  | "stale-contract"
  | "unknown-handler"
  | "limit-exceeded"
  | "cancelled"
  | "deadline-exceeded"
  | "unavailable"
  | "protocol-state"
  | "revision-conflict"
  | "undeclared-contribution"
  | "reentry"
  | "occurrence-conflict"
  | "already-terminal";
export interface PluginHostError {
  readonly code: number;
  readonly message: string;
  readonly data?: { readonly kind: PluginHostErrorKind };
}
export interface PluginHostMutation {
  readonly occurrenceId: PluginHostId;
  readonly actionId: PluginHostId;
  readonly packageDigest: PluginHostId;
  readonly generation: PluginHostId;
  readonly operationId: PluginHostId | null;
  readonly runId: PluginHostId | null;
  readonly beforeRevision: PluginHostRevision | null;
  readonly afterRevision: PluginHostRevision;
}
/** A job the package runs itself, shown in the Jobs tray under the title; `plugin.job.update` reports on it. */
export interface PluginHostJobRegister {
  readonly kind: "job.register";
  readonly jobId: PluginHostId;
  readonly title: string;
  /** Whether the tray's stop reaches the package (`plugin.job.stop`); without it the job has no stop. */
  readonly stoppable: boolean;
}
/** Opens a workspace file in the client's editor pane, at `line` when given. */
export interface PluginHostWorkspaceOpen {
  readonly kind: "workspace.open";
  readonly path: string;
  readonly line?: number;
}
/**
 * Opens an https address (http only for loopback) in the person's browser once they approve its origin;
 * on a remote session the client shows the address and copies it instead.
 */
export interface PluginHostUrlOpen {
  readonly kind: "url.open";
  readonly url: string;
}
/**
 * Writes a workspace file once the person approves it in the usual approval dock. `expectedDigest`
 * is the SHA-256 (hex) of the file as the package last read it, or null when it must not exist yet.
 * With `oldText` the one place it occurs is replaced by `newText`; without it `newText` is the file.
 */
export interface PluginHostWorkspaceWrite {
  readonly kind: "workspace.write";
  readonly path: string;
  readonly expectedDigest: string | null;
  readonly oldText?: string;
  readonly newText: string;
}
/** The secret the person stored for a secret setting the manifest declares (`name` picks one of a keyed setting). */
export interface PluginHostSecretRead {
  readonly kind: "secret.read";
  readonly secretId: PluginHostId;
  readonly name: string;
}
export type PluginHostJobStatus = "running" | "exited" | "failed" | "cancelled" | "timed_out";
/**
 * What a package's tool call in progress (or a request hook) may learn about the tools of its own
 * run: the model-facing name, description and input schema (JSON text) of each, never its own tools.
 */
export interface PluginHostToolCatalog {
  readonly kind: "tool.catalog";
}
/**
 * Calls another tool of the same run from inside a tool call. The call is admitted, approved and
 * recorded exactly as if the model had made it; `argumentsJson` is the call's arguments as JSON text.
 */
export interface PluginHostToolNested {
  readonly kind: "tool.nested";
  readonly name: string;
  readonly argumentsJson: string;
}
export interface PluginHostToolCatalogValue {
  /** Whether the calling package's own model tool is part of this run, so its instructions apply. */
  readonly selected: boolean;
  readonly tools: readonly {
    readonly name: string;
    readonly description: string;
    /** The input schema as JSON text; empty when it was too large to carry. */
    readonly schema: string;
  }[];
  /** Tools left out because the reply would not fit one frame. */
  readonly omitted: number;
}
export interface PluginHostToolNestedValue {
  readonly status: "completed" | "denied" | "failed" | "cancelled" | "unknown" | "invalid";
  /** The tool's result as JSON text, or why it did not run. */
  readonly text: string;
}
export type PluginHostEffectSpec =
  | PluginHostToolCatalog
  | PluginHostToolNested
  | PluginTurnEffectSpec
  | {
      readonly kind: "model.submit";
      readonly text: string;
      readonly admission: "read-only";
      /** The model role to answer with (`fast` for a title or a commit message); absent: the profile's own model. */
      readonly role?: ModelRole;
    }
  | ChildWorkEffect
  | {
      readonly kind: "original.read";
      readonly submissionId: string;
      readonly effectId: string;
      readonly offset: number;
      readonly length: number;
    }
  | { readonly kind: "state.read"; readonly key: PluginHostId }
  | {
      readonly kind: "state.compare-exchange";
      readonly key: PluginHostId;
      readonly expectedRevision: PluginHostRevision | null;
      readonly value: PluginHostJson;
    }
  | {
      readonly kind: "presentation.publish";
      readonly registrationId: PluginHostId;
      readonly expectedRevision: PluginHostRevision;
      readonly delivery: ContributionDelivery;
    }
  | { readonly kind: "desktop.submit"; readonly title: string; readonly body: string }
  | PluginHostJobRegister
  | PluginHostWorkspaceOpen
  | PluginHostUrlOpen
  | PluginHostWorkspaceWrite
  | PluginHostSecretRead
  | {
      readonly kind: "network.request";
      readonly destinationId: PluginHostId;
      readonly destinationRevision: PluginHostRevision;
      readonly method: "POST" | "GET" | "PATCH" | "PUT" | "DELETE";
      readonly url?: string;
      readonly headers: Readonly<Record<string, string>>;
      readonly body: string;
      /** Absolute workspace file sent as the body (`body` must be empty); needs the destination's `maxFileBytes`. */
      readonly bodyFile?: string;
      /** Absolute workspace path a 2xx response body is saved to, never overwriting; needs `maxFileBytes`. */
      readonly saveTo?: string;
      /** Also report the response headers (cookies and credentials left out) and whether the body was cut. */
      readonly responseHeaders?: true;
    };
export type PluginHostEffectValue =
  | PluginHostToolCatalogValue
  | PluginHostToolNestedValue
  | PluginTurnEffectValue
  | { readonly text: string }
  | {
      readonly revision: PluginHostRevision | null;
      readonly value: PluginHostJson;
      readonly mutation: PluginHostMutation | null;
    }
  | { readonly revision: PluginHostRevision; readonly mutation: PluginHostMutation }
  | {
      readonly deliveryId: PluginHostId;
      readonly revision: PluginHostRevision;
      readonly status: "accepted" | "unavailable";
    }
  | { readonly status: "submitted" }
  | { readonly status: "registered" | "requested" | "unavailable" }
  | { readonly status: "written"; readonly digest: string; readonly bytes: number }
  | { readonly secret: string | null }
  | {
      readonly statusCode: number;
      readonly body: string;
      /** Bytes written to `saveTo` when the response was saved. */
      readonly savedBytes?: number;
      /** The response headers, lower-cased, when the request set `responseHeaders`. */
      readonly headers?: Readonly<Record<string, string>>;
    };
export interface PluginHostOccurrenceReference {
  readonly instanceId: PluginHostId;
  readonly occurrenceId: PluginHostId;
}
export interface PluginHostObserveParams
  extends PluginObserveParams, PluginHostOccurrenceReference {
  readonly subscriptionId: PluginHostId;
  readonly streamId: PluginHostId;
  readonly sequence: string;
  readonly origin: PluginObservationOrigin;
}
export interface PluginHostMethodMap {
  "host.configuration.read": {
    params: PluginHostOccurrenceReference & {
      /** Also give the names of the tools installed packages offer, so a package can tell what is there. */
      readonly includeInstalledTools?: true;
    };
    result: PluginHostOccurrenceReference & {
      readonly configRevision: PluginHostRevision;
      readonly configuration: PluginHostJson;
      /** Present exactly when asked for: tool names of the active packages in this profile, not core tools. */
      readonly installedTools?: readonly string[];
    };
  };
  "host.effect.admit": {
    params: PluginHostOccurrenceReference & {
      readonly remainingMs: number;
      readonly effect: PluginHostEffectSpec;
    };
    result: PluginHostOccurrenceReference & {
      readonly actionId: PluginHostId;
      readonly actionRevision: PluginHostRevision;
      readonly remainingMs: number;
    };
  };
  "host.effect.execute": {
    params: PluginHostOccurrenceReference & {
      readonly actionId: PluginHostId;
      readonly actionRevision: PluginHostRevision;
      readonly remainingMs: number;
    };
    result: PluginHostOccurrenceReference & {
      readonly actionId: PluginHostId;
      readonly status: "completed" | "refused" | "failed" | "cancelled" | "unknown";
      readonly effects: "none" | "known" | "unknown";
      readonly value: PluginHostJson;
      readonly reason: PluginHostId | null;
    };
  };
  "host.effect.cancel": {
    params: PluginHostOccurrenceReference & {
      readonly actionId: PluginHostId;
      readonly reason: "user" | "deadline";
    };
    result: {
      readonly instanceId: PluginHostId;
      readonly actionId: PluginHostId;
      readonly status: "accepted" | "already-terminal";
    };
  };
  "host.events.subscribe": {
    params: {
      readonly instanceId: PluginHostId;
      readonly registrationId: PluginHostId;
      readonly expectedRevision: PluginHostRevision;
      readonly remainingMs: number;
    };
    result: {
      readonly instanceId: PluginHostId;
      readonly subscriptionId: PluginHostId;
      readonly streamId: PluginHostId;
      readonly sequence: "0";
    };
  };
  "host.events.unsubscribe": {
    params: { readonly instanceId: PluginHostId; readonly subscriptionId: PluginHostId };
    result: {
      readonly instanceId: PluginHostId;
      readonly subscriptionId: PluginHostId;
      readonly status: "unsubscribed" | "already-terminal";
    };
  };
  "plugin.observe": { params: PluginHostObserveParams; result: PluginObserveResult };
  "plugin.observe.cancel": { params: PluginObserveCancelParams; result: PluginObserveCancelResult };
  "host.contributions.negotiate": {
    params: { readonly instanceId: PluginHostId; readonly handshake: ContributionHandshake };
    result: { readonly instanceId: PluginHostId; readonly negotiation: ContributionNegotiation };
  };
  "host.contributions.describe": {
    params: {
      readonly instanceId: PluginHostId;
      readonly expectedRegistryRevision: PluginHostRevision;
      readonly mutations: readonly ContributionMutation[];
    };
    result: ContributionRegistryResult;
  };
  "plugin.view.action": {
    params: PluginHostOccurrenceReference & {
      readonly invocationId: PluginHostId;
      readonly scope: PluginHostScope;
      readonly registrationId: PluginHostId;
      readonly expectedRevision: PluginHostRevision;
      readonly handler: PluginHostHandler;
      readonly remainingMs: number;
      readonly viewId: PluginHostId;
      readonly viewRevision: PluginHostRevision;
      readonly nodeId: PluginHostId;
      readonly value: PublicActionValue;
    };
    result: {
      readonly instanceId: PluginHostId;
      readonly invocationId: PluginHostId;
      readonly status: "completed" | "cancelled" | "failed";
      readonly output: PluginHostJson;
    };
  };
  "host.handshake": {
    params: {
      readonly protocols: readonly PluginHostProtocol[];
      readonly applicationVersion: PluginHostVersion;
      readonly package: PluginHostPackage;
      readonly requiredFeatures: readonly string[];
      readonly optionalFeatures: readonly string[];
      readonly limits: PluginHostLimits;
    };
    result: {
      readonly protocol: PluginHostProtocol;
      readonly hostVersion: PluginHostVersion;
      readonly instance: PluginHostInstance;
      readonly features: readonly PluginHostFeature[];
      readonly limits: PluginHostLimits;
      readonly grants: PluginHostGrants;
    };
  };
  "host.ready": {
    params:
      | { readonly instanceId: PluginHostId; readonly status: "ready" }
      | { readonly instanceId: PluginHostId; readonly status: "failed"; readonly reason: string };
    result: { readonly instanceId: PluginHostId; readonly status: "validated" | "rejected" };
  };
  "plugin.invoke": {
    params: {
      readonly instanceId: PluginHostId;
      readonly invocationId: PluginHostId;
      readonly occurrenceId?: PluginHostId;
      readonly scope: PluginHostScope;
      readonly handler: PluginHostHandler;
      readonly remainingMs: number;
      readonly input: PluginHostJson;
    };
    result:
      | {
          readonly instanceId: PluginHostId;
          readonly invocationId: PluginHostId;
          readonly status: "completed";
          readonly output: PluginHostJson;
        }
      | {
          readonly instanceId: PluginHostId;
          readonly invocationId: PluginHostId;
          readonly status: "cancelled";
          readonly effects: "none" | "known" | "unknown";
        }
      | {
          readonly instanceId: PluginHostId;
          readonly invocationId: PluginHostId;
          readonly status: "failed";
          readonly effects: "none" | "known" | "unknown";
          readonly reason: string;
        };
  };
  "plugin.cancel": {
    params: {
      readonly instanceId: PluginHostId;
      readonly invocationId: PluginHostId;
      readonly scope: PluginHostScope;
      readonly reason: "user" | "revoked" | "disabled" | "deadline";
    };
    result: {
      readonly instanceId: PluginHostId;
      readonly invocationId: PluginHostId;
      readonly status: "accepted" | "already-terminal";
    };
  };
  "plugin.ping": {
    params: { readonly instanceId: PluginHostId; readonly nonce: PluginHostId };
    result: {
      readonly instanceId: PluginHostId;
      readonly nonce: PluginHostId;
      readonly status: "alive";
    };
  };
  "plugin.shutdown": {
    params: {
      readonly instanceId: PluginHostId;
      readonly reason: "drained" | "failed" | "revoked";
    };
    result: { readonly instanceId: PluginHostId; readonly status: "accepted" };
  };
}
export type PluginHostMethod = keyof PluginHostMethodMap;
export type PluginHostRequest = {
  [M in PluginHostMethod]: {
    readonly jsonrpc: "2.0";
    readonly id: PluginHostId;
    readonly method: M;
    readonly params: PluginHostMethodMap[M]["params"];
  };
}[PluginHostMethod];
export type PluginHostSuccess<M extends PluginHostMethod = PluginHostMethod> = {
  readonly jsonrpc: "2.0";
  readonly id: PluginHostId;
  readonly result: PluginHostMethodMap[M]["result"];
};
export interface PluginHostFailure {
  readonly jsonrpc: "2.0";
  readonly id: PluginHostId | null;
  readonly error: PluginHostError;
}
export type PluginHostNotification =
  | {
      readonly jsonrpc: "2.0";
      /** A package's report on a job it registered; may arrive after the call that registered it. */
      readonly method: "plugin.job.update";
      readonly params: {
        readonly instanceId: PluginHostId;
        readonly jobId: PluginHostId;
        readonly status?: PluginHostJobStatus;
        readonly exitCode?: number | null;
        /** Output written since the last report. */
        readonly append?: string;
      };
    }
  | {
      readonly jsonrpc: "2.0";
      /** The person stopped a job registered as stoppable. */
      readonly method: "plugin.job.stop";
      readonly params: { readonly instanceId: PluginHostId; readonly jobId: PluginHostId };
    }
  | {
      readonly jsonrpc: "2.0";
      readonly method: "plugin.diagnostic";
      readonly params: {
        readonly instanceId: PluginHostId;
        readonly severity: "debug" | "info" | "warning" | "error";
        readonly code: PluginHostId;
        readonly message: string;
        readonly invocationId?: PluginHostId;
      };
    }
  | {
      readonly jsonrpc: "2.0";
      /** The package asks the host to open its declared outbound connection; the host answers with `plugin.channel.event`. */
      readonly method: "plugin.channel.connect";
      readonly params: {
        readonly instanceId: PluginHostId;
        readonly channelId: PluginHostId;
        readonly url: string;
      };
    }
  | {
      readonly jsonrpc: "2.0";
      readonly method: "plugin.channel.send";
      readonly params: {
        readonly instanceId: PluginHostId;
        readonly channelId: PluginHostId;
        readonly data: string;
      };
    }
  | {
      readonly jsonrpc: "2.0";
      readonly method: "plugin.channel.close";
      readonly params: { readonly instanceId: PluginHostId; readonly channelId: PluginHostId };
    }
  | {
      readonly jsonrpc: "2.0";
      /** A message from a person on the channel; the host routes it by channel and sender or drops it. */
      readonly method: "plugin.channel.inbound";
      readonly params: {
        readonly instanceId: PluginHostId;
        readonly channelId: PluginHostId;
        readonly sender: string;
        readonly conversation: string;
        readonly text: string;
      };
    }
  | {
      readonly jsonrpc: "2.0";
      /** A person's answer to an approval the host offered on the channel (`plugin.channel.approval`). */
      readonly method: "plugin.channel.answer";
      readonly params: {
        readonly instanceId: PluginHostId;
        readonly channelId: PluginHostId;
        readonly sender: string;
        readonly conversation: string;
        readonly approvalId: PluginHostId;
        readonly nonce: string;
        readonly decision: "approve" | "deny";
      };
    }
  | {
      readonly jsonrpc: "2.0";
      /** What the host's connection did: it opened, carried a text message from the far end, or ended. */
      readonly method: "plugin.channel.event";
      readonly params: {
        readonly instanceId: PluginHostId;
        readonly channelId: PluginHostId;
        readonly kind: "open" | "message" | "closed";
        readonly data?: string;
      };
    }
  | {
      readonly jsonrpc: "2.0";
      /** The reply to deliver to the conversation a routed message came from; effects use `occurrenceId` for `remainingMs`. */
      readonly method: "plugin.channel.reply";
      readonly params: {
        readonly instanceId: PluginHostId;
        readonly channelId: PluginHostId;
        readonly conversation: string;
        readonly text: string;
        readonly occurrenceId: PluginHostId;
        readonly remainingMs: number;
      };
    }
  | {
      readonly jsonrpc: "2.0";
      /** An approval to offer with Approve and Deny; the answer must quote `approvalId` and `nonce` before `expiresAt` (epoch ms). */
      readonly method: "plugin.channel.approval";
      readonly params: {
        readonly instanceId: PluginHostId;
        readonly channelId: PluginHostId;
        readonly conversation: string;
        readonly approvalId: PluginHostId;
        readonly nonce: string;
        readonly summary: string;
        readonly expiresAt: number;
        readonly occurrenceId: PluginHostId;
        readonly remainingMs: number;
      };
    }
  | {
      readonly jsonrpc: "2.0";
      /**
       * The host wants the channel connected: the package opens its link (reading its secret and
       * calling its service through effects under `occurrenceId`) and sends `plugin.channel.connect`.
       */
      readonly method: "plugin.channel.wake";
      readonly params: {
        readonly instanceId: PluginHostId;
        readonly channelId: PluginHostId;
        readonly occurrenceId: PluginHostId;
        readonly remainingMs: number;
      };
    }
  | {
      readonly jsonrpc: "2.0";
      readonly method: "host.authority.changed";
      readonly params: { readonly instanceId: PluginHostId; readonly grants: PluginHostGrants };
    }
  | {
      readonly jsonrpc: "2.0";
      readonly method: "host.events.closed";
      readonly params: {
        readonly instanceId: PluginHostId;
        readonly subscriptionId: PluginHostId;
        readonly streamId: PluginHostId;
        readonly lastSequence: string;
        readonly reason: "overflow" | "revoked" | "disabled" | "deadline" | "disposed";
      };
    };
export type PluginHostEnvelope =
  | PluginHostRequest
  | PluginHostSuccess
  | PluginHostFailure
  | PluginHostNotification;

type ObjectValue = Record<string, unknown>;
type Guard = (value: unknown) => boolean;
const encoder = new TextEncoder();
function text(value: unknown, maximum: number, minimum = 0): value is string {
  if (
    typeof value !== "string" ||
    encoder.encode(value).length > maximum ||
    encoder.encode(value).length < minimum
  )
    return false;
  for (let index = 0; index < value.length; index++) {
    const unit = value.charCodeAt(index);
    if (unit >= 0xd800 && unit <= 0xdbff) {
      const next = value.charCodeAt(++index);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return false;
    } else if (unit >= 0xdc00 && unit <= 0xdfff) return false;
  }
  return true;
}
function object(value: unknown): value is ObjectValue {
  if (
    value === null ||
    typeof value !== "object" ||
    runtimeTypes.isProxy(value) ||
    Array.isArray(value) ||
    Object.hasOwn(Object.prototype, "toJSON")
  )
    return false;
  const prototype = Object.getPrototypeOf(value);
  return (
    (prototype === null || prototype === Object.prototype) &&
    Reflect.ownKeys(value).every((key) => {
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      return (
        typeof key === "string" && descriptor?.enumerable && Object.hasOwn(descriptor, "value")
      );
    })
  );
}
function shape(
  value: unknown,
  required: Record<string, Guard>,
  optional: Record<string, Guard> = {},
): value is ObjectValue {
  return (
    object(value) &&
    Object.keys(value).every(
      (key) => Object.hasOwn(required, key) || Object.hasOwn(optional, key),
    ) &&
    Object.entries(required).every(
      ([key, guard]) => Object.hasOwn(value, key) && guard(value[key]),
    ) &&
    Object.entries(optional).every(
      ([key, guard]) => !Object.hasOwn(value, key) || guard(value[key]),
    )
  );
}
const integer =
  (minimum: number, maximum: number): Guard =>
  (value) =>
    typeof value === "number" &&
    Number.isSafeInteger(value) &&
    value >= minimum &&
    value <= maximum;
const oneOf =
  (...values: readonly unknown[]): Guard =>
  (value) =>
    values.includes(value);
function list(
  value: unknown,
  guard: Guard,
  maximum: number,
  unique = false,
): value is readonly unknown[] {
  if (
    !Array.isArray(value) ||
    runtimeTypes.isProxy(value) ||
    Object.getPrototypeOf(value) !== Array.prototype ||
    Object.hasOwn(Array.prototype, "toJSON") ||
    Object.hasOwn(Object.prototype, "toJSON") ||
    value.length > maximum
  )
    return false;
  if (Reflect.ownKeys(value).length !== value.length + 1) return false;
  for (let index = 0; index < value.length; index++) {
    const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
    if (!descriptor || !Object.hasOwn(descriptor, "value") || !guard(descriptor.value))
      return false;
  }
  return (
    !unique ||
    new Set(
      value.map((item) =>
        object(item) ? JSON.stringify(item, Object.keys(item).toSorted()) : JSON.stringify(item),
      ),
    ).size === value.length
  );
}
export function isPluginHostId(value: unknown): value is PluginHostId {
  return text(value, 256, 1);
}
export function isPluginHostRevision(value: unknown): value is PluginHostRevision {
  return isPluginHostId(value);
}
const version = (value: unknown): value is PluginHostVersion =>
  shape(value, { major: integer(0, 65535), minor: integer(0, 65535), patch: integer(0, 65535) });
const protocol = (value: unknown): value is PluginHostProtocol =>
  shape(value, { major: integer(0, 65535), minor: integer(0, 65535) });
export function isPluginHostPackage(value: unknown): value is PluginHostPackage {
  return shape(value, {
    origin: isPluginHostId,
    id: isPluginHostId,
    version,
    digest: isPluginHostRevision,
  });
}
const scopeKeys = [
  "runtimeId",
  "historyId",
  "sessionId",
  "profileId",
  "runId",
  "operationId",
  "generation",
  "configRevision",
] as const;
export function isPluginHostScope(value: unknown): value is PluginHostScope {
  return shape(value, Object.fromEntries(scopeKeys.map((key) => [key, isPluginHostId])));
}
export function isPluginHostHandler(value: unknown): value is PluginHostHandler {
  return shape(value, {
    id: isPluginHostId,
    inputContract: isPluginHostRevision,
    outputContract: isPluginHostRevision,
  });
}
export function isPluginHostInstance(value: unknown): value is PluginHostInstance {
  return shape(value, {
    runtimeId: isPluginHostId,
    instanceId: isPluginHostId,
    profileId: isPluginHostId,
    generation: isPluginHostId,
    configRevision: isPluginHostRevision,
    stateNamespace: isPluginHostId,
    package: isPluginHostPackage,
  });
}
export function isPluginHostLimits(value: unknown): value is PluginHostLimits {
  return shape(value, {
    frameBytes: integer(1024, 65536),
    nesting: integer(4, 16),
    identifierBytes: integer(3, 256),
    collectionEntries: integer(1, 128),
  });
}
const action = oneOf(
  "operation.read",
  "operation.state.write",
  "contribution.describe",
  "handler.invoke",
  "workspace.read-or-replace",
  "command.execute",
  "operation.cancel-own",
);
export function isPluginHostGrants(value: unknown): value is PluginHostGrants {
  return shape(value, {
    revision: isPluginHostRevision,
    actions: (items) => list(items, action, 8, true),
  });
}
const feature = oneOf(
  "host.supervision.v1",
  "host.effects.v1",
  "host.observation.v1",
  "host.contributions.v1",
  "host.child-work.v1",
  "host.configuration.v1",
);
const features: Guard = (value) => list(value, feature, 6, true);
const label: Guard = (value) => text(value, 1024);
const effects = oneOf("none", "known", "unknown");
const errorKind = oneOf(
  "unsupported-version",
  "unsupported-required-feature",
  "not-ready",
  "not-authorized",
  "stale-instance",
  "stale-scope",
  "stale-contract",
  "unknown-handler",
  "limit-exceeded",
  "cancelled",
  "deadline-exceeded",
  "unavailable",
  "protocol-state",
  "revision-conflict",
  "undeclared-contribution",
  "reentry",
  "occurrence-conflict",
  "already-terminal",
);
const error: Guard = (value) =>
  shape(
    value,
    { code: integer(Number.MIN_SAFE_INTEGER, Number.MAX_SAFE_INTEGER), message: label },
    { data: (data) => shape(data, { kind: errorKind }) },
  );
function json(
  value: unknown,
  limits: PluginHostLimits,
  depth: number,
  stringBytes = 16384,
): boolean {
  if (value === null || typeof value === "boolean") return true;
  if (typeof value === "string") return text(value, stringBytes);
  if (typeof value === "number") return Number.isSafeInteger(value);
  if (depth > limits.nesting) return false;
  if (Array.isArray(value))
    return list(
      value,
      (item) => json(item, limits, depth + 1, stringBytes),
      limits.collectionEntries,
    );
  return (
    object(value) &&
    Object.keys(value).length <= limits.collectionEntries &&
    Object.entries(value).every(
      ([key, item]) =>
        text(key, limits.identifierBytes) && json(item, limits, depth + 1, stringBytes),
    )
  );
}
export function isPluginHostJson(
  value: unknown,
  limits: PluginHostLimits = PLUGIN_HOST_BOOTSTRAP_LIMITS,
): value is PluginHostJson {
  return json(value, limits, 1);
}
const occurrence = { instanceId: isPluginHostId, occurrenceId: isPluginHostId };
const actionReference = { ...occurrence, actionId: isPluginHostId };
const nullableId: Guard = (value) => value === null || isPluginHostId(value);
const hostJson: Guard = (value) => json(value, PLUGIN_HOST_BOOTSTRAP_LIMITS, 1);
/**
 * An effect's result may carry a response body up to a frame's size (a network GET, at most 48 KiB):
 * strings are bounded only by the frame, not by the 16 KiB every other host value keeps.
 */
const effectResultJson: Guard = (value) =>
  json(value, PLUGIN_HOST_BOOTSTRAP_LIMITS, 1, PLUGIN_HOST_BOOTSTRAP_LIMITS.frameBytes);
const sequence: Guard = (value) => text(value, 128, 1) && /^(0|[1-9][0-9]*)$/u.test(value);
const actionValue: Guard = (value) =>
  shape(value, { kind: oneOf("press") }) ||
  shape(value, { kind: oneOf("choice"), optionId: isPluginHostId }) ||
  shape(value, { kind: oneOf("input"), text: (item) => text(item, 65536) });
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
    isChildWorkEffect(value) ||
    shape(value, { kind: oneOf("tool.catalog") }) ||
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
    shape(value, {
      kind: oneOf("job.register"),
      jobId: isPluginHostId,
      title: (item) => text(item, 128, 1),
      stoppable: (item) => typeof item === "boolean",
    }) ||
    shape(
      value,
      { kind: oneOf("workspace.open"), path: (item) => text(item, 4096, 1) },
      { line: integer(1, 10_000_000) },
    ) ||
    shape(value, { kind: oneOf("url.open"), url: (item) => text(item, 2048, 1) }) ||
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
    Array.isArray(value["requiredFeatures"]) &&
    Array.isArray(value["optionalFeatures"]) &&
    !value["requiredFeatures"].some((item) =>
      (value["optionalFeatures"] as unknown[]).includes(item),
    ) &&
    !(value["requiredInteractions"] as unknown[]).some((item) =>
      (value["optionalInteractions"] as unknown[]).includes(item),
    )
  );
}
function routeParams(context: PluginHostDecodeContext): Record<string, Guard> {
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
function routeResults(context: PluginHostDecodeContext): Record<string, Guard> {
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
function routeFeature(method: string): PluginHostFeature | undefined {
  if (method === "host.configuration.read") return "host.configuration.v1";
  if (method.startsWith("host.effect.")) return "host.effects.v1";
  if (method.startsWith("host.events.") || method.startsWith("plugin.observe"))
    return "host.observation.v1";
  if (method.startsWith("host.contributions.") || method === "plugin.view.action")
    return "host.contributions.v1";
  return undefined;
}
const params: Partial<Record<PluginHostMethod, Guard>> = {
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
const results: Partial<Record<PluginHostMethod, Guard>> = {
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
      output: (output) => json(output, PLUGIN_HOST_BOOTSTRAP_LIMITS, 1),
    }) ||
    shape(value, {
      instanceId: isPluginHostId,
      invocationId: isPluginHostId,
      status: oneOf("cancelled"),
      effects,
    }) ||
    shape(value, {
      instanceId: isPluginHostId,
      invocationId: isPluginHostId,
      status: oneOf("failed"),
      effects,
      reason: label,
    }),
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
/** Largest text frame a channel carries either way, and the largest message a person's text may be. */
export const CHANNEL_DATA_BYTES = 32768;
export const CHANNEL_TEXT_BYTES = 8192;
/** The most UTF-8 bytes an approval summary may carry in a `plugin.channel.approval` frame. */
export const CHANNEL_APPROVAL_SUMMARY_BYTES = 2048;
const jobStatus = oneOf("running", "exited", "failed", "cancelled", "timed_out");
const notifications: Record<PluginHostNotification["method"], Guard> = {
  "plugin.job.update": (value) =>
    shape(
      value,
      { instanceId: isPluginHostId, jobId: isPluginHostId },
      {
        status: jobStatus,
        exitCode: (item) => item === null || integer(-1_000_000, 1_000_000)(item),
        append: (item) => text(item, 8192),
      },
    ),
  "plugin.job.stop": (value) => shape(value, { instanceId: isPluginHostId, jobId: isPluginHostId }),
  "plugin.channel.connect": (value) =>
    shape(value, {
      instanceId: isPluginHostId,
      channelId: isPluginHostId,
      url: (u) => text(u, 2048, 1),
    }),
  "plugin.channel.send": (value) =>
    shape(value, {
      instanceId: isPluginHostId,
      channelId: isPluginHostId,
      data: (d) => text(d, CHANNEL_DATA_BYTES, 1),
    }),
  "plugin.channel.close": (value) =>
    shape(value, { instanceId: isPluginHostId, channelId: isPluginHostId }),
  "plugin.channel.inbound": (value) =>
    shape(value, {
      instanceId: isPluginHostId,
      channelId: isPluginHostId,
      sender: isPluginHostId,
      conversation: isPluginHostId,
      text: (t) => text(t, CHANNEL_TEXT_BYTES, 1),
    }),
  "plugin.channel.answer": (value) =>
    shape(value, {
      instanceId: isPluginHostId,
      channelId: isPluginHostId,
      sender: isPluginHostId,
      conversation: isPluginHostId,
      approvalId: isPluginHostId,
      nonce: (n) => text(n, 128, 1),
      decision: oneOf("approve", "deny"),
    }),
  "plugin.channel.event": (value) =>
    shape(
      value,
      {
        instanceId: isPluginHostId,
        channelId: isPluginHostId,
        kind: oneOf("open", "message", "closed"),
      },
      { data: (d) => text(d, CHANNEL_DATA_BYTES) },
    ),
  "plugin.channel.reply": (value) =>
    shape(value, {
      instanceId: isPluginHostId,
      channelId: isPluginHostId,
      conversation: isPluginHostId,
      text: (t) => text(t, CHANNEL_TEXT_BYTES, 1),
      occurrenceId: isPluginHostId,
      remainingMs: integer(1, 600000),
    }),
  "plugin.channel.wake": (value) =>
    shape(value, {
      instanceId: isPluginHostId,
      channelId: isPluginHostId,
      occurrenceId: isPluginHostId,
      remainingMs: integer(1, 600000),
    }),
  "plugin.channel.approval": (value) =>
    shape(value, {
      instanceId: isPluginHostId,
      channelId: isPluginHostId,
      conversation: isPluginHostId,
      approvalId: isPluginHostId,
      nonce: (n) => text(n, 128, 1),
      summary: (t) => text(t, CHANNEL_APPROVAL_SUMMARY_BYTES, 1),
      expiresAt: integer(0, Number.MAX_SAFE_INTEGER),
      occurrenceId: isPluginHostId,
      remainingMs: integer(1, 600000),
    }),
  "host.events.closed": (value) =>
    shape(value, {
      instanceId: isPluginHostId,
      subscriptionId: isPluginHostId,
      streamId: isPluginHostId,
      lastSequence: sequence,
      reason: oneOf("overflow", "revoked", "disabled", "deadline", "disposed"),
    }),
  "plugin.diagnostic": (value) =>
    shape(
      value,
      {
        instanceId: isPluginHostId,
        severity: oneOf("debug", "info", "warning", "error"),
        code: isPluginHostId,
        message: label,
      },
      { invocationId: isPluginHostId },
    ),
  "host.authority.changed": (value) =>
    shape(value, { instanceId: isPluginHostId, grants: isPluginHostGrants }),
};
const idFields = new Set([
  "id",
  "origin",
  "digest",
  ...scopeKeys,
  "instanceId",
  "stateNamespace",
  "revision",
  "inputContract",
  "outputContract",
  "invocationId",
  "nonce",
  "code",
  "occurrenceId",
  "actionId",
  "actionRevision",
  "registrationId",
  "expectedRevision",
  "subscriptionId",
  "streamId",
  "observationId",
  "eventId",
  "relatedId",
  "profileId",
  "configRevision",
  "submissionId",
  "viewId",
  "viewRevision",
  "nodeId",
  "destinationId",
  "destinationRevision",
  "key",
  "packageDigest",
  "beforeRevision",
  "afterRevision",
  "registryRevision",
  "expectedRegistryRevision",
]);
function selectedBounds(
  value: unknown,
  limits: PluginHostLimits,
  depth = 1,
  field = "",
  strict = false,
): boolean {
  if (typeof value === "string")
    return !idFields.has(field) || text(value, limits.identifierBytes, 1);
  if (value === null || typeof value !== "object") return true;
  if (depth > limits.nesting) return false;
  if (field === "input" || field === "output") return json(value, limits, depth);
  if (Array.isArray(value))
    return list(
      value,
      (item) => selectedBounds(item, limits, depth + 1, "", strict),
      limits.collectionEntries,
    );
  return (
    object(value) &&
    (!strict || Object.keys(value).length <= limits.collectionEntries) &&
    Object.entries(value).every(([key, item]) =>
      selectedBounds(item, limits, depth + 1, key, strict),
    )
  );
}
function invalid(): never {
  throw new TypeError("invalid plugin host frame");
}
export type PluginHostDecodeContext = {
  readonly direction: "plugin-to-host" | "host-to-plugin";
  readonly responseMethod?: PluginHostMethod | undefined;
  readonly limits?: PluginHostLimits | undefined;
  readonly protocol?: PluginHostProtocol | undefined;
  readonly features?: readonly PluginHostFeature[] | undefined;
  readonly contributionMode?: ContributionMode | undefined;
  readonly responseParams?: PluginHostMethodMap[PluginHostMethod]["params"] | undefined;
  readonly responseId?: PluginHostId | undefined;
};
function validate(value: unknown, context: PluginHostDecodeContext): PluginHostEnvelope {
  const limits = context.limits ?? PLUGIN_HOST_BOOTSTRAP_LIMITS;
  if (
    !isPluginHostLimits(limits) ||
    !object(value) ||
    value["jsonrpc"] !== "2.0" ||
    !selectedBounds(value, limits)
  )
    return invalid();
  const peerRequest = context.direction === "plugin-to-host" ? "p:" : "h:";
  const peerResponse = context.direction === "plugin-to-host" ? "h:" : "p:";
  const requestId: Guard = (id) =>
    isPluginHostId(id) && id.startsWith(peerRequest) && id.length > 2;
  const responseId: Guard = (id) =>
    isPluginHostId(id) && id.startsWith(peerResponse) && id.length > 2;
  const methodName = typeof value["method"] === "string" ? value["method"] : context.responseMethod;
  const required = methodName && routeFeature(methodName);
  if (required && !selectedBounds(value, limits, 1, "", true)) return invalid();
  if (
    required &&
    (context.protocol?.major !== 1 ||
      context.protocol.minor !== 1 ||
      !context.features?.includes("host.supervision.v1") ||
      !context.features.includes(required))
  )
    return invalid();
  if (
    methodName === "host.effect.admit" &&
    object(value["params"]) &&
    isChildWorkEffect(value["params"]["effect"]) &&
    !context.features?.includes("host.child-work.v1")
  )
    return invalid();
  if (
    required === "host.contributions.v1" &&
    methodName !== "host.contributions.negotiate" &&
    (!context.contributionMode ||
      context.contributionMode.protocol.major !== 1 ||
      context.contributionMode.protocol.minor !== 1 ||
      !context.contributionMode.features.includes("contribution.registry.v1"))
  )
    return invalid();
  if (
    required &&
    context.contributionMode &&
    !fitsContributionEnvelope(value, context.contributionMode)
  )
    return invalid();
  if (methodName === "plugin.invoke" && Object.hasOwn(value, "method") && object(value["params"])) {
    const routed =
      context.protocol?.major === 1 &&
      context.protocol.minor === 1 &&
      context.features?.some((item) => item !== "host.supervision.v1");
    if (
      routed
        ? !isPluginHostId(value["params"]["occurrenceId"])
        : Object.hasOwn(value["params"], "occurrenceId")
    )
      return invalid();
  }
  if (!Object.hasOwn(value, "method")) {
    if (
      required &&
      methodName &&
      methodName.startsWith("host.") !== (context.direction === "host-to-plugin")
    )
      return invalid();
    if (context.responseId !== undefined && value["id"] !== context.responseId) return invalid();
    if (object(value["result"]) && context.responseParams && object(context.responseParams)) {
      for (const key of [
        "instanceId",
        "occurrenceId",
        "actionId",
        "invocationId",
        "observationId",
        "subscriptionId",
      ])
        if (
          Object.hasOwn(context.responseParams, key) &&
          Object.hasOwn(value["result"], key) &&
          (context.responseParams as unknown as ObjectValue)[key] !== value["result"][key]
        )
          return invalid();
    }
  }
  if (Object.hasOwn(value, "method")) {
    const method = value["method"];
    if (typeof method !== "string") return invalid();
    if (Object.hasOwn(value, "id")) {
      const allowed =
        context.direction === "plugin-to-host"
          ? [
              "host.handshake",
              "host.ready",
              ...Object.keys(routeParams(context)).filter((item) => item.startsWith("host.")),
            ]
          : [
              "plugin.invoke",
              "plugin.cancel",
              "plugin.ping",
              "plugin.shutdown",
              "plugin.observe",
              "plugin.observe.cancel",
              "plugin.view.action",
            ];
      if (
        !allowed.includes(method) ||
        !(Object.hasOwn(params, method) || Object.hasOwn(routeParams(context), method)) ||
        !shape(value, {
          jsonrpc: oneOf("2.0"),
          id: requestId,
          method: oneOf(method),
          params:
            params[method as PluginHostMethod] ?? routeParams(context)[method] ?? (() => false),
        })
      )
        return invalid();
    } else {
      const allowed =
        context.direction === "plugin-to-host"
          ? [
              "plugin.diagnostic",
              "plugin.job.update",
              "plugin.channel.connect",
              "plugin.channel.send",
              "plugin.channel.close",
              "plugin.channel.inbound",
              "plugin.channel.answer",
            ]
          : [
              "host.authority.changed",
              "host.events.closed",
              "plugin.job.stop",
              "plugin.channel.event",
              "plugin.channel.wake",
              "plugin.channel.reply",
              "plugin.channel.approval",
            ];
      if (
        !allowed.includes(method) ||
        !shape(value, {
          jsonrpc: oneOf("2.0"),
          method: oneOf(method),
          params: notifications[method as PluginHostNotification["method"]],
        })
      )
        return invalid();
    }
  } else if (Object.hasOwn(value, "error")) {
    if (!shape(value, { jsonrpc: oneOf("2.0"), id: (id) => id === null || responseId(id), error }))
      return invalid();
  } else {
    if (
      !context.responseMethod ||
      !shape(value, {
        jsonrpc: oneOf("2.0"),
        id: responseId,
        result:
          results[context.responseMethod] ??
          routeResults(context)[context.responseMethod] ??
          (() => false),
      })
    )
      return invalid();
  }
  return value as unknown as PluginHostEnvelope;
}
/**
 * Names the first value host JSON cannot carry (fraction, non-finite or unsafe number, undefined,
 * function, nesting past `nesting`) with its path, so a plugin author sees why a frame is refused.
 */
export function hostJsonFault(
  value: unknown,
  path = "$",
  nesting: number = PLUGIN_HOST_BOOTSTRAP_LIMITS.nesting,
  depth = 0,
): string | undefined {
  if (value === null || typeof value === "string" || typeof value === "boolean") return undefined;
  if (typeof value === "number")
    return Number.isSafeInteger(value)
      ? undefined
      : `${path}=${value} is not a safe integer (host JSON has no fractions; send text or integer units)`;
  if (typeof value !== "object") return `${path} is ${typeof value}, which host JSON cannot carry`;
  if (depth >= nesting) return `${path} is nested deeper than ${nesting} levels`;
  for (const [key, item] of Object.entries(value)) {
    const found = hostJsonFault(
      item,
      Array.isArray(value) ? `${path}[${key}]` : `${path}.${key}`,
      nesting,
      depth + 1,
    );
    if (found) return found;
  }
  return undefined;
}
/**
 * Names the channel frame a host would refuse for its fields (a text past its byte limit, a lone
 * surrogate, an id of the wrong shape), so the package fails it locally instead of being shut down.
 */
export function channelFrameFault(value: PluginHostEnvelope): string | undefined {
  if (!("method" in value) || !value.method.startsWith("plugin.channel.")) return undefined;
  const guard = notifications[value.method as PluginHostNotification["method"]];
  return guard?.((value as { params?: unknown }).params)
    ? undefined
    : `${value.method} has a field the host would refuse (text over ${CHANNEL_TEXT_BYTES} bytes, data over ${CHANNEL_DATA_BYTES} bytes, or an invalid id)`;
}
function explainFraction(cause: unknown, parsed: unknown): unknown {
  if (!(cause instanceof TypeError) || cause.message !== "invalid plugin host frame") return cause;
  const found = hostJsonFault(parsed);
  return found ? new TypeError(`invalid plugin host frame: ${found}`) : cause;
}
export function decodePluginHostFrame(
  frame: Uint8Array,
  context: PluginHostDecodeContext,
): PluginHostEnvelope {
  const limits = context.limits ?? PLUGIN_HOST_BOOTSTRAP_LIMITS;
  if (frame.length > limits.frameBytes) return invalid();
  let quoted = false;
  let escaped = false;
  let depth = 0;
  for (const byte of frame) {
    if (quoted) {
      if (escaped) escaped = false;
      else if (byte === 92) escaped = true;
      else if (byte === 34) quoted = false;
    } else if (byte === 34) quoted = true;
    else if (byte === 123 || byte === 91) {
      if (++depth > limits.nesting) return invalid();
    } else if (byte === 125 || byte === 93) depth--;
  }
  const parsed = parseControlFrame(frame).value;
  let value: PluginHostEnvelope;
  try {
    value = validate(parsed, context);
  } catch (cause) {
    throw explainFraction(cause, parsed);
  }
  const method = "method" in value ? value.method : context.responseMethod;
  if (
    method &&
    routeFeature(method) &&
    context.contributionMode &&
    frame.length > context.contributionMode.limits.frameBytes
  )
    return invalid();
  return value;
}
export function encodePluginHostFrame(
  value: PluginHostEnvelope,
  context: PluginHostDecodeContext,
): Uint8Array {
  validate(value, context);
  const frame = encoder.encode(`${JSON.stringify(value)}\n`);
  decodePluginHostFrame(frame, context);
  return frame;
}

/** Retains at most one bounded partial frame; any invalid line permanently closes this decoder. */
export class PluginHostFramer {
  private pending: number[] = [];
  private closed = false;
  push(bytes: Uint8Array, context: PluginHostDecodeContext): readonly PluginHostEnvelope[] {
    if (this.closed) return invalid();
    const frames: PluginHostEnvelope[] = [];
    try {
      for (const byte of bytes) {
        if (this.pending.length >= (context.limits ?? PLUGIN_HOST_BOOTSTRAP_LIMITS).frameBytes)
          return invalid();
        this.pending.push(byte);
        if (byte === 10) {
          frames.push(decodePluginHostFrame(Uint8Array.from(this.pending), context));
          this.pending = [];
        }
      }
      return frames;
    } catch (cause) {
      this.closed = true;
      this.pending = [];
      throw cause;
    }
  }
  finish(): void {
    this.closed = true;
    if (this.pending.length !== 0) {
      this.pending = [];
      invalid();
    }
  }
}

/** Preflights the exact success before publishing a selected policy; no identity is shortened. */
export function negotiatePluginHost(
  request: Extract<PluginHostRequest, { method: "host.handshake" }>,
  instance: PluginHostInstance,
  hostVersion: PluginHostVersion,
  grants: PluginHostGrants,
  supportedCapabilities?: ReadonlySet<string>,
  policy: PluginHostLimits = PLUGIN_HOST_BOOTSTRAP_LIMITS,
): PluginHostSuccess<"host.handshake"> | PluginHostFailure {
  encodePluginHostFrame(request, { direction: "plugin-to-host" });
  if (
    !isPluginHostInstance(instance) ||
    !version(hostVersion) ||
    !isPluginHostGrants(grants) ||
    !isPluginHostLimits(policy)
  )
    return invalid();
  const refuse = (kind: PluginHostErrorKind): PluginHostFailure => ({
    jsonrpc: "2.0",
    id: request.id,
    error: { code: -32000, message: "Plugin host negotiation refused", data: { kind } },
  });
  const offered = request.params.package;
  if (
    offered.id !== instance.package.id ||
    offered.origin !== instance.package.origin ||
    offered.digest !== instance.package.digest ||
    offered.version.major !== instance.package.version.major ||
    offered.version.minor !== instance.package.version.minor ||
    offered.version.patch !== instance.package.version.patch
  )
    return refuse("stale-instance");
  const selectedProtocol =
    request.params.protocols.find((item) => item.major === 1 && item.minor === 1) ??
    request.params.protocols.find((item) => item.major === 1 && item.minor === 0);
  if (!selectedProtocol) return refuse("unsupported-version");
  const offeredFeatures = [...request.params.requiredFeatures, ...request.params.optionalFeatures];
  const supports = (item: string): item is PluginHostFeature =>
    feature(item) &&
    (supportedCapabilities ? supportedCapabilities.has(item) : item === "host.supervision.v1") &&
    (item === "host.supervision.v1" ||
      (selectedProtocol.minor === 1 && offeredFeatures.includes("host.supervision.v1")));
  if (request.params.requiredFeatures.some((item) => !supports(item)))
    return refuse("unsupported-required-feature");
  const limits: PluginHostLimits = {
    frameBytes: Math.min(policy.frameBytes, request.params.limits.frameBytes),
    nesting: Math.min(policy.nesting, request.params.limits.nesting),
    identifierBytes: Math.min(policy.identifierBytes, request.params.limits.identifierBytes),
    collectionEntries: Math.min(policy.collectionEntries, request.params.limits.collectionEntries),
  };
  const selectedFeatures = [...new Set(offeredFeatures.filter(supports))];
  // Routed occurrences use UUIDs; refuse unusable bounds before readiness.
  if (
    limits.identifierBytes < 36 &&
    selectedFeatures.some((item) => item !== "host.supervision.v1")
  )
    return refuse("limit-exceeded");
  const selected: PluginHostSuccess<"host.handshake"> = {
    jsonrpc: "2.0",
    id: request.id,
    result: {
      protocol: selectedProtocol,
      hostVersion,
      instance,
      features: selectedFeatures,
      limits,
      grants,
    },
  };
  try {
    encodePluginHostFrame(selected, {
      direction: "host-to-plugin",
      responseMethod: "host.handshake",
      limits,
    });
  } catch {
    return refuse("limit-exceeded");
  }
  return selected;
}
